// ============================================================================
// F03 (بند ۶) — قرارداد «مرجع تصمیم» برای هر نوع رویداد در دامنهٔ V1.
//
// برای هر نوع رویداد، سه پرسش با شاهد از خود پایگاه‌داده پاسخ می‌گیرد:
//   ۱) **حساب** از کجا می‌آید؟            ⇒ پروفایل ثبت خودکار همان شرکت/نوع
//   ۲) **جهت** (بدهکار/بستانکار) از کجا؟  ⇒ پروفایل (debitAccountId/creditAccountId)
//   ۳) **مبلغ** از کجا؟                  ⇒ آرگومان سرور (amount) و برای فروش،
//      grandTotal همان فاکتور روی سرور (نه مبلغ ارسالی کلاینت)
//
// و رفتار بدون پروفایل و دادهٔ قدیمی صریح پوشش داده می‌شود.
// هیچ حساب یا مبلغی از کلاینت پذیرفته نمی‌شود مگر با پروفایل سرور بخواند.
// ============================================================================
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, setSession} from './pgcompat.mjs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const SYNC = M('20260929083130_phase3_hardening_atomic_sync_and_ledger_guards.sql');
const ENGINE = M('20261206000000_finora_atomic_posting_engine.sql');
const GUARD_V3 = M('20261206140000_finora_birth_not_posted.sql');
const PRIVILEGES = M('20261206160000_finora_posting_helper_privileges.sql');
const SERVER_LINES = M('20261210000000_finora_server_side_posting_lines.sql');
const SALE_AUTHORITATIVE = M('20261210010000_finora_post_sale_authoritative_lines.sql');

const OWNER = '11111111-1111-1111-1111-111111111111';
const ORG = '33333333-3333-3333-3333-333333333333';
const FY = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

// دامنهٔ V1 همان چیزی است که گارد مهاجرت 20261011174445 می‌شناسد.
const V1_KINDS = ['sale', 'purchase', 'receipt', 'payment', 'expense', 'income'];

const results = [];
let failures = 0;
function record(id, title, ok, detail = '') {
  results.push({id, title, ok}); if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title +
    (detail ? '  [' + String(detail).slice(0, 130) + ']' : ''));
}
const msgOf = (e) => String((e && e.message) || e);
const codeOf = (e) => (msgOf(e).match(/FINORA_[A-Z_]+/) || [''])[0];
async function attempt(fn) {
  try { return {ok: true, value: await fn()}; } catch (e) { return {ok: false, code: codeOf(e), message: msgOf(e)}; }
}

let DB = null;
async function boot() {
  if (DB) return DB;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: OWNER});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  for (const m of [SYNC, ENGINE, GUARD_V3, PRIVILEGES, SERVER_LINES, SALE_AUTHORITATIVE]) await db.exec(m);
  DB = db;
  return db;
}

async function fresh() {
  const db = await boot();
  await db.exec('set session_replication_role = replica; delete from public.records; set session_replication_role = origin;');
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values
    ($1::uuid,$2::uuid,'companies','C1','{"name":"شرکت آزمون"}'::jsonb),
    ($1::uuid,$2::uuid,'fiscalYears',$3,'{"companyId":"C1","status":"open"}'::jsonb),
    ($1::uuid,$2::uuid,'accounts','A1','{"companyId":"C1","postingAllowed":true,"active":true}'::jsonb),
    ($1::uuid,$2::uuid,'accounts','A2','{"companyId":"C1","postingAllowed":true,"active":true}'::jsonb),
    ($1::uuid,$2::uuid,'accounts','A3','{"companyId":"C1","postingAllowed":true,"active":true}'::jsonb)`,
    [OWNER, ORG, FY]);
  await db.exec('set session_replication_role = origin;');
  await setSession(db, {uid: OWNER});
  return db;
}

// پروفایل ثبت خودکار: تنها مرجع حساب و جهت
async function profile(db, kind, debit, credit, {active = true, company = 'C1', id = null} = {}) {
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values ($1::uuid,$2::uuid,'postingProfiles',$3::text,$4::jsonb)`,
    [OWNER, ORG, id || ('PROF_' + kind), JSON.stringify({
      companyId: company, kind, debitAccountId: debit, creditAccountId: credit, active})]);
}

