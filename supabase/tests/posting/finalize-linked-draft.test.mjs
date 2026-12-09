// ============================================================================
// Issues #229 / #238 — قرارداد «پیش‌نویس متصل → قطعی‌سازی همان سند».
//
// قبل از مهاجرت 20261212110000: قطعی‌سازی، سند **دوم** می‌ساخت و پیش‌نویس
// یتیم می‌ماند (شاهد: JVD…/JV… با دو شماره برای یک رخداد).
// بعد: همان سند ارتقا می‌یابد؛ شماره و آرتیکل‌ها حفظ می‌شوند.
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
  '20261211050000_finora_post_event_direction_guard.sql',
  '20261211080000_finora_post_event_direction_lowest_layer.sql',
  '20261211110000_finora_post_event_draft_mode.sql',
  '20261212110000_finora_finalize_linked_draft.sql',
].map(M);
const U = '11111111-1111-1111-1111-111111111111';
const FY = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
const results = []; let failures = 0;
function record(id, title, ok, detail = '') {
  results.push({id, title, ok}); if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (detail ? '  [' + String(detail).slice(0, 150) + ']' : ''));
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
    ($1,'purchases','P1','{"companyId":"C1","grandTotal":300,"accountingStatus":"draft"}'::jsonb),
    ($1,'payments','PAY1','{"companyId":"C1","amount":300,"accountingStatus":"draft","direction":"outbound"}'::jsonb)`,
    [U, FY]);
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
const rpc = (db, fn, p) => db.query(`select public.${fn}($1::jsonb) as r`, [JSON.stringify(p)]).then((x) => x.rows[0].r);
const vouchers = async (db) => (await db.query(
  "select id, data->>'status' s, data->>'number' n from public.records where collection='journalVouchers' order by id")).rows;
const source = async (db, col, id) => (await db.query('select data from public.records where collection=$1 and id=$2', [col, id])).rows[0]?.data;

// FLD-1 — قطعی‌سازی همان پیش‌نویس را posted می‌کند، سند دوم نمی‌سازد.
{
  const db = await fresh();
  const d = await attempt(() => rpc(db, 'finora_post_event', ev({mode: 'draft'})));
  const f = await attempt(() => rpc(db, 'finora_post_source_event', { ...ev(), voucherId: d.value?.voucherId }));
  const vs = await vouchers(db);
  const p = await source(db, 'purchases', 'P1');
  record('FLD-1', 'قطعی‌سازی همان سند موقت را posted می‌کند (بدون سند دوم)',
    f.ok && vs.length === 1 && vs[0].id === d.value.voucherId && vs[0].s === 'posted',
    (f.ok ? 'returned=' + JSON.stringify(f.value).slice(0,120) : f.code) + ' vouchers=' + JSON.stringify(vs));
  record('FLD-2', 'شمارهٔ سند پس از قطعی‌سازی تغییر نمی‌کند',
    f.ok && vs[0].n === d.value.number, (d.value && d.value.number) + '→' + (vs[0] && vs[0].n));
  record('FLD-3', 'منبع در همان تراکنش پیوند و posted می‌شود',
    p?.journalVoucherId === d.value?.voucherId && p?.accountingStatus === 'posted',
    JSON.stringify(p));
  // FLD-4 — تکرار قطعی‌سازی: idempotent، بدون سند سوم.
  const again = await attempt(() => rpc(db, 'finora_post_source_event', { ...ev(), voucherId: d.value.voucherId }));
  record('FLD-4', 'تکرار قطعی‌سازی سند اضافه نمی‌سازد و idempotent است',
    again.ok && again.value.idempotent === true && (await vouchers(db)).length === 1,
    again.ok ? String(again.value.idempotent) : again.code);
  await db.close();
}

// FLD-5 — محتوای متفاوت با پیش‌نویس: رد پیش از هر نوشتن.
{
  const db = await fresh();
  const d = await attempt(() => rpc(db, 'finora_post_event', ev({mode: 'draft'})));
  const bad = await attempt(() => rpc(db, 'finora_post_source_event', {
    ...ev(), voucherId: d.value?.voucherId,
    lines: [{accountId: 'A1', debit: 999, credit: 0}, {accountId: 'A2', debit: 0, credit: 999}]}));
  const vs = await vouchers(db);
  record('FLD-5', 'قطعی‌سازی با مبلغ متفاوت رد می‌شود و سند دوم نمی‌سازد',
    !bad.ok && vs.length === 1 && vs[0].s === 'draft', (bad.ok ? 'accepted' : bad.code) + ' ' + JSON.stringify(vs));
  await db.close();
}

// FLD-6 — مسیر پرداخت/دریافت همان قرارداد را دارد.
{
  const db = await fresh();
  const d = await attempt(() => rpc(db, 'finora_post_event', ev({
    postingKind: 'payment', voucherType: 'payment', sourceType: 'payment',
    sourceId: 'PAY1', sourceCollection: 'payments', mode: 'draft'})));
  const f = await attempt(() => rpc(db, 'finora_post_source_event', {
    ...ev({postingKind: 'payment', voucherType: 'payment', sourceType: 'payment',
      sourceId: 'PAY1', sourceCollection: 'payments'}), voucherId: d.value?.voucherId}));
  const vs = await vouchers(db);
  record('FLD-6', 'دریافت/پرداخت هم با همان سند موقت قطعی می‌شود',
    f.ok && vs.length === 1 && vs[0].s === 'posted', f.ok ? JSON.stringify(vs) : f.code);
  await db.close();
}

console.log('================ SUMMARY ================');
console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
if (failures) process.exit(1);
