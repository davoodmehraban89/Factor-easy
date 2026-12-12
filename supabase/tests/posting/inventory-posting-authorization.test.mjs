// ============================================================================
// Issues #245 / #246 — مرز مجوز برای حرکت انبار و انبارگردانی.
//
// #245 (P0): عضو با فقط `inventory:create` نباید بتواند حرکت/شمارش **posted**
//   را مستقیم بنویسد (باید approve لازم باشد).
// #246 (P1): همان عضو باید بتواند **پیش‌نویس** معتبر را از مسیر عادی ثبت کند.
//
// این فایل وضعیت واقعی main را می‌سنجد؛ اگر مرز وجود ندارد، قرمز می‌شود و
// شکاف با شاهد ثبت می‌گردد (نه با ادعا).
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
  '20260929172129_phase5_complementary_erp_collections.sql',
  '20261206060000_finora_stock_kardex.sql',
  '20261212090000_finora_inventory_approval_boundary.sql',
].map(M);
const U = '11111111-1111-1111-1111-111111111111';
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
  // جدول مجوز/ماژول در این آزمون لازم نیست؛ هارنس فقط وضعیت مجوز را ست می‌کند.
  await setSession(db, {uid: U, license: 'on'});
  return db;
}
// نوشتن مستقیم رکورد، همان شکلی که کلاینت از مسیر sync می‌نویسد.
// تلهٔ آزمون توخالی: امضا دو پارامتری است؛ آرگومان تک‌شیئی باعث خطای jsonb می‌شود
// و آزمون بی‌آنکه چیزی بسنجد «سبز» می‌شود. همیشه با دو پارامتر صدا بزن.
const writeRecord = (db, args) => db.query(
  'select public.finora_sync_records($1::jsonb, $2::jsonb) as r',
  [JSON.stringify(args.p_upserts || []), JSON.stringify(args.p_deletes || [])]
).then((x) => x.rows[0].r);

// INV-1 — #245: حرکت انبار با وضعیت posted از مسیر نوشتن عادی.
{
  const db = await fresh();
  const r = await attempt(() => writeRecord(db, {
    p_upserts: [{collection: 'stockMovements', id: 'SM-DIRECT-1',
      data: {companyId: 'C1', status: 'posted', itemCode: 'IT', warehouse: 'WH', qty: 5, kind: 'in'}}],
    p_deletes: []}));
  const stored = (await db.query("select data->>'status' s from public.records where collection='stockMovements' and id='SM-DIRECT-1'")).rows[0];
  record('INV-245-1', 'حرکت انبار posted از مسیر نوشتن عادی پذیرفته نشود',
    !r.ok && r.code === 'FINORA_INVENTORY_APPROVE_REQUIRED' && stored?.s !== 'posted',
    r.ok ? 'accepted status=' + (stored || {}).s : r.code);
  await db.close();
}

// INV-2 — #245: انبارگردانی posted از مسیر نوشتن عادی.
{
  const db = await fresh();
  const r = await attempt(() => writeRecord(db, {
    p_upserts: [{collection: 'inventoryCounts', id: 'IC-DIRECT-1',
      data: {companyId: 'C1', status: 'posted', warehouse: 'WH'}}], p_deletes: []}));
  const stored = (await db.query("select data->>'status' s from public.records where collection='inventoryCounts' and id='IC-DIRECT-1'")).rows[0];
  record('INV-245-2', 'انبارگردانی posted از مسیر نوشتن عادی پذیرفته نشود',
    !r.ok && r.code === 'FINORA_INVENTORY_APPROVE_REQUIRED' && stored?.s !== 'posted',
    r.ok ? 'accepted status=' + (stored || {}).s : r.code);
  await db.close();
}

// INV-3 — #246: پیش‌نویس معتبر باید از همان مسیر نوشته شود (کنترل مثبت).
{
  const db = await fresh();
  const r = await attempt(() => writeRecord(db, {
    p_upserts: [{collection: 'stockMovements', id: 'SM-DRAFT-1',
      data: {companyId: 'C1', status: 'draft', itemCode: 'IT', warehouse: 'WH', qty: 5, kind: 'in'}}], p_deletes: []}));
  const stored = (await db.query("select data->>'status' s from public.records where collection='stockMovements' and id='SM-DRAFT-1'")).rows[0];
  record('INV-246-1', 'پیش‌نویس معتبر انبار باید ذخیره شود (کنترل مثبت)',
    r.ok && stored?.s === 'draft', r.ok ? 'draft stored' : r.code);
  await db.close();
}

