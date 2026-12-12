// ============================================================================
// F03 (بند ۶، بخش زمان اجرا) — «مرجع تصمیم» در مسیر واقعی ثبت منبع.
//
// پیش از این، `finora_posting_lines_for_event` (پروفایل) فقط در پیش‌نمایش و در
// فروش اعمال می‌شد؛ مسیر عمومی `finora_post_source_event` هر حساب و هر مبلغی را
// از کلاینت می‌پذیرفت. این گیت ثابت می‌کند سه گارد تازه **در زمان اجرا** فعالند
// و هر رد شدن، هیچ رکوردی را تغییر نمی‌دهد (حساب‌ها، سند، منبع).
// ============================================================================
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, installProfilesSchema, setSession} from './pgcompat.mjs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const MIGS = [
  '20260929083130_phase3_hardening_atomic_sync_and_ledger_guards.sql',
  '20261206150000_finora_sync_upsert_guard_compatible.sql',
  '20261206000000_finora_atomic_posting_engine.sql',
  '20260929193348_posted_source_immutability_guard.sql',
  '20260929221754_iran_enterprise_financial_controls.sql',
  '20261206140000_finora_birth_not_posted.sql',
  '20261206160000_finora_posting_helper_privileges.sql',
  '20261206170000_finora_post_source_event.sql',
  // مسیر (ب): قطعی‌سازی سند draft پیوندخورده (finora_ledger_replace_lines)
  '20261206190000_finora_source_event_draft_lifecycle.sql',
].map(M);
const F03_RUNTIME = M('20261211020000_finora_post_event_posting_contract.sql');

const U = '11111111-1111-1111-1111-111111111111';
const FY = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

const results = [];
let failures = 0;
function record(id, title, ok, detail = '') {
  results.push({id, title, ok}); if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (detail ? '  [' + String(detail).slice(0, 120) + ']' : ''));
}
const msgOf = (e) => String((e && e.message) || e);
const codeOf = (e) => (msgOf(e).match(/FINORA_[A-Z_]+/) || [''])[0];
async function attempt(fn) {
  try { return {ok: true, value: await fn()}; } catch (e) { return {ok: false, code: codeOf(e), message: msgOf(e)}; }
}

