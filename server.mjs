/**
 * Gym Management System — online activation server (ParziDev)
 * Persistent storage via DATABASE_URL (Postgres) or activations.json
 */
import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import { getKey, saveKey, storageMode, keyIdFromToken, getTrial, saveTrial, TRIAL_DAYS } from './db.mjs';

const PORT = Number(process.env.PORT || 8787);
const LICENSE_SECRET = process.env.LICENSE_SECRET || 'ParziDev-GMS-LICENSE-v1-2026';
const ADMIN_SECRET = process.env.ADMIN_SECRET || 'parzi-admin-change-me';

function verifyKey(token) {
  const raw = String(token || '').trim().replace(/\s+/g, '');
  if (!raw.includes('.')) return { ok: false, error: 'Invalid key format' };
  const [body, sig] = raw.split('.');
  if (!body || !sig) return { ok: false, error: 'Invalid key' };
  const expected = crypto
    .createHmac('sha256', LICENSE_SECRET)
    .update(body)
    .digest('hex')
    .slice(0, 16)
    .toUpperCase();
  if (expected !== sig.toUpperCase()) return { ok: false, error: 'Invalid key signature' };
  try {
    const pad = body.length % 4 === 0 ? '' : '='.repeat(4 - (body.length % 4));
    const b64 = body.replace(/-/g, '+').replace(/_/g, '/') + pad;
    const json = Buffer.from(b64, 'base64').toString('utf8');
    const payload = JSON.parse(json);
    if (payload.prod !== 'GMS') return { ok: false, error: 'Wrong product' };
    if (payload.exp && payload.exp > 0 && Math.floor(Date.now() / 1000) > payload.exp) {
      return { ok: false, error: 'Subscription expired' };
    }
    return { ok: true, payload, keyId: keyIdFromToken(raw), raw };
  } catch {
    return { ok: false, error: 'Corrupt key' };
  }
}

const app = express();
app.use(cors());
app.use(express.json({ limit: '32kb' }));

app.get('/', (_req, res) => {
  res.type('html').send(`<!DOCTYPE html>
<html><head><meta charset="utf-8"/><title>GMS License</title>
<style>body{font-family:system-ui;max-width:520px;margin:40px auto;padding:0 16px;color:#111}
code{background:#f3f4f6;padding:2px 6px;border-radius:4px}</style></head>
<body>
  <h1>Gym Management System</h1>
  <p>License activation API is running.</p>
  <p>Storage: <code>${storageMode()}</code></p>
  <p>Health check: <a href="/health">/health</a></p>
  <p style="color:#6b7280;font-size:0.9rem">This is not a website — the desktop app calls <code>/activate</code> and <code>/validate</code>.</p>
</body></html>`);
});

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'gms-license',
    storage: storageMode(),
    time: new Date().toISOString(),
  });
});


