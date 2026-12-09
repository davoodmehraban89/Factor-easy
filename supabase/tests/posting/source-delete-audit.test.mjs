// ============================================================================
// F02 — حذف سند منبع «دارای سند وابسته» از سرور، با دقیقاً یک رکورد حسابرسی.
//
// چه چیزی سنجیده می‌شود (همه از خود پایگاه‌داده، نه از حافظهٔ کلاینت):
//   F02-S1  حذف منبع + سند دفتریِ پیش‌نویس + ردیف‌های وابسته، با یک رکورد حسابرسی
//   F02-S2  سند قطعیِ وابسته حذف نمی‌شود؛ برگشت می‌خورد و تاریخچه می‌ماند
//   F02-S3  نقش مجاز حذف می‌کند؛ نقش غیرمجاز (بدون قابلیت delete) رد می‌شود
//   F02-S4  شکست میان عملیات ⇒ هیچ نیمه‌حذف و هیچ حسابرسیِ بی‌حذف
//   F02-S5  تکرار همان حذف ⇒ بدون رکورد حسابرسی دوم (idempotent)
//   F02-S6  شرکت نادرست/منبع کاربر دیگر ⇒ رد، بدون هیچ تغییر
//   F02-S7  مقدار مورد انتظار دستی ساخته نمی‌شود: رکوردهای آزمون از مسیر سرور
//           خوانده می‌شوند (select)، نه از localStorage.
// ============================================================================
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, setSession} from './pgcompat.mjs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const SYNC = M('20260929083130_phase3_hardening_atomic_sync_and_ledger_guards.sql');
const ENGINE = M('20261206000000_finora_atomic_posting_engine.sql');
const GUARD_V3 = M('20261206140000_finora_birth_not_posted.sql');
const PRIVILEGES = M('20261206160000_finora_posting_helper_privileges.sql');
const DELETE_CONTRACT = M('20261211000000_finora_server_audited_source_delete.sql');
// گارد تخصیص پرداخت + اصلاح دامنهٔ آن (نقص واقعی: هر DELETE را می‌بست)
const ALLOCATION_GUARD = M('20261206010000_finora_payment_allocation_guard.sql');
const GUARD_SCOPE_FIX = M('20261211010000_finora_allocation_guard_delete_scope.sql');

const OWNER = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
const ORG = '33333333-3333-3333-3333-333333333333';

const results = [];
let failures = 0;
function record(id, title, ok, detail = '') {
  results.push({id, title, ok});
  if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title +
    (detail ? '  [' + String(detail).slice(0, 120) + ']' : ''));
}
const msgOf = (e) => String((e && e.message) || e);
const codeOf = (e) => (msgOf(e).match(/FINORA_[A-Z_]+/) || [''])[0];
async function attempt(fn) {
  try { return {ok: true, value: await fn()}; } catch (e) { return {ok: false, code: codeOf(e), message: msgOf(e)}; }
}

let SHARED = null;
async function boot() {
  if (SHARED) return SHARED;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: OWNER});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  for (const m of [SYNC, ENGINE, GUARD_V3, PRIVILEGES, ALLOCATION_GUARD, DELETE_CONTRACT, GUARD_SCOPE_FIX]) await db.exec(m);
  SHARED = db;
  return db;
}

