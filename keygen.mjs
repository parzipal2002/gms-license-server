#!/usr/bin/env node
/** Same plans as app keygen — run from license-server or repo tools */
import crypto from 'crypto';

const SECRET = process.env.LICENSE_SECRET || 'ParziDev-GMS-LICENSE-v1-2026';
const PLAN_DAYS = { month: 30, year: 365, lifetime: 0 };

function toBase64Url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const args = process.argv.slice(2);
const flag = (n) => {
  const i = args.indexOf(n);
  return i === -1 ? null : args[i + 1] ?? true;
};

const cid = String(flag('--cid') || `CUST${Date.now().toString(36).toUpperCase()}`);
let plan = String(flag('--plan') || 'lifetime').toLowerCase();
if (['1month', 'monthly'].includes(plan)) plan = 'month';
if (['1year', 'yearly', 'annual'].includes(plan)) plan = 'year';
if (['one-time', 'onetime', 'life'].includes(plan)) plan = 'lifetime';
if (!(plan in PLAN_DAYS)) {
  console.error('Use --plan month|year|lifetime');
  process.exit(1);
}
const days = PLAN_DAYS[plan];
const exp = days > 0 ? Math.floor(Date.now() / 1000) + days * 86400 : 0;
const body = toBase64Url(JSON.stringify({ cid, exp, prod: 'GMS', tier: plan }));
const sig = crypto.createHmac('sha256', SECRET).update(body).digest('hex').slice(0, 16).toUpperCase();
const key = `${body}.${sig}`;

console.log('\nPlan:', plan, '| Customer:', cid);
if (exp) console.log('Expires:', new Date(exp * 1000).toISOString().slice(0, 10));
console.log('\nKEY:\n' + key + '\n');
console.log('This key can activate on ONLY ONE computer (enforced by your license server).\n');
