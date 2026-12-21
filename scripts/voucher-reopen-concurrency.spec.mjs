import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const env = { ...process.env };
for (const key of ['PGHOST','PGPORT','PGUSER','PGPASSWORD','PGDATABASE']) {
  if (!env[key]) throw new Error(`Missing disposable PostgreSQL environment variable: ${key}`);
}
if (env.PGDATABASE !== 'finora_migrations' || env.PGHOST !== '127.0.0.1') {
  throw new Error('Refusing non-disposable voucher reopen concurrency target');
}

const owner = randomUUID();
const reviewer = randomUUID();
const finalizer = randomUUID();
const reviewerMember = randomUUID();
const finalizerMember = randomUUID();
const company = `REOPEN-CONC-${randomUUID().replaceAll('-','')}`;
const fiscal = `FY-${randomUUID().replaceAll('-','')}`;
const debitAccount = `REOPEN-DR-${randomUUID().replaceAll('-','')}`;
const creditAccount = `REOPEN-CR-${randomUUID().replaceAll('-','')}`;
const ids = [1,2,3,4].map(n=>`REOPEN-CONC-V${n}-${randomUUID().replaceAll('-','')}`);
const q = value => `'${String(value).replaceAll("'","''")}'`;

function runPsql(sql) {
  return execFileSync('psql',['-X','-v','ON_ERROR_STOP=1','-At','-c',sql],{
    env,encoding:'utf8',stdio:['ignore','pipe','pipe']
  }).trim();
}
function startPsql(sql) {
  const child=spawn('psql',['-X','-v','ON_ERROR_STOP=1','-At','-c',sql],{env,stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data',chunk=>{stdout+=chunk;});
  child.stderr.on('data',chunk=>{stderr+=chunk;});
  const done=new Promise((resolve,reject)=>{
    child.on('error',reject);
    child.on('close',code=>{
      if(code===0) resolve({stdout,stderr});
      else reject(new Error(`psql exited ${code}: ${stderr}\n${stdout}`));
    });
  });
  return {child,done,get stderr(){return stderr;}};
}
function waitForMarker(proc,marker,timeoutMs=15000) {
  return new Promise((resolve,reject)=>{
    const started=Date.now();
    const poll=()=>{
      if(proc.stderr.includes(marker)){resolve();return;}
      if(proc.child.exitCode!==null){reject(new Error(`session exited before lock marker: ${proc.stderr}`));return;}
      if(Date.now()-started>timeoutMs){proc.child.kill('SIGTERM');reject(new Error(`timeout waiting for ${marker}: ${proc.stderr}`));return;}
      setTimeout(poll,25);
    };
    poll();
  });
}

const setupUsers = `
begin;
insert into auth.users(id,email) values
  (${q(owner)},${q(owner+'@example.test')}),
  (${q(reviewer)},${q(reviewer+'@example.test')}),
  (${q(finalizer)},${q(finalizer+'@example.test')});
commit;
`;
runPsql(setupUsers);
const org=runPsql(`select id::text from public.organizations where owner_user_id=${q(owner)}::uuid limit 1`);
if(!org) throw new Error('disposable organization was not created');

const setup = `
begin;
update public.licenses set max_users=10,max_companies=5,status='active',
  modules=array['full_suite'],ends_at=current_date+365
 where organization_id=${q(org)}::uuid;
insert into public.organization_members(id,organization_id,user_id)
 values(${q(reviewerMember)}::uuid,${q(org)}::uuid,${q(reviewer)}::uuid),
       (${q(finalizerMember)}::uuid,${q(org)}::uuid,${q(finalizer)}::uuid);
insert into public.member_module_permissions(organization_id,member_id,module_key,capabilities,scope_type)
 values(${q(org)}::uuid,${q(reviewerMember)}::uuid,'accounting',array['read','review'],'organization'),
       (${q(org)}::uuid,${q(finalizerMember)}::uuid,'accounting',array['read','finalize'],'organization');
insert into public.records(owner_id,organization_id,collection,id,data) values
  (${q(owner)}::uuid,${q(org)}::uuid,'companies',${q(company)},jsonb_build_object('name','Reopen concurrency','timezone','Asia/Tehran')),
  (${q(owner)}::uuid,${q(org)}::uuid,'fiscalYears',${q(fiscal)},jsonb_build_object(
    'companyId',${q(company)},'status','open',
    'startDate',left(public.finora_jalali_date(current_date),4)||'/01/01',
    'endDate',left(public.finora_jalali_date(current_date),4)||'/12/29')),
  (${q(owner)}::uuid,${q(org)}::uuid,'accounts',${q(debitAccount)},jsonb_build_object(
    'companyId',${q(company)},'code','1101','title','Debit','nature','debit','active',true,'postingAllowed',true)),
  (${q(owner)}::uuid,${q(org)}::uuid,'accounts',${q(creditAccount)},jsonb_build_object(
    'companyId',${q(company)},'code','2101','title','Credit','nature','credit','active',true,'postingAllowed',true));
commit;
`;
runPsql(setup);

const seed = `
begin;
select set_config('request.jwt.claim.sub',${q(owner)},true);
${ids.map((id,i)=>`
insert into public.records(owner_id,organization_id,collection,id,data) values
 (${q(owner)}::uuid,${q(org)}::uuid,'journalVouchers',${q(id)},jsonb_build_object(
  'id',${q(id)},'companyId',${q(company)},'fiscalYearId',${q(fiscal)},
  'date',public.finora_jalali_date(current_date),'issueDate',public.finora_jalali_date(current_date),
  'status','draft','voucherType','manual','sourceType','manual','sourceId','',
  'createdBy',${q(owner)},'totalDebit',100,'totalCredit',100,'description','Concurrent reopen voucher ${i+1}'));
insert into public.records(owner_id,organization_id,collection,id,data) values
 (${q(owner)}::uuid,${q(org)}::uuid,'journalLines',${q(id+'-D')},jsonb_build_object(
  'companyId',${q(company)},'voucherId',${q(id)},'lineNo',1,'accountId',${q(debitAccount)},'debit',100,'credit',0)),
 (${q(owner)}::uuid,${q(org)}::uuid,'journalLines',${q(id+'-C')},jsonb_build_object(
  'companyId',${q(company)},'voucherId',${q(id)},'lineNo',2,'accountId',${q(creditAccount)},'debit',0,'credit',100));
select public.finora_voucher_assign_numbers(${q(id)});
`).join('')}
commit;
`;
runPsql(seed);

const workflow = `
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub',${q(owner)},true);
select public.finora_test_mode_set(${q(org)}::uuid,${q(company)},true,'Disposable two-session reopen concurrency');
${ids.slice(0,3).map(id=>`
select public.finora_voucher_transition(${q(id)},'submit','Concurrent fixture submit');
select set_config('request.jwt.claim.sub',${q(reviewer)},true);
select public.finora_voucher_transition(${q(id)},'review','Concurrent fixture review');
select set_config('request.jwt.claim.sub',${q(finalizer)},true);
select public.finora_voucher_transition(${q(id)},'finalize','Concurrent fixture finalize');
select set_config('request.jwt.claim.sub',${q(owner)},true);
`).join('')}
select public.finora_voucher_transition(${q(ids[3])},'submit','Concurrent pending submit');
select set_config('request.jwt.claim.sub',${q(reviewer)},true);
select public.finora_voucher_transition(${q(ids[3])},'review','Concurrent pending review');
commit;
`;
runPsql(workflow);

const installDelay = `
create or replace function public.finora_test_delay_reopen_counter()
returns trigger language plpgsql as $$
begin
  if old.owner_id=${q(owner)}::uuid and old.company_id=${q(company)}
     and old.fiscal_year=${q(fiscal)} and old.kind='final'
     and new.last_value=old.last_value-1 then
    raise notice 'REOPEN_COUNTER_LOCK_HELD';
    perform pg_sleep(1.5);
  end if;
  return new;
end $$;
drop trigger if exists zzz_finora_test_delay_reopen_counter on public.finora_voucher_counters;
create trigger zzz_finora_test_delay_reopen_counter
before update of last_value on public.finora_voucher_counters
for each row execute function public.finora_test_delay_reopen_counter();
`;
runPsql(installDelay);

let aProc,bProc;
try {
  const reopenSql=`
select pg_backend_pid();
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub',${q(owner)},true);
select public.finora_voucher_return_to_draft(${q(ids[2])},'Concurrent LIFO reopen');
commit;
`;
  aProc=startPsql(reopenSql);
  await waitForMarker(aProc,'REOPEN_COUNTER_LOCK_HELD');
  const finalizeSql=`
select pg_backend_pid();
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub',${q(finalizer)},true);
select public.finora_voucher_transition(${q(ids[3])},'finalize','Concurrent finalization after reopen lock');
commit;
`;
  bProc=startPsql(finalizeSql);
  const [aResult,bResult]=await Promise.all([aProc.done,bProc.done]);
  const pidA=Number(aResult.stdout.trim().split('\n')[0]);
  const pidB=Number(bResult.stdout.trim().split('\n')[0]);
  if(!Number.isInteger(pidA)||!Number.isInteger(pidB)||pidA===pidB) {
    throw new Error(`expected independent PostgreSQL backend PIDs, got ${pidA} and ${pidB}`);
  }

  const result=runPsql(`
select
  (select data->>'status' from public.records where owner_id=${q(owner)}::uuid and organization_id=${q(org)}::uuid and collection='journalVouchers' and id=${q(ids[2])})||'|'||
  coalesce((select data->>'finalNumber' from public.records where owner_id=${q(owner)}::uuid and organization_id=${q(org)}::uuid and collection='journalVouchers' and id=${q(ids[2])}),'')||'|'||
  (select data->>'status' from public.records where owner_id=${q(owner)}::uuid and organization_id=${q(org)}::uuid and collection='journalVouchers' and id=${q(ids[3])})||'|'||
  (select data->>'finalNumber' from public.records where owner_id=${q(owner)}::uuid and organization_id=${q(org)}::uuid and collection='journalVouchers' and id=${q(ids[3])})||'|'||
  (select last_value::text from public.finora_voucher_counters where owner_id=${q(owner)}::uuid and company_id=${q(company)} and fiscal_year=${q(fiscal)} and kind='final')
`);
  if(result!=='draft||posted|3|3') throw new Error(`unexpected concurrent reopen/finalize result: ${result}`);
  console.log(`PASS: independent PostgreSQL backends ${pidA}/${pidB} serialized latest-voucher reopen and next finalization without a gap`);
} finally {
  for (const proc of [aProc,bProc]) {
    if(proc && proc.child.exitCode===null) proc.child.kill('SIGTERM');
  }
  await Promise.all([aProc?.done,bProc?.done].filter(Boolean).map(done=>done.catch(()=>{})));

  // Reopen and delete posted vouchers through the owner-only workflow RPCs,
  // in reverse final-number order so the LIFO counter guard remains active.
  runPsql(`
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub',${q(owner)},true);
select public.finora_voucher_return_to_draft(${q(ids[3])},'Disposable concurrency fixture cleanup');
select public.finora_voucher_direct_delete(${q(ids[3])},'Disposable concurrency fixture cleanup');
select public.finora_voucher_return_to_draft(${q(ids[1])},'Disposable concurrency fixture cleanup');
select public.finora_voucher_direct_delete(${q(ids[1])},'Disposable concurrency fixture cleanup');
select public.finora_voucher_return_to_draft(${q(ids[0])},'Disposable concurrency fixture cleanup');
select public.finora_voucher_direct_delete(${q(ids[0])},'Disposable concurrency fixture cleanup');
select public.finora_voucher_direct_delete(${q(ids[2])},'Disposable concurrency fixture cleanup');
commit;
`);

  // Keep append-only voucher/tenant audit events and the immutable owner/system-role shell.
  // Remove only this test's mutable records, permissions, counters and secondary identities.
  runPsql(`
begin;
drop trigger if exists zzz_finora_test_delay_reopen_counter on public.finora_voucher_counters;
drop function if exists public.finora_test_delay_reopen_counter();
delete from public.finora_voucher_counters
 where owner_id=${q(owner)}::uuid and company_id=${q(company)};
delete from public.finora_company_test_mode
 where organization_id=${q(org)}::uuid and company_id=${q(company)};
delete from public.records
 where owner_id=${q(owner)}::uuid and organization_id=${q(org)}::uuid;
delete from public.member_module_permissions
 where organization_id=${q(org)}::uuid
   and member_id in (${q(reviewerMember)}::uuid,${q(finalizerMember)}::uuid);
delete from public.organization_members
 where organization_id=${q(org)}::uuid
   and user_id in (${q(reviewer)}::uuid,${q(finalizer)}::uuid);
delete from public.licenses where user_id in (${q(reviewer)}::uuid,${q(finalizer)}::uuid);
delete from auth.users where id in (${q(reviewer)}::uuid,${q(finalizer)}::uuid);
commit;
`);
}

const fixtureResidue=runPsql(`
select
 (select count(*) from public.member_module_permissions
   where organization_id=${q(org)}::uuid and member_id in (${q(reviewerMember)}::uuid,${q(finalizerMember)}::uuid))::text || '|' ||
 (select count(*) from public.organization_members
   where organization_id=${q(org)}::uuid and user_id in (${q(reviewer)}::uuid,${q(finalizer)}::uuid))::text || '|' ||
 (select count(*) from public.records
   where organization_id=${q(org)}::uuid and owner_id=${q(owner)}::uuid)::text || '|' ||
 (select count(*) from public.finora_voucher_counters
   where owner_id=${q(owner)}::uuid and company_id=${q(company)})::text || '|' ||
 (select count(*) from public.finora_company_test_mode
   where organization_id=${q(org)}::uuid and company_id=${q(company)})::text || '|' ||
 (select count(*) from public.licenses
   where user_id in (${q(reviewer)}::uuid,${q(finalizer)}::uuid))::text || '|' ||
 (select count(*) from auth.users
   where id in (${q(reviewer)}::uuid,${q(finalizer)}::uuid))::text
`);
if(fixtureResidue!=='0|0|0|0|0|0|0') {
  throw new Error(`disposable concurrency fixture left mutable rows after teardown: ${fixtureResidue}`);
}
const retainedAuditEvents=Number(runPsql(`select count(*) from public.finora_voucher_events
  where owner_id=${q(owner)}::uuid and company_id=${q(company)}`));
if(!Number.isInteger(retainedAuditEvents)||retainedAuditEvents<1) {
  throw new Error('concurrency fixture cleanup removed or failed to retain append-only voucher audit events');
}
console.log(`PASS: concurrency fixture cleared mutable rows; retained ${retainedAuditEvents} append-only voucher audit events and immutable owner tenant shell`);