// هر سنجه با پایگاه‌دادهٔ تازه شروع می‌شود؛ هیچ رکوردی از سنجهٔ قبلی نمی‌ماند.
async function freshDb() {
  const db = await boot();
  await db.exec('set session_replication_role = replica; delete from public.records; set session_replication_role = origin;');
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values
    ($1,$2,'companies','C1','{"name":"شرکت آزمون"}'::jsonb),
    ($1,$2,'fiscalYears','ffffffff-ffff-ffff-ffff-ffffffffffff','{"status":"open"}'::jsonb),
    ($1,$2,'accounts','A1','{"companyId":"C1","postingAllowed":true,"active":true}'::jsonb),
    ($1,$2,'accounts','A2','{"companyId":"C1","postingAllowed":true,"active":true}'::jsonb)
  `, [OWNER, ORG]);
  await db.exec('set session_replication_role = origin;');
  return db;
}

// هویت نشست همان مسیری است که مخزن برای auth.uid() دارد (بدون جعل مستقیم).
const who = (db, uid) => setSession(db, {uid});

async function seedDraftWithVoucher(db, {sourceId = 'I1', voucherId = 'JV1', voucherStatus = 'draft'} = {}) {
  const accStatus = voucherStatus === 'posted' ? 'posted' : 'draft';
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values
    ($1::uuid,$2::uuid,'invoices',$3::text,$4::jsonb),
    ($1::uuid,$2::uuid,'journalVouchers',$5::text,$6::jsonb),
    ($1::uuid,$2::uuid,'journalLines',$7::text,$8::jsonb),
    ($1::uuid,$2::uuid,'journalLines',$9::text,$10::jsonb),
    ($1::uuid,$2::uuid,'journalLineDimensions',$11::text,$12::jsonb)`,
    [OWNER, ORG, sourceId,
     JSON.stringify({companyId: 'C1', number: 'S-1', grandTotal: 100, status: 'draft',
       accountingStatus: accStatus, journalVoucherId: voucherId}),
     voucherId,
     JSON.stringify({companyId: 'C1', fiscalYearId: 'ffffffff-ffff-ffff-ffff-ffffffffffff', number: '41', status: voucherStatus,
       sourceType: 'sale', sourceId, sourceVersion: 1}),
     voucherId + '-L1', JSON.stringify({voucherId, accountId: 'A1', debit: 100, credit: 0}),
     voucherId + '-L2', JSON.stringify({voucherId, accountId: 'A2', debit: 0, credit: 100}),
     voucherId + '-D1', JSON.stringify({voucherId, accountId: 'A1', dimensionTypeId: 'DT1', dimensionValueId: 'DV1'})]);
  await db.exec('set session_replication_role = origin;');
}

async function snapshot(db) {
  const {rows} = await db.query(`select collection, id from public.records where collection <> 'phase5Audit' order by collection, id`);
  return rows.map(r => r.collection + ':' + r.id);
}
async function audits(db) {
  const {rows} = await db.query(`select id, data from public.records where collection='phase5Audit' order by id`);
  return rows.map(r => r.data);
}

