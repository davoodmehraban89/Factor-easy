// ============================================================================
// F03 — گارد **جهت** بدهکار/بستانکار در مسیر ثبت و ویرایش منبع.
//
// نقص اثبات‌شده پیش از این گیت (probe روی PGlite): `finora_post_source_event`
// فقط عضویت حساب در پروفایل را می‌سنجید، پس با هر دو حساب مجاز، جابه‌جا کردن
// جهت هم پذیرفته می‌شد و سند با جهت معکوس پروفایل «قطعی» می‌شد.
//
// قاعدهٔ آزمون: هر رد شدن باید **قبل از هر نوشتن** باشد؛ پس قبل/بعد سند،
// آرتیکل‌ها، ممیزی و وضعیت منبع مقایسه می‌شود، نه فقط پیام خطا.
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
  '20261206190000_finora_source_event_draft_lifecycle.sql',
  '20261211020000_finora_post_event_posting_contract.sql',
  '20261211050000_finora_post_event_direction_guard.sql',
  '20261211060000_finora_source_immutable_code.sql',
  '20261211070000_finora_update_event_direction_guard.sql',
  '20261211080000_finora_post_event_direction_lowest_layer.sql',
  '20261211090000_finora_source_amount_explicit.sql',
  '20261211100000_finora_update_source_amount_explicit.sql',
].map(M);

const U = '11111111-1111-1111-1111-111111111111';
const FY = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

const results = [];
let failures = 0;
function record(id, title, ok, detail = '') {
  results.push({id, title, ok}); if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (detail ? '  [' + String(detail).slice(0, 140) + ']' : ''));
}
const msgOf = (e) => String((e && e.message) || e);
const codeOf = (e) => (msgOf(e).match(/FINORA_[A-Z_]+/) || [''])[0];
async function attempt(fn) {
  try { return {ok: true, value: await fn()}; }
  catch (e) { return {ok: false, code: codeOf(e), message: msgOf(e), hint: String((e && e.hint) || '')}; }
}

