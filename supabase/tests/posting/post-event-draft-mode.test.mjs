// ============================================================================
// مرحلهٔ ۳ کتابچه (خرید) — حالت «پیش‌نویس» در قرارداد ثبت سند.
//
// قاعدهٔ پذیرش: ذخیرهٔ عادی = سند **موقت**؛ قطعی‌سازی اقدام جداست. پیش از این
// `finora_post_event` همیشه posted می‌کرد و به همین دلیل کلاینت سند را در
// مرورگر می‌ساخت.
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
  // finora_try_numeric در همین مهاجرت تعریف می‌شود و گارد جهت به آن تکیه دارد.
  '20261206170000_finora_post_source_event.sql',
  '20261211050000_finora_post_event_direction_guard.sql',
  '20261211080000_finora_post_event_direction_lowest_layer.sql',
  '20261211110000_finora_post_event_draft_mode.sql',
].map(M);
const U = '11111111-1111-1111-1111-111111111111';
const FY = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
const results = []; let failures = 0;
function record(id, title, ok, detail = '') {
  results.push({id, title, ok}); if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (detail ? '  [' + String(detail).slice(0, 140) + ']' : ''));
}
const msgOf = (e) => String((e && e.message) || e);
const codeOf = (e) => (msgOf(e).match(/FINORA_[A-Z_]+/) || [''])[0];
async function attempt(fn) {
  try { return {ok: true, value: await fn()}; } catch (e) { return {ok: false, code: codeOf(e), message: msgOf(e)}; }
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
    ($1,'postingProfiles','PP1','{"companyId":"C1","kind":"purchase","debitAccountId":"A1","creditAccountId":"A2","active":true}'::jsonb),
    ($1,'purchases','P1','{"companyId":"C1","grandTotal":300,"accountingStatus":"draft"}'::jsonb)`, [U, FY]);
  await db.exec('set session_replication_role = origin;');
  await setSession(db, {uid: U, license: 'on'});
  return db;
}
const ev = (over = {}) => ({
  companyId: 'C1', fiscalYearId: FY, date: '1405/01/01', description: 'خرید', reference: 'P1',
  postingKind: 'purchase', voucherType: 'purchase', sourceType: 'purchase',
  sourceId: 'P1', sourceVersion: 1, sourceCollection: 'purchases',
  lines: [{accountId: 'A1', debit: 300, credit: 0}, {accountId: 'A2', debit: 0, credit: 300}],
  ...over,
});
const post = (db, p) => db.query('select public.finora_post_event($1::jsonb) as r', [JSON.stringify(p)]).then((x) => x.rows[0].r);
const voucher = async (db, id) => (await db.query('select data from public.records where collection=$1 and id=$2', ['journalVouchers', id])).rows[0]?.data;
const count = async (db, c) => (await db.query('select count(*)::int c from public.records where collection=$1', [c])).rows[0].c;

// DM1 — ذخیرهٔ عادی: سند موقت، نه قطعی.
{
  const db = await fresh();
  const r = await attempt(() => post(db, ev({mode: 'draft'})));
  const v = r.ok ? await voucher(db, r.value.voucherId) : null;
  record('PUR-DRAFT-1', 'ذخیرهٔ عادی خرید سند را موقت می‌گذارد',
    r.ok && r.value.status === 'draft' && v?.status === 'draft', r.ok ? String(r.value.status) : r.code);
  record('PUR-DRAFT-2', 'سند موقت ممیزی جدا دارد (action=draft، نه post)',
    (await db.query("select data->>'action' a from public.records where collection='enterpriseAudit'")).rows[0]?.a === 'draft');
  record('PUR-DRAFT-3', 'سند موقت آرتیکل‌هایش را دارد و تراز است',
    v ? Number(v.totalDebit) === Number(v.totalCredit) && Number(v.totalDebit) === 300 : false, v && String(v.totalDebit));
  await db.close();
}

// DM2 — قطعی‌سازی اقدام جداست: همان منبع با mode پیش‌فرض.
{
  const db = await fresh();
  const draft = await attempt(() => post(db, ev({mode: 'draft'})));
  const posted = await attempt(() => post(db, ev({sourceVersion: 2})));
  const pv = posted.ok ? await voucher(db, posted.value.voucherId) : null;
  record('PUR-DRAFT-4', 'قطعی‌سازی پس از پیش‌نویس سند posted می‌سازد',
    posted.ok && posted.value.status === 'posted' && pv?.status === 'posted',
    posted.ok ? String(posted.value.status) : posted.code);
  record('PUR-DRAFT-5', 'پیش‌نویس و سند قطعی دو سند جدا با وضعیت درست‌اند',
    draft.ok && posted.ok && draft.value.voucherId !== posted.value.voucherId);
  await db.close();
}

// DM3 — idempotency هر حالت جدا: تکرار پیش‌نویس، سند دوم نمی‌سازد.
{
  const db = await fresh();
  const a = await attempt(() => post(db, ev({mode: 'draft'})));
  const b = await attempt(() => post(db, ev({mode: 'draft'})));
  record('PUR-DRAFT-6', 'تکرار ذخیرهٔ پیش‌نویس سند دوم نمی‌سازد',
    a.ok && b.ok && b.value.idempotent === true && a.value.voucherId === b.value.voucherId,
    JSON.stringify([a.ok && a.value.voucherId, b.ok && b.value.voucherId]));
  record('PUR-DRAFT-7', 'همان منبع با mode=draft سند posted برنمی‌گرداند',
    b.ok && b.value.status === 'draft', b.ok ? b.value.status : b.code);
  await db.close();
}

// DM4 — حالت نامعتبر: رد صریح پیش از هر نوشتن.
{
  const db = await fresh();
  const before = await count(db, 'journalVouchers');
  const r = await attempt(() => post(db, ev({mode: 'half-posted'})));
  record('PUR-DRAFT-8', 'حالت نامعتبر صریحاً رد می‌شود', !r.ok && r.code === 'FINORA_MODE_INVALID', r.code || 'ACCEPTED');
  record('PUR-DRAFT-9', 'رد شدن حالت نامعتبر هیچ سندی نمی‌سازد', (await count(db, 'journalVouchers')) === before);
  await db.close();
}

// DM5 — کنترل نبود رگرسیون: mode غایب همان رفتار قبلی است.
{
  const db = await fresh();
  const r = await attempt(() => post(db, ev({})));
  record('PUR-DRAFT-10', 'بدون mode، رفتار قبلی (posted) حفظ می‌شود', r.ok && r.value.status === 'posted', r.ok ? r.value.status : r.code);
  await db.close();
}

console.log('================ SUMMARY ================');
console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
if (failures) process.exit(1);
