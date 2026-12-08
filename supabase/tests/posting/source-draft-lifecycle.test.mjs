// گیت چرخهٔ عمر سند پیش‌نویس متصل به منبع (F02) — مهاجرت پیشنهادی 20261206190000.
//
// هدف: «وجود journalVoucherId به‌تنهایی قطعی نیست». سند draft معتبر باید
// قابل ویرایش و سپس قابل قطعی‌سازی باشد، بدون ساخت سند تازه و بدون بازنویسی
// تاریخچهٔ posted. همهٔ مسیرهای رد باید صریح و بدون نوشتن نیمه‌کاره باشند.
//
// دامنه: PGlite (یک اتصال). هم‌زمانی دو نشست و RLS واقعی این‌جا سنجیده نمی‌شوند؛
// شاهد آن‌ها در scripts/postgres-f01-contract-probe.py روی PostgreSQL 17 است.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, setSession} from './pgcompat.mjs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const SYNC = M('20260929083130_phase3_hardening_atomic_sync_and_ledger_guards.sql');
const ENGINE = M('20261206000000_finora_atomic_posting_engine.sql');
const GUARD_V1 = M('20260929193348_posted_source_immutability_guard.sql');
const GUARD_V2 = M('20260929221754_iran_enterprise_financial_controls.sql');
const GUARD_V3 = M('20261206140000_finora_birth_not_posted.sql');
const PRIVILEGES = M('20261206160000_finora_posting_helper_privileges.sql');
const CONTRACT = M('20261206170000_finora_post_source_event.sql');
const LIFECYCLE = M('20261206190000_finora_source_event_draft_lifecycle.sql');

const U = '11111111-1111-1111-1111-111111111111';
const FY = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

const results = [];
let failures = 0;
function record(id, title, ok, detail = '') {
  results.push({id, title, ok});
  if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (detail ? '  [' + String(detail).slice(0, 110) + ']' : ''));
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
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  for (const m of [SYNC, ENGINE, GUARD_V1, GUARD_V2, GUARD_V3, PRIVILEGES, CONTRACT, LIFECYCLE]) await db.exec(m);
  SHARED = db;
  return db;
}