async function fresh() {
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  await installProfilesSchema(db);
  for (const m of MIGS) await db.exec(m);
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,collection,id,data) values
    ($1,'companies','C1','{}'::jsonb),
    ($1,'fiscalYears',$2,'{"status":"open"}'::jsonb),
    ($1,'accounts','A1','{"companyId":"C1","postingAllowed":true}'::jsonb),
    ($1,'accounts','A2','{"companyId":"C1","postingAllowed":true}'::jsonb),
    ($1,'accounts','A9','{"companyId":"C1","postingAllowed":true}'::jsonb),
    ($1,'postingProfiles','PP1','{"companyId":"C1","kind":"sale","debitAccountId":"A1","creditAccountId":"A2","active":true}'::jsonb),
    ($1,'invoices','I1','{"companyId":"C1","grandTotal":100,"accountingStatus":"draft"}'::jsonb),
    -- منبع پیش‌نویسِ متصل به سند draft: نقطهٔ شروع مسیر ویرایش
    ($1,'invoices','I2','{"companyId":"C1","grandTotal":100,"accountingStatus":"draft","accountingVersion":1,"journalVoucherId":"JV-E"}'::jsonb),
    -- منابع با مبلغ منبعِ نامعتبر/غیرمثبت (نه آرتیکل — خودِ منبع)
    ($1,'invoices','S-TXT','{"companyId":"C1","grandTotal":"abc","accountingStatus":"draft"}'::jsonb),
    ($1,'invoices','S-EMP','{"companyId":"C1","grandTotal":"","accountingStatus":"draft"}'::jsonb),
    ($1,'invoices','S-NEG','{"companyId":"C1","grandTotal":-500,"accountingStatus":"draft"}'::jsonb),
    ($1,'invoices','S-NOFIELD','{"companyId":"C1","grandTotal":null,"accountingStatus":"draft"}'::jsonb),
    ($1,'journalVouchers','JV-E','{"companyId":"C1","fiscalYearId":"${FY}","number":"77","status":"draft","sourceType":"sale","sourceId":"I2","sourceVersion":1,"totalDebit":100,"totalCredit":100}'::jsonb)`, [U, FY]);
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
const count = async (db, c) => (await db.query('select count(*)::int c from public.records where collection=$1', [c])).rows[0].c;
// قبل/بعد: سند، آرتیکل، ممیزی، و وضعیت خود منبع
const snap = async (db) => ({
  v: await count(db, 'journalVouchers'),
  l: await count(db, 'journalLines'),
  a: await count(db, 'enterpriseAudit'),
  src: (await db.query("select data->>'accountingStatus' s, coalesce(data->>'journalVoucherId','') jv from public.records where id='I1'")).rows[0],
});
// مقایسهٔ منبع سازگار با غیاب ردیف: هر دو «نیست» ⇒ یکسان.
const sameSrc = (x, y) => (!x && !y) || (!!x && !!y && x.s === y.s && x.jv === y.jv);
const same = (x, y) => x.v === y.v && x.l === y.l && x.a === y.a && sameSrc(x.src, y.src);

// D1 — جهت معکوس: هر دو حساب مجازند، ولی بدهکار/بستانکار جابه‌جا شده است.
{
  const db = await fresh();
  const base = await snap(db);
  const r = await attempt(() => post(db, ev({lines: [
    {accountId: 'A2', debit: 100, credit: 0}, {accountId: 'A1', debit: 0, credit: 100}]})));
  record('F03-DIR-1', 'جهت معکوس پروفایل با پیام صریح رد می‌شود',
    !r.ok && r.code === 'FINORA_POSTING_DIRECTION_MISMATCH', r.code || 'ACCEPTED');
  record('F03-DIR-2', 'رد شدن جهت معکوس هیچ نوشتنی ندارد (سند/آرتیکل/ممیزی/منبع)',
    same(base, await snap(db)));
  await db.close();
}

// D2 — سند یک‌طرفه: همان حساب هم بدهکار هم بستانکار ⇒ نه سند، نه پیام مبهم.
{
  const db = await fresh();
  const base = await snap(db);
  const r = await attempt(() => post(db, ev({lines: [
    {accountId: 'A1', debit: 100, credit: 0}, {accountId: 'A1', debit: 0, credit: 100}]})));
  record('F03-DIR-3', 'سندی که حساب بدهکار را بستانکار می‌کند رد می‌شود',
    !r.ok && r.code === 'FINORA_POSTING_DIRECTION_MISMATCH', r.code || 'ACCEPTED');
  record('F03-DIR-4', 'سند یک‌طرفه هیچ نوشتنی ندارد', same(base, await snap(db)));
  await db.close();
}

// D3 — مبلغ ناسازگار با منبع (گارد موجود، این‌جا به‌عنوان مرجع حفظ می‌شود).
{
  const db = await fresh();
  const base = await snap(db);
  const r = await attempt(() => post(db, ev({lines: [
    {accountId: 'A1', debit: 30, credit: 0}, {accountId: 'A2', debit: 0, credit: 30}]})));
  record('F03-AMT-1', 'مبلغ ناسازگار با مبلغ منبع رد می‌شود',
    !r.ok && r.code === 'FINORA_AMOUNT_NOT_AUTHORITATIVE', r.code || 'ACCEPTED');
  record('F03-AMT-2', 'رد شدن مبلغ ناسازگار هیچ نوشتنی ندارد', same(base, await snap(db)));
  await db.close();
}

// D4 — مبلغ خالی/غیرعددی در آرتیکل: باید صریح رد شود، نه «صفر خاموش».
{
  const db = await fresh();
  const base = await snap(db);
  const r = await attempt(() => post(db, ev({lines: [
    {accountId: 'A1', debit: '', credit: 0}, {accountId: 'A2', debit: 0, credit: 100}]})));
  record('F03-AMT-3', 'مبلغ خالی/غیرعددی آرتیکل صریحاً رد می‌شود',
    !r.ok && ['FINORA_POSTING_DIRECTION_MISSING', 'FINORA_AMOUNT_NOT_AUTHORITATIVE'].includes(r.code),
    r.code || 'ACCEPTED');
  record('F03-AMT-4', 'رد شدن مبلغ خالی هیچ نوشتنی ندارد', same(base, await snap(db)));
  await db.close();
}

// D3b — مسیر **ویرایش**: همان جهت معکوس باید پیش از بازنویسی سند رد شود.
{
  const db = await fresh();
  const lines = async () => (await db.query("select data from public.records where collection='journalLines' and data->>'voucherId'='JV-E' order by (data->>'lineNo')::int")).rows.map((r) => r.data);
  const base = {lines: await lines(), src: (await snap(db)).src, v: (await snap(db)).v};
  const r = await attempt(() => db.query('select public.finora_update_source_event($1::jsonb) as r', [JSON.stringify({
    ...ev({sourceId: 'I2', voucherId: 'JV-E'}),
    lines: [{accountId: 'A2', debit: 100, credit: 0}, {accountId: 'A1', debit: 0, credit: 100}],
  })]).then((x) => x.rows[0].r));
  const after = {lines: await lines(), src: (await snap(db)).src, v: (await snap(db)).v};
  record('F03-EDIT-1', 'ویرایش با جهت معکوس پروفایل رد می‌شود',
    !r.ok && r.code === 'FINORA_POSTING_DIRECTION_MISMATCH', r.code || 'ACCEPTED');
  record('F03-EDIT-2', 'رد شدن ویرایش جهت معکوس، آرتیکل‌های سند و منبع را دست نمی‌زند',
    JSON.stringify(base) === JSON.stringify(after));

  // کنترل مثبت: ویرایش درست همان مسیر باید پذیرفته شود (وگرنه گارد همه‌چیز را می‌بندد).
  const ok = await attempt(() => db.query('select public.finora_update_source_event($1::jsonb) as r', [JSON.stringify(ev({sourceId: 'I2', voucherId: 'JV-E'}))]).then((x) => x.rows[0].r));
  record('F03-EDIT-3', 'ویرایش با جهت درست پذیرفته می‌شود (کنترل مثبت)',
    ok.ok && ok.value.edited === true, ok.ok ? 'edited' : ok.code);
  await db.close();
}

// D3c — مبلغ **خود منبع** نامعتبر: نباید بررسی مرجع را دور بزند.
{
  const db = await fresh();
  const cases = [['S-TXT', 'غیرعددی'], ['S-EMP', 'خالی'], ['S-NEG', 'منفی']];
  for (const [src, label] of cases) {
    const base = await snap(db);
    const r = await attempt(() => post(db, ev({sourceId: src})));
    const after = await snap(db);
    record('F03-SRCAMT-' + label, 'مبلغ منبع ' + label + ' ⇒ رد صریح، بدون سند',
      !r.ok && r.code === 'FINORA_SOURCE_AMOUNT_INVALID', r.code || 'ACCEPTED');
    record('F03-SRCAMT-' + label + '-NOWRITE', 'مبلغ منبع ' + label + ' هیچ نوشتنی ندارد',
      same(base, after));
  }
  // کنترل مثبت/منفی: منبعی که اصلاً فیلد مبلغ ندارد مثل قبل پذیرفته می‌شود.
  // کنترل مثبت: منبعی که فیلد مبلغ ندارد (null صریح) رفتار قبلی را دارد.
  const noField = await attempt(() => post(db, ev({sourceId: 'S-NOFIELD'})));
  record('F03-SRCAMT-NOFIELD', 'منبع بدون فیلد مبلغ رفتار قبلی را حفظ می‌کند',
    noField.ok && noField.value.ok === true, noField.ok ? 'posted' : noField.code);
  await db.close();
}

// D3d — همان قاعده در مسیر **ویرایش**.
{
  const db = await fresh();
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,collection,id,data) values
    ($1,'invoices','E-TXT',$2::jsonb), ($1,'journalVouchers','JV-E2',$3::jsonb)`,
    [U,
     JSON.stringify({companyId: 'C1', grandTotal: '12abc', accountingStatus: 'draft',
       accountingVersion: 1, journalVoucherId: 'JV-E2'}),
     JSON.stringify({companyId: 'C1', fiscalYearId: FY, number: '78', status: 'draft',
       sourceType: 'sale', sourceId: 'E-TXT', sourceVersion: 1, totalDebit: 100, totalCredit: 100})]);
  await db.exec('set session_replication_role = origin;');
  const lineCount = async () => (await db.query("select count(*)::int c from public.records where collection='journalLines' and data->>'voucherId'='JV-E2'")).rows[0].c;
  const base = await lineCount();
  const r = await attempt(() => db.query('select public.finora_update_source_event($1::jsonb) as r', [JSON.stringify(ev({sourceId: 'E-TXT', voucherId: 'JV-E2'}))]).then((x) => x.rows[0].r));
  record('F03-SRCAMT-EDIT', 'ویرایش با مبلغ منبع نامعتبر رد می‌شود',
    !r.ok && r.code === 'FINORA_SOURCE_AMOUNT_INVALID', r.code || 'ACCEPTED');
  record('F03-SRCAMT-EDIT-NOWRITE', 'رد شدن ویرایش، آرتیکل‌های سند را دست نمی‌زند', base === 0 && (await lineCount()) === 0);
  await db.close();
}

