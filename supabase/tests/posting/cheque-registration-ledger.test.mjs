// ============================================================================
// فاز ۳ (ادامه) — ثبت چک سند پیوندی می‌سازد، و دفتر طرف‌حساب از بُعد.
//
// قراردادی که این فایل می‌سنجد:
//   * دریافتنی: بدهکار اسناد دریافتنی / بستانکار طرف‌حساب
//   * پرداختنی: بدهکار طرف‌حساب / بستانکار اسناد پرداختنی
//   * سند ثبت **موقت** است، و ثبت دوباره سند دوم نمی‌سازد (idempotent).
//   * ماندهٔ طرف‌حساب از بُعد COUNTERPARTY حساب می‌شود، با تفکیک
//     «شامل موقت» و «فقط قطعی»، و اختلافشان دقیقاً همان سندهای موقت است.
//   * تعداد سندهای منتظر قطعی‌سازی قابل شمردن است.
// ============================================================================
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards,
  installProfilesSchema, installOrganizationSchema, setSession} from './pgcompat.mjs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const U = '11111111-1111-1111-1111-111111111111';
const REVIEWER = '22222222-2222-4222-8222-222222222222';
const FINALIZER = '33333333-3333-4333-8333-333333333333';
const ORG = '0f000000-0000-4000-8000-000000000001';
const CO = 'CO-REG';
const FY = '44444444-4444-4444-8444-444444444444';
const CONTACT = 'CT-REG';

