import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { signJwt } from './integrity/db-bridge.mjs';

const baseUrl = (process.env.FINORA_POSTGREST_URL || 'http://127.0.0.1:3000').replace(/\\/$/, '');
const jwtSecret = process.env.FINORA_POSTGREST_JWT_SECRET;
const ownerId = '11111111-1111-1111-1111-111111111111';
const fiscalYearId = 'aaaaaaaa-0000-0000-0000-000000000001';

if (!jwtSecret || jwtSecret.length < 32) {
  throw new Error('FINORA_POSTGREST_JWT_SECRET must be a disposable test secret of at least 32 characters');
}

const companyId = execFileSync('psql', [
  '-h', process.env.PGHOST || '127.0.0.1',
  '-p', process.env.PGPORT || '5432',
  '-U', process.env.PGUSER || 'postgres',
  '-d', 'integrity',
  '-At',
  '-c', `select organization_id from public.licenses where user_id='${ownerId}'`
], { env: process.env, encoding: 'utf8' }).trim();

if (!companyId) throw new Error('PostgreSQL integrity fixture has no organization for the JWT owner');

const now = Math.floor(Date.now() / 1000);
const token = signJwt({
  sub: ownerId,
  role: 'authenticated',
  aud: 'authenticated',
  iat: now,
  exp: now + 3600
}, jwtSecret);

async function rpc(name, args) {
  const response = await fetch(`${baseUrl}/rpc/${name}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`
    },
    body: JSON.stringify(args)
  });
  const raw = await response.text();
  let body;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  return { status: response.status, body };
}

// A real PostgREST request must not be able to post a voucher by calling the
// lower-level event RPC directly. Only the source-validating sale/source wrappers
// may enter posted mode.
const direct = await rpc('finora_post_event', {
  p_event: {
    companyId,
    fiscalYearId,
    date: '1405/02/01',
    description: 'PostgREST direct-post bypass probe',
    reference: 'POSTGREST-DIRECT-BYPASS',
    voucherType: 'sale',
    sourceType: 'sale',
    sourceId: 'POSTGREST-DIRECT-BYPASS',
    sourceCollection: 'invoices',
    sourceVersion: 1,
    mode: 'posted',
    lines: [
      { accountId: 'a0000000-0000-0000-0000-000000000001', debit: 100, credit: 0, description: 'debit' },
      { accountId: 'a0000000-0000-0000-0000-000000000003', debit: 0, credit: 100, description: 'credit' }
    ]
  }
});
assert.ok(direct.status >= 400 && direct.status < 500,
  `direct finora_post_event unexpectedly succeeded: HTTP ${direct.status} ${JSON.stringify(direct.body)}`);
assert.match(JSON.stringify(direct.body), /FINORA_POST_SOURCE_EVENT_REQUIRED/,
  `direct posted RPC did not fail closed at the source-wrapper gate: ${JSON.stringify(direct.body)}`);
console.log('PASS PostgREST/JWT: direct posted finora_post_event is rejected by source-wrapper gate');

// The internal finalizer must remain outside PostgREST's exposed public schema.
const privateHelper = await rpc('finora_post_event_finalize', {
  p_voucher_id: 'not-a-real-voucher',
  p_owner: ownerId,
  p_txn: 'not-a-real-transaction',
  p_total_debit: 100,
  p_total_credit: 100
});
assert.equal(privateHelper.status, 404,
  `private finalizer was unexpectedly exposed through PostgREST: HTTP ${privateHelper.status} ${JSON.stringify(privateHelper.body)}`);
assert.match(JSON.stringify(privateHelper.body), /PGRST202|Could not find the function/i,
  `unexpected response when probing private finalizer exposure: ${JSON.stringify(privateHelper.body)}`);
console.log('PASS PostgREST/JWT: private finalizer is not exposed through the public REST schema');

console.log('TOTAL 2 | PASS 2 | FAIL 0');