// D5 — دادهٔ قدیمی: سند posted بدون پیوند، و پروفایل غیرفعال.
//      انتظار: رفتار صریح و قابل‌ردیابی؛ نه سند دوم، نه نوشتن پنهان.
{
  const db = await fresh();
  await db.exec('set session_replication_role = replica;');
  await db.query("insert into public.records(owner_id,collection,id,data) values ($1,'invoices','I9','{\"companyId\":\"C1\",\"grandTotal\":100,\"accountingStatus\":\"posted\"}'::jsonb)", [U]);
  await db.exec('set session_replication_role = origin;');
  const base = await snap(db);
  const r = await attempt(() => post(db, ev({sourceId: 'I9'})));
  record('F03-LEG-1', 'منبع با وضعیت posted و بدون سند: سرور آن را قطعی اعلام نمی‌کند مگر با ارجاع معتبر',
    r.ok ? !!r.value.voucherId : ['FINORA_POSTED_WITHOUT_VOUCHER', 'FINORA_SOURCE_IMMUTABLE'].includes(r.code),
    r.ok ? 'posted+linked' : r.code);
  const after = await snap(db);
  record('F03-LEG-2', 'مسیر دادهٔ قدیمی هیچ سند/آرتیکل/ممیزی جدید نمی‌سازد',
    after.v === base.v && after.l === base.l && after.a === base.a && sameSrc(base.src, after.src),
    JSON.stringify({before: base, after}));
  record('F03-LEG-3', 'پیام رد شدن دادهٔ قدیمی قابل‌ردیابی است (کد + پیشنهاد اقدام)',
    // PGlite متن hint را جدا برمی‌گرداند؛ معیار = کد در پیام + hint در خطای سرور.
    !r.ok && /FINORA_SOURCE_IMMUTABLE/.test(r.message) && /reversing record/.test((r.hint || '') + r.message),
    (r.message || '').slice(0, 90));
  await db.close();
}

