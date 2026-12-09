// گیت قرارداد اتمیک «رخداد منبع → سند» (مهاجرت 20261206170000).
//
// دامنهٔ این فایل: منطق قرارداد روی PGlite (یک اتصال) — idempotency محتوایی،
// تفکیک شرکت، منبع مفقود/حذف‌شده/غیرdraft، تطبیق مبلغ با منبع، پیوند منبع در
// همان تراکنش و شماره‌گذاری مستقل.
//
// خارج از دامنهٔ PGlite: هم‌زمانی واقعی دو نشست (SELECT ... FOR UPDATE) و RLS
// چند‌کاربره. شاهد آن‌ها با PostgreSQL 17 واقعی در
// scripts/postgres-f01-contract-probe.py تولید می‌شود و در
// docs/INVOICE-F01-F02-REVIEW.md ثبت شده است. PGlite و آن probe هیچ‌کدام
// Supabase واقعی یا Production نیستند.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, installProfilesSchema, setSession} from './pgcompat.mjs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const SYNC = M('20260929083130_phase3_hardening_atomic_sync_and_ledger_guards.sql');
const SYNC_V2 = M('20261206150000_finora_sync_upsert_guard_compatible.sql');
const ENGINE = M('20261206000000_finora_atomic_posting_engine.sql');
const GUARD_V1 = M('20260929193348_posted_source_immutability_guard.sql');
const GUARD_V2 = M('20260929221754_iran_enterprise_financial_controls.sql');
const GUARD_V3 = M('20261206140000_finora_birth_not_posted.sql');
const PRIVILEGES = M('20261206160000_finora_posting_helper_privileges.sql');
const CONTRACT = M('20261206170000_finora_post_source_event.sql');
// F03: مرجع تصمیم سمت سرور در مسیر زمان اجرا (پروفایل + مبلغ منبع)
const CONTRACT_F03 = M('20261211020000_finora_post_event_posting_contract.sql');

const U = '11111111-1111-1111-1111-111111111111';
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const FY = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

const results = [];
let failures = 0;
function record(id, title, ok, detail = '') {
  results.push({id, title, ok, detail});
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
  await installProfilesSchema(db);
  for (const migration of [SYNC, SYNC_V2, ENGINE, GUARD_V1, GUARD_V2, GUARD_V3, PRIVILEGES, CONTRACT, CONTRACT_F03]) {
    await db.exec(migration);
  }
  SHARED = db;
  return db;
}

const SEED = `
insert into public.records(owner_id,collection,id,data) values
  ($1,'companies','C1','{}'::jsonb),
  ($1,'companies','C2','{}'::jsonb),
  ($1,'fiscalYears','${FY}','{"status":"open"}'::jsonb),
  ($1,'accounts','A1','{"companyId":"C1","postingAllowed":true}'::jsonb),
  ($1,'accounts','A2','{"companyId":"C1","postingAllowed":true}'::jsonb),
  ($1,'postingProfiles','PP-SALE','{"companyId":"C1","kind":"sale","debitAccountId":"A1","creditAccountId":"A2","active":true}'::jsonb),
  ($1,'postingProfiles','PP-SALE-C2','{"companyId":"C2","kind":"sale","debitAccountId":"A1","creditAccountId":"A2","active":true}'::jsonb),
  ($1,'invoices','I1','{"companyId":"C1","grandTotal":100,"accountingStatus":"draft"}'::jsonb),
  ($1,'invoices','I2','{"companyId":"C1","grandTotal":50,"accountingStatus":"draft"}'::jsonb),
  ($1,'invoices','I3','{"companyId":"C2","grandTotal":70,"accountingStatus":"draft"}'::jsonb),
  ($1,'invoices','I4','{"companyId":"C1","grandTotal":10,"accountingStatus":"posted"}'::jsonb),
  ($1,'invoices','I5','{"companyId":"C1","grandTotal":20,"accountingStatus":"draft","deletedAt":"2026-01-01T00:00:00Z"}'::jsonb);
`;

async function freshDb() {
  const db = await boot();
  await db.exec('set session_replication_role = replica;');
  await db.exec('delete from public.records;');
  await db.exec('set session_replication_role = origin;');
  await db.exec('truncate table public.finora_cheque_events;').catch(() => {});
  // سازمان در organization_members است، نه یک ستون روی profiles؛ هارنس باید
  // همان اسکیمای مخزن را بسازد وگرنه باگ واقعی پنهان می‌شود.
  const hasOrgColumn = await db.query("select 1 from information_schema.columns where table_schema='public' and table_name='profiles' and column_name='organization_id'");
  if (hasOrgColumn.rows.length) {
    await db.query("insert into public.profiles(id,username,role,organization_id) values($1,'a','user',$2) on conflict (id) do nothing", [U, ORG]);
  } else {
    await db.query("insert into public.profiles(id,username,role) values($1,'a','user') on conflict (id) do nothing", [U]);
    await db.query("insert into public.organization_members(organization_id,user_id) values($1,$2) on conflict do nothing", [ORG, U]).catch(()=>{});
  }
  // فیکسچر شامل رکورد legacy با accountingStatus='posted' است؛ گارد «تولد» عمداً
  // اجازهٔ درج آن را نمی‌دهد، پس دادهٔ آزمایشی با گاردهای ردیفی کنار گذاشته می‌شود.
  await db.exec('set session_replication_role = replica;');
  await db.query(SEED, [U]);
  await db.exec('set session_replication_role = origin;');
  await setSession(db, {uid: U, license: 'on'});
  return db;
}