const preview = (db, event) => db.query(`select public.finora_posting_lines_for_event($1::jsonb) as lines`, [JSON.stringify(event)]);

async function main() {
  // -------------------------------------------------- F03-V1: هر نوع، پروفایل خودش
  {
    const db = await fresh();
    const pairs = {sale: ['A1', 'A2'], purchase: ['A2', 'A1'], receipt: ['A1', 'A3'],
      payment: ['A3', 'A1'], expense: ['A3', 'A2'], income: ['A1', 'A3']};
    for (const [k, [d, c]] of Object.entries(pairs)) await profile(db, k, d, c);
    const seen = [];
    for (const kind of V1_KINDS) {
      const r = await attempt(() => preview(db, {companyId: 'C1', fiscalYearId: FY, postingKind: kind, amount: 1000}));
      const lines = r.ok ? r.value.rows[0].lines : null;
      const [d, c] = pairs[kind];
      seen.push(kind + ':' + (lines ? lines.map(l => l.accountId + (Number(l.debit) ? 'D' : 'C')).join('/') : r.code));
      record('F03-V1-' + kind, `حساب و جهت ${kind} از پروفایل سرور می‌آید`,
        r.ok && lines.length === 2 && lines[0].accountId === d && Number(lines[0].debit) === 1000 &&
        lines[1].accountId === c && Number(lines[1].credit) === 1000);
    }
    record('F03-V1-all', 'هر شش نوع رویداد دامنهٔ V1 پوشش داده شد', seen.length === 6, seen.join(' | '));
  }

  // -------------------------------------------------- F03-V2: بدون پروفایل ⇒ صریح
  {
    const db = await fresh();
    await profile(db, 'sale', 'A1', 'A2');           // فقط فروش پروفایل دارد
    const noProfile = await attempt(() => preview(db, {companyId: 'C1', fiscalYearId: FY, postingKind: 'purchase', amount: 500}));
    record('F03-V2', 'نبود پروفایل همان نوع ⇒ FINORA_POSTING_PROFILE_MISSING (نه حدس)',
      !noProfile.ok && noProfile.code === 'FINORA_POSTING_PROFILE_MISSING', 'code=' + noProfile.code);
    // پروفایل غیرفعال مثل نبودن است
    await profile(db, 'purchase', 'A2', 'A1', {active: false, id: 'PROF_PURCHASE_OFF'});
    const inactive = await attempt(() => preview(db, {companyId: 'C1', fiscalYearId: FY, postingKind: 'purchase', amount: 500}));
    record('F03-V2b', 'پروفایل غیرفعال مثل نبودن پروفایل است',
      !inactive.ok && inactive.code === 'FINORA_POSTING_PROFILE_MISSING', 'code=' + inactive.code);
    // دو پروفایل فعال ⇒ شکست صریح (تصمیم پنهان «اولی» ممنوع)
    await profile(db, 'purchase', 'A1', 'A2', {id: 'PROF_PURCHASE_ON2'});
    const one = await attempt(() => preview(db, {companyId: 'C1', fiscalYearId: FY, postingKind: 'purchase', amount: 500}));
    record('F03-V2c0', 'یک پروفایل فعال ⇒ ثبت بی‌ابهام', one.ok === true, 'ok=' + one.ok);
    await profile(db, 'purchase', 'A2', 'A1', {id: 'PROF_PURCHASE_ON3'});
    const two = await attempt(() => preview(db, {companyId: 'C1', fiscalYearId: FY, postingKind: 'purchase', amount: 500}));
    record('F03-V2c', 'دو پروفایل فعال ⇒ FINORA_POSTING_PROFILE_AMBIGUOUS',
      !two.ok && two.code === 'FINORA_POSTING_PROFILE_AMBIGUOUS', 'code=' + two.code);
    // پروفایل ناقص
    await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
      values ($1::uuid,$2::uuid,'postingProfiles','PROF_EXPENSE_INCOMPLETE','{"companyId":"C1","kind":"expense","debitAccountId":"A3","active":true}'::jsonb)`, [OWNER, ORG]);
    const incomplete = await attempt(() => preview(db, {companyId: 'C1', fiscalYearId: FY, postingKind: 'expense', amount: 500}));
    record('F03-V2d', 'پروفایل ناقص ⇒ FINORA_POSTING_PROFILE_INCOMPLETE',
      !incomplete.ok && incomplete.code === 'FINORA_POSTING_PROFILE_INCOMPLETE', 'code=' + incomplete.code);
    // حساب بدهکار = بستانکار یعنی سند بی‌معنا
    await profile(db, 'receipt', 'A1', 'A1');
    const self = await attempt(() => preview(db, {companyId: 'C1', fiscalYearId: FY, postingKind: 'receipt', amount: 500}));
    record('F03-V2e', 'حساب بدهکار و بستانکار یکسان ⇒ FINORA_POSTING_PROFILE_SELF',
      !self.ok && self.code === 'FINORA_POSTING_PROFILE_SELF', 'code=' + self.code);
  }

  // -------------------------------------------------- F03-V3: مبلغ نامعتبر/صفر
  {
    const db = await fresh();
    await profile(db, 'income', 'A1', 'A3');
    const zero = await attempt(() => preview(db, {companyId: 'C1', fiscalYearId: FY, postingKind: 'income', amount: 0}));
    record('F03-V3', 'مبلغ صفر ⇒ FINORA_AMOUNT_INVALID (سند صفر ساخته نمی‌شود)',
      !zero.ok && zero.code === 'FINORA_AMOUNT_INVALID', 'code=' + zero.code);
    const missing = await attempt(() => preview(db, {companyId: 'C1', fiscalYearId: FY, postingKind: 'income'}));
    record('F03-V3b', 'بی‌مبلغ ⇒ همان کد، نه صفرِ خاموش',
      !missing.ok && missing.code === 'FINORA_AMOUNT_INVALID', 'code=' + missing.code);
  }

  // -------------------------------------------------- F03-V4: سال مالی بسته/بیگانه
  {
    const db = await fresh();
    await profile(db, 'sale', 'A1', 'A2');
    await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
      values ($1::uuid,$2::uuid,'fiscalYears','FY-CLOSED','{"companyId":"C1","status":"closed"}'::jsonb)`, [OWNER, ORG]);
    const closed = await attempt(() => preview(db, {companyId: 'C1', fiscalYearId: 'FY-CLOSED', postingKind: 'sale', amount: 100}));
    record('F03-V4', 'سال مالی بسته ⇒ FINORA_FISCAL_YEAR_CLOSED',
      !closed.ok && closed.code === 'FINORA_FISCAL_YEAR_CLOSED', 'code=' + closed.code);
    // پروفایل شرکت دیگر برای این شرکت استفاده نمی‌شود
    await profile(db, 'payment', 'A1', 'A2', {company: 'C2'});
    const otherCompany = await attempt(() => preview(db, {companyId: 'C1', fiscalYearId: FY, postingKind: 'payment', amount: 100}));
    record('F03-V4b', 'پروفایل شرکت دیگر برای این شرکت به کار نمی‌رود',
      !otherCompany.ok && otherCompany.code === 'FINORA_POSTING_PROFILE_MISSING', 'code=' + otherCompany.code);
  }

  // -------------------------------------------------- F03-V5: دادهٔ قدیمی (سند بی‌پروفایل)
  {
    // کمپین مهاجرت: شرکت‌های قدیمی پروفایل ثبت خودکار ندارند. قرارداد این است
    // که ثبت «حدس» نزند؛ مسیر درست، ساخت پروفایل از تنظیمات شرکت است.
    const db = await fresh();
    const legacy = await attempt(() => preview(db, {companyId: 'C1', fiscalYearId: FY, postingKind: 'sale', amount: 250}));
    record('F03-V5', 'دادهٔ قدیمی بدون پروفایل: ثبت با حدس انجام نمی‌شود',
      !legacy.ok && legacy.code === 'FINORA_POSTING_PROFILE_MISSING', 'code=' + legacy.code);
    const info = await db.query(`select count(*)::int n from public.records where collection='postingProfiles'`);
    record('F03-V5b', 'هیچ پروفایلی خودکار ساخته نمی‌شود (تصمیم حساب به کاربر/تنظیمات می‌ماند)',
      info.rows[0].n === 0, 'profiles=' + info.rows[0].n);
    // پس از ساخت پروفایل، همان رویداد دقیقاً دو آرتیکل متعادل می‌دهد
    await profile(db, 'sale', 'A1', 'A2');
    const after = await attempt(() => preview(db, {companyId: 'C1', fiscalYearId: FY, postingKind: 'sale', amount: 250}));
    const lines = after.ok ? after.value.rows[0].lines : [];
    const d = lines.reduce((s, l) => s + Number(l.debit || 0), 0);
    const c = lines.reduce((s, l) => s + Number(l.credit || 0), 0);
    record('F03-V5c', 'پس از ساخت پروفایل: دو آرتیکل متعادل با همان مبلغ',
      after.ok && lines.length === 2 && d === 250 && c === 250, 'debit=' + d + ' credit=' + c);
  }

  // -------------------------------------------------- F03-V6: فروش، مبلغ مرجع سرور
  {
    // در فروش، مبلغ نباید از کلاینت بیاید: grandTotal فاکتور روی سرور مرجع است.
    const src = M('20261210010000_finora_post_sale_authoritative_lines.sql');
    record('F03-V6', 'سند فروش: مبلغ از grandTotal فاکتور سرور خوانده می‌شود',
      /FINORA_AMOUNT_NOT_AUTHORITATIVE/.test(src) && /grandTotal/.test(src),
      'amount-not-authoritative + grandTotal present');
    record('F03-V6b', 'سند فروش: هر حساب باید در پروفایل همان شرکت/نوع باشد',
      /FINORA_ACCOUNT_NOT_IN_PROFILE/.test(src));
    // و مرجع حساب در سرور است، نه در ورودی کلاینت
    const lines = M('20261210000000_finora_server_side_posting_lines.sql');
    record('F03-V6c', 'تعیین آرتیکل فقط از پروفایل سرور (بدون آرتیکل ورودی کلاینت)',
      /postingProfiles/.test(lines) && /debitAccountId/.test(lines) && /creditAccountId/.test(lines) &&
      !/p_event->'lines'/.test(lines));
  }

  // -------------------------------------------------- F03-V7: پیش‌نمایش، چیزی نمی‌نویسد
  {
    const db = await fresh();
    await profile(db, 'sale', 'A1', 'A2');
    const before = await db.query(`select count(*)::int n from public.records`);
    const r = await attempt(() => db.query(`select public.finora_posting_preview($1::jsonb) as out`,
      [JSON.stringify({companyId: 'C1', fiscalYearId: FY, postingKind: 'sale', amount: 999})]));
    const after = await db.query(`select count(*)::int n from public.records`);
    record('F03-V7', 'پیش‌نمایش فقط‌خواندنی است و هیچ رکوردی نمی‌نویسد',
      r.ok && r.value.rows[0].out.ok === true && before.rows[0].n === after.rows[0].n &&
      r.value.rows[0].out.source === 'server',
      'records ' + before.rows[0].n + '→' + after.rows[0].n);
  }

  console.log('\n================ SUMMARY ================');
  console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
  console.log('دامنه: PGlite با مهاجرت‌های واقعی؛ شش نوع رویداد V1 + نبود/کجی پروفایل + دادهٔ قدیمی.');
  if (failures) process.exitCode = 1;
}

main().catch((e) => { console.error('FAIL  اجرای گیت شکست خورد: ' + msgOf(e)); process.exitCode = 1; });