// D6 — پروفایل غیرفعال: بی‌صدا به پروفایل دیگر نمی‌افتد.
{
  const db = await fresh();
  await db.exec('set session_replication_role = replica;');
  await db.query("update public.records set data = data || '{\"active\":false}'::jsonb where id='PP1'");
  await db.exec('set session_replication_role = origin;');
  const base = await snap(db);
  const r = await attempt(() => post(db, ev({})));
  record('F03-PROF-1', 'پروفایل غیرفعال ⇒ رد صریح، بدون سند',
    !r.ok && r.code === 'FINORA_POSTING_PROFILE_MISSING', r.code || 'ACCEPTED');
  record('F03-PROF-2', 'رد شدن پروفایل غیرفعال هیچ نوشتنی ندارد', same(base, await snap(db)));
  await db.close();
}

// D7 — مسیر سالم: همان ورودی درست یک سند و پیوند منبع می‌دهد (کنترل مثبت).
{
  const db = await fresh();
  const base = await snap(db); // خط پایه شامل سند draft فیکسچر (JV-E) است
  const r = await attempt(() => post(db, ev({})));
  record('F03-OK-1', 'مسیر سالم یک سند قطعی و پیوند منبع می‌دهد',
    r.ok && r.value.ok === true && !!r.value.voucherId, r.ok ? 'posted' : r.code);
  const after = await snap(db);
  record('F03-OK-2', 'مسیر سالم دقیقاً یک سند جدید و دو آرتیکل با منبع قطعی می‌سازد',
    after.v === base.v + 1 && after.l === base.l + 2 && after.a === base.a + 1 && after.src.s === 'posted',
    JSON.stringify({base, after}));
  await db.close();
}

console.log('================ SUMMARY ================');
console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
if (failures) process.exit(1);