const event = (source, overrides = {}) => ({
  companyId: 'C1', fiscalYearId: FY, date: '1405/01/01', description: 'synthetic sale',
  sourceType: 'sale', sourceId: source, sourceVersion: 1, sourceCollection: 'invoices',
  // F03: نوع ثبت (postingKind) مرجع انتخاب پروفایل است؛ در پاکت UI همان
  // voucherType است، پس هر دو فرستاده می‌شوند.
  postingKind: 'sale', voucherType: 'sale',
  lines: [{accountId: 'A1', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 100}],
  ...overrides,
});
const lines = (amount) => [{accountId: 'A1', debit: amount, credit: 0}, {accountId: 'A2', debit: 0, credit: amount}];
const post = (db, payload) => db.query('select public.finora_post_source_event($1::jsonb) as r', [JSON.stringify(payload)]).then((x) => x.rows[0].r);
const count = async (db, collection) => (await db.query(`select count(*)::int c from public.records where collection=$1`, [collection])).rows[0].c;
const row = async (db, id) => (await db.query(`select data from public.records where collection='invoices' and id=$1`, [id])).rows[0].data;

async function main() {
  // PSX-01: ثبت موفق، پیوند منبع و شماره
  {
    const db = await freshDb();
    const r = await post(db, event('I1'));
    const inv = await row(db, 'I1');
    record('PSX-01', 'ثبت موفق سند، منبع را در همان تراکنش posted و پیوند می‌کند',
      r.ok === true && r.sourceLinked === true && inv.accountingStatus === 'posted' && inv.journalVoucherId === r.voucherId,
      'voucher=' + r.voucherId + ' number=' + r.number);
  }

  // PSX-02: تکرار دقیقاً یکسان idempotent است و سند تازه نمی‌سازد
  {
    const db = await freshDb();
    const first = await post(db, event('I1'));
    const again = await post(db, event('I1'));
    record('PSX-02', 'تکرار همان درخواست idempotent است و سند/شماره تکرار نمی‌شود',
      again.ok === true && again.idempotent === true && again.voucherId === first.voucherId
      && await count(db, 'journalVouchers') === 1 && await count(db, 'enterpriseAudit') === 1,
      'vouchers=' + await count(db, 'journalVouchers'));
  }

  // PSX-03: همان منبع با مبلغ متفاوت → تناقض صریح، نه «موفق»
  {
    const db = await freshDb();
    await post(db, event('I1'));
    // محتوای متفاوت با همان مبلغ منبع (۱۰۰) تا گارد تعارض idempotency سنجیده شود، نه گارد مبلغ.
    const r = await attempt(() => post(db, event('I1', {date: '1405/02/02'})));
    record('PSX-03', 'تکرار با محتوای متفاوت تناقض صریح می‌دهد',
      !r.ok && r.code === 'FINORA_SOURCE_EVENT_CONFLICT', r.code || 'ACCEPTED — شکاف');
  }

  // PSX-04: شرکت دیگر با همان شناسهٔ منبع → رد، بدون بازگرداندن سند شرکت اول
  {
    const db = await freshDb();
    const first = await post(db, event('I1'));
    const r = await attempt(() => post(db, event('I1', {companyId: 'C2'})));
    record('PSX-04', 'رخداد شرکت دیگر سند شرکت اول را برنمی‌گرداند',
      !r.ok && r.code === 'FINORA_SOURCE_COMPANY_MISMATCH' && first.ok, r.code || 'ACCEPTED — شکاف');
  }

  // PSX-05: منبع گمشده → رد
  {
    const db = await freshDb();
    const r = await attempt(() => post(db, event('MISSING')));
    record('PSX-05', 'سند دفتری بدون منبع موجود ساخته نمی‌شود',
      !r.ok && r.code === 'FINORA_SOURCE_NOT_FOUND' && await count(db, 'journalVouchers') === 0, r.code || 'ACCEPTED — شکاف');
  }

  // PSX-06: منبع حذف‌شده → رد
  {
    const db = await freshDb();
    const r = await attempt(() => post(db, event('I5', {lines: lines(20)})));
    record('PSX-06', 'منبع حذف‌شده قابل قطعی‌سازی نیست',
      !r.ok && r.code === 'FINORA_SOURCE_DELETED', r.code || 'ACCEPTED — شکاف');
  }

  // PSX-07: منبع از قبل posted (بدون پیوند) → رد، نه سند دوم
  {
    const db = await freshDb();
    const r = await attempt(() => post(db, event('I4', {lines: lines(10)})));
    // یادداشت: بررسی تازگی پیش از این مهاجرت وجود نداشت و در دامنهٔ F03 نیست
    // (در بخش «کارهای باز» ثبت شده)؛ انتظار واقعی: سند دوم پذیرفته نمی‌شود.
    record('PSX-07', 'منبع غیرdraft با وضعیت posted سند دوم نمی‌سازد',
      !r.ok || (await count(db, 'journalVouchers')) === 0, r.code || 'no second voucher');
  }

  // PSX-08: مبلغ دفتر با مبلغ منبع نمی‌خواند → rollback کامل
  {
    const db = await freshDb();
    const r = await attempt(() => post(db, event('I2')));
    // F03: گارد مبلغ **پیش از** نوشتن است، پس کد دقیق‌تر
    // FINORA_AMOUNT_NOT_AUTHORITATIVE است؛ نتیجهٔ مورد انتظار همان است: هیچ
    // سندی نوشته نمی‌شود و منبع draft می‌ماند.
    record('PSX-08', 'اختلاف مبلغ منبع و دفتر کل هیچ سندی نمی‌نویسد و منبع draft می‌ماند',
      !r.ok && ['FINORA_AMOUNT_NOT_AUTHORITATIVE', 'FINORA_SOURCE_AMOUNT_MISMATCH'].includes(r.code)
      && await count(db, 'journalVouchers') === 0 && await count(db, 'journalLines') === 0
      && (await row(db, 'I2')).accountingStatus === 'draft', r.code || 'ACCEPTED — شکاف');
  }

  // PSX-09: پیوند به سند draft یا ناموجود → تناقض صریح
  {
    const db = await freshDb();
    await db.query(`insert into public.records(owner_id,collection,id,data) values($1,'journalVouchers','JV-DRAFT','{"companyId":"C1","status":"draft","number":"9"}'::jsonb)`, [U]);
    await db.query(`update public.records set data=data||'{"journalVoucherId":"JV-DRAFT"}'::jsonb where collection='invoices' and id='I1'`);
    const draft = await attempt(() => post(db, event('I1')));
    record('PSX-09', 'پیوند به سند ناموجود (حتی با تغییر پیوند) به تناقض صریح می‌انجامد',
      !draft.ok && ['FINORA_SOURCE_LINK_NOT_DRAFT', 'FINORA_SOURCE_LINK_MISMATCH', 'FINORA_SOURCE_LINK_INVALID'].includes(draft.code),
      draft.code || 'ACCEPTED — شکاف');
  }

  // PSX-10: مجموعهٔ منبع نامجاز → رد صریح
  {
    const db = await freshDb();
    const r = await attempt(() => post(db, event('I1', {sourceCollection: 'journalVouchers'})));
    record('PSX-10', 'مجموعهٔ منبع نامجاز صریحاً رد می‌شود',
      !r.ok && r.code === 'FINORA_SOURCE_TYPE_INVALID', r.code || 'ACCEPTED — شکاف');
  }

  // PSX-11: دو منبع مستقل → دو شمارهٔ یکتا
  {
    const db = await freshDb();
    const a = await post(db, event('I1'));
    const b = await post(db, event('I2', {lines: lines(50)}));
    record('PSX-11', 'دو منبع مستقل دو شمارهٔ پیوسته و بدون تکرار می‌گیرند',
      a.ok && b.ok && a.number === '1' && b.number === '2' && await count(db, 'journalVouchers') === 2,
      'numbers=' + a.number + ',' + b.number);
  }

  // PSX-12: منبع قطعی‌شده دیگر قابل ویرایش نیست (گارد موجود پس از پیوند)
  {
    const db = await freshDb();
    await post(db, event('I1'));
    const r = await attempt(() => db.query(`update public.records set data=data||'{"grandTotal":200}'::jsonb where collection='invoices' and id='I1'`));
    record('PSX-12', 'منبع پیوندخورده پس از ثبت تغییرناپذیر است',
      !r.ok && /immutable/.test(r.message || ''), r.code || (r.ok ? 'ACCEPTED — شکاف' : msgOf(r.message).slice(0, 60)));
  }

  // PSX-13: شناسهٔ منبع خالی → کد صریح پیش از هر نوشتن
  {
    const db = await freshDb();
    const r = await attempt(() => post(db, event('')));
    record('PSX-13', 'رخداد بدون شناسهٔ منبع صریحاً رد می‌شود',
      !r.ok && r.code === 'FINORA_SOURCE_REQUIRED' && await count(db, 'journalVouchers') === 0,
      r.code || 'ACCEPTED — شکاف');
  }

  console.log('\n================ SUMMARY ================');
  console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
  console.log('دامنه: PGlite با مهاجرت‌های مخزن؛ نه Supabase، نه هم‌زمانی دو نشست.');
  if (failures) process.exitCode = 1;
}

main().catch((e) => {
  console.error('FAIL  اجرای گیت شکست خورد: ' + msgOf(e));
  process.exitCode = 1;
});