let DB = null;
async function fresh() {
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  await installProfilesSchema(db);
  for (const m of MIGS) await db.exec(m);
  await db.exec(F03_RUNTIME);
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,collection,id,data) values
    ($1,'companies','C1','{}'::jsonb),
    ($1,'fiscalYears',$2,'{"status":"open"}'::jsonb),
    ($1,'accounts','A1','{"companyId":"C1","postingAllowed":true}'::jsonb),
    ($1,'accounts','A2','{"companyId":"C1","postingAllowed":true}'::jsonb),
    ($1,'accounts','A9','{"companyId":"C1","postingAllowed":true}'::jsonb),
    ($1,'postingProfiles','PP1','{"companyId":"C1","kind":"sale","debitAccountId":"A1","creditAccountId":"A2","active":true}'::jsonb),
    ($1,'invoices','I1','{"companyId":"C1","grandTotal":100,"accountingStatus":"draft"}'::jsonb),
    ($1,'invoices','I2','{"companyId":"C1","grandTotal":100,"accountingStatus":"draft","journalVoucherId":"JV-DRAFT"}'::jsonb),
    ($1,'journalVouchers','JV-DRAFT','{"companyId":"C1","status":"draft","number":"9","sourceType":"sale","sourceId":"I2","totalDebit":100,"totalCredit":100}'::jsonb)`,
    [U, FY]);
  await db.exec('set session_replication_role = origin;');
  await setSession(db, {uid: U, license: 'on'});
  return db;
}
const ev = (over = {}) => ({
  companyId: 'C1', fiscalYearId: FY, date: '1405/01/01', description: 'sale',
  postingKind: 'sale', voucherType: 'sale', sourceType: 'sale',
  sourceId: 'I1', sourceVersion: 1, sourceCollection: 'invoices',
  lines: [{accountId: 'A1', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 100}],
  ...over,
});
const post = (db, p) => db.query('select public.finora_post_source_event($1::jsonb) as r', [JSON.stringify(p)]).then((x) => x.rows[0].r);
const cnt = async (db, c) => (await db.query('select count(*)::int c from public.records where collection=$1', [c])).rows[0].c;
const snap = async (db) => ({v: await cnt(db, 'journalVouchers'), l: await cnt(db, 'journalLines'), a: await cnt(db, 'enterpriseAudit')});
const same = (x, y) => x.v === y.v && x.l === y.l && x.a === y.a;
// ← «هیچ نوشتنی» با مقایسهٔ خط پایه سنجیده می‌شود، نه با عدد ثابت.
const untouched = async (db, base) => same(await snap(db), base);

async function main() {
  // ---------------------------------------------------------- R1 مسیر سالم
  {
    const db = await fresh();
    const base = await snap(db);
    const r = await attempt(() => post(db, ev()));
    record('F03-R1', 'رویداد سازگار با پروفایل ثبت می‌شود (دو آرتیکل متعادل)',
      r.ok && r.value.ok === true && (await snap(db)).v === base.v + 1, r.code || 'voucher ok');
  }

  // ---------------------------------------------------------- R2 حساب بیرون از پروفایل
  {
    const db = await fresh();
    const base = await snap(db);
    const r = await attempt(() => post(db, ev({lines: [{accountId: 'A9', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 100}]})));
    record('F03-R2', 'حساب بیرون از پروفایل روی مسیر زمان اجرا رد می‌شود',
      !r.ok && r.code === 'FINORA_ACCOUNT_NOT_IN_PROFILE' && await untouched(db, base), r.code || 'ACCEPTED — شکاف');
  }

  // ---------------------------------------------------------- R3 مبلغ از کلاینت
  {
    const db = await fresh();
    const base = await snap(db);
    const r = await attempt(() => post(db, ev({lines: [{accountId: 'A1', debit: 40, credit: 0}, {accountId: 'A2', debit: 0, credit: 40}]})));
    record('F03-R3', 'مبلغی جز مبلغ منبع سمت سرور رد می‌شود (FINORA_AMOUNT_NOT_AUTHORITATIVE)',
      !r.ok && r.code === 'FINORA_AMOUNT_NOT_AUTHORITATIVE' && await untouched(db, base), r.code || 'ACCEPTED — شکاف');
  }

  // ---------------------------------------------------------- R4 نبود پروفایل
  {
    const db = await fresh();
    const r = await attempt(() => post(db, ev({postingKind: 'purchase', voucherType: 'purchase', sourceType: 'purchase', sourceCollection: 'purchases', sourceId: 'I1'})));
    record('F03-R4', 'نوع بدون پروفایل روی مسیر زمان اجرا رد می‌شود (نه حدس)',
      !r.ok && ['FINORA_POSTING_PROFILE_MISSING', 'FINORA_SOURCE_NOT_FOUND'].includes(r.code), r.code);
  }
  {
    const db = await fresh();
    await db.query(`update public.records set data = data || '{"active":false}'::jsonb where collection='postingProfiles' and id='PP1'`);
    const base = await snap(db);
    const r = await attempt(() => post(db, ev()));
    record('F03-R4b', 'پروفایل غیرفعال مثل نبودن پروفایل است',
      !r.ok && r.code === 'FINORA_POSTING_PROFILE_MISSING' && await untouched(db, base), r.code || 'ACCEPTED — شکاف');
  }

  // ---------------------------------------------------------- R5 دو پروفایل فعال
  {
    const db = await fresh();
    await db.query(`insert into public.records(owner_id,collection,id,data) values($1,'postingProfiles','PP2','{"companyId":"C1","kind":"sale","debitAccountId":"A2","creditAccountId":"A1","active":true}'::jsonb)`, [U]);
    const base = await snap(db);
    const r = await attempt(() => post(db, ev()));
    record('F03-R5', 'دو پروفایل فعال ⇒ FINORA_POSTING_PROFILE_AMBIGUOUS و صفر نوشتن',
      !r.ok && r.code === 'FINORA_POSTING_PROFILE_AMBIGUOUS' && await untouched(db, base), r.code || 'ACCEPTED — شکاف');
  }

  // ---------------------------------------------------------- R6 بی‌نوع
  {
    const db = await fresh();
    const e = ev(); delete e.postingKind; delete e.voucherType;
    const base = await snap(db);
    const r = await attempt(() => post(db, e));
    record('F03-R6', 'پاکت بی‌نوع ⇒ FINORA_POSTING_KIND_REQUIRED',
      !r.ok && r.code === 'FINORA_POSTING_KIND_REQUIRED' && await untouched(db, base), r.code || 'ACCEPTED — شکاف');
  }

  // ---------------------------------------------------------- R7 مبلغ منفی
  {
    const db = await fresh();
    const base = await snap(db);
    const r = await attempt(() => post(db, ev({lines: [{accountId: 'A1', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 100}, {accountId: 'A1', debit: -1, credit: 0}]})));
    record('F03-R7', 'آرتیکل با مبلغ منفی رد می‌شود',
      !r.ok && ['FINORA_ACCOUNT_NOT_IN_PROFILE', 'FINORA_NEGATIVE_AMOUNT', 'FINORA_UNBALANCED', 'FINORA_ZERO_LINE'].includes(r.code)
      && await untouched(db, base), r.code || 'ACCEPTED — شکاف');
  }

  // ---------------------------------------------------------- R8 تکرار سالم idempotent
  {
    const db = await fresh();
    const base = await snap(db);
    const first = await attempt(() => post(db, ev()));
    const again = await attempt(() => post(db, ev()));
    record('F03-R8', 'تکرار همان درخواست idempotent است و سند/حسابرسی تکرار نمی‌شود',
      first.ok && again.ok && again.value.idempotent === true
      && (await snap(db)).v === base.v + 1 && (await snap(db)).a === base.a + 1,
      'vouchers=' + (await snap(db)).v + ' audit=' + (await snap(db)).a);
  }

  // ---------------------------------------------------------- R9 منبع با پیوند draft
  {
    const db = await fresh();
    const base0 = await snap(db);
    const r = await attempt(() => post(db, ev({sourceId: 'I2'})));
    // نتیجهٔ مورد انتظار: همان سند draft به posted می‌رسد و منبع به آن پیوند
    // می‌خورد؛ سند تازه ساخته نمی‌شود.
    const after = await db.query(`select data from public.records where id='JV-DRAFT'`);
    record('F03-R9', 'منبع با پیوند draft همان سند را قطعی می‌کند (پیش از تعیین حساب هم)',
      r.ok && r.value.ok === true && r.value.voucherId === 'JV-DRAFT'
      && after.rows[0].data.status === 'posted' && (await snap(db)).v === base0.v + 0,
      r.code || ('voucher=' + (r.value && r.value.voucherId)));
    const db2 = await fresh();
    const bad = await attempt(() => post(db2, ev({sourceId: 'I2', lines: [{accountId: 'A9', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 100}]})));
    record('F03-R9b', 'همان مسیر با حساب بیرون از پروفایل رد می‌شود و سند draft دست‌نخورده می‌ماند',
      !bad.ok && bad.code === 'FINORA_ACCOUNT_NOT_IN_PROFILE'
      && (await db2.query(`select data from public.records where id='JV-DRAFT'`)).rows[0].data.status === 'draft',
      bad.code || 'ACCEPTED — شکاف');
  }

  console.log('\n================ SUMMARY ================');
  console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
  console.log('دامنه: PGlite با مهاجرت‌های مخزن؛ مسیر زمان اجرای finora_post_source_event.');
  if (failures) process.exitCode = 1;
}
main().catch((e) => { console.error('FAIL  اجرای گیت شکست خورد: ' + msgOf(e)); process.exitCode = 1; });