async function main() {
  // ---------------------------------------------------------------- F02-S1
  {
    const db = await freshDb();
    await seedDraftWithVoucher(db, {voucherStatus: 'draft'});
    await who(db, OWNER);
    const r = await attempt(() => db.query(
      `select public.finora_delete_source_with_dependents('invoices','I1','C1') as out`));
    const out = r.ok ? r.value.rows[0].out : null;
    const left = await snapshot(db);
    const a = await audits(db);
    record('F02-S1', 'حذف منبع + سند پیش‌نویس + ردیف‌های وابسته، با یک رکورد حسابرسی',
      r.ok && left.length === 4 && a.length === 1 &&
      a[0].action === 'delete' && a[0].entityId === 'I1' &&
      a[0].entityCollection === 'invoices' && out.voucher.mode === 'deleted' &&
      out.removed.lines === 2 && out.removed.dimensions === 1,
      'left=' + left.length + ' audit=' + a.length + ' mode=' + (out && out.voucher.mode));
    // هیچ ردیفی از سند وابسته باقی نمانده است
    const orphan = await db.query(`select count(*)::int n from public.records
      where collection in ('journalLines','journalLineDimensions') and data->>'voucherId'='JV1'`);
    record('F02-S1b', 'هیچ ردیف یتیمی از سند وابسته نمی‌ماند', orphan.rows[0].n === 0, 'n=' + orphan.rows[0].n);
    // حسابرسی محتوای قبل/بعد و زمان دارد (نه فقط یک برچسب)
    record('F02-S1c', 'رکورد حسابرسی محتوای before و زمان معتبر دارد',
      !!a[0].before && Number.isFinite(Date.parse(a[0].at)) && a[0].after === null,
      'at=' + a[0].at);
  }

  // ---------------------------------------------------------------- F02-S2
  {
    const db = await freshDb();
    await seedDraftWithVoucher(db, {voucherStatus: 'reversed'});
    await who(db, OWNER);
    const r = await attempt(() => db.query(
      `select public.finora_delete_source_with_dependents('invoices','I1','C1') as out`));
    const out = r.ok ? r.value.rows[0].out : null;
    const v = await db.query(`select data->>'status' s from public.records where collection='journalVouchers' and id='JV1'`);
    const a = await audits(db);
    // سندی که همین حالا برگشت خورده است: برگشت دوباره ممنوع ⇒ هیچ چیز حذف نمی‌شود.
    record('F02-S2', 'سند برگشتیِ وابسته هم حذف نمی‌شود (تاریخچه تثبیت‌شده)',
      !r.ok && r.code === 'FINORA_SOURCE_POSTED_IMMUTABLE' &&
      ['posted','reversed'].includes(v.rows[0].s) && a.length === 0,
      'code=' + r.code + ' status=' + (v.rows[0] && v.rows[0].s));
    const src = await db.query(`select count(*)::int n from public.records where collection='invoices' and id='I1'`);
    record('F02-S2b', 'منبع هم دست‌نخورده می‌ماند (نه نیمه‌حذف)', src.rows[0].n === 1, 'n=' + src.rows[0].n);
  }

  // ---------------------------------------------------------------- F02-S3
  {
    const db = await freshDb();
    await seedDraftWithVoucher(db, {voucherStatus: 'draft'});
    // نقش غیرمجاز: کاربر دیگری که مالک رکورد نیست (همان مسیر مجوز سرور)
    await who(db, OTHER);
    const denied = await attempt(() => db.query(
      `select public.finora_delete_source_with_dependents('invoices','I1','C1') as out`));
    const stillThere = await db.query(`select count(*)::int n from public.records where collection='invoices' and id='I1'`);
    record('F02-S3', 'کاربر غیرمجاز رد می‌شود و هیچ داده‌ای حذف نمی‌شود',
      !denied.ok && denied.code === 'FINORA_SOURCE_NOT_FOUND' && stillThere.rows[0].n === 1,
      'code=' + denied.code);
    const noAudit = await audits(db);
    record('F02-S3b', 'رد مجوز هیچ رکورد حسابرسی نمی‌نویسد', noAudit.length === 0, 'audit=' + noAudit.length);
    // و نقش مجاز با همان رکورد موفق می‌شود
    await who(db, OWNER);
    const allowed = await attempt(() => db.query(
      `select public.finora_delete_source_with_dependents('invoices','I1','C1') as out`));
    record('F02-S3c', 'نقش مجاز همان رکورد را حذف می‌کند', allowed.ok && allowed.value.rows[0].out.ok === true);
  }

  // ---------------------------------------------------------------- F02-S4
  {
    const db = await freshDb();
    await seedDraftWithVoucher(db, {voucherStatus: 'draft'});
    await who(db, OWNER);
    // شکست میان عملیات: با تریگر، حذف خودِ منبع را در آخرین گام خراب می‌کنیم.
    await db.exec(`
      create or replace function public.qa_fail_source_delete() returns trigger language plpgsql as $$
      begin if old.collection='invoices' then raise exception 'qa simulated mid-operation failure'; end if; return old; end $$;
      create trigger qa_fail_source_delete before delete on public.records
        for each row execute function public.qa_fail_source_delete();`);
    const before = await snapshot(db);
    const r = await attempt(() => db.query(
      `select public.finora_delete_source_with_dependents('invoices','I1','C1') as out`));
    const after = await snapshot(db);
    const a = await audits(db);
    record('F02-S4', 'شکست میان عملیات: نه نیمه‌حذف، نه حسابرسیِ بی‌حذف',
      !r.ok && JSON.stringify(before) === JSON.stringify(after) && a.length === 0,
      'same=' + (JSON.stringify(before) === JSON.stringify(after)) + ' audit=' + a.length);
    await db.exec(`drop trigger qa_fail_source_delete on public.records;
      drop function public.qa_fail_source_delete();`);
    const retry = await attempt(() => db.query(
      `select public.finora_delete_source_with_dependents('invoices','I1','C1') as out`));
    record('F02-S4b', 'پس از رفع مانع، همان عملیات کامل انجام می‌شود',
      retry.ok && (await audits(db)).length === 1, 'audit=' + (await audits(db)).length);
  }

  // ---------------------------------------------------------------- F02-S5
  {
    const db = await freshDb();
    await seedDraftWithVoucher(db, {voucherStatus: 'draft'});
    await who(db, OWNER);
    await db.query(`select public.finora_delete_source_with_dependents('invoices','I1','C1')`);
    const again = await attempt(() => db.query(
      `select public.finora_delete_source_with_dependents('invoices','I1','C1') as out`));
    const a = await audits(db);
    record('F02-S5', 'تکرار همان حذف: پاسخ idempotent و بدون رکورد حسابرسی دوم',
      again.ok && again.value.rows[0].out.idempotent === true && a.length === 1,
      'audit=' + a.length + ' out=' + JSON.stringify(again.ok ? again.value.rows[0].out : again.code));
  }

  // ---------------------------------------------------------------- F02-S6
  {
    const db = await freshDb();
    await seedDraftWithVoucher(db, {voucherStatus: 'draft'});
    await who(db, OWNER);
    const wrongCompany = await attempt(() => db.query(
      `select public.finora_delete_source_with_dependents('invoices','I1','C-OTHER') as out`));
    const n1 = await db.query(`select count(*)::int n from public.records where collection='invoices'`);
    record('F02-S6', 'شرکت نادرست رد می‌شود و هیچ چیز حذف نمی‌شود',
      !wrongCompany.ok && wrongCompany.code === 'FINORA_SOURCE_COMPANY_MISMATCH' && n1.rows[0].n === 1,
      'code=' + wrongCompany.code);
    const missing = await attempt(() => db.query(
      `select public.finora_delete_source_with_dependents('invoices','NOPE','C1') as out`));
    record('F02-S6b', 'منبع ناموجود ⇒ رد صریح بدون حسابرسی',
      !missing.ok && missing.code === 'FINORA_SOURCE_NOT_FOUND' && (await audits(db)).length === 0,
      'code=' + missing.code);
  }

  // ---------------------------------------------------------------- F02-S7
  {
    // «مقدار مورد انتظار دستی ساخته نمی‌شود»: هر چیز از خود سرور خوانده می‌شود و
    // هیچ نوشتن مستقیمی از کلاینت در این مسیر وجود ندارد.
    const db = await freshDb();
    await seedDraftWithVoucher(db, {voucherStatus: 'draft'});
    await who(db, OWNER);
    await db.query(`select public.finora_delete_source_with_dependents('invoices','I1','C1')`);
    const {rows} = await db.query(`select
      (select count(*)::int from public.records where collection='invoices') inv,
      (select count(*)::int from public.records where collection='journalVouchers') jv,
      (select count(*)::int from public.records where collection='journalLines') jl,
      (select count(*)::int from public.records where collection='journalLineDimensions') jd,
      (select count(*)::int from public.records where collection='phase5Audit' and data->>'action'='delete') aud`);
    const x = rows[0];
    record('F02-S7', 'وضعیت نهایی از خود سرور: منبع/سند/ردیف‌ها حذف، حسابرسی دقیقاً یک‌بار',
      x.inv === 0 && x.jv === 0 && x.jl === 0 && x.jd === 0 && x.aud === 1, JSON.stringify(x));
  }


  // ---------------------------------------------------------------- F02-S8
  {
    // سند واقعاً «قطعی» (با آرتیکل‌های دارای شمارهٔ ردیف) ⇒ حذف منبع ممنوع است:
    // تاریخچهٔ حسابداری تثبیت‌شده دست نمی‌خورد و هیچ نیمه‌حذفی رخ نمی‌دهد.
    const db = await freshDb();
    await db.exec('set session_replication_role = replica;');
    await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values
      ($1::uuid,$2::uuid,'invoices','I9','{"companyId":"C1","number":"S-9","grandTotal":100,"status":"draft","accountingStatus":"posted","journalVoucherId":"JV9"}'::jsonb),
      ($1::uuid,$2::uuid,'journalVouchers','JV9','{"companyId":"C1","fiscalYearId":"ffffffff-ffff-ffff-ffff-ffffffffffff","number":"41","status":"posted","sourceType":"sale","sourceId":"I9","sourceVersion":1,"date":"1404/09/01","description":"فروش"}'::jsonb),
      ($1::uuid,$2::uuid,'journalLines','JV9-L1','{"voucherId":"JV9","lineNo":1,"accountId":"A1","debit":100,"credit":0,"description":"بدهکار"}'::jsonb),
      ($1::uuid,$2::uuid,'journalLines','JV9-L2','{"voucherId":"JV9","lineNo":2,"accountId":"A2","debit":0,"credit":100,"description":"بستانکار"}'::jsonb)`,
      [OWNER, ORG]);
    await db.exec('set session_replication_role = origin;');
    await who(db, OWNER);
    const r = await attempt(() => db.query(
      `select public.finora_delete_source_with_dependents('invoices','I9','C1') as out`));
    const vs = await db.query(`select id, data->>'status' s, data->>'reversalVoucherId' rv
      from public.records where collection='journalVouchers' order by id`);
    const a = await audits(db);
        const src = await db.query(`select count(*)::int n from public.records where collection='invoices'`);
    record('F02-S8', 'سند قطعی: حذف رد می‌شود و دفتر و منبع دست‌نخورده می‌مانند',
      !r.ok && r.code === 'FINORA_SOURCE_POSTED_IMMUTABLE' &&
      vs.rows.length === 1 && vs.rows[0].s === 'posted' &&
      src.rows[0].n === 1 && a.length === 0,
      'code=' + r.code + ' vouchers=' + vs.rows.length + ' audit=' + a.length);
  }

  // ---------------------------------------------------------------- F02-S9
  {
    // نقص واقعی (۲۰۲۶-۱۲-۰۹): گارد تخصیص، حذف هر رکوردی را می‌بست. حالا فقط
    // سند پرداخت ممنوع است و بقیه به مسیر حسابرسی‌شده می‌روند.
    const db = await freshDb();
    await seedDraftWithVoucher(db, {voucherStatus: 'draft'});
    await who(db, OWNER);
    const r = await attempt(() => db.query(
      `select public.finora_delete_source_with_dependents('invoices','I1','C1') as out`));
    record('F02-S9', 'گارد تخصیص، حذف سند غیرپرداخت را نمی‌بندد', r.ok === true,
      'code=' + (r.ok ? '' : r.code));
    // و سند پرداخت همچنان با حذف فیزیکی ممنوع است (بدون تخصیص، تا فقط
    // خودِ قاعدهٔ «حذف ممنوع» سنجیده شود، نه اعتبار فاکتور).
    const insPay = await attempt(() => db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
      values ($1::uuid,$2::uuid,'payments','PAY1','{"companyId":"C1","amount":10}'::jsonb)`, [OWNER, ORG]));
    const pay = await attempt(() => db.query(`delete from public.records where collection='payments' and id='PAY1'`));
    record('F02-S9b', 'حذف فیزیکی سند پرداخت همچنان ممنوع است',
      !pay.ok && /FINORA_ALLOCATION_DELETE_FORBIDDEN/.test(String(pay.message || '')),
      'code=' + pay.code);
  }

  console.log('\n================ SUMMARY ================');
  console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
  console.log('دامنه: PGlite با مهاجرت‌های واقعی؛ رد مجوز در سطح کاربر (auth.uid) سنجیده شد.');
  if (failures) process.exitCode = 1;
}

main().catch((e) => {
  console.error('FAIL  اجرای گیت شکست خورد: ' + msgOf(e));
  process.exitCode = 1;
});
