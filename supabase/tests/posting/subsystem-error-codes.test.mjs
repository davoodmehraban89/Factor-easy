// گیت‌های کد خطای زیرسیستم‌ها — چک، انبار/COGS، مالیات، تأیید، صورت‌های مالی.
// هر کد FINORA_* که این زیرسیستم‌ها raise می‌کنند، یا یک ورودی نامعتبر آن را
// تولید می‌کند یا ثابت می‌شود از مسیر مجاز دست‌یافتنی نیست (کد دفاعی مرده).
// بوت هر زیرسیستم عیناً همان بوتِ سوئیت اختصاصی خودش است تا گیت روی همان
// پیکربندیِ واقعی بسنجد، نه یک پیکربندیِ حدسی.
import {PGlite} from '@electric-sql/pglite';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, installProfilesSchema, installOrganizationSchema, setSession} from './pgcompat.mjs';
import {readFileSync} from 'node:fs';

// سازگاری هارنس: هویت سازمانی در مخزن با organization_members است، نه ستون
// organization_id روی profiles (اصلاح ۲۰۲۶-۱۲-۰۷ — همین اختلاف یک باگ واقعی
// مهاجرت را در آزمون پنهان کرده بود).
async function seedMembership(db, userId, organizationId, isOwner = true) {
  await db.query(
    "insert into public.organizations(id,owner_user_id,name) values($1,$2,'org') on conflict (id) do nothing",
    [organizationId, userId]);
  await db.query(
    "insert into public.organization_members(organization_id,user_id,is_owner) values($1,$2,$3) on conflict do nothing",
    [organizationId, userId, isOwner]);
}


const R = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const M1 = R('20261206000000_finora_atomic_posting_engine.sql');
const M4 = R('20261206030000_finora_cheque_lifecycle.sql');
const M5 = R('20261206040000_finora_cheque_ledger.sql');
// فاز ۳: اثر دفتری چهک سند موقت می‌زاید (mode='draft') و بُعد طرف‌حساب می‌نویسد.
const M_DRAFT_MODE = R('20261211110000_finora_post_event_draft_mode.sql');
const M_CHEQUE_P3 = R('20261213090000_finora_cheque_post_effect_phase3.sql');
const M6 = R('20261206050000_finora_bank_reconciliation.sql');
const M7 = R('20261206060000_finora_stock_kardex.sql');
const M8 = R('20261206070000_finora_cogs.sql');
const M9 = R('20261206080000_finora_law_package.sql');
const M10 = R('20261206090000_finora_vat_period.sql');
const M2 = R('20261206020000_finora_sod_approval.sql');
const M11 = R('20261206100000_finora_approval_inbox.sql');
const M12 = R('20261206110000_finora_statements.sql');
const M_GUARD = R('20261206120000_finora_cheque_status_guard.sql');

const U = '11111111-1111-1111-1111-111111111111';
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CO = 'CO-1';
const FY = '55555555-5555-5555-5555-555555555555';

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

async function expectErr(fn, code) {
  try { await fn(); return {ok: false, detail: 'no error raised'}; }
  catch (e) { return {ok: e.message.includes(code), detail: e.message.split('\n')[0].slice(0, 120)}; }
}

// اصلاح SIGKILL: هر نمونهٔ PGlite حدود ۲۲۰MB RSS می‌گیرد و close() حافظهٔ WASM را
// آزاد نمی‌کند (سنجیده شد: ۶ نمونه ⇒ رشد خطی تا OOM). این فایل ۱۲ سناریو دارد و
// پیش از این ۱۱ نمونه می‌ساخت؛ روی میزبان ۲GB، OOM killer فرایند را وسط فایل
// می‌کشت و شکست در سناریوی ۵ ظاهر می‌شد — بی‌هیچ ارتباطی با خود سناریو.
//
// اصلاح: **یک** نمونهٔ مشترک که میان سناریوها با `drop schema public cascade`
// بازنشانی می‌شود (سنجش: ۶ دور متوالی ⇒ RSS ثابت ۷۶۵MB، بدون رشد). جداسازی
// سناریوها حفظ می‌شود و هیچ سنجه‌ای حذف نشد.
let sharedDb = null;
async function baseDb(migrations) {
  if (!sharedDb) sharedDb = new PGlite();
  else await sharedDb.exec('drop schema if exists public cascade; create schema public;');
  const db = sharedDb;
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  await installProfilesSchema(db); await installOrganizationSchema(db);
  for (const m of migrations) await db.exec(m);
  await seedMembership(db, U, ORG, true);
  await db.query(`insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing`, [U]);
  await setSession(db, {uid: U, license: 'on'});
  return db;
}