async function freshDb() {
  const db = await boot();
  await db.exec('set session_replication_role = replica; delete from public.records; set session_replication_role = origin;');
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,collection,id,data) values
    ($1,'companies','C1','{}'::jsonb),
    ($1,'companies','C2','{}'::jsonb),
    ($1,'fiscalYears','${FY}','{"status":"open"}'::jsonb),
    ($1,'accounts','A1','{"companyId":"C1","postingAllowed":true}'::jsonb),
    ($1,'accounts','A2','{"companyId":"C1","postingAllowed":true}'::jsonb),
    ($1,'accounts','A3','{"companyId":"C1","postingAllowed":true}'::jsonb),
    ($1,'invoices','I1','{"companyId":"C1","grandTotal":100,"accountingStatus":"draft","accountingVersion":1}'::jsonb),
    ($1,'invoices','I2','{"companyId":"C1","grandTotal":100,"accountingStatus":"draft","accountingVersion":1,"journalVoucherId":"JV-DRAFT"}'::jsonb),
    ($1,'invoices','I3','{"companyId":"C1","grandTotal":100,"accountingStatus":"posted","accountingVersion":2,"journalVoucherId":"JV-POSTED"}'::jsonb),
    ($1,'invoices','I4','{"companyId":"C1","grandTotal":100,"accountingStatus":"draft","accountingVersion":1,"journalVoucherId":"JV-OTHER-CO"}'::jsonb),
    ($1,'journalVouchers','JV-DRAFT','{"companyId":"C1","fiscalYearId":"${FY}","number":"41","status":"draft","sourceType":"sale","sourceId":"I2","sourceVersion":1,"totalDebit":100,"totalCredit":100}'::jsonb),
    ($1,'journalLines','JL-D1','{"companyId":"C1","voucherId":"JV-DRAFT","lineNo":1,"accountId":"A1","debit":100,"credit":0}'::jsonb),
    ($1,'journalLines','JL-D2','{"companyId":"C1","voucherId":"JV-DRAFT","lineNo":2,"accountId":"A2","debit":0,"credit":100}'::jsonb),
    ($1,'journalVouchers','JV-POSTED','{"companyId":"C1","fiscalYearId":"${FY}","number":"42","status":"posted","sourceType":"sale","sourceId":"I3","sourceVersion":2,"totalDebit":100,"totalCredit":100}'::jsonb),
    ($1,'journalVouchers','JV-OTHER-CO','{"companyId":"C2","fiscalYearId":"${FY}","number":"43","status":"draft","sourceType":"sale","sourceId":"I4","sourceVersion":1}'::jsonb)`, [U]);
  await db.exec('set session_replication_role = origin;');
  await setSession(db, {uid: U, license: 'on'});
  return db;
}

const lines = (amount) => [{accountId: 'A1', debit: amount, credit: 0}, {accountId: 'A2', debit: 0, credit: amount}];
const event = (source, overrides = {}) => ({
  companyId: 'C1', fiscalYearId: FY, date: '1405/01/01', description: 'synthetic sale',
  sourceType: 'sale', sourceId: source, sourceVersion: 1, sourceCollection: 'invoices',
  lines: lines(100), ...overrides,
});
const call = (db, fn, payload) => db.query(`select public.${fn}($1::jsonb) as r`, [JSON.stringify(payload)]).then((x) => x.rows[0].r);
const post = (db, p) => call(db, 'finora_post_source_event', p);
const update = (db, p) => call(db, 'finora_update_source_event', p);
const invoice = async (db, id) => (await db.query('select data from public.records where collection=$1 and id=$2', ['invoices', id])).rows[0].data;
const voucher = async (db, id) => (await db.query('select data from public.records where collection=$1 and id=$2', ['journalVouchers', id])).rows[0]?.data;
const lineRows = async (db, vid) => (await db.query("select data from public.records where collection='journalLines' and data->>'voucherId'=$1 order by (data->>'lineNo')::int", [vid])).rows.map((r) => r.data);
const voucherCount = async (db) => (await db.query("select count(*)::int c from public.records where collection='journalVouchers'")).rows[0].c;

async function main() {
  // F02-01: ویرایش پیش‌نویس متصل، آرتیکل‌ها را جایگزین و جمع را به‌روز می‌کند
  {
    const db = await freshDb();
    const r = await update(db, event('I2', {lines: lines(250)}));
    const v = await voucher(db, 'JV-DRAFT');
    const ls = await lineRows(db, 'JV-DRAFT');
    record('F02-01', 'ویرایش پیش‌نویس متصل، آرتیکل‌ها و جمع سند را اتمیک به‌روز می‌کند',
      r.ok && r.edited && v.totalDebit === 250 && v.status === 'draft' && ls.length === 2 && ls[0].debit === 250,
      'status=' + v.status + ' debit=' + v.totalDebit);
  }

  // F02-02: ویرایش، پیوند و وضعیت منبع را دست نمی‌زند و نسخه را بالا می‌برد
  {
    const db = await freshDb();
    await update(db, event('I2', {lines: lines(250), sourceData: {note: 'edited'}}));
    const inv = await invoice(db, 'I2');
    record('F02-02', 'ویرایش منبع، مقدار، پیوند و وضعیت draft را حفظ و accountingVersion را بالا می‌برد',
      inv.accountingStatus === 'draft' && inv.journalVoucherId === 'JV-DRAFT' && inv.note === 'edited' && inv.accountingVersion === 2,
      'version=' + inv.accountingVersion);
  }

  // F02-03: قطعی‌سازی، همان سند پیش‌نویس را posted می‌کند، نه سند تازه
  {
    const db = await freshDb();
    const before = await voucherCount(db);
    const r = await post(db, event('I2'));
    const after = await voucherCount(db);
    const v = await voucher(db, 'JV-DRAFT');
    const inv = await invoice(db, 'I2');
    record('F02-03', 'قطعی‌سازی پیش‌نویس متصل همان سند را posted می‌کند (بدون سند تازه)',
      r.ok && r.fromDraft === true && r.voucherId === 'JV-DRAFT' && before === after && v.status === 'posted'
      && inv.accountingStatus === 'posted' && inv.journalVoucherId === 'JV-DRAFT',
      'vouchers ' + before + '->' + after + ' number=' + r.number);
  }

  // F02-04: آرتیکل‌ها در قطعی‌سازی از درخواست پذیرفته و اعتبارسنجی می‌شوند
  {
    const db = await freshDb();
    const r = await post(db, event('I2', {lines: lines(100)}));
    const ls = await lineRows(db, 'JV-DRAFT');
    record('F02-04', 'آرتیکل‌های قطعی‌سازی معتبر و بدون تکرار ساخته می‌شوند',
      r.ok && ls.length === 2 && ls.every((l) => l.accountId && l.debit + l.credit === 100), 'lines=' + ls.length);
  }

  // F02-05: سند posted متصل قابل ویرایش نیست (تاریخچه بازنویسی نمی‌شود)
  {
    const db = await freshDb();
    const r = await attempt(() => update(db, event('I3', {lines: lines(300)})));
    record('F02-05', 'ویرایش منبعِ قطعی‌شده صریحاً رد می‌شود',
      !r.ok && ['FINORA_SOURCE_NOT_DRAFT', 'FINORA_SOURCE_LINK_NOT_DRAFT'].includes(r.code), r.code || 'ACCEPTED — شکاف');
  }

  // F02-06: تلاش برای جابه‌جایی پیوند رد می‌شود
  {
    const db = await freshDb();
    const r = await attempt(() => update(db, event('I2', {lines: lines(100), voucherId: 'JV-OTHER-CO'})));
    record('F02-06', 'تغییر پیوند سند در ویرایش رد می‌شود',
      !r.ok && r.code === 'FINORA_SOURCE_LINK_CHANGE', r.code || 'ACCEPTED — شکاف');
  }

  // F02-07: پیوند به سند شرکت دیگر رد می‌شود
  {
    const db = await freshDb();
    const r = await attempt(() => update(db, event('I4', {lines: lines(100)})));
    record('F02-07', 'پیوند به سند شرکت دیگر رد می‌شود',
      !r.ok && r.code === 'FINORA_SOURCE_COMPANY_MISMATCH', r.code || 'ACCEPTED — شکاف');
  }

  // F02-08: منبع بدون پیوند در مسیر ویرایش رد می‌شود (ویرایش ≠ ثبت)
  {
    const db = await freshDb();
    const r = await attempt(() => update(db, event('I1', {lines: lines(100)})));
    record('F02-08', 'ویرایش منبع بی‌پیوند رد می‌شود و سند نمی‌سازد',
      !r.ok && r.code === 'FINORA_SOURCE_LINK_REQUIRED' && await voucherCount(db) === 3, r.code || 'ACCEPTED — شکاف');
  }

  // F02-09: نسخهٔ مورد انتظار کهنه ⇒ تعارض، بدون نوشتن
  {
    const db = await freshDb();
    const r = await attempt(() => update(db, event('I2', {lines: lines(250), sourceVersion: 9})));
    const v = await voucher(db, 'JV-DRAFT');
    record('F02-09', 'نسخهٔ کهنه تعارض می‌دهد و سند دست نمی‌خورد',
      !r.ok && r.code === 'FINORA_VERSION_CONFLICT' && v.totalDebit === 100, r.code || 'ACCEPTED — شکاف');
  }

  // F02-10: آرتیکل نامعتبر/ناتوازن ⇒ هیچ تغییری در سند و آرتیکل‌ها
  {
    const db = await freshDb();
    const r = await attempt(() => update(db, event('I2', {lines: [{accountId: 'A1', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 90}]})));
    const v = await voucher(db, 'JV-DRAFT');
    const ls = await lineRows(db, 'JV-DRAFT');
    record('F02-10', 'آرتیکل ناتوازن کل ویرایش را rollback می‌کند',
      !r.ok && r.code === 'FINORA_UNBALANCED' && v.totalDebit === 100 && ls.length === 2 && ls[0].debit === 100, r.code || 'ACCEPTED — شکاف');
  }

  // F02-11: پس از قطعی‌سازی، تکرار همان درخواست idempotent است
  {
    const db = await freshDb();
    const first = await post(db, event('I2'));
    const again = await post(db, event('I2'));
    record('F02-11', 'تکرار پس از قطعی‌سازی idempotent است و سند دوم نمی‌سازد',
      first.ok && again.idempotent === true && again.voucherId === first.voucherId && await voucherCount(db) === 3,
      'vouchers=' + await voucherCount(db));
  }

  // F02-12: ویرایش پس از قطعی‌سازی رد می‌شود (قفل منبع)
  {
    const db = await freshDb();
    await post(db, event('I2'));
    const r = await attempt(() => update(db, event('I2', {lines: lines(120)})));
    record('F02-12', 'پس از قطعی‌سازی، ویرایش منبع رد می‌شود',
      !r.ok && r.code === 'FINORA_SOURCE_NOT_DRAFT', r.code || 'ACCEPTED — شکاف');
  }

  // F02-13: سند posted بدون آرتیکل/با پیوند نامعتبر در مسیر ثبت رد می‌شود
  {
    const db = await freshDb();
    const r = await attempt(() => post(db, event('I4')));
    record('F02-13', 'پیوند به سند draft شرکت دیگر در مسیر ثبت رد می‌شود',
      !r.ok && r.code === 'FINORA_SOURCE_COMPANY_MISMATCH' && (await voucher(db, 'JV-OTHER-CO')).status === 'draft',
      r.code || 'ACCEPTED — شکاف');
  }

  // F02-16: تابع جایگزینی آرتیکل فقط برای draft است (کد صریح برای سند قطعی)
  {
    const db = await freshDb();
    const r = await attempt(() => db.query('select public.finora_ledger_replace_lines($1,$2,$3,$4::jsonb)', [U, 'C1', 'JV-POSTED', JSON.stringify(lines(10))]));
    record('F02-16', 'جایگزینی آرتیکل سند قطعی با کد صریح رد می‌شود',
      !r.ok && r.code === 'FINORA_VOUCHER_NOT_DRAFT', r.code || 'ACCEPTED — شکاف');
  }

  // F02-15: پیوندی که به منبع دیگری اشاره می‌کند در مسیر ثبت رد می‌شود
  {
    const db = await freshDb();
    await db.exec('set session_replication_role = replica;');
    await db.query(`insert into public.records(owner_id,collection,id,data) values
      ($1,'invoices','I6','{"companyId":"C1","grandTotal":80,"accountingStatus":"draft","accountingVersion":1,"journalVoucherId":"JV-FOREIGN"}'::jsonb),
      ($1,'journalVouchers','JV-FOREIGN','{"companyId":"C1","fiscalYearId":"${FY}","number":"45","status":"draft","sourceType":"sale","sourceId":"OTHER-INVOICE","sourceVersion":1}'::jsonb)`, [U]);
    await db.exec('set session_replication_role = origin;');
    const r = await attempt(() => post(db, event('I6', {lines: lines(80)})));
    record('F02-15', 'پیوند به سندی که منبع دیگری را نشان می‌دهد رد می‌شود',
      !r.ok && r.code === 'FINORA_SOURCE_LINK_MISMATCH', r.code || 'ACCEPTED — شکاف');
  }

  // F02-14: دو منبع پیش‌نویس مستقل، دو سند و شمارهٔ خودشان را حفظ می‌کنند
  {
    const db = await freshDb();
    await db.exec('set session_replication_role = replica;');
    await db.query(`insert into public.records(owner_id,collection,id,data) values
      ($1,'invoices','I5','{"companyId":"C1","grandTotal":60,"accountingStatus":"draft","accountingVersion":1,"journalVoucherId":"JV-D2"}'::jsonb),
      ($1,'journalVouchers','JV-D2','{"companyId":"C1","fiscalYearId":"${FY}","number":"44","status":"draft","sourceType":"sale","sourceId":"I5","sourceVersion":1}'::jsonb)`, [U]);
    await db.exec('set session_replication_role = origin;');
    const a = await post(db, event('I2'));
    const b = await post(db, event('I5', {lines: lines(60)}));
    record('F02-14', 'دو پیش‌نویس مستقل با شمارهٔ خودشان قطعی می‌شوند',
      a.ok && b.ok && a.number === '41' && b.number === '44' && a.voucherId !== b.voucherId,
      'numbers=' + a.number + ',' + b.number);
  }

  console.log('\n================ SUMMARY ================');
  console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
  console.log('دامنه: PGlite؛ هم‌زمانی و RLS واقعی در probe پستگرس سنجیده می‌شود.');
  if (failures) process.exitCode = 1;
}

main().catch((e) => {
  console.error('FAIL  اجرای گیت شکست خورد: ' + msgOf(e));
  process.exitCode = 1;
});
