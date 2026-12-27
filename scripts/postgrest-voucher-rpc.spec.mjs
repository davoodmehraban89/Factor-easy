import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { signJwt } from './integrity/db-bridge.mjs';
import { randomUUID } from 'node:crypto';

const baseUrl = (process.env.FINORA_POSTGREST_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const jwtSecret = process.env.FINORA_POSTGREST_JWT_SECRET;
const ownerId = '11111111-1111-1111-1111-111111111111';
const fiscalYearId = 'aaaaaaaa-0000-0000-0000-000000000001';

if (!jwtSecret || jwtSecret.length < 32) {
  throw new Error('FINORA_POSTGREST_JWT_SECRET must be a disposable test secret of at least 32 characters');
}

const dbScalar = sql => execFileSync('psql', [
  '-h', process.env.PGHOST || '127.0.0.1',
  '-p', process.env.PGPORT || '5432',
  '-U', process.env.PGUSER || 'postgres',
  '-d', 'integrity', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql
], { env: process.env, encoding: 'utf8' }).trim();
const companyId = dbScalar(`select organization_id from public.licenses where user_id='${ownerId}'`);

if (!companyId) throw new Error('PostgreSQL integrity fixture has no organization for the JWT owner');

const now = Math.floor(Date.now() / 1000);
const token = signJwt({
  sub: ownerId,
  role: 'authenticated',
  aud: 'authenticated',
  iat: now,
  exp: now + 3600
}, jwtSecret);

const readOnlyId = randomUUID();
const readOnlyMemberId = randomUUID();
dbScalar(`insert into auth.users(id,email) values('${readOnlyId}','${readOnlyId}@example.test');
insert into public.organization_members(id,organization_id,user_id)
 values('${readOnlyMemberId}','${companyId}','${readOnlyId}');
insert into public.member_module_permissions(organization_id,member_id,module_key,capabilities,scope_type)
 values('${companyId}','${readOnlyMemberId}','accounting',array['read'],'organization');`);
const readOnlyToken = signJwt({
  sub: readOnlyId,
  role: 'authenticated',
  aud: 'authenticated',
  iat: now,
  exp: now + 3600
}, jwtSecret);

const reviewerId=randomUUID(), finalizerId=randomUUID();
const reviewerMemberId=randomUUID(), finalizerMemberId=randomUUID();
dbScalar(`insert into auth.users(id,email) values
  ('${reviewerId}','${reviewerId}@example.test'),
  ('${finalizerId}','${finalizerId}@example.test');
insert into public.organization_members(id,organization_id,user_id) values
  ('${reviewerMemberId}','${companyId}','${reviewerId}'),
  ('${finalizerMemberId}','${companyId}','${finalizerId}');
insert into public.member_module_permissions(organization_id,member_id,module_key,capabilities,scope_type) values
  ('${companyId}','${reviewerMemberId}','accounting',array['read','review'],'organization'),
  ('${companyId}','${finalizerMemberId}','accounting',array['read','finalize'],'organization');`);
const reviewerToken=signJwt({sub:reviewerId,role:'authenticated',aud:'authenticated',iat:now,exp:now+3600},jwtSecret);
const finalizerToken=signJwt({sub:finalizerId,role:'authenticated',aud:'authenticated',iat:now,exp:now+3600},jwtSecret);

async function rpc(name, args, authToken = token) {
  const response = await fetch(`${baseUrl}/rpc/${name}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${authToken}`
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

// Positive authorized source-post through the real PostgREST HTTP surface.
// The preceding sale/ledger job leaves a disposable company, fiscal year,
// account profile and warehouse in this same database. We create only a fresh
// synthetic invoice, then race two identical user-JWT requests for it.
const sourceId = 'POSTGREST-CONCURRENT-' + randomUUID();
dbScalar(`insert into public.records(owner_id,organization_id,collection,id,data)
  values('${ownerId}','${companyId}','invoices','${sourceId}',
    jsonb_build_object('id','${sourceId}','companyId','${companyId}',
      'kind','formal','number','${sourceId}','date','1405/02/01',
      'grandTotal',3000,'accountingStatus','draft','documentStatus','draft'))
  on conflict (organization_id,collection,id) do nothing returning id`);
const salePayload = {
  warehouseCode: 'WH-I',
  date: '1405/02/01',
  event: {
    companyId,
    fiscalYearId,
    date: '1405/02/01',
    description: 'PostgREST concurrent source-post acceptance',
    reference: sourceId,
    voucherType: 'sale',
    sourceType: 'sale',
    sourceId,
    sourceVersion: 1,
    sourceCollection: 'invoices',
    lines: [
      {accountId:'a0000000-0000-0000-0000-000000000001',debit:3000,credit:0,description:'sale debit'},
      {accountId:'a0000000-0000-0000-0000-000000000003',debit:0,credit:3000,description:'sale credit'}
    ]
  },
  stockLines: [{itemCode:'ITEM-B',qty:1,unitCost:100}]
};
const concurrent = await Promise.all([
  rpc('finora_post_sale', {p_payload:salePayload}),
  rpc('finora_post_sale', {p_payload:salePayload})
]);
for (const [index,result] of concurrent.entries()) {
  assert.equal(result.status,200,`concurrent source-post ${index+1} failed: ${JSON.stringify(result.body)}`);
  assert.equal(result.body?.ok,true,`concurrent source-post ${index+1} did not return ok: ${JSON.stringify(result.body)}`);
}
assert.ok(concurrent.some(result=>result.body?.idempotent===true),
  `one concurrent retry must report idempotent recovery: ${JSON.stringify(concurrent.map(x=>x.body))}`);
const voucherCount = Number(dbScalar(`select count(*) from public.records
  where organization_id='${companyId}' and collection='journalVouchers' and data->>'sourceId'='${sourceId}'`));
const voucherId = dbScalar(`select id from public.records
  where organization_id='${companyId}' and collection='journalVouchers' and data->>'sourceId'='${sourceId}' limit 1`);
const voucherState = dbScalar(`select coalesce(data->>'status','')||'|'||coalesce(data->>'postedBy','')
  from public.records where organization_id='${companyId}' and collection='journalVouchers' and id='${voucherId}'`);
const lineCount = Number(dbScalar(`select count(*) from public.records
  where organization_id='${companyId}' and collection='journalLines' and data->>'voucherId'='${voucherId}'`));
const moveCount = Number(dbScalar(`select count(*) from public.finora_stock_movements where source_id='${sourceId}'`));
const sourceState = dbScalar(`select coalesce(data->>'accountingStatus','') from public.records
  where organization_id='${companyId}' and collection='invoices' and id='${sourceId}'`);
const balanced = dbScalar(`select coalesce(sum(coalesce(nullif(data->>'debit','')::numeric,0)),0)=
  coalesce(sum(coalesce(nullif(data->>'credit','')::numeric,0)),0)
  from public.records where organization_id='${companyId}' and collection='journalLines'
    and data->>'voucherId'='${voucherId}'`);
assert.equal(voucherCount,1,`concurrent requests created ${voucherCount} vouchers`);
assert.equal(voucherState,`posted|${ownerId}`,`voucher status/actor mismatch: ${voucherState}`);
assert.equal(lineCount,2,`expected 2 ledger lines, found ${lineCount}`);
assert.equal(moveCount,1,`expected 1 stock movement, found ${moveCount}`);
assert.equal(sourceState,'posted',`source accounting state is ${sourceState}`);
assert.equal(balanced,'t','concurrent source-post journal is not balanced');
console.log('PASS PostgREST/JWT: two concurrent authorized sale RPCs produce one posted voucher, one stock movement and one balanced ledger');

const postedVoucherData = JSON.parse(dbScalar(`select data::text from public.records
  where organization_id='${companyId}' and collection='journalVouchers' and id='${voucherId}'`));
const postedUpdatedAt = dbScalar(`select updated_at::text from public.records
  where organization_id='${companyId}' and collection='journalVouchers' and id='${voucherId}'`);
const sync = (upserts, organizationId=companyId, authToken=token) => rpc('finora_sync_records',{
  p_upserts:upserts,p_deletes:[],p_organization_id:organizationId
},authToken);
const sameDataSyncReplay=await sync([{collection:'journalVouchers',id:voucherId,data:postedVoucherData}]);
assert.ok(sameDataSyncReplay.status>=200&&sameDataSyncReplay.status<300,
  `identical posted voucher replay must be a successful no-op: ${JSON.stringify(sameDataSyncReplay)}`);
assert.deepEqual(JSON.parse(dbScalar(`select data::text from public.records
  where organization_id='${companyId}' and collection='journalVouchers' and id='${voucherId}'`)),postedVoucherData);
assert.equal(dbScalar(`select updated_at::text from public.records
  where organization_id='${companyId}' and collection='journalVouchers' and id='${voucherId}'`),postedUpdatedAt,
  'identical replay changed the posted voucher timestamp');
console.log('PASS PostgREST/JWT: identical organization-scoped posted voucher replay is a true no-op');

const forbiddenReplay=await sync([{collection:'journalVouchers',id:voucherId,data:{...postedVoucherData,description:'Forbidden sync edit'}}]);
assert.ok(forbiddenReplay.status>=400&&forbiddenReplay.status<500
  && !/FINORA_VOUCHER_BORN_POSTED/.test(JSON.stringify(forbiddenReplay.body))
  && /immutable|posted|FINAL/i.test(JSON.stringify(forbiddenReplay.body)),
  `changed posted voucher must be rejected by the update guard: ${JSON.stringify(forbiddenReplay)}`);
const bornId='SYNC-BORN-'+randomUUID();
const bornPosted=await sync([{collection:'journalVouchers',id:bornId,data:{...postedVoucherData,id:bornId}}]);
assert.ok(bornPosted.status>=400&&/FINORA_VOUCHER_BORN_POSTED/.test(JSON.stringify(bornPosted.body)),
  `genuinely new posted voucher must still be rejected: ${JSON.stringify(bornPosted)}`);
assert.equal(dbScalar(`select count(*) from public.records where organization_id='${companyId}'
  and collection='journalVouchers' and id='${bornId}'`),'0');
console.log('PASS PostgREST/JWT: changed posted voucher and born-posted insertion are rejected at their respective guards');

const contactSyncId='SYNC-CONTACT-'+randomUUID();
const contactSyncData={id:contactSyncId,companyId,name:'Disposable sync contact'};
const contactCreate=await sync([{collection:'contacts',id:contactSyncId,data:contactSyncData}]);
assert.ok(contactCreate.status>=200&&contactCreate.status<300,`fresh draft/source sync insertion failed: ${JSON.stringify(contactCreate)}`);
const contactEdit=await sync([{collection:'contacts',id:contactSyncId,data:{...contactSyncData,name:'Edited disposable sync contact'}}]);
assert.ok(contactEdit.status>=200&&contactEdit.status<300,`existing editable sync update failed: ${JSON.stringify(contactEdit)}`);
assert.equal(dbScalar(`select data->>'name' from public.records where organization_id='${companyId}'
  and collection='contacts' and id='${contactSyncId}'`),'Edited disposable sync contact');
const batchId='SYNC-ROLLBACK-'+randomUUID();
const blockedBatch=await sync([
  {collection:'contacts',id:batchId,data:{id:batchId,companyId,name:'Must rollback'}},
  {collection:'journalVouchers',id:voucherId,data:{...postedVoucherData,description:'Forbidden batch edit'}}
]);
assert.ok(blockedBatch.status>=400&&/immutable|posted|FINAL/i.test(JSON.stringify(blockedBatch.body)),
  `atomic batch must fail at the posted update guard: ${JSON.stringify(blockedBatch)}`);
assert.equal(dbScalar(`select count(*) from public.records where organization_id='${companyId}'
  and collection='contacts' and id='${batchId}'`),'0','rejected batch left a partial insert');
assert.deepEqual(JSON.parse(dbScalar(`select data::text from public.records
  where organization_id='${companyId}' and collection='journalVouchers' and id='${voucherId}'`)),postedVoucherData);
console.log('PASS PostgREST/JWT: new and editable records sync; forbidden batch rolls back atomically');

const otherOrg=dbScalar(`select id from public.organizations where owner_user_id='${readOnlyId}'`);
assert.ok(otherOrg&&otherOrg!==companyId,'second organization fixture missing');
const foreign=await sync([{collection:'contacts',id:contactSyncId,data:contactSyncData}],otherOrg);
assert.ok(foreign.status>=400&&/organization membership required/i.test(JSON.stringify(foreign.body)),
  `cross-organization sync was not denied: ${JSON.stringify(foreign)}`);
const readOnly=await sync([{collection:'journalVouchers',id:voucherId,data:postedVoucherData}],companyId,readOnlyToken);
assert.ok(readOnly.status>=400,`read-only actor unexpectedly obtained a write replay: ${JSON.stringify(readOnly)}`);
console.log('PASS PostgREST/JWT: sync preserves organization membership and read-only authorization');

// Concurrent outbound requests with different idempotency keys must not both
// consume the same remaining stock. The prior successful sale leaves ITEM-B=5.
const outIds = ['POSTGREST-OUT-A-' + randomUUID(),'POSTGREST-OUT-B-' + randomUUID()];
const outPayload = id => ({p_payload:{
  warehouseCode:'WH-I',itemCode:'ITEM-B',kind:'out',qty:4,date:'1405/02/01',
  sourceType:'sale',sourceId:id,idempotencyKey:id
}});
const outResults = await Promise.all(outIds.map(id=>rpc('finora_stock_move',outPayload(id))));
assert.equal(outResults.filter(x=>x.status===200&&x.body?.ok===true).length,1,
  `exactly one competing stock issue must succeed: ${JSON.stringify(outResults)}`);
assert.equal(outResults.filter(x=>x.status>=400&&/FINORA_STOCK_INSUFFICIENT/.test(JSON.stringify(x.body))).length,1,
  `the second competing stock issue must fail for insufficient stock: ${JSON.stringify(outResults)}`);
const itemBAfterRace = dbScalar(`select coalesce(sum(case when kind in ('in','opening','adjustment_in','transfer_in') then qty else -qty end),0)
  from public.finora_stock_movements where owner_id='${ownerId}' and warehouse_code='WH-I' and item_code='ITEM-B'`);
assert.equal(Number(itemBAfterRace),1,`warehouse lock allowed an invalid negative balance: ${itemBAfterRace}`);
console.log('PASS PostgREST/JWT: competing outbound requests serialize and cannot overspend warehouse stock');

// Reusing an idempotency key with a different payload is a conflict, not a
// silent replay of a movement with different quantity.
const mismatchKey = 'POSTGREST-IDEM-MISMATCH-' + randomUUID();
const firstMovement = await rpc('finora_stock_move',{p_payload:{
  warehouseCode:'WH-I',itemCode:'ITEM-B',kind:'in',qty:1,unitCost:100,
  date:'1405/02/01',sourceType:'adjustment',sourceId:'IDEM-MISMATCH',idempotencyKey:mismatchKey
}});
assert.equal(firstMovement.status,200,`initial idempotent movement failed: ${JSON.stringify(firstMovement.body)}`);
const mismatchedReplay = await rpc('finora_stock_move',{p_payload:{
  warehouseCode:'WH-I',itemCode:'ITEM-B',kind:'in',qty:2,unitCost:100,
  date:'1405/02/01',sourceType:'adjustment',sourceId:'IDEM-MISMATCH',idempotencyKey:mismatchKey
}});
assert.ok(mismatchedReplay.status>=400&&/FINORA_VERSION_CONFLICT/.test(JSON.stringify(mismatchedReplay.body)),
  `different payload reused an idempotency key: ${JSON.stringify(mismatchedReplay)}`);
const mismatchRows = Number(dbScalar(`select count(*) from public.finora_stock_movements
  where owner_id='${ownerId}' and idempotency_key='${mismatchKey}'`));
assert.equal(mismatchRows,1,`idempotency mismatch created ${mismatchRows} rows`);

console.log('PASS PostgREST/JWT: idempotency keys reject changed movement payloads');

// Real cheque registration through authenticated PostgREST RPC. Seed only
// disposable test records in the isolated integrity database.
const dimensionType = 'POSTGREST-DT-' + randomUUID();
const recordTriggers=dbScalar(`select coalesce(string_agg(t.tgname||' '||pg_get_triggerdef(t.oid),E'\\n'),'none')
  from pg_trigger t where t.tgrelid='public.records'::regclass and not t.tgisinternal`);
console.log('POSTGREST_RECORD_TRIGGERS '+recordTriggers);
const chequeFunctionDef=dbScalar(`select pg_get_functiondef('public.finora_cheque_register_draft(text,text)'::regprocedure)`);
const chequeUpdatePos=chequeFunctionDef.indexOf('update public.records');
console.log('POSTGREST_CHEQUE_FUNCTION_UPDATE '+chequeFunctionDef.slice(Math.max(0,chequeUpdatePos),chequeUpdatePos+1700));
const seedRecord = (collection,id,data) => dbScalar(`insert into public.records(owner_id,organization_id,collection,id,data)
  values('${ownerId}','${companyId}','${collection}','${id}', '${JSON.stringify(data).replace(/'/g,"''")}'::jsonb)
  on conflict (organization_id,collection,id) do nothing returning id`);
// Reuse the company's existing account codes when present; the disposable
// database has a unique owner/company/account-code index. Only seed missing
// note/control roles, never create duplicate chart-of-account codes.
const ensureAccount = (code) => {
  const existing=dbScalar(`select id from public.records where owner_id='${ownerId}'
    and organization_id='${companyId}' and collection='accounts' and data->>'code'='${code}' limit 1`);
  if(existing)return existing;
  const id='POSTGREST-ACC-'+code+'-'+randomUUID();
  seedRecord('accounts',id,{id,companyId,code,title:'PostgREST cheque test '+code,
    active:true,postingAllowed:true,accountType:'asset',systemRole:''});
  return id;
};
// Ensure fallback chart accounts exist, but resolve the effective company mapping
// (settings may intentionally override a role with a specific account ID).
for (const code of ['1114','1102','2101','2111']) ensureAccount(code);
const resolveChequeAccount = (role) => {
  const mapped=dbScalar(`select public.finora_cheque_account_map('${ownerId}'::uuid,'${companyId}','${role}')`);
  if(!mapped) throw new Error(`cheque role ${role} has no configured mapping`);
  const escaped=mapped.replace(/'/g,"''");
  const id=dbScalar(`select id from public.records where owner_id='${ownerId}'
    and organization_id='${companyId}' and collection='accounts'
    and (id='${escaped}' or data->>'code'='${escaped}')
    order by (id='${escaped}') desc limit 1`);
  if(!id) throw new Error(`cheque role ${role} maps to missing account ${mapped}`);
  return id;
};
seedRecord('dimensionTypes',dimensionType,{id:dimensionType,companyId,code:'COUNTERPARTY',
  title:'PostgREST cheque counterparty',active:true,sourceEntity:'contact',maxDepth:1});

async function registerCheque(direction,amount,existingContactId=null) {
  const chequeId='POSTGREST-CHEQUE-'+direction+'-'+randomUUID();
  const contactId=existingContactId||'POSTGREST-CP-'+direction+'-'+randomUUID();
  seedRecord('dimensionValues',contactId,{id:contactId,companyId,dimensionTypeId:dimensionType,
    title:'PostgREST cheque contact '+direction,active:true,depth:1,postable:true});
  seedRecord('contacts',contactId,{id:contactId,companyId,name:'PostgREST cheque contact '+direction,
    displayName:'PostgREST cheque contact '+direction,active:true,type:'person'});
  seedRecord('cheques',chequeId,{id:chequeId,companyId,fiscalYearId,direction,
    contactId,amount,date:'1405/02/01',status:'registered'});
  const [first,second]=await Promise.all([
    rpc('finora_cheque_register_draft',{p_cheque_id:chequeId,p_date:'1405/02/01'}),
    rpc('finora_cheque_register_draft',{p_cheque_id:chequeId,p_date:'1405/02/01'})
  ]);
  for (const [index,result] of [first,second].entries()) {
    assert.equal(result.status,200,`concurrent cheque registration ${index+1} failed: ${JSON.stringify(result.body)}`);
    assert.equal(result.body?.ok,true,`concurrent cheque registration ${index+1} was not confirmed: ${JSON.stringify(result.body)}`);
    assert.equal(result.body?.status,'draft',`concurrent cheque voucher ${index+1} is not draft: ${JSON.stringify(result.body)}`);
    assert.ok(result.body?.voucherId,`concurrent cheque registration ${index+1} returned no voucherId`);
  }
  assert.equal(second.body.voucherId,first.body.voucherId,'concurrent cheque requests returned different vouchers');
  assert.equal([first,second].filter(result=>result.body?.idempotent===true).length,1,
    `exactly one concurrent cheque request must report idempotent recovery: ${JSON.stringify([first.body,second.body])}`);
  const readSourceState=()=>dbScalar(`select coalesce(data->>'journalVoucherId','')||'|'||
    coalesce(data->>'accountingStatus','')||'|'||coalesce(data->>'documentStatus','')||'|'||data::text
    from public.records where owner_id='${ownerId}' and organization_id='${companyId}'
      and collection='cheques' and id='${chequeId}'`);
  const afterFirst=readSourceState();
  assert.ok(afterFirst.startsWith(`${first.body.voucherId}|draft|draft|`),
    `concurrent RPCs did not leave their source linked: ${afterFirst}`);
  const voucherCount=Number(dbScalar(`select count(*) from public.records where owner_id='${ownerId}'
    and organization_id='${companyId}' and collection='journalVouchers'
    and data->>'sourceId'='${chequeId}:registration'`));
  assert.equal(voucherCount,1,`cheque retry created ${voucherCount} vouchers`);
  const lines=JSON.parse(dbScalar(`select coalesce(jsonb_agg(jsonb_build_object(
    'accountId',l.data->>'accountId','debit',coalesce(nullif(l.data->>'debit','')::numeric,0),
    'credit',coalesce(nullif(l.data->>'credit','')::numeric,0),'id',l.id)), '[]'::jsonb)::text
    from public.records l where l.owner_id='${ownerId}' and l.organization_id='${companyId}'
      and l.collection='journalLines' and l.data->>'voucherId'='${first.body.voucherId}'`));
  assert.equal(lines.length,2,`cheque voucher has ${lines.length} lines`);
  const isInbound=['inbound','received'].includes(direction);
  const noteId=resolveChequeAccount(isInbound?'receivable':'payable');
  const controlId=resolveChequeAccount(isInbound?'counterpartyReceivable':'counterpartyPayable');
  const note=lines.find(x=>x.accountId===noteId),control=lines.find(x=>x.accountId===controlId);
  assert.ok(note&&control,`cheque account roles mismatch: ${JSON.stringify({direction,noteId,controlId,lines})}`);
  assert.equal(note.debit,isInbound?amount:0,'notes account debit sign mismatch');
  assert.equal(note.credit,isInbound?0:amount,'notes account credit sign mismatch');
  assert.equal(control.debit,isInbound?0:amount,'counterparty control debit sign mismatch');
  assert.equal(control.credit,isInbound?amount:0,'counterparty control credit sign mismatch');
  const dims=JSON.parse(dbScalar(`select coalesce(jsonb_agg(jsonb_build_object(
    'journalLineId',d.data->>'journalLineId','dimensionValueId',d.data->>'dimensionValueId')), '[]'::jsonb)::text
    from public.records d where d.owner_id='${ownerId}' and d.organization_id='${companyId}'
      and d.collection='journalLineDimensions' and d.data->>'journalLineId' in
      (select id from public.records where owner_id='${ownerId}' and organization_id='${companyId}'
       and collection='journalLines' and data->>'voucherId'='${first.body.voucherId}')`));
  assert.equal(dims.length,1,`expected one counterparty dimension on control line: ${JSON.stringify(dims)}`);
  assert.equal(dims[0].journalLineId,control.id,'counterparty dimension is not on control account');
  assert.equal(dims[0].dimensionValueId,contactId,'counterparty dimension value mismatch');
  const balance=JSON.parse(dbScalar(`select row_to_json(x)::text from public.finora_counterparty_balance(
    '${ownerId}'::uuid,'${companyId}','${contactId}',true) x`));
  const balanceDiagnostics=dbScalar(`select jsonb_build_object(
    'vouchers',(select count(*) from public.records v where v.owner_id='${ownerId}'
      and v.collection='journalVouchers' and v.data->>'companyId'='${companyId}'
      and v.data->>'status'='draft' and v.id='${first.body.voucherId}'),
    'lines',(select count(*) from public.records l where l.owner_id='${ownerId}'
      and l.collection='journalLines' and l.data->>'voucherId'='${first.body.voucherId}'),
    'dimensions',(select count(*) from public.records d where d.owner_id='${ownerId}'
      and d.collection='journalLineDimensions' and d.data->>'dimensionValueId'='${contactId}'),
    'joined',(select count(*) from public.records v join public.records l
      on l.owner_id=v.owner_id and l.collection='journalLines' and l.data->>'voucherId'=v.id
      where v.owner_id='${ownerId}' and v.collection='journalVouchers'
      and v.id='${first.body.voucherId}' and v.data->>'status'='draft'
      and v.data->>'companyId'='${companyId}' and exists(select 1 from public.records d
        where d.owner_id=v.owner_id and d.collection='journalLineDimensions'
        and d.data->>'journalLineId'=l.id and d.data->>'dimensionValueId'='${contactId}'))
  )::text`);
  console.log('POSTGREST_CHEQUE_BALANCE '+JSON.stringify({balance,balanceDiagnostics}));
  assert.equal(Number(balance.line_count),1,
    `counterparty ledger did not include the draft control line: ${JSON.stringify({balance,balanceDiagnostics})}`);
  assert.equal(Number(balance.balance),isInbound?-amount:amount,
    'counterparty ledger draft balance has wrong direction');
  const sourceState=readSourceState();
  assert.ok(sourceState.startsWith(`${first.body.voucherId}|draft|draft|`),
    `cheque idempotent retry lost the source link: ${sourceState}`);
  return {chequeId,voucherId:first.body.voucherId,contactId};
}
const inboundCheque = await registerCheque('inbound',1500);
const inboundChequeId = inboundCheque.chequeId;
// Use the canonical server direction for the transition/RLS probe. The UI's
// inbound alias is intentionally rejected by the existing state-machine gate;
// testing that alias here would stop before the event-table authorization path.
const receivedTransitionProbe = await registerCheque('received',1500);
const eventInsertGrant = dbScalar(`select has_table_privilege('authenticated','public.finora_cheque_events','INSERT')`);
const eventInsertPolicyCount = Number(dbScalar(`select count(*) from pg_policies
  where schemaname='public' and tablename='finora_cheque_events' and cmd='INSERT'`));
assert.equal(eventInsertPolicyCount,0,'append-only cheque events must not expose an authenticated INSERT policy');
console.log('Cheque event table INSERT grant in disposable harness: '+eventInsertGrant);

const directEventInsert = await fetch(`${baseUrl}/finora_cheque_events`,{
  method:'POST',
  headers:{'content-type':'application/json',authorization:`Bearer ${token}`,'Prefer':'return=representation'},
  body:JSON.stringify({owner_id:ownerId,company_id:companyId,cheque_id:receivedTransitionProbe.chequeId,
    from_status:'registered',to_status:'deposited',amount:1500,actor_id:ownerId})
});
const directEventBody=await directEventInsert.text();
assert.ok(directEventInsert.status>=400 && /row-level security|policy|permission/i.test(directEventBody),
  `direct cheque-event INSERT bypassed its RPC-only policy: HTTP ${directEventInsert.status} ${directEventBody}`);
console.log('PASS PostgREST/JWT: direct authenticated cheque-event INSERT is rejected by RLS');

// A transaction-local setting is client-settable and is not an authorization
// witness (ADR-018). Probe with the authenticated role, never postgres rights.
assert.throws(()=>dbScalar(`begin;
  set local role authenticated;
  select set_config('request.jwt.claim.sub','${ownerId}',true);
  select set_config('finora.cheque_transition_rpc','on',true);
  insert into public.finora_cheque_events(owner_id,company_id,cheque_id,from_status,to_status,amount,actor_id,txid)
    values('${ownerId}','${companyId}','${receivedTransitionProbe.chequeId}',
      'registered','deposited',1500,'${ownerId}',txid_current());
  rollback;`),/row-level security|permission denied/i,'forged GUC must never authorize cheque-event INSERT');
console.log('PASS PostgreSQL authenticated: forged transaction GUC cannot append cheque events');

const beforeTransitionStatus = dbScalar(`select data->>'status' from public.records
  where owner_id='${ownerId}' and organization_id='${companyId}'
    and collection='cheques' and id='${receivedTransitionProbe.chequeId}'`);
const transitionAttempt = await rpc('finora_cheque_transition',{
  p_cheque_id:receivedTransitionProbe.chequeId,p_to_status:'deposited',p_reason:null
});
assert.equal(transitionAttempt.status,200,
  `authorized cheque transition failed: ${JSON.stringify(transitionAttempt)}`);
assert.equal(transitionAttempt.body?.ok,true,
  `authorized cheque transition returned no success: ${JSON.stringify(transitionAttempt.body)}`);
const afterTransitionStatus = dbScalar(`select data->>'status' from public.records
  where owner_id='${ownerId}' and organization_id='${companyId}'
    and collection='cheques' and id='${receivedTransitionProbe.chequeId}'`);
const transitionEventCount = Number(dbScalar(`select count(*) from public.finora_cheque_events
  where owner_id='${ownerId}' and cheque_id='${receivedTransitionProbe.chequeId}'`));
assert.equal(beforeTransitionStatus,'registered','cheque status before authorized transition was unexpected');
assert.equal(afterTransitionStatus,'deposited','authorized transition did not update cheque status');
assert.equal(transitionEventCount,1,'authorized transition did not append exactly one event');
console.log('PASS PostgREST/JWT: authorized cheque transition appends one event and updates the source');

const unauthorizedTransition = await rpc('finora_cheque_transition',{
  p_cheque_id:receivedTransitionProbe.chequeId,p_to_status:'cleared',p_reason:null
},readOnlyToken);
assert.ok(unauthorizedTransition.status>=400
  && /FINORA_CAPABILITY_REQUIRED/.test(JSON.stringify(unauthorizedTransition.body)),
  `read-only member unexpectedly transitioned a cheque: ${JSON.stringify(unauthorizedTransition)}`);
const afterUnauthorizedStatus = dbScalar(`select data->>'status' from public.records
  where owner_id='${ownerId}' and organization_id='${companyId}'
    and collection='cheques' and id='${receivedTransitionProbe.chequeId}'`);
const afterUnauthorizedEvents = Number(dbScalar(`select count(*) from public.finora_cheque_events
  where owner_id='${ownerId}' and cheque_id='${receivedTransitionProbe.chequeId}'`));
assert.equal(afterUnauthorizedStatus,'deposited','unauthorized transition changed cheque status');
assert.equal(afterUnauthorizedEvents,1,'unauthorized transition appended a cheque event');
console.log('PASS PostgREST/JWT: read-only organization member cannot transition a cheque');

const linkedChequeData = JSON.parse(dbScalar(`select data::text from public.records
  where owner_id='${ownerId}' and organization_id='${companyId}'
    and collection='cheques' and id='${inboundChequeId}'`));
const linkedChequeSync = await rpc('finora_sync_records',{
  p_upserts:[{collection:'cheques',id:inboundChequeId,data:{...linkedChequeData,amount:1501}}],
  p_deletes:[],
  p_organization_id:companyId
});
assert.ok(linkedChequeSync.status>=400
  && /FINORA_CHEQUE_SOURCE_LINKED/.test(JSON.stringify(linkedChequeSync.body)),
  `organization sync unexpectedly edited a cheque already linked to a voucher: ${JSON.stringify(linkedChequeSync)}`);
const linkedChequeAmount = Number(dbScalar(`select data->>'amount' from public.records
  where owner_id='${ownerId}' and organization_id='${companyId}'
    and collection='cheques' and id='${inboundChequeId}'`));
const linkedVoucherTotals = dbScalar(`select coalesce(sum(nullif(data->>'debit','')::numeric),0)::text||'|'||
  coalesce(sum(nullif(data->>'credit','')::numeric),0)::text
  from public.records where owner_id='${ownerId}' and organization_id='${companyId}'
    and collection='journalLines' and data->>'voucherId'='${inboundCheque.voucherId}'`);
assert.equal(linkedChequeAmount,1500,'rejected sync update changed the linked cheque source');
assert.equal(linkedVoucherTotals,'1500|1500','rejected sync update changed the linked voucher lines');
console.log('PASS PostgREST/JWT: organization sync cannot mutate a cheque after voucher linkage');

// End-to-end counterparty test: posted payable 500 + draft outbound cheque 100.
const cheque100=await registerCheque('outbound',100);
const contactId100=cheque100.contactId;
const payableControlId=resolveChequeAccount('counterpartyPayable');
const expenseCode='6101';
let expenseAccountId=dbScalar(`select id from public.records where owner_id='${ownerId}'
  and organization_id='${companyId}' and collection='accounts' and data->>'code'='${expenseCode}' limit 1`);
if(!expenseAccountId){
  expenseAccountId='POSTGREST-EXPENSE-'+randomUUID();
  seedRecord('accounts',expenseAccountId,{id:expenseAccountId,companyId,code:expenseCode,
    title:'PostGREST test expense',active:true,postingAllowed:true,accountType:'expense',nature:'debit'});
}
const debtVoucherId='POSTGREST-DEBT-500-'+randomUUID();
const debtDebitLineId=debtVoucherId+'-D';
const debtCreditLineId=debtVoucherId+'-C';
const debtDimensionId=debtVoucherId+'-DIM';
const issueDate=dbScalar('select public.finora_jalali_date(current_date)');
dbScalar(`select set_config('request.jwt.claim.sub','${ownerId}',true);
insert into public.records(owner_id,organization_id,collection,id,data)
 values('${ownerId}','${companyId}','journalVouchers','${debtVoucherId}',
 jsonb_build_object('id','${debtVoucherId}','companyId','${companyId}','fiscalYearId','${fiscalYearId}',
 'date','${issueDate}','issueDate','${issueDate}','status','draft','voucherType','manual',
 'sourceType','manual','sourceId','','createdBy','${ownerId}','totalDebit',500,'totalCredit',500,
 'description','PostgREST payable 500 before cheque 100'));
insert into public.records(owner_id,organization_id,collection,id,data) values
 ('${ownerId}','${companyId}','journalLines','${debtDebitLineId}',
  jsonb_build_object('companyId','${companyId}','voucherId','${debtVoucherId}','lineNo',1,
    'accountId','${expenseAccountId}','debit',500,'credit',0,'description','Payable expense')),
 ('${ownerId}','${companyId}','journalLines','${debtCreditLineId}',
  jsonb_build_object('companyId','${companyId}','voucherId','${debtVoucherId}','lineNo',2,
    'accountId','${payableControlId}','debit',0,'credit',500,'description','Counterparty payable'));
insert into public.records(owner_id,organization_id,collection,id,data)
 values('${ownerId}','${companyId}','journalLineDimensions','${debtDimensionId}',
  jsonb_build_object('companyId','${companyId}','journalLineId','${debtCreditLineId}','voucherId','${debtVoucherId}',
    'dimensionTypeId','${dimensionType}','dimensionValueId','${contactId100}','amount',500));
select set_config('request.jwt.claim.sub','${ownerId}',true);
select public.finora_voucher_assign_numbers('${debtVoucherId}');`);

const debtSubmit=await rpc('finora_voucher_transition',{p_voucher_id:debtVoucherId,p_action:'submit',p_reason:'Submit payable 500'});
assert.equal(debtSubmit.status,200,`debt submit failed: ${JSON.stringify(debtSubmit.body)}`);
const debtReview=await rpc('finora_voucher_transition',{p_voucher_id:debtVoucherId,p_action:'review',p_reason:'Review payable 500'},reviewerToken);
assert.equal(debtReview.status,200,`debt review failed: ${JSON.stringify(debtReview.body)}`);
const debtFinalize=await rpc('finora_voucher_transition',{p_voucher_id:debtVoucherId,p_action:'finalize',p_reason:'Finalize payable 500'},finalizerToken);
assert.equal(debtFinalize.status,200,`debt finalize failed: ${JSON.stringify(debtFinalize.body)}`);

const balanceWithDraft=()=>JSON.parse(dbScalar(`select row_to_json(x)::text from public.finora_counterparty_balance(
  '${ownerId}'::uuid,'${companyId}','${contactId100}',true) x`));
const balanceFinalOnly=()=>JSON.parse(dbScalar(`select row_to_json(x)::text from public.finora_counterparty_balance(
  '${ownerId}'::uuid,'${companyId}','${contactId100}',false) x`));
const beforeWithDraft=balanceWithDraft();
const beforeFinalOnly=balanceFinalOnly();
assert.equal(Number(beforeWithDraft.total_debit),100,`draft-inclusive payable debit mismatch: ${JSON.stringify(beforeWithDraft)}`);
assert.equal(Number(beforeWithDraft.total_credit),500,`draft-inclusive payable credit mismatch: ${JSON.stringify(beforeWithDraft)}`);
assert.equal(Number(beforeWithDraft.balance),-400,`draft-inclusive payable balance must be 400 credit: ${JSON.stringify(beforeWithDraft)}`);
assert.equal(Number(beforeFinalOnly.total_debit),0,`final-only payable debit must exclude draft cheque: ${JSON.stringify(beforeFinalOnly)}`);
assert.equal(Number(beforeFinalOnly.total_credit),500,`final-only payable credit mismatch: ${JSON.stringify(beforeFinalOnly)}`);
assert.equal(Number(beforeFinalOnly.balance),-500,`final-only payable balance must be 500 credit: ${JSON.stringify(beforeFinalOnly)}`);

const contactDirectoryCount=Number(dbScalar(`select count(*) from public.records where owner_id='${ownerId}'
  and organization_id='${companyId}' and collection='contacts' and id='${contactId100}'`));
const contactDimensionCount=Number(dbScalar(`select count(*) from public.records where owner_id='${ownerId}'
  and organization_id='${companyId}' and collection='dimensionValues' and id='${contactId100}'`));
const debtDimensionCount=Number(dbScalar(`select count(*) from public.records where owner_id='${ownerId}'
  and organization_id='${companyId}' and collection='journalLineDimensions'
  and data->>'journalLineId'='${debtCreditLineId}' and data->>'dimensionValueId'='${contactId100}'`));
assert.equal(contactDirectoryCount,1,'contact directory and counterparty dimension do not identify the same person');
assert.equal(contactDimensionCount,1,'counterparty dimension value is missing');
assert.equal(debtDimensionCount,1,'posted debt voucher is not dimensioned to the same contact');

const chequeSubmit=await rpc('finora_voucher_transition',{p_voucher_id:cheque100.voucherId,p_action:'submit',p_reason:'Submit outbound cheque 100'});
assert.equal(chequeSubmit.status,200,`cheque voucher submit failed: ${JSON.stringify(chequeSubmit.body)}`);
const chequeReview=await rpc('finora_voucher_transition',{p_voucher_id:cheque100.voucherId,p_action:'review',p_reason:'Review outbound cheque 100'},reviewerToken);
assert.equal(chequeReview.status,200,`cheque voucher review failed: ${JSON.stringify(chequeReview.body)}`);
const chequeFinalize=await rpc('finora_voucher_transition',{p_voucher_id:cheque100.voucherId,p_action:'finalize',p_reason:'Finalize outbound cheque 100'},finalizerToken);
assert.equal(chequeFinalize.status,200,`cheque voucher finalize failed: ${JSON.stringify(chequeFinalize.body)}`);

const afterWithDraft=balanceWithDraft();
const afterFinalOnly=balanceFinalOnly();
assert.equal(Number(afterWithDraft.total_debit),100,`final draft-inclusive debit mismatch: ${JSON.stringify(afterWithDraft)}`);
assert.equal(Number(afterWithDraft.total_credit),500,`final draft-inclusive credit mismatch: ${JSON.stringify(afterWithDraft)}`);
assert.equal(Number(afterWithDraft.balance),-400,`final draft-inclusive balance must remain 400 credit: ${JSON.stringify(afterWithDraft)}`);
assert.equal(Number(afterFinalOnly.total_debit),100,`final-only debit must include posted cheque: ${JSON.stringify(afterFinalOnly)}`);
assert.equal(Number(afterFinalOnly.total_credit),500,`final-only credit mismatch: ${JSON.stringify(afterFinalOnly)}`);
assert.equal(Number(afterFinalOnly.balance),-400,`final-only payable balance must be 400 credit: ${JSON.stringify(afterFinalOnly)}`);
const chequeSourceState=dbScalar(`select coalesce(data->>'accountingStatus','')||'|'||coalesce(data->>'documentStatus','')||'|'||
  coalesce(data->>'journalVoucherId','') from public.records where owner_id='${ownerId}'
  and organization_id='${companyId}' and collection='cheques' and id='${cheque100.chequeId}'`);
assert.equal(chequeSourceState,`posted|posted|${cheque100.voucherId}`,
  `finalized cheque source was not synchronized to the voucher: ${chequeSourceState}`);
const chequeSourceVoucherCount=Number(dbScalar(`select count(*) from public.records where owner_id='${ownerId}'
  and organization_id='${companyId}' and collection='journalVouchers'
  and data->>'sourceId'='${cheque100.chequeId}:registration'`));
assert.equal(chequeSourceVoucherCount,1,'idempotent cheque retry created more than one voucher');
console.log('PASS PostgREST/JWT: payable 500 + draft cheque 100 shows 400 provisional and 500 posted; after finalization both are 400');
console.log('PASS PostgREST/JWT: contact directory, dimension and counterparty ledger agree; cheque retry remains idempotent');


const chequeStatusBeforeDelete=dbScalar(`select data->>'status' from public.records
  where organization_id='${companyId}' and collection='cheques' and id='${cheque100.chequeId}'`);
const enableTest=await rpc('finora_test_mode_set',{p_organization:companyId,p_company:companyId,p_enabled:true,p_note:'Disposable cheque deletion test'});
assert.equal(enableTest.status,200,`test mode failed: ${JSON.stringify(enableTest.body)}`);
const reopenCheque=await rpc('finora_voucher_return_to_draft',{p_voucher_id:cheque100.voucherId,p_reason:'Disposable reopen cheque for deletion'});
assert.equal(reopenCheque.status,200,`reopen cheque failed: ${JSON.stringify(reopenCheque.body)}`);

const reopenedChequeSourceState=dbScalar(`select coalesce(data->>'accountingStatus','')||'|'||
  coalesce(data->>'documentStatus','')||'|'||coalesce(data->>'accountingPostedAt','')||'|'||
  coalesce(data->>'journalVoucherId','')||'|'||coalesce(data->>'status','')||'|'||
  coalesce(data->>'reopenedBy','') from public.records where owner_id='${ownerId}'
  and organization_id='${companyId}' and collection='cheques' and id='${cheque100.chequeId}'`);
assert.equal(reopenedChequeSourceState,`draft|draft||${cheque100.voucherId}|${chequeStatusBeforeDelete}|${ownerId}`,
  `authorized reopen did not reset only accounting fields and preserve cheque state: ${reopenedChequeSourceState}`);
const reopenedAtPresent=dbScalar(`select (nullif(data->>'reopenedAt','') is not null)::text from public.records
  where owner_id='${ownerId}' and organization_id='${companyId}'
    and collection='cheques' and id='${cheque100.chequeId}'`);
assert.equal(reopenedAtPresent,'true','authorized reopen did not preserve its actor/time audit metadata');
const deleteCheque=await rpc('finora_voucher_direct_delete',{p_voucher_id:cheque100.voucherId,p_reason:'Disposable delete of reopened cheque voucher'});
assert.equal(deleteCheque.status,200,`delete cheque voucher failed: ${JSON.stringify(deleteCheque.body)}`);
assert.equal(Number(balanceWithDraft().balance),-500,'deleting cheque voucher did not restore payable 500');
assert.equal(Number(balanceFinalOnly().balance),-500,'official ledger changed incorrectly after cheque voucher deletion');
const deletedChequeState=dbScalar(`select coalesce(data->>'accountingStatus','')||'|'||
  coalesce(data->>'documentStatus','')||'|'||coalesce(data->>'journalVoucherId','')||'|'||coalesce(data->>'status','')
  from public.records where organization_id='${companyId}' and collection='cheques' and id='${cheque100.chequeId}'`);
assert.equal(deletedChequeState,`draft|draft||${chequeStatusBeforeDelete}`,'delete did not unlink source or preserved bank state incorrectly');
assert.equal(Number(dbScalar(`select count(*) from public.records where organization_id='${companyId}'
  and ((collection='journalVouchers' and id='${cheque100.voucherId}')
    or (collection in ('journalLines','journalLineDimensions') and data->>'voucherId'='${cheque100.voucherId}'))`)),0,
  'deleted cheque voucher left ledger rows');
assert.equal(Number(dbScalar(`select count(*) from public.finora_voucher_events where owner_id='${ownerId}'
  and company_id='${companyId}' and voucher_id='${cheque100.voucherId}' and action='delete'`)),1,
  'cheque voucher deletion did not preserve audit');
console.log('PASS PostgREST/JWT: latest posted cheque reopens and deletes atomically, bank state preserved, ledger restored, audit retained');

await registerCheque('outbound',900);
console.log('PASS PostgREST/JWT: inbound/outbound cheque registration, linked draft, signs, counterparty dimension, ledger balance and concurrent idempotent retry');
console.log('TOTAL 18 | PASS 18 | FAIL 0');
