import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const rpcCalls = [];
const badge = { textContent: '', style: {} };
const context = {
  currentUser: { id: 'SYNC-OWNER-1', organizationId: 'SYNC-ORG-1' },
  COLLS: ['companies'],
  ID_RE: /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/,
  sb: {
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      return { data: { ok: true }, error: null };
    }
  },
  document: {
    getElementById: () => badge,
    querySelectorAll: () => [],
    addEventListener() {}
  },
  setTimeout: () => 1,
  clearTimeout: () => {},
  console: { warn() {}, error() {}, log() {} },
  alert() {},
  confirm: () => false,
  localStorage: { getItem: () => null, setItem() {} },
  window: { addEventListener() {} }
};

const source = readFileSync(new URL('../js/sync.js', import.meta.url), 'utf8');
runInNewContext(source, context, { filename: 'js/sync.js' });
runInNewContext(
  "datastore.companies.push({id:'SYNC-COMPANY-1',ownerUserId:'SYNC-OWNER-1',name:'Sync contract'});",
  context
);

const completed = await context.runSync();
assert.equal(completed, true, 'runSync must return true only after server confirmation');
assert.equal(rpcCalls.length, 1, 'one changed record should produce one sync RPC');
assert.equal(rpcCalls[0].name, 'finora_sync_records');
assert.equal(rpcCalls[0].args.p_organization_id, 'SYNC-ORG-1',
  'sync RPC must carry the active organization context');
assert.equal(rpcCalls[0].args.p_deletes.length, 0);
assert.equal(rpcCalls[0].args.p_upserts.length, 1);
assert.equal(rpcCalls[0].args.p_upserts[0].collection, 'companies');
assert.equal(rpcCalls[0].args.p_upserts[0].id, 'SYNC-COMPANY-1');
assert.equal(
  runInNewContext('syncPending === false && syncLastError === null', context),
  true,
  'successful sync must leave no pending writes or retained error'
);

console.log('PASS organization-scoped sync success: runSync returns true after the 3-argument RPC confirms the active organization');