async function seedLedger(db) {
  const put = (col, id, data) =>
    db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,$3,$4,$5::jsonb)`,
      [U, ORG, col, id, JSON.stringify(data)]);
  await put('companies', CO, {id: CO, name: 'شرکت آزمون'});
  await put('fiscalYears', FY, {id: FY, companyId: CO, startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'});
  await put('accounts', 'ACC-CASH', {id: 'ACC-CASH', companyId: CO, code: '1101', title: 'صندوق', active: true, postingAllowed: true});
  await put('accounts', 'ACC-REV', {id: 'ACC-REV', companyId: CO, code: '4101', title: 'فروش', active: true, postingAllowed: true});
}

async function main() {

// ============================ چک: وضعیت لازم است ============================
{
  const db = await baseDb([M1, M4, M5, M_DRAFT_MODE, M_CHEQUE_P3, M_GUARD]);
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'cheques','CHQ-S1',$3::jsonb)`,
    [U, ORG, JSON.stringify({id: 'CHQ-S1', companyId: CO, direction: 'outgoing', amount: 5000, status: 'registered'})]);
  const r = await expectErr(() => db.query(`select public.finora_cheque_transition($1,$2,$3)`, ['CHQ-S1', '', null]),
    'FINORA_CHEQUE_STATUS_REQUIRED');
  record('S01', 'انتقال چک به وضعیت خالی با FINORA_CHEQUE_STATUS_REQUIRED رد می‌شود', r.ok, r.detail);
}

