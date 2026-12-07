// گیت‌های کد خطای موتور ثبت — هر کد FINORA_* که موتور ثبت raise می‌کند،
// کدهای منتخب یا واقعاً تحریک می‌شوند یا نمونه‌های سایه‌زنشان بررسی می‌شود.
//
// چرا این فایل جدا از posting-engine.test.mjs است: آن فایل رفتارهای *مثبت*
// (ثبت موفق، idempotency، اتمیسیته) را می‌سنجد؛ این فایل قرارداد *خطا* را —
// یعنی هر کد خطا یا یک ورودی نامعتبر آن را تولید می‌کند، یا ثابت می‌شود که
// از مسیر مجاز دست‌یافتنی نیست (کد دفاعی مرده). هر دو حالت باید گیت داشته باشند.
import {PGlite} from '@electric-sql/pglite';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, setSession} from './pgcompat.mjs';
import {readFileSync} from 'node:fs';

const MIGRATION = readFileSync(new URL('../../migrations/20261206000000_finora_atomic_posting_engine.sql', import.meta.url), 'utf8');
const OWNER = '11111111-1111-1111-1111-111111111111';
const CO = 'CO1';
const FY = '33333333-3333-3333-3333-333333333333';

const results = [];
let failures = 0;

function printLine(status, id, title, code) {
  process.stdout.write(status + '  ' + id + '  ' + title + (code ? '  [' + code + ']' : '') + '\n');
}

function record(id, title, ok, detail = '') {
  if (process.env.PROGRESS) console.error('> ' + id);
  const m = String(detail).match(/FINORA_[A-Z_]+/);
  const entry = {id: String(id), title: String(title), ok: Boolean(ok), code: m ? String(m[0]) : ''};
  results.push(entry);
  if (!ok) failures++;
  printLine(ok ? 'PASS' : 'FAIL', entry.id, entry.title, entry.code);
}

let SHARED_DB = null;

async function bootDb() {
  if (SHARED_DB) return SHARED_DB;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: OWNER});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  await db.exec(MIGRATION);
  await db.exec(`set statement_timeout = '10s'; set lock_timeout = '10s'`);
  SHARED_DB = db;
  return db;
}

async function freshDb() {
  const db = await bootDb();
  await db.exec(`truncate table public.records`);
  await setSession(db, {uid: OWNER, license: 'on'});
  await seedMasters(db);
  return db;
}

