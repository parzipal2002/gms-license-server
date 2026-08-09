/**
 * Persistent storage for license activations.
 * - If DATABASE_URL is set (Neon / Supabase / Render Postgres) → Postgres
 * - Else → activations.json (local dev only; ephemeral on Render free disk)
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.join(__dirname, 'activations.json');
const DATABASE_URL = process.env.DATABASE_URL || '';

let pool = null;

async function getPool() {
  if (!DATABASE_URL) return null;
  if (pool) return pool;
  const pg = await import('pg');
  pool = new pg.default.Pool({
    connectionString: DATABASE_URL,
    ssl: DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false },
    max: 3,
  });
  await pool.query(`
    CREATE TABLE IF NOT EXISTS license_keys (
      key_id TEXT PRIMARY KEY,
      cid TEXT,
      tier TEXT,
      exp BIGINT DEFAULT 0,
      max_activations INT DEFAULT 1,
      revoked BOOLEAN DEFAULT FALSE,
      machines JSONB DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS trial_machines (
      machine_id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      started_at BIGINT,
      ended_at BIGINT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  return pool;
}

function readJson() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return { keys: {} };
  }
}

function writeJson(db) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
}

export function storageMode() {
  return DATABASE_URL ? 'postgres' : 'json-file';
}

export async function getKey(keyId) {
  const p = await getPool();
  if (!p) {
    return readJson().keys[keyId] || null;
  }
  const r = await p.query('SELECT * FROM license_keys WHERE key_id = $1', [keyId]);
  if (!r.rows[0]) return null;
  const row = r.rows[0];
  return {
    cid: row.cid,
    tier: row.tier,
    exp: Number(row.exp) || 0,
    maxActivations: row.max_activations,
    revoked: row.revoked,
    machines: row.machines || [],
  };
}

export async function saveKey(keyId, data) {
  const p = await getPool();
  if (!p) {
    const db = readJson();
    db.keys[keyId] = data;
    writeJson(db);
    return;
  }
  await p.query(
    `INSERT INTO license_keys (key_id, cid, tier, exp, max_activations, revoked, machines, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW())
     ON CONFLICT (key_id) DO UPDATE SET
       cid = EXCLUDED.cid,
       tier = EXCLUDED.tier,
       exp = EXCLUDED.exp,
       max_activations = EXCLUDED.max_activations,
       revoked = EXCLUDED.revoked,
       machines = EXCLUDED.machines,
       updated_at = NOW()`,
    [
      keyId,
      data.cid || '',
      data.tier || 'lifetime',
      data.exp || 0,
      data.maxActivations || 1,
      !!data.revoked,
      JSON.stringify(data.machines || []),
    ]
  );
}

export async function listKeys() {
  const p = await getPool();
  if (!p) return readJson().keys;
  const r = await p.query('SELECT * FROM license_keys ORDER BY updated_at DESC LIMIT 500');
  const out = {};
  for (const row of r.rows) {
    out[row.key_id] = {
      cid: row.cid,
      tier: row.tier,
      exp: Number(row.exp) || 0,
      maxActivations: row.max_activations,
      revoked: row.revoked,
      machines: row.machines || [],
    };
  }
  return out;
}

export function keyIdFromToken(raw) {
  return crypto.createHash('sha256').update(String(raw).trim()).digest('hex');
}

const TRIAL_DAYS = 7;

export async function getTrial(machineId) {
  const p = await getPool();
  if (!p) {
    // json fallback
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const file = path.join(__dirname, 'trials.json');
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return data[machineId] || null;
    } catch {
      return null;
    }
  }
  const r = await p.query('SELECT * FROM trial_machines WHERE machine_id = $1', [machineId]);
  if (!r.rows[0]) return null;
  const row = r.rows[0];
  return {
    status: row.status,
    startedAt: row.started_at ? Number(row.started_at) : null,
    endedAt: row.ended_at ? Number(row.ended_at) : null,
  };
}

export async function saveTrial(machineId, data) {
  const p = await getPool();
  if (!p) {
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const file = path.join(__dirname, 'trials.json');
    let all = {};
    try {
      all = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      all = {};
    }
    all[machineId] = data;
    fs.writeFileSync(file, JSON.stringify(all, null, 2));
    return;
  }
  await p.query(
    `INSERT INTO trial_machines (machine_id, status, started_at, ended_at, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (machine_id) DO UPDATE SET
       status = EXCLUDED.status,
       started_at = COALESCE(EXCLUDED.started_at, trial_machines.started_at),
       ended_at = EXCLUDED.ended_at,
       updated_at = NOW()`,
    [machineId, data.status, data.startedAt || null, data.endedAt || null]
  );
}

export { TRIAL_DAYS };