const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 220) : ''}`);
};

const MIGRATIONS = [
  '20261206000000_finora_atomic_posting_engine.sql',
  '20261206030000_finora_cheque_lifecycle.sql',
  '20261206040000_finora_cheque_ledger.sql',
  '20261208000000_finora_posting_rls_organization.sql',
  '20261211110000_finora_post_event_draft_mode.sql',
  '20261212120000_finora_voucher_numbering.sql',
  '20261212130000_finora_voucher_number_backfill.sql',
  '20261212140000_finora_voucher_lifecycle.sql',
  '20261213090000_finora_cheque_post_effect_phase3.sql',
  '20261213100000_finora_cheque_registration_draft.sql',
  '20261213160000_finora_cheque_zero_sum.sql',
];

let db = null;
async function boot() {
  if (db) {
    await db.exec('drop schema if exists public cascade; create schema public;');
  } else {
    db = new PGlite();
  }
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  await installProfilesSchema(db);
  await installOrganizationSchema(db);
  // Production has no zero-UUID default: its BEFORE INSERT trigger assigns the
  // active organization. Drop the legacy-fixture default so this test exercises
  // the real organization-assignment migration instead of a fake tenant.
  await db.exec('alter table public.records alter column organization_id drop default;');
  for (const m of MIGRATIONS) await db.exec(M(m));
  for (const u of [U, REVIEWER, FINALIZER]) {
    await db.query(`insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing`, [u]);
  }
  await seedOrg();
  await setSession(db, {uid: U, license: 'on'});
  await seedAccounts();
  await seedContactDimension();
  await seedCompanyAndYear();
  return db;
}

async function seedOrg() {
  await db.query(`insert into public.organizations(id,name,status,owner_user_id)
                  values($1,'شرکت ثبت چک','active',$2) on conflict do nothing`, [ORG, U]);
  const member = async (id, uid, isOwner) => db.query(
    `insert into public.organization_members(id,organization_id,user_id,status,is_owner)
     values($1,$2,$3,'active',$4) on conflict do nothing`, [id, ORG, uid, isOwner]);
  await member('0f000000-0000-4000-8000-0000000000a1', U, true);
  await member('0f000000-0000-4000-8000-0000000000a2', REVIEWER, false);
  await member('0f000000-0000-4000-8000-0000000000a3', FINALIZER, false);
  const perm = async (mid, caps) => db.query(
    `insert into public.member_module_permissions(id,organization_id,member_id,module_key,capabilities)
     values($1,$2,$3,'accounting',$4::text[]) on conflict do nothing`, [mid + '-acc', ORG, mid, caps]);
  await perm('0f000000-0000-4000-8000-0000000000a1', ['create', 'approve', 'configure', 'read']);
  await perm('0f000000-0000-4000-8000-0000000000a2', ['approve', 'read']);
  await perm('0f000000-0000-4000-8000-0000000000a3', ['configure', 'read']);
}

async function seedAccounts() {
  const put = (id, code, title, role) => db.query(
    `insert into public.records(owner_id,collection,id,data) values($1,'accounts',$2,$3::jsonb)
       on conflict do nothing`,
    [U, id, JSON.stringify({id, ownerUserId: U, companyId: CO, code, title, active: true,
      postingAllowed: true, accountType: 'asset', systemRole: role || ''})]);
  // کدها دقیقاً همان چارت واقعی (AF_BASE_ACCOUNTS) هستند، نه حدس:
  //   1101 صندوق و بانک · 1102 حساب‌های دریافتنی (کنترل) · 1114 اسناد دریافتنی
  //   1115 اسناد در جریان وصول · 2101 حساب‌های پرداختنی (کنترل)
  await put('A-NOTE-REC', '1114', 'اسناد دریافتنی', '');
  await put('A-IT', '1115', 'اسناد در جریان وصول', '');
  await put('A-REC-CTRL', '1102', 'حساب‌های دریافتنی', 'receivable_control');
  await put('A-PAY-CTRL', '2101', 'حساب‌های پرداختنی', 'payable_control');
  await put('A-NOTE-PAY', '2111', 'اسناد پرداختنی', '');
  await put('A-CASH', '1101', 'صندوق و بانک', 'cash_default');
}

async function seedContactDimension() {
  const put = (collection, id, data) => db.query(
    `insert into public.records(owner_id,collection,id,data) values($1,$2,$3,$4::jsonb)
       on conflict do nothing`,
    [U, collection, id, JSON.stringify({id, ownerUserId: U, companyId: CO, active: true, ...data})]);
  await put('dimensionTypes', 'DIM-CP',
    {code: 'COUNTERPARTY', title: 'طرف حساب', sourceEntity: 'contact', maxDepth: 1});
  await put('dimensionValues', CONTACT,
    {dimensionTypeId: 'DIM-CP', title: 'طرف حساب آزمون', depth: 1});
}

async function seedCompanyAndYear() {
  await db.query(`insert into public.records(owner_id,collection,id,data) values($1,'companies',$2,$3::jsonb)
                  on conflict do nothing`,
    [U, CO, JSON.stringify({id: CO, ownerUserId: U, name: 'شرکت ثبت چک', entityType: 'legal'})]);
  await db.query(`insert into public.records(owner_id,collection,id,data) values($1,'fiscalYears',$2,$3::jsonb)
                  on conflict do nothing`,
    [U, FY, JSON.stringify({id: FY, ownerUserId: U, companyId: CO, startDate: '1405/01/01',
      endDate: '1405/12/29', status: 'open'})]);
}

const putCheque = (id, direction, extra = {}) => db.query(
  `insert into public.records(owner_id,collection,id,data) values($1,'cheques',$2,$3::jsonb)`,
  [U, id, JSON.stringify({id, ownerUserId: U, companyId: CO, fiscalYearId: FY, direction,
    amount: 1000, status: 'registered', sayad_id: 'S' + id, contactId: CONTACT,
    contactName: 'طرف حساب آزمون', bank: 'B', due_date: '1405/02/01', ...extra})]);

const register = (id) => db.query('select public.finora_cheque_register_draft($1,$2) j', [id, '1405/03/01']);
const balance = async (includeDrafts) => {
  const r = await db.query('select * from public.finora_counterparty_balance($1,$2,$3,$4)',
    [U, CO, CONTACT, includeDrafts]);
  return r.rows[0];
};
const vouchersFor = async (chequeId) => (await db.query(
  `select id, organization_id, data->>'status' s, data->>'totalDebit' d, data->>'totalCredit' c
     from public.records where collection='journalVouchers' and data->>'sourceId' = $1`,
  [chequeId + ':registration'])).rows;

const finalizeAll = async () => {
  const pending = (await db.query(
    `select id, organization_id from public.records where collection='journalVouchers'
       and data->>'status'='draft'`)).rows;
  for (const v of pending) {
    if (v.organization_id !== ORG) {
      throw new Error('TEST_ORGANIZATION_FIXTURE_MISMATCH: ' + v.id + ' / ' + v.organization_id);
    }
    await db.query('select public.finora_voucher_transition($1,$2,$3)', [v.id, 'submit', 'ثبت چک']);
  }
  await setSession(db, {uid: REVIEWER, license: 'on'});
  for (const v of pending) await db.query('select public.finora_voucher_transition($1,$2,$3)', [v.id, 'review', 'ثبت چک']);
  await setSession(db, {uid: FINALIZER, license: 'on'});
  for (const v of pending) await db.query('select public.finora_voucher_transition($1,$2,$3)', [v.id, 'finalize', 'ثبت چک']);
  await setSession(db, {uid: U, license: 'on'});
};

const lineOf = async (voucherId, code) => (await db.query(
  `select l.data->>'debit' d, l.data->>'credit' c, l.id
     from public.records l join public.records a on a.id = l.data->>'accountId' and a.collection='accounts'
    where l.collection='journalLines' and l.data->>'voucherId' = $1 and a.data->>'code' = $2`,
  [voucherId, code])).rows[0];

await boot();

// ---- REG-01: ثبت چک دریافتنی سند می‌سازد و در بدو تولد موقت است
await putCheque('C-IN', 'received');
const r1 = await register('C-IN');
const v1 = await vouchersFor('C-IN');
check('REG-01', 'ثبت چک دریافتنی یک سند پیوندی می‌سازد و سند موقت است',
  !!r1.rows[0].j.ok && v1.length === 1 && v1[0].s === 'draft',
  `vouchers=${v1.length} status=${v1[0]?.s}`);
check('REG-01b', 'سند ثبت چک در سازمان فعال کاربر ساخته می‌شود',
  v1.length === 1 && v1[0].organization_id === ORG,
  `organization=${v1[0]?.organization_id} expected=${ORG}`);
const sourceAfterRegister=(await db.query(
  `select data from public.records where collection='cheques' and id='C-IN'`)).rows[0]?.data;
check('REG-01c','پیوند سند و وضعیت موقت منبع چک در همان RPC ثبت می‌شود',
  sourceAfterRegister?.journalVoucherId===v1[0]?.id
    &&sourceAfterRegister?.accountingStatus==='draft'
    &&sourceAfterRegister?.documentStatus==='draft',
  JSON.stringify({voucherId:sourceAfterRegister?.journalVoucherId,status:sourceAfterRegister?.accountingStatus}));

// ---- REG-02: جهت سطرها درست است: بدهکار اسناد دریافتنی / بستانکار طرف‌حساب
const rec = await lineOf(v1[0].id, '1114');
check('REG-02', 'دریافتنی: اسناد دریافتنی بدهکار و طرف‌حساب بستانکار می‌شود',
  Number(rec?.d) === 1000 && Number(rec?.c) === 0,
  `1114 debit=${rec?.d} credit=${rec?.c}`);
const cpLineRec = await lineOf(v1[0].id, '1102');
check('REG-02b', 'طرف‌حساب چک دریافتنی روی کنترل دریافتنی (1102) بستانکار است',
  Number(cpLineRec?.c) === 1000 && Number(cpLineRec?.d) === 0,
  `1102 debit=${cpLineRec?.d} credit=${cpLineRec?.c}`);
const cpLine = (await db.query(
  `select a.data->>'code' code,l.data->>'debit' d,l.data->>'credit' c
     from public.records l join public.records a on a.id = l.data->>'accountId' and a.collection='accounts'
    where l.collection='journalLines' and l.data->>'voucherId'=$1
      and exists (select 1 from public.records d2 where d2.collection='journalLineDimensions'
                    and d2.data->>'journalLineId'=l.id)`, [v1[0].id])).rows;
check('REG-03', 'بُعد طرف‌حساب فقط روی سطر کنترل دریافتنی قرار می‌گیرد',
  cpLine.length === 1 && cpLine[0].code === '1102'
    && Number(cpLine[0].d) === 0 && Number(cpLine[0].c) === 1000,
  `dimensioned=${JSON.stringify(cpLine)}`);

// ---- REG-04: idempotent — ثبت دوباره سند دوم نمی‌سازد
const r1b = await register('C-IN');
const v1b = await vouchersFor('C-IN');
check('REG-04', 'ثبت دوبارهٔ همان چک سند دوم نمی‌سازد (idempotent)',
  v1b.length === 1 && r1b.rows[0].j.idempotent === true,
  `vouchers=${v1b.length} idempotent=${r1b.rows[0].j.idempotent}`);

// ---- REG-05: چک پرداختنی جهت معکوس دارد
await putCheque('C-OUT', 'paid', {amount: 2500});
const r2 = await register('C-OUT');
const v2 = await vouchersFor('C-OUT');
const cpDebit = (await db.query(
  `select l.data->>'debit' d, l.data->>'credit' c
     from public.records l join public.records a on a.id=l.data->>'accountId' and a.collection='accounts'
    where l.collection='journalLines' and l.data->>'voucherId'=$1 and a.data->>'code'='2101'`,
  [v2[0]?.id])).rows[0];
const payCredit = (await db.query(
  `select l.data->>'debit' d, l.data->>'credit' c
     from public.records l join public.records a on a.id=l.data->>'accountId' and a.collection='accounts'
    where l.collection='journalLines' and l.data->>'voucherId'=$1 and a.data->>'code'='2111'`,
  [v2[0]?.id])).rows[0];
const outboundDims = (await db.query(
  `select a.data->>'code' code from public.records l
     join public.records a on a.id=l.data->>'accountId' and a.collection='accounts'
    where l.collection='journalLines' and l.data->>'voucherId'=$1
      and exists(select 1 from public.records d where d.collection='journalLineDimensions'
        and d.data->>'journalLineId'=l.id)`,[v2[0]?.id])).rows;
check('REG-05', 'پرداختنی: طرف‌حساب بدهکار و اسناد پرداختنی بستانکار می‌شود؛ بُعد فقط روی 2101 است',
  !!r2.rows[0].j.ok && Number(cpDebit?.d) === 2500 && Number(cpDebit?.c) === 0
    && Number(payCredit?.c) === 2500 && Number(payCredit?.d) === 0
    && outboundDims.length === 1 && outboundDims[0].code === '2101',
  `counterparty d=${cpDebit?.d}/c=${cpDebit?.c} payable d=${payCredit?.d}/c=${payCredit?.c} dimensions=${JSON.stringify(outboundDims)}`);

// ---- REG-06/07/08: ماندهٔ طرف‌حساب — شامل موقت، فقط قطعی، و اختلاف
const withDrafts = await balance(true);
const finalOnly = await balance(false);
check('REG-06', 'ماندهٔ «شامل موقت» اسناد ثبت را می‌بیند',
  Number(withDrafts.balance) === 1500 && Number(withDrafts.total_debit) === 2500 && Number(withDrafts.total_credit) === 1000,
  `debit=${withDrafts.total_debit} credit=${withDrafts.total_credit} balance=${withDrafts.balance}`);
check('REG-07', 'ماندهٔ «فقط قطعی» تا قطعی‌سازی صفر است',
  Number(finalOnly.total_debit) === 0 && Number(finalOnly.line_count) === 0,
  `debit=${finalOnly.total_debit} lines=${finalOnly.line_count}`);
check('REG-08', 'اختلاف دو مانده با مجموع سطرهای موقت می‌خواند',
  Number(withDrafts.balance) - Number(finalOnly.balance) === 1500,
  `balanceDiff=${Number(withDrafts.balance) - Number(finalOnly.balance)}`);

// ---- REG-09: شمارش سندهای منتظر
const pendingBefore = (await db.query('select public.finora_pending_draft_count($1,$2) n', [U, CO])).rows[0].n;
check('REG-09', 'تعداد سندهای منتظر قطعی‌سازی شمرده می‌شود',
  Number(pendingBefore) === 2, `pending=${pendingBefore}`);

// ---- REG-10: پس از قطعی‌سازی، «فقط قطعی» حرکت می‌کند و شمارش صفر می‌شود
await finalizeAll();
const afterFinal = await balance(false);
const pendingAfter = (await db.query('select public.finora_pending_draft_count($1,$2) n', [U, CO])).rows[0].n;
check('REG-10', 'پس از قطعی‌سازی، ماندهٔ رسمی حرکت می‌کند و صف خالی می‌شود',
  Number(afterFinal.balance) === 1500 && Number(afterFinal.total_debit) === 2500
    && Number(afterFinal.total_credit) === 1000 && Number(pendingAfter) === 0,
  `debit=${afterFinal.total_debit} pending=${pendingAfter}`);

// ---- REG-11: جهت ناشناخته صریحاً رد می‌شود، نه بی‌صدا
await putCheque('C-BAD', 'sideways');
let badMsg = '';
try { await register('C-BAD'); badMsg = 'بدون خطا پذیرفته شد'; }
catch (e) { badMsg = String(e.message || e).split('\n')[0]; }
check('REG-11', 'ثبت چک با جهت ناشناخته صریحاً رد می‌شود',
  /FINORA_CHEQUE_DIRECTION_INVALID/.test(badMsg), badMsg);

// ---- REG-12: ثبت چک بدون طرف‌حساب رد می‌شود (هدف ثبت، دیده شدن در دفتر است)
await putCheque('C-NOCP', 'received', {contactId: ''});
let noCp = '';
try { await register('C-NOCP'); noCp = 'بدون خطا پذیرفته شد'; }
catch (e) { noCp = String(e.message || e).split('\n')[0]; }
check('REG-12', 'ثبت چک بدون طرف‌حساب صریحاً رد می‌شود',
  /FINORA_CHEQUE_CONTACT_REQUIRED/.test(noCp), noCp);

// ---- REG-13: بُعد ناموجود خطای صریح می‌دهد، نه سند بی‌بُعد
await putCheque('C-BADDIM', 'received', {contactId: 'CT-UNKNOWN'});
let badDim = '';
try { await register('C-BADDIM'); badDim = 'بدون خطا پذیرفته شد'; }
catch (e) { badDim = String(e.message || e).split('\n')[0]; }
check('REG-13', 'طرف‌حساب بدون مقدار بُعد، خطای صریح می‌گیرد',
  /FINORA_CHEQUE_CONTACT_DIMENSION_MISSING/.test(badDim), badDim);

// ---- REG-14: مانده‌گیری برای طرف‌حساب دیگر صفر است (نه ماندهٔ کل)
const other = await db.query('select * from public.finora_counterparty_balance($1,$2,$3,true)',
  [U, CO, 'CT-OTHER']);
check('REG-14', 'مانده به طرف‌حساب محدود است و به دیگری سرایت نمی‌کند',
  Number(other.rows[0].line_count) === 0, `lines=${other.rows[0].line_count}`);

console.log('\n================ SUMMARY ================');
const failed = results.filter((r) => !r.ok);
console.log(`TOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
if (failed.length) failed.forEach((f) => console.log(' - ' + f.id));
process.exit(failed.length ? 1 : 0);