async function seedMasters(db) {
  const put = (col, id, data) =>
    db.query(`insert into public.records(owner_id,collection,id,data) values($1,$2,$3,$4::jsonb)`,
      [OWNER, col, id, JSON.stringify(data)]);

  await put('companies', CO, {id: CO, name: 'شرکت آزمون', accountingTemplate: {type: 'trading'}});
  await put('fiscalYears', FY, {id: FY, companyId: CO, title: '۱۴۰۵', startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'});
  await put('accounts', 'ACC-CASH', {id: 'ACC-CASH', companyId: CO, code: '1101', title: 'صندوق', active: true, postingAllowed: true});
  await put('accounts', 'ACC-REV', {id: 'ACC-REV', companyId: CO, code: '4101', title: 'فروش', active: true, postingAllowed: true});
}

const goodEvent = (over = {}) => JSON.stringify({
  companyId: CO, fiscalYearId: FY, date: '1405/05/12',
  description: 'فروش نقدی', reference: 'REF-1',
  voucherType: 'sale', sourceType: 'sale', sourceId: 'INV-1', sourceVersion: 1,
  lines: [
    {accountId: 'ACC-CASH', debit: 1000000, credit: 0, description: 'نقد', dimensions: []},
    {accountId: 'ACC-REV', debit: 0, credit: 1000000, description: 'درآمد', dimensions: []},
  ],
  ...over,
});

async function call(db, fn, arg) {
  const r = await db.query(`select public.${fn}($1::jsonb) as res`, [arg]);
  return r.rows[0].res;
}

async function expectError(db, fn, arg, code) {
  try {
    await call(db, fn, arg);
    return {ok: false, detail: 'no error raised'};
  } catch (e) {
    return {ok: e.message.includes(code), detail: e.message.split('\n')[0].slice(0, 120)};
  }
}

// توابع چندآرگومانی (برگشت سند، همگام‌سازی نسخه‌دار): آرگومان‌ها جدا پاس داده می‌شوند
async function expectErrorArgs(db, sql, params, code) {
  try {
    await db.query(sql, params);
    return {ok: false, detail: 'no error raised'};
  } catch (e) {
    return {ok: e.message.includes(code), detail: e.message.split('\n')[0].slice(0, 120)};
  }
}

async function expectRaw(db, sql, code) {
  try { await db.exec(sql); return {ok: false, detail: 'no error raised'}; }
  catch (e) { return {ok: e.message.includes(code), detail: e.message.split('\n')[0].slice(0, 110)}; }
}

async function validateLines(db, lines) {
  try {
    await db.query(`select * from public.finora_ledger_validate_lines($1,$2,$3::jsonb)`, [OWNER, CO, lines]);
    return {ok: false, detail: 'no error raised'};
  } catch (e) {
    return {ok: true, detail: e.message.split('\n')[0].slice(0, 110)};
  }
}

async function main() {

// ============================ E01 آرتیکل‌ها لازم‌اند ============================
{
  const db = await freshDb();
  const nul = await validateLines(db, 'null');
  const notArr = await validateLines(db, '{"a":1}');
  record('E01', 'آرتیکل‌ها null یا غیرآرایه با FINORA_LINES_REQUIRED رد می‌شوند',
    nul.ok && nul.detail.includes('FINORA_LINES_REQUIRED') && notArr.ok && notArr.detail.includes('FINORA_LINES_REQUIRED'),
    'null=' + nul.detail.slice(0, 30) + ' obj=' + notArr.detail.slice(0, 30));
}

// ============================ E02 حساب لازم است ============================
{
  const db = await freshDb();
  const r = await validateLines(db, JSON.stringify([
    {accountId: '', debit: 100, credit: 0},
    {accountId: 'ACC-REV', debit: 0, credit: 100},
  ]));
  record('E02', 'آرتیکل بدون accountId با FINORA_ACCOUNT_REQUIRED رد می‌شود',
    r.ok && r.detail.includes('FINORA_ACCOUNT_REQUIRED'), r.detail);
}

// ============================ E03 مبلغ منفی ============================
{
  const db = await freshDb();
  const r = await validateLines(db, JSON.stringify([
    {accountId: 'ACC-CASH', debit: -100, credit: 0},
    {accountId: 'ACC-REV', debit: 0, credit: -100},
  ]));
  record('E03', 'مبلغ منفی با FINORA_NEGATIVE_AMOUNT رد می‌شود',
    r.ok && r.detail.includes('FINORA_NEGATIVE_AMOUNT'), r.detail);
}

// ============================ E04 آرتیکل صفر ============================
{
  const db = await freshDb();
  const r = await validateLines(db, JSON.stringify([
    {accountId: 'ACC-CASH', debit: 0, credit: 0},
    {accountId: 'ACC-REV', debit: 0, credit: 100},
  ]));
  record('E04', 'آرتیکل با هر دو طرف صفر با FINORA_ZERO_LINE رد می‌شود',
    r.ok && r.detail.includes('FINORA_ZERO_LINE'), r.detail);
}

// ============================ E05 شکل تفصیلی ============================
{
  const db = await freshDb();
  const r = await validateLines(db, JSON.stringify([
    {accountId: 'ACC-CASH', debit: 100, credit: 0, dimensions: 'شعبه'},
    {accountId: 'ACC-REV', debit: 0, credit: 100, dimensions: []},
  ]));
  record('E05', 'تفصیلی غیرآرایه‌ای با FINORA_DIMENSIONS_SHAPE رد می‌شود',
    r.ok && r.detail.includes('FINORA_DIMENSIONS_SHAPE'), r.detail);
}

// ============================ E06 جمع صفر — کد دفاعیِ دست‌نیافتنی ============================
// ZERO_TOTAL در انتهای validate_lines است: «اگر جمع بدهکار و بستانکار برابر
// و <= 0 بود». اما هر آرتیکلِ باقی‌مانده پس از بررسی‌های قبلی دقیقاً یک طرفِ مثبت
// دارد (ZERO_LINE و LINE_BOTH_SIDES رد شده‌اند)، پس جمعِ متوازنِ صفر یعنی همهٔ
// آرتیکل‌ها 0/0 — که همان ZERO_LINE است. این گیت نزدیک‌ترین ورودی‌ها را بررسی می‌کند:
// این ورودی‌ها کدهای سایه‌زن را می‌دهند. دست‌نیافتنی بودن از تحلیل کد است؛ اگر ترتیب بررسی‌ها را
// عوض کند، این گیت می‌افتد.
{
  const db = await freshDb();
  const allZero = await validateLines(db, JSON.stringify([
    {accountId: 'ACC-CASH', debit: 0, credit: 0},
    {accountId: 'ACC-REV', debit: 0, credit: 0},
  ]));
  const bothSides = await validateLines(db, JSON.stringify([
    {accountId: 'ACC-CASH', debit: 50, credit: 50},
    {accountId: 'ACC-REV', debit: 50, credit: 50},
  ]));
  record('E06', 'ZERO_TOTAL از مسیر مجاز دست‌نیافتنی است (سایه‌زن‌ها: ZERO_LINE و LINE_BOTH_SIDES)',
    allZero.ok && allZero.detail.includes('FINORA_ZERO_LINE')
    && bothSides.ok && bothSides.detail.includes('FINORA_LINE_BOTH_SIDES')
    && !allZero.detail.includes('ZERO_TOTAL') && !bothSides.detail.includes('ZERO_TOTAL'),
    'zero→' + allZero.detail.slice(0, 25) + ' both→' + bothSides.detail.slice(0, 25));
}

// ============================ E07 شرکت لازم است ============================
{
  const db = await freshDb();
  const r = await expectError(db, 'finora_post_event', goodEvent({companyId: ''}), 'FINORA_COMPANY_REQUIRED');
  record('E07', 'ثبت بدون companyId با FINORA_COMPANY_REQUIRED رد می‌شود', r.ok, r.detail);
}

// ============================ E08 سال مالی لازم است ============================
{
  const db = await freshDb();
  const r = await expectError(db, 'finora_post_event', goodEvent({fiscalYearId: ''}), 'FINORA_FISCAL_YEAR_REQUIRED');
  record('E08', 'ثبت بدون fiscalYearId با FINORA_FISCAL_YEAR_REQUIRED رد می‌شود', r.ok, r.detail);
}

// ============================ E09 سال مالی ناموجود ============================
{
  const db = await freshDb();
  const r = await expectError(db, 'finora_post_event',
    goodEvent({fiscalYearId: '99999999-9999-9999-9999-999999999999'}), 'FINORA_FISCAL_YEAR_NOT_FOUND');
  record('E09', 'سال مالی ناشناخته با FINORA_FISCAL_YEAR_NOT_FOUND رد می‌شود', r.ok, r.detail);
}

// ============================ E10 دلیل برگشت لازم است ============================
{
  const db = await freshDb();
  const r = await call(db, 'finora_post_event', goodEvent());
  const rev = await expectErrorArgs(db,
    `select public.finora_reverse_voucher($1,$2,$3)`, [r.voucherId, '1405/06/01', ''], 'FINORA_REVERSAL_REASON_REQUIRED');
  record('E10', 'برگشت بدون دلیل با FINORA_REVERSAL_REASON_REQUIRED رد می‌شود', rev.ok, rev.detail);
}

// ============================ E11 برگشت دوباره ============================
// از مسیر مجاز، برگشت دوم به سندِ برگشتی با FINORA_ONLY_POSTED_REVERSIBLE می‌خورد
// (وضعیت دیگر posted نیست) — یعنی FINORA_ALREADY_REVERSED در مسیر مجاز سایه‌زن
// دارد. اما با دادهٔ ساخته‌شده (posted + reversalVoucherId) خودِ کد هم کار می‌کند.
// هر دو رفتار پین می‌شوند.
{
  const db = await freshDb();
  const r = await call(db, 'finora_post_event', goodEvent());
  await db.query(`select public.finora_reverse_voucher($1,$2,$3)`, [r.voucherId, '1405/06/01', 'اشتباه در مبلغ']);
  const second = await expectErrorArgs(db,
    `select public.finora_reverse_voucher($1,$2,$3)`, [r.voucherId, '1405/06/02', 'دوباره'], 'FINORA_ONLY_POSTED_REVERSIBLE');
  record('E11-a', 'برگشت دوم از مسیر مجاز با FINORA_ONLY_POSTED_REVERSIBLE رد می‌شود (سایه‌زن ALREADY_REVERSED)',
    second.ok, second.detail);

  const db2 = await freshDb();
  await db2.query(`insert into public.records(owner_id,collection,id,data) values($1,'journalVouchers','JV-CRAFTED',$2::jsonb)`,
    [OWNER, JSON.stringify({id: 'JV-CRAFTED', companyId: CO, fiscalYearId: FY, number: '9001', date: '1405/05/12', status: 'posted', reversalVoucherId: 'JV-OTHER'})]);
  const crafted = await expectErrorArgs(db2,
    `select public.finora_reverse_voucher($1,$2,$3)`, ['JV-CRAFTED', '1405/06/01', 'دلیل'], 'FINORA_ALREADY_REVERSED');
  record('E11-b', 'سند posted با reversalVoucherId از پیش ست‌شده با FINORA_ALREADY_REVERSED رد می‌شود',
    crafted.ok, crafted.detail);
}

// ============================ E12 سند بدون آرتیکل ============================
{
  const db = await freshDb();
  await db.query(`insert into public.records(owner_id,collection,id,data) values($1,'journalVouchers','JV-NOLINES',$2::jsonb)`,
    [OWNER, JSON.stringify({id: 'JV-NOLINES', companyId: CO, fiscalYearId: FY, number: '9002', date: '1405/05/12', status: 'posted'})]);
  const r = await expectErrorArgs(db,
    `select public.finora_reverse_voucher($1,$2,$3)`, ['JV-NOLINES', '1405/06/01', 'دلیل'], 'FINORA_VOUCHER_HAS_NO_LINES');
  record('E12', 'برگشت سند postedِ بدون آرتیکل با FINORA_VOUCHER_HAS_NO_LINES رد می‌شود', r.ok, r.detail);
}

// ============================ E13 شکل نقشهٔ نسخه ============================
{
  const db = await freshDb();
  const r = await expectErrorArgs(db,
    `select public.finora_sync_records_v2($1::jsonb,$2::jsonb,$3::jsonb)`, ['[]', '[]', '[]'], 'FINORA_VERSION_MAP_SHAPE');
  record('E13', 'نقشهٔ نسخهٔ غیرشیئی با FINORA_VERSION_MAP_SHAPE رد می‌شود', r.ok, r.detail);
}

// ============================ E14 آرتیکل بی‌سند ============================
{
  const db = await freshDb();
  const r = await expectRaw(db,
    `insert into public.records(owner_id,collection,id,data)
     values('${OWNER}','journalLines','JL-ORPHAN','{"accountId":"ACC-CASH","debit":100}'::jsonb)`,
    'FINORA_LINE_WITHOUT_VOUCHER');
  record('E14', 'درج آرتیکل بدون voucherId با FINORA_LINE_WITHOUT_VOUCHER رد می‌شود', r.ok, r.detail);
}

// ============================ E15 فرزند زیر سند قطعی ============================
{
  const db = await freshDb();
  const r = await call(db, 'finora_post_event', goodEvent());
  const ins = await expectRaw(db,
    `insert into public.records(owner_id,collection,id,data)
     values('${OWNER}','journalLines','JL-LATE','{"voucherId":"${r.voucherId}","accountId":"ACC-CASH","debit":999}'::jsonb)`,
    'FINORA_POSTED_CHILDREN_IMMUTABLE');
  record('E15', 'افزودن آرتیکل به سند posted با FINORA_POSTED_CHILDREN_IMMUTABLE رد می‌شود', ins.ok, ins.detail);
}

}

main().then(() => {
console.log('\n================ SUMMARY ================');
const passed = results.filter(r => r.ok).length;
console.log(`TOTAL ${results.length} | PASS ${passed} | FAIL ${results.length - passed}`);
if (failures) {
  console.log('\nFAILED:');
  results.filter(r => !r.ok).forEach(r => printLine('FAILED', String(r.id), '', String(r.code || '')));
}
  process.exit(failures ? 1 : 0);
}).catch((e) => {
  console.log('\nHARNESS_ERROR: ' + (e && e.message ? String(e.message).slice(0,400) : String(e)));
  process.exit(2);
});