// INV-4 — draft → posted از مسیر نوشتن عادی (همان شکاف #245 در UPDATE).
{
  const db = await fresh();
  await writeRecord(db, {p_upserts: [{collection: 'stockMovements', id: 'SM-D2',
    data: {companyId: 'C1', status: 'draft', itemCode: 'IT', warehouse: 'WH', qty: 3, kind: 'in'}}], p_deletes: []});
  const r = await attempt(() => writeRecord(db, {p_upserts: [{collection: 'stockMovements', id: 'SM-D2',
    data: {companyId: 'C1', status: 'posted', itemCode: 'IT', warehouse: 'WH', qty: 3, kind: 'in'}}], p_deletes: []}));
  const stored = (await db.query("select data->>'status' s from public.records where collection='stockMovements' and id='SM-D2'")).rows[0];
  record('INV-245-3', 'پیش‌نویس انبار از مسیر نوشتن عادی posted نشود',
    stored?.s === 'draft' && r.code === 'FINORA_INVENTORY_APPROVE_REQUIRED',
    'status=' + (stored || {}).s + (r.ok ? '' : ' ' + r.code));
  await db.close();
}


// INV-5 — تأیید مجاز: مالک پیش‌نویس را قطعی می‌کند ⇒ حرکت انبار ساخته می‌شود.
{
  const db = await fresh();
  await db.exec(`create table if not exists public.finora_warehouses(
    id uuid primary key default gen_random_uuid(), owner_id uuid not null, company_id text not null,
    code text not null, title text not null, active boolean not null default true,
    created_at timestamptz not null default now(), unique(owner_id, company_id, code));
  insert into public.finora_warehouses(owner_id, company_id, code, title)
  values ('${U}','C1','WH','انبار مرکزی') on conflict do nothing;`);
  await writeRecord(db, {p_upserts: [{collection: 'stockMovements', id: 'SM-AP-1',
    data: {companyId: 'C1', status: 'draft', kind: 'adjustment_in', productId: 'P1',
           warehouseCode: 'WH', qty: 7, unitCost: 1000, date: '1405/09/15'}}], p_deletes: []});
  const r = await attempt(() => db.query('select public.finora_inventory_approve($1,$2::jsonb) as r',
    ['SM-AP-1', JSON.stringify({})]).then((x) => x.rows[0].r));
  const st = (await db.query("select data->>'status' s from public.records where id='SM-AP-1'")).rows[0]?.s;
  const moves = (await db.query("select count(*)::int c from public.finora_stock_movements where source_id='SM-AP-1'")).rows[0]?.c;
  record('INV-245-4', 'تأیید مجاز: پیش‌نویس posted و یک حرکت انبار ساخته شود',
    r.ok && st === 'posted' && moves === 1, r.ok ? 'status=' + st + ' moves=' + moves : r.code);

  // INV-6 — تکرار تأیید: هیچ حرکت دوم/شمارهٔ اضافی.
  const r2 = await attempt(() => db.query('select public.finora_inventory_approve($1,$2::jsonb) as r',
    ['SM-AP-1', JSON.stringify({})]).then((x) => x.rows[0].r));
  const moves2 = (await db.query("select count(*)::int c from public.finora_stock_movements where source_id='SM-AP-1'")).rows[0]?.c;
  record('INV-245-5', 'تکرار تأیید حرکت دوم نسازد (idempotent)',
    moves2 === 1, 'moves=' + moves2 + (r2.ok ? '' : ' ' + r2.code));
  await db.close();
}

