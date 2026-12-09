// ============================================================================
// F03 — فروش اتمیک باید **منبع** را هم در همان تراکنش قطعی کند.
//
// نقص اثبات‌شده روی استک واقعی (نه فرض): پس از `finora_post_sale` سند posted
// و حرکت‌های انبار ثبت می‌شدند، ولی فاکتور در `draft` می‌ماند و
// `journalVoucherId` نداشت ⇒ «سند قطعی برای منبعی که پیش‌نویس است» و امکان
// تکرار فروش روی همان فاکتور.
//
// قاعده: پیوند در همان تراکنش، یک‌بار، و تکرار همان فروش سند دوم نمی‌سازد.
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
  '20261206060000_finora_stock_kardex.sql',
  '20261209000000_finora_post_sale_atomic.sql',
  '20261210000000_finora_server_side_posting_lines.sql',
  '20261210010000_finora_post_sale_authoritative_lines.sql',
  '20261211040000_finora_post_sale_links_source.sql',
  '20261211080000_finora_post_event_direction_lowest_layer.sql',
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
    ($1,'postingProfiles','PP1','{"companyId":"C1","kind":"sale","debitAccountId":"A1","creditAccountId":"A2","active":true}'::jsonb),
    ($1,'invoices','S1','{"companyId":"C1","grandTotal":200,"accountingStatus":"draft","paymentMethod":"credit"}'::jsonb)`, [U, FY]);
  await db.query(`insert into public.finora_warehouses(owner_id,company_id,code,title,active)
    values ($1,'C1','WH1','انبار',true) on conflict do nothing`, [U]);
  await db.exec('set session_replication_role = origin;');
  await setSession(db, {uid: U, license: 'on'});
  // موجودی اولیه از راه همین موتور (حرکت append-only است، حذف ندارد).
  for (let i = 0; i < 2; i++) {
    await db.query(`select public.finora_stock_move($1::jsonb)`, [JSON.stringify({
      warehouseCode: 'WH1', itemCode: 'IT' + i, kind: 'opening', qty: 20, unitCost: 50,
      date: '1405/01/01', sourceType: 'opening', sourceId: 'OPEN' + i,
      idempotencyKey: 'opening|IT' + i})]);
  }
  return db;
}
const invoice = async (db, id) => (await db.query('select data from public.records where collection=$1 and id=$2', ['invoices', id])).rows[0].data;
const voucherCount = async (db) => (await db.query("select count(*)::int c from public.records where collection='journalVouchers'")).rows[0].c;
// قرارداد واقعی: event تودرتو، و ردیف‌های انبار هم‌سطح. همان شکلی که
// posting-engine-client می‌فرستد (طرح مسطح قبلی با FINORA_SOURCE_REQUIRED رد می‌شد).
const sale = (db, over = {}) => db.query('select public.finora_post_sale($1::jsonb) as r', [JSON.stringify({
  warehouseCode: 'WH1',
  stockLines: [{itemCode: 'IT0', qty: 2}, {itemCode: 'IT1', qty: 1}],
  event: {
    companyId: 'C1', fiscalYearId: FY, date: '1405/02/01', description: 'sale', reference: '7',
    voucherType: 'sale', postingKind: 'sale', sourceType: 'sale', sourceId: 'S1', sourceVersion: 1,
    sourceCollection: 'invoices',
    lines: [{accountId: 'A1', debit: 200, credit: 0}, {accountId: 'A2', debit: 0, credit: 200}],
  },
  ...over,
})]).then((x) => x.rows[0].r);

// L1/L2 — پیوند منبع در همان تراکنش
{
  const db = await fresh();
  const r = await attempt(() => sale(db));
  const inv = await invoice(db, 'S1');
  record('F03-LINK-1', 'فروش اتمیک منبع را به سند قطعی پیوند می‌دهد',
    r.ok && r.value.sourceLinked === true && !!inv.journalVoucherId && inv.accountingStatus === 'posted',
    JSON.stringify({link: inv.journalVoucherId || '', st: inv.accountingStatus, linked: r.ok && r.value.sourceLinked}));
  record('F03-LINK-2', 'سند پیوندخورده همان سند واقعی و posted است',
    (await db.query("select data->>'status' s from public.records where collection='journalVouchers' and id=$1", [inv.journalVoucherId || 'x'])).rows[0]?.s === 'posted');
  await db.close();
}

// L3 — تکرار همان فروش (پاسخ ازدست‌رفته): صفر سند دوم، صفر حرکت دوم، پیوند نکشیده.
{
  const db = await fresh();
  const first = await attempt(() => sale(db));
  const inv1 = await invoice(db, 'S1');
  const v1 = await voucherCount(db);
  const second = await attempt(() => sale(db));
  const inv2 = await invoice(db, 'S1');
  const after = await voucherCount(db);
  record('F03-LINK-3', 'تکرار فروش سند دوم نمی‌سازد و پیوند را جابه‌جا نمی‌کند',
    second.ok && after === v1 && inv2.journalVoucherId === inv1.journalVoucherId,
    JSON.stringify({vouchers: [v1, after], first: inv1.journalVoucherId, second: inv2.journalVoucherId}));
  await db.close();
}

// L4 — رد شدن پیش از نوشتن: منبع دست‌نخورده می‌ماند (هیچ پیوند نیمه‌کاره).
{
  const db = await fresh();
  await db.query(`update public.records set data = data || '{"grandTotal":999}'::jsonb where id='S1'`);
  const base = await invoice(db, 'S1');
  const r = await attempt(() => sale(db));
  const after = await invoice(db, 'S1');
  record('F03-LINK-4', 'رد شدن فروش، منبع را پیش‌نویس و بی‌پیوند نگه می‌دارد',
    !r.ok && !after.journalVoucherId && after.accountingStatus === base.accountingStatus && (await voucherCount(db)) === 0,
    r.code || 'ACCEPTED');
  await db.close();
}

// L5 — مسیر فروش هم باید جهت را بسنجد. `finora_post_sale` در نهایت به
// `finora_post_event` می‌رسد؛ اگر روزی این زنجیره عوض شود، آزمون زیر قرمز می‌شود
// و «جهت معکوس در فروش» دوباره بی‌گیت نمی‌ماند.
{
  const db = await fresh();
  const base = await invoice(db, 'S1');
  const r = await attempt(() => sale(db, {event: {
    companyId: 'C1', fiscalYearId: FY, date: '1405/02/01', description: 'sale', reference: '7',
    voucherType: 'sale', postingKind: 'sale', sourceType: 'sale', sourceId: 'S1', sourceVersion: 1,
    sourceCollection: 'invoices',
    lines: [{accountId: 'A2', debit: 200, credit: 0}, {accountId: 'A1', debit: 0, credit: 200}],
  }}));
  const after = await invoice(db, 'S1');
  record('F03-LINK-5', 'فروش با جهت معکوس ثبت نمی‌شود و منبع پیش‌نویس می‌ماند',
    !r.ok && after.accountingStatus === base.accountingStatus && !after.journalVoucherId,
    r.code || 'ACCEPTED');
  await db.close();
}

console.log('================ SUMMARY ================');
console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
if (failures) process.exit(1);