/** One-time trial per machine_id (never resets when subscription expires). */
app.post('/trial/claim', async (req, res) => {
  try {
    const { machineId } = req.body || {};
    if (!machineId) return res.status(400).json({ ok: false, error: 'machineId required' });

    let row = await getTrial(machineId);
    const now = Date.now();

    if (!row) {
      await saveTrial(machineId, { status: 'ACTIVE', startedAt: now, endedAt: null });
      return res.json({
        ok: true,
        status: 'ACTIVE',
        startedAt: now,
        trialDaysLeft: TRIAL_DAYS,
      });
    }

    if (row.status === 'USED') {
      return res.json({ ok: true, status: 'USED', trialDaysLeft: 0 });
    }

    // ACTIVE — compute remaining
    const started = row.startedAt || now;
    const ends = started + TRIAL_DAYS * 86400000;
    const leftMs = ends - now;
    const trialDaysLeft = Math.max(0, Math.ceil(leftMs / 86400000));

    if (leftMs <= 0) {
      await saveTrial(machineId, {
        status: 'USED',
        startedAt: started,
        endedAt: now,
      });
      return res.json({ ok: true, status: 'USED', trialDaysLeft: 0 });
    }

    return res.json({
      ok: true,
      status: 'ACTIVE',
      startedAt: started,
      trialDaysLeft,
    });
  } catch (err) {
    console.error('trial/claim', err);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

app.post('/trial/mark-used', async (req, res) => {
  try {
    const { machineId } = req.body || {};
    if (!machineId) return res.status(400).json({ ok: false, error: 'machineId required' });
    const row = await getTrial(machineId);
    await saveTrial(machineId, {
      status: 'USED',
      startedAt: row?.startedAt || Date.now(),
      endedAt: Date.now(),
    });
    return res.json({ ok: true, status: 'USED' });
  } catch (err) {
    console.error('trial/mark-used', err);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

app.post('/activate', async (req, res) => {
  try {
    const { key, machineId } = req.body || {};
    if (!key || !machineId) {
      return res.status(400).json({ ok: false, error: 'key and machineId required' });
    }
    const checked = verifyKey(key);
    if (!checked.ok) return res.status(400).json({ ok: false, error: checked.error });

    const id = checked.keyId;
    let row = await getKey(id);

    if (!row) {
      row = {
        cid: checked.payload.cid,
        tier: checked.payload.tier || 'lifetime',
        exp: checked.payload.exp || 0,
        maxActivations: 1,
        machines: [{ machineId, activatedAt: new Date().toISOString() }],
        revoked: false,
      };
      await saveKey(id, row);
      return res.json({
        ok: true,
        message: 'Activated',
        payload: checked.payload,
        seatsUsed: 1,
        maxActivations: 1,
        storage: storageMode(),
      });
    }

    if (row.revoked) {
      return res.status(403).json({ ok: false, error: 'This key has been revoked. Contact ParziDev.' });
    }
    if (row.exp && row.exp > 0 && Math.floor(Date.now() / 1000) > row.exp) {
      return res.status(403).json({ ok: false, error: 'Subscription expired' });
    }

    const existing = (row.machines || []).find((m) => m.machineId === machineId);
    if (existing) {
      return res.json({
        ok: true,
        message: 'Already activated on this PC',
        payload: checked.payload,
        seatsUsed: row.machines.length,
        maxActivations: row.maxActivations || 1,
      });
    }

<<<<<<< HEAD
    const max = 1; // always one device — ignore any higher value stored earlier
    row.maxActivations = 1;
=======
    const max = row.maxActivations || 1;
>>>>>>> 3a96d48a7d176c2b8e172891d0a03807413398bf
    if ((row.machines || []).length >= max) {
      return res.status(403).json({
        ok: false,
        error:
          'This activation key is already used on another computer and cannot be shared or resold. Contact ParziDev if you replaced your PC.',
      });
    }

    row.machines = row.machines || [];
    row.machines.push({ machineId, activatedAt: new Date().toISOString() });
    await saveKey(id, row);
    return res.json({
      ok: true,
      message: 'Activated',
      payload: checked.payload,
      seatsUsed: row.machines.length,
      maxActivations: max,
    });
  } catch (err) {
    console.error('activate error', err);
    return res.status(500).json({ ok: false, error: 'Server error during activation' });
  }
});

app.post('/validate', async (req, res) => {
  try {
    const { key, machineId } = req.body || {};
    if (!key || !machineId) {
      return res.status(400).json({ ok: false, error: 'key and machineId required' });
    }
    const checked = verifyKey(key);
    if (!checked.ok) return res.status(400).json({ ok: false, error: checked.error });

    const row = await getKey(checked.keyId);
    if (!row) {
      return res.status(404).json({ ok: false, error: 'Key not activated on server' });
    }
    if (row.revoked) {
      return res.status(403).json({ ok: false, error: 'Key revoked' });
    }
    if (row.exp && row.exp > 0 && Math.floor(Date.now() / 1000) > row.exp) {
      return res.status(403).json({ ok: false, error: 'Subscription expired' });
    }
    const allowed = (row.machines || []).some((m) => m.machineId === machineId);
    if (!allowed) {
      return res.status(403).json({
        ok: false,
        error: 'This key is registered to a different computer.',
      });
    }
    return res.json({ ok: true, payload: checked.payload });
  } catch (err) {
    console.error('validate error', err);
    return res.status(500).json({ ok: false, error: 'Server error during validation' });
  }
});

app.post('/admin/revoke', async (req, res) => {
  try {
    if (req.headers['x-admin-secret'] !== ADMIN_SECRET) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
    const { key } = req.body || {};
    const checked = verifyKey(key);
    if (!checked.ok) return res.status(400).json({ ok: false, error: checked.error });
    let row = await getKey(checked.keyId);
    if (!row) {
      row = {
        cid: checked.payload.cid,
        tier: checked.payload.tier || 'lifetime',
        exp: checked.payload.exp || 0,
        maxActivations: 1,
        machines: [],
        revoked: true,
      };
    } else {
      row.revoked = true;
    }
    await saveKey(checked.keyId, row);
    res.json({ ok: true, message: 'Key revoked' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

<<<<<<< HEAD

/** Move an activation from oldMachineId → newMachineId (same key, same owner upgrading app). */
app.post('/rebind', async (req, res) => {
  try {
    const { key, oldMachineId, newMachineId } = req.body || {};
    if (!key || !oldMachineId || !newMachineId) {
      return res.status(400).json({ ok: false, error: 'key, oldMachineId, newMachineId required' });
    }
    if (oldMachineId === newMachineId) {
      return res.json({ ok: true, message: 'Already bound to this device' });
    }
    const checked = verifyKey(key);
    if (!checked.ok) return res.status(400).json({ ok: false, error: checked.error });
    const row = await getKey(checked.keyId);
    if (!row) return res.status(404).json({ ok: false, error: 'Key not found on server' });
    if (row.revoked) return res.status(403).json({ ok: false, error: 'Key revoked' });
    if (row.exp && row.exp > 0 && Math.floor(Date.now() / 1000) > row.exp) {
      return res.status(403).json({ ok: false, error: 'Subscription expired' });
    }
    const machines = row.machines || [];
    const hasOld = machines.some((m) => m.machineId === oldMachineId);
    if (!hasOld) {
      return res.status(403).json({
        ok: false,
        error: 'This key is registered to a different computer.',
      });
    }
    // Single seat: replace binding with the new device only
    row.machines = [{ machineId: newMachineId, activatedAt: new Date().toISOString(), reboundFrom: oldMachineId }];
    row.maxActivations = 1;
    await saveKey(checked.keyId, row);
    return res.json({ ok: true, message: 'Device binding updated' });
  } catch (err) {
    console.error('rebind error', err);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
});

=======
>>>>>>> 3a96d48a7d176c2b8e172891d0a03807413398bf
app.post('/admin/reset-machine', async (req, res) => {
  try {
    if (req.headers['x-admin-secret'] !== ADMIN_SECRET) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
    const { key } = req.body || {};
    const checked = verifyKey(key);
    if (!checked.ok) return res.status(400).json({ ok: false, error: checked.error });
    const row = await getKey(checked.keyId);
    if (!row) return res.status(404).json({ ok: false, error: 'Key not found' });
    row.machines = [];
    row.revoked = false;
    await saveKey(checked.keyId, row);
    res.json({ ok: true, message: 'Machine binding cleared — client can activate on a new PC' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: 'Server error' });
  }
});

app.listen(PORT, () => {
  console.log(`GMS license server on port ${PORT}`);
  console.log(`Storage: ${storageMode()}`);
  console.log(`Admin secret configured: ${ADMIN_SECRET ? 'yes' : 'no'}`);
});