// INV-7 — رد مجوز: کاربر بدون approve نمی‌تواند تأیید کند.
{
  const db = await fresh();
  await db.exec(`create table if not exists public.finora_warehouses(
    id uuid primary key default gen_random_uuid(), owner_id uuid not null, company_id text not null,
    code text not null, title text not null, active boolean not null default true,
    created_at timestamptz not null default now(), unique(owner_id, company_id, code));`);
  const other = '22222222-2222-2222-2222-222222222222';
  await writeRecord(db, {p_upserts: [{collection: 'stockMovements', id: 'SM-DENY-1',
    data: {companyId: 'C1', status: 'draft', kind: 'adjustment_in', productId: 'P1',
           warehouseCode: 'WH', qty: 2, unitCost: 500, date: '1405/09/15'}}], p_deletes: []});
  await setSession(db, {uid: other, license: 'on'});
  const r = await attempt(() => db.query('select public.finora_inventory_approve($1,$2::jsonb) as r',
    ['SM-DENY-1', JSON.stringify({})]).then((x) => x.rows[0].r));
  const st = (await db.query("select data->>'status' s from public.records where id='SM-DENY-1'")).rows[0]?.s;
  record('INV-245-6', 'رد مجوز: کاربر بدون approve نه تأیید می‌کند نه رکورد را تغییر می‌دهد',
    !r.ok && r.code === 'FINORA_INVENTORY_APPROVE_DENIED' && st === 'draft',
    (r.ok ? 'accepted' : r.code) + ' status=' + st);
  await db.close();
}

// INV-8 — انبارگردانی بدون اختلاف: posted می‌شود ولی حرکت انباری ساخته نمی‌شود.
{
  const db = await fresh();
  await writeRecord(db, {p_upserts: [{collection: 'inventoryCounts', id: 'IC-ZERO-1',
    data: {companyId: 'C1', status: 'draft', productId: 'P1', warehouseCode: 'WH',
           difference: 0, date: '1405/09/15'}}], p_deletes: []});
  const r = await attempt(() => db.query('select public.finora_inventory_count_approve($1,$2::jsonb) as r',
    ['IC-ZERO-1', JSON.stringify({})]).then((x) => x.rows[0].r));
  const st = (await db.query("select data->>'status' s from public.records where id='IC-ZERO-1'")).rows[0]?.s;
  const moves = (await db.query("select count(*)::int c from public.finora_stock_movements where source_id='IC-ZERO-1'")).rows[0]?.c;
  record('INV-246-2', 'انبارگردانی بدون اختلاف: posted بدون حرکت انباری',
    r.ok && st === 'posted' && moves === 1 - 1, r.ok ? 'status=' + st + ' moves=' + moves : r.code);
  await db.close();
}


// INV-9 — قرارداد کدهای خطای اقدام تأیید: هر کد باید واقعاً تحریک و سنجیده شود.
{
  const db = await fresh();
  const empty = await attempt(() => db.query("select public.finora_inventory_approve('',$1::jsonb) as r",
    [JSON.stringify({})]).then((x) => x.rows[0].r));
  record('INV-247-1', 'تأیید بدون شناسهٔ رکورد کد قراردادی برمی‌گرداند',
    !empty.ok && empty.code === 'FINORA_INVENTORY_RECORD_REQUIRED', empty.code);

  const missing = await attempt(() => db.query('select public.finora_inventory_approve($1,$2::jsonb) as r',
    ['SM-NOPE', JSON.stringify({})]).then((x) => x.rows[0].r));
  record('INV-247-2', 'تأیید رکورد ناموجود کد قراردادی برمی‌گرداند',
    !missing.ok && missing.code === 'FINORA_INVENTORY_RECORD_NOT_FOUND', missing.code);

  await writeRecord(db, {p_upserts: [{collection: 'stockMovements', id: 'SM-NOITEM',
    data: {companyId: 'C1', status: 'draft', kind: 'adjustment_in', qty: 1, unitCost: 10, date: '1405/09/15'}}], p_deletes: []});
  const payload = await attempt(() => db.query('select public.finora_inventory_approve($1,$2::jsonb) as r',
    ['SM-NOITEM', JSON.stringify({})]).then((x) => x.rows[0].r));
  const still = (await db.query("select data->>'status' s from public.records where id='SM-NOITEM'")).rows[0]?.s;
  record('INV-247-3', 'تأیید بدون کالا/انبار رد می‌شود و رکورد پیش‌نویس می‌ماند',
    !payload.ok && payload.code === 'FINORA_INVENTORY_PAYLOAD_INVALID' && still === 'draft', payload.code);

  const noCount = await attempt(() => db.query('select public.finora_inventory_count_approve($1,$2::jsonb) as r',
    ['IC-NOPE', JSON.stringify({})]).then((x) => x.rows[0].r));
  record('INV-247-4', 'تأیید انبارگردانی ناموجود کد قراردادی برمی‌گرداند',
    !noCount.ok && noCount.code === 'FINORA_INVENTORY_COUNT_NOT_FOUND', noCount.code);
  await db.close();
}

console.log('================ SUMMARY ================');
console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
if (failures) process.exit(1);