// ============================ چک: مبلغ نامعتبر ============================
{
  const db = await baseDb([M1, M4, M5, M_DRAFT_MODE, M_CHEQUE_P3, M_GUARD]);
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'cheques','CHQ-S2',$3::jsonb)`,
    [U, ORG, JSON.stringify({id: 'CHQ-S2', companyId: CO, direction: 'outgoing', amount: 0, status: 'registered'})]);
  const r = await expectErr(() => db.query(`select public.finora_cheque_post_effect($1,$2,$3,$4)`, ['CHQ-S2', 'registered', 'deposited', '1405/05/12']),
    'FINORA_CHEQUE_AMOUNT_INVALID');
  record('S02', 'اثر دفتری چک با مبلغ صفر با FINORA_CHEQUE_AMOUNT_INVALID رد می‌شود', r.ok, r.detail);
}

// ============================ چک: ترتیب مهاجرت ============================
// مهاجرت status-guard اگر finora_cheque_transition وجود نداشته باشد باید با
// FINORA_MIGRATION_ORDER شکست بخورد، نه با خطای مبهمِ «تابع نیست». برای رسیدن
// به همان نقطه، جدول رویداد را با استابِ حداقلی می‌سازیم.
{
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db);
  await db.exec(`create table public.finora_cheque_events (owner_id uuid, txid bigint)`);
  const r = await expectErr(() => db.exec(M_GUARD), 'FINORA_MIGRATION_ORDER');
  record('S03', 'مهاجرت status-guard بدون تابع انتقال با FINORA_MIGRATION_ORDER شکست می‌خورد', r.ok, r.detail);
}

// ============================ انبار: حرکت تغییرناپذیر است ============================
{
  const db = await baseDb([M1, M7]);
  await db.query(`insert into public.finora_warehouses(owner_id, company_id, code, title, active) values($1,$2,'WH1','انبار ۱', true)`, [U, CO]);
  await db.query(`insert into public.finora_stock_movements(owner_id, company_id, warehouse_code, item_code, kind, qty, unit_cost, v_date)
                  values($1,$2,'WH1','ITEM1','in',10,1000,'1405/05/01')`, [U, CO]);
  const upd = await expectErr(() => db.exec(`update public.finora_stock_movements set qty = 5`), 'FINORA_STOCK_MOVEMENT_IMMUTABLE');
  const del = await expectErr(() => db.exec(`delete from public.finora_stock_movements`), 'FINORA_STOCK_MOVEMENT_IMMUTABLE');
  record('S04', 'ویرایش/حذف حرکت انبار با FINORA_STOCK_MOVEMENT_IMMUTABLE رد می‌شود', upd.ok && del.ok,
    'upd=' + upd.detail.slice(0, 30) + ' del=' + del.detail.slice(0, 30));
}

// ============================ COGS: ورودی‌های نامعتبر ============================
{
  const db = await baseDb([M1, M7, M8]);
  await seedLedger(db);
  const sale = (over) => JSON.stringify({
    companyId: CO, fiscalYearId: FY, date: '1405/05/12', invoiceId: 'INV-S5',
    warehouseCode: 'WH1', itemCode: 'ITEM1', qty: 2, unitPrice: 5000, ...over,
  });
  const noInvPayload = JSON.stringify({companyId: CO, fiscalYearId: FY, date: '1405/05/12',
    warehouseCode: 'WH1', itemCode: 'ITEM1', qty: 2, unitPrice: 5000});
  const noInv = await expectErr(() => db.query(`select public.finora_sale_with_cogs($1::jsonb)`, [noInvPayload]),
    'FINORA_INVOICE_REQUIRED');
  const badQty = await expectErr(() => db.query(`select public.finora_sale_with_cogs($1::jsonb)`, [sale({qty: 0})]),
    'FINORA_SALE_QTY_INVALID');
  const badPrice = await expectErr(() => db.query(`select public.finora_sale_with_cogs($1::jsonb)`, [sale({unitPrice: -1})]),
    'FINORA_SALE_PRICE_INVALID');
  record('S05', 'فروش بدون فاکتور/با مقدار صفر/با قیمت منفی به‌ترتیب با سه کد صریح رد می‌شود',
    noInv.ok && badQty.ok && badPrice.ok,
    noInv.detail.slice(0, 22) + ' | ' + badQty.detail.slice(0, 22) + ' | ' + badPrice.detail.slice(0, 22));
}

// ============================ COGS: STOCK_MOVE_FAILED دست‌نیافتنی است ============================
// finora_sale_with_cogs بعد از حرکت انبار بررسی می‌کند: «اگر حرکت ok نبود،
// STOCK_MOVE_FAILED». اما finora_stock_move هرگز ok=false برنمی‌گرداند —
// یا ok=true برمی‌گرداند یا خودش raise می‌کند (WAREHOUSE_UNKNOWN،
// STOCK_INSUFFICIENT و…). پس این کد از مسیر مجاز هرگز نمی‌رسد. این گیت هر دو
// سایه‌زن را پین می‌کند: حرکت ناموفق WAREHOUSE_UNKNOWN می‌دهد، و فروشِ بدون
// موجودی STOCK_INSUFFICIENT — نه STOCK_MOVE_FAILED.
{
  const db = await baseDb([M1, M7, M8]);
  await seedLedger(db);
  const move = await expectErr(() => db.query(`select public.finora_stock_move($1::jsonb)`,
    [JSON.stringify({warehouseCode: 'NOPE', itemCode: 'ITEM1', kind: 'in', qty: 1, unitCost: 100, date: '1405/05/01'})]),
    'FINORA_WAREHOUSE_UNKNOWN');
  const sale = await expectErr(() => db.query(`select public.finora_sale_with_cogs($1::jsonb)`,
    [JSON.stringify({companyId: CO, fiscalYearId: FY, date: '1405/05/12', invoiceId: 'INV-S6',
      warehouseCode: 'NOPE', itemCode: 'ITEM1', qty: 1, unitPrice: 100})]),
    'FINORA_STOCK_INSUFFICIENT');
  record('S06', 'STOCK_MOVE_FAILED دست‌نیافتنی است (حرکت ناموفق WAREHOUSE_UNKNOWN و فروش بی‌موجودی STOCK_INSUFFICIENT می‌دهند)',
    move.ok && sale.ok && !move.detail.includes('STOCK_MOVE_FAILED') && !sale.detail.includes('STOCK_MOVE_FAILED'),
    'move→' + move.detail.slice(0, 25) + ' sale→' + sale.detail.slice(0, 25));
}

// ============================ مالیات: خالص فروش نامعتبر ============================
{
  const db = await baseDb([M1, M5, M6, M7, M8, M9, M10]);
  const r = await expectErr(() => db.query(`select public.finora_sale_with_vat($1::jsonb)`,
    [JSON.stringify({companyId: CO, date: '1405/05/12', net: 0})]), 'FINORA_SALE_NET_INVALID');
  record('S07', 'فروش با VAT با خالص صفر با FINORA_SALE_NET_INVALID رد می‌شود', r.ok, r.detail);
}

// ============================ مالیات: دورهٔ تسویه‌شده ============================
{
  const db = await baseDb([M1, M5, M6, M7, M8, M9, M10]);
  await db.query(`insert into public.finora_tax_periods(owner_id, company_id, code, from_date, to_date, status)
                  values($1,$2,'1405-Q1','1405/01/01','1405/03/31','settled')`, [U, CO]);
  const r = await expectErr(() => db.query(`select public.finora_tax_period_settle($1,$2,$3,$4)`, [CO, '1405-Q1', FY, '1405/04/10']),
    'FINORA_TAX_PERIOD_ALREADY_SETTLED');
  record('S08', 'تسویهٔ دوبارهٔ دورهٔ تسویه‌شده با FINORA_TAX_PERIOD_ALREADY_SETTLED رد می‌شود', r.ok, r.detail);
}

// ============================ مالیات: چیزی برای تسویه نیست ============================
{
  const db = await baseDb([M1, M5, M6, M7, M8, M9, M10]);
  await db.query(`insert into public.finora_tax_periods(owner_id, company_id, code, from_date, to_date, status)
                  values($1,$2,'1405-Q2','1405/04/01','1405/06/31','filed')`, [U, CO]);
  // بدون هیچ سند posted، payable صفر است
  const r = await expectErr(() => db.query(`select public.finora_tax_period_settle($1,$2,$3,$4)`, [CO, '1405-Q2', FY, '1405/07/10']),
    'FINORA_TAX_NOTHING_TO_SETTLE');
  record('S09', 'تسویهٔ دورهٔ ثبت‌شدهٔ بدون بدهی با FINORA_TAX_NOTHING_TO_SETTLE رد می‌شود', r.ok, r.detail);
}

// ============================ تأیید: آرتیکل‌ها لازم‌اند ============================
{
  const db = await baseDb([M1, M2, M11]);
  // نکتهٔ سه‌ارزشی SQL: `jsonb_typeof(p_event->'lines')` برای کلیدِ غایب NULL است و
  // `NULL <> 'array'` هم NULL (نه true) — پس «lines غایب» به بررسی مبلغ می‌افتد و
  // FINORA_EVENT_AMOUNT_INVALID می‌دهد. هر دو رد می‌کنند؛ فقط کد متفاوت است.
  // «lines حاضر ولی غیرآرایه‌ای» همان FINORA_EVENT_LINES_REQUIRED را می‌دهد.
  const notArr = await expectErr(() => db.query(`select public.finora_request_post_approval($1::jsonb)`,
    [JSON.stringify({companyId: CO, sourceType: 'sale', sourceId: 'INV-S10', lines: 'دو آرتیکل'})]),
    'FINORA_EVENT_LINES_REQUIRED');
  const missing = await expectErr(() => db.query(`select public.finora_request_post_approval($1::jsonb)`,
    [JSON.stringify({companyId: CO, sourceType: 'sale', sourceId: 'INV-S10b'})]),
    'FINORA_EVENT_AMOUNT_INVALID');
  record('S10', 'آرتیکل غیرآرایه‌ای با FINORA_EVENT_LINES_REQUIRED و آرتیکل غایب با FINORA_EVENT_AMOUNT_INVALID رد می‌شود',
    notArr.ok && missing.ok, notArr.detail.slice(0, 30) + ' | ' + missing.detail.slice(0, 30));
}

// ============================ تأیید: مبلغ نامعتبر ============================
{
  const db = await baseDb([M1, M2, M11]);
  const r = await expectErr(() => db.query(`select public.finora_request_post_approval($1::jsonb)`,
    [JSON.stringify({companyId: CO, sourceType: 'sale', sourceId: 'INV-S11',
      lines: [{accountId: 'A', debit: 0, credit: 0}, {accountId: 'B', debit: 0, credit: 0}]})]),
    'FINORA_EVENT_AMOUNT_INVALID');
  record('S11', 'درخواست تأیید با جمع بدهکار صفر با FINORA_EVENT_AMOUNT_INVALID رد می‌شود', r.ok, r.detail);
}

// ============================ صورت‌های مالی: ترازنامهٔ ناتراز ============================
// ترازنامه باید تراز باشد یا خطا بدهد — نه عدد آرام. سند ناتراز را مستقیم
// می‌سازیم (مسیر مجازِ post_event ناتراز نمی‌سازد، پس تنها راهِ رسیدن به این
// حالت دادهٔ ساخته‌شده است؛ دقیقاً همان چیزی که این گارد برایش نوشته شده).
{
  const db = await baseDb([M1, M12]);
  await seedLedger(db);
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'journalVouchers','JV-UNBAL',$3::jsonb)`,
    [U, ORG, JSON.stringify({id: 'JV-UNBAL', companyId: CO, fiscalYearId: FY, number: '9101', date: '1405/05/12', status: 'draft'})]);
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'journalLines','JL-1',$3::jsonb)`,
    [U, ORG, JSON.stringify({voucherId: 'JV-UNBAL', accountId: 'ACC-CASH', debit: 100, credit: 0})]);
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'journalLines','JL-2',$3::jsonb)`,
    [U, ORG, JSON.stringify({voucherId: 'JV-UNBAL', accountId: 'ACC-REV', debit: 0, credit: 60})]);
  await db.query(`update public.records set data = data || '{"status":"posted"}'::jsonb where collection='journalVouchers' and id='JV-UNBAL'`);
  const r = await expectErr(() => db.query(`select public.finora_balance_sheet($1,$2)`, [CO, '1405/12/29']),
    'FINORA_TRIAL_BALANCE_NOT_BALANCED');
  record('S12', 'ترازنامهٔ ناتراز با FINORA_TRIAL_BALANCE_NOT_BALANCED رد می‌شود (نه عدد آرام)', r.ok, r.detail);
}

}

// بستن همهٔ نمونه‌ها پیش از گزارش و خروج — همان اصلاح که SIGKILL را رفع می‌کند.
const closeAll = async () => { try { if (sharedDb) await sharedDb.close(); } catch (_) {} sharedDb = null; };

main().then(async () => {
console.log('\n================ SUMMARY ================');
const passed = results.filter(r => r.ok).length;
console.log(`TOTAL ${results.length} | PASS ${passed} | FAIL ${results.length - passed}`);
if (failures) {
  console.log('\nFAILED:');
  results.filter(r => !r.ok).forEach(r => printLine('FAILED', String(r.id), '', String(r.code || '')));
}
  await closeAll();
  process.exit(failures ? 1 : 0);
}).catch(async (e) => {
  console.log('\nHARNESS_ERROR: ' + (e && e.message ? String(e.message).slice(0,400) : String(e)));
  await closeAll();
  process.exit(2);
});
