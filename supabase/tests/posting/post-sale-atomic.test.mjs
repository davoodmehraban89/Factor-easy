// ============================================================================
// قرارداد فروش اتمیک (finora_post_sale) — سند و گردش انبار در یک تراکنش.
//
// چرا این آزمون وجود دارد: مسیر قدیمی اول سند را قطعی می‌کرد و بعد موجودی را
// کم می‌کرد. با موجودی ناکافی در ردیف دوم، سند قطعی بدون گردش کامل انبار
// می‌ماند. این آزمون همان معیار پذیرش مالک را می‌سنجد:
//   شکست  ⇒ نه سند، نه حرکت (حتی برای ردیف اول)
//   موفقیت ⇒ دقیقاً یک سند و یک حرکت درست به‌ازای هر ردیف
//   تکرار  ⇒ همان یک سند و همان حرکت‌ها (idempotent)
// ============================================================================
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, setSession, installProfilesSchema, installOrganizationSchema} from './pgcompat.mjs';

const M1 = readFileSync(new URL('../../migrations/20261206000000_finora_atomic_posting_engine.sql', import.meta.url), 'utf8');
const M7 = readFileSync(new URL('../../migrations/20261206060000_finora_stock_kardex.sql', import.meta.url), 'utf8');
// گارد سازمان: رکورد بدون organization_id سازمان جاری را می‌گیرد.
const M8 = readFileSync(new URL('../../migrations/20261208000000_finora_posting_rls_organization.sql', import.meta.url), 'utf8');
const M9 = readFileSync(new URL('../../migrations/20261209000000_finora_post_sale_atomic.sql', import.meta.url), 'utf8');
// F03: مرجع تعیین آرتیکل سمت سرور (بدون پروفایل، مسیر قبلی حفظ می‌شود).
const MF1 = readFileSync(new URL('../../migrations/20261210000000_finora_server_side_posting_lines.sql', import.meta.url), 'utf8');
const MF2 = readFileSync(new URL('../../migrations/20261210010000_finora_post_sale_authoritative_lines.sql', import.meta.url), 'utf8');

const U = '11111111-1111-1111-1111-111111111111';
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CO = 'CO-1';
// موتور ثبت شناسهٔ سال مالی را uuid می‌خواند؛ شناسه باید uuid معتبر باشد.
const FY = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

const results = []; let failures = 0; let pendingErr = '';
process.on('uncaughtException', (e) => { pendingErr = String((e && e.message) || e); });
process.on('unhandledRejection', (e) => { pendingErr = String((e && e.message) || e); });
const codeOf = (e) => (String((e && e.message) || '').match(/FINORA_[A-Z_]+/) || [''])[0];
function record(id, title, ok, code = '') {
  results.push({id, title, ok, code}); if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (code ? '  [' + code + ']' : ''));
}
async function call(db, sql, params) {
  pendingErr = '';
  try { const r = await db.query(sql, params); return {ok: true, j: r.rows[0] ? r.rows[0].j : null}; }
  catch (e) { await new Promise((r) => setTimeout(r, 0));
    if (process.env.PSA_DEBUG) console.log('DBG ' + String((e && e.message) || e).split('\n').slice(0,6).join(' | '));
    return {ok: false, code: codeOf(e) || codeOf(pendingErr) || 'error'}; }
}

let SHARED = null;
async function boot() {
  if (SHARED) return SHARED;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db); await installExistingRepoGuards(db);
  await installProfilesSchema(db); await installOrganizationSchema(db);
  await db.exec(M1); await db.exec(M7); await db.exec(M8); await db.exec(M9);
  await db.exec(MF1); await db.exec(MF2);
  SHARED = db; return db;
}

// حساب‌ها و سال مالی باز؛ همان پیش‌شرط‌هایی که موتور ثبت می‌سنجد.
async function fresh() {
  const db = await boot();
  await db.exec('truncate table public.finora_stock_movements; truncate table public.finora_warehouses;');
  // truncate لازم است: گارد «سند قطعی تغییرناپذیر» حذف ردیفی را رد می‌کند.
  await db.exec('truncate table public.records;');
  await db.query("insert into public.organizations(id,owner_user_id,name) values($1,$2,'org') on conflict (id) do nothing", [ORG, U]);
  await db.query("insert into public.organization_members(organization_id,user_id,is_owner) values($1,$2,true) on conflict do nothing", [ORG, U]);
  await db.query("insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing", [U]);
  await setSession(db, {uid: U, license: 'on'});
  await db.query("insert into public.finora_warehouses(owner_id,company_id,code,title) values($1,$2,'W1','انبار مرکزی')", [U, CO]);
  const rec = async (collection, id, data) => {
    await db.query('insert into public.records(owner_id,collection,id,data) values($1,$2,$3,$4)',
      [U, collection, id, JSON.stringify(data)]);
  };
  await rec('companies', CO, {id: CO, name: 'شرکت آزمون', isActive: true});
  await rec('fiscalYears', FY, {id: FY, title: '۱۴۰۵', companyId: CO, startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'});
  await rec('accounts', 'A-CASH', {id: 'A-CASH', companyId: CO, code: '1101', title: 'صندوق', postingAllowed: true, active: true});
  await rec('accounts', 'A-REV', {id: 'A-REV', companyId: CO, code: '4101', title: 'فروش', postingAllowed: true, active: true});
  await db.query("insert into public.finora_stock_movements(owner_id,company_id,warehouse_code,item_code,kind,qty,unit_cost,v_date,idempotency_key) values($1,$2,'W1','SKU-A','opening',5,100,'1405/02/01','open|A')", [U, CO]);
  await db.query("insert into public.finora_stock_movements(owner_id,company_id,warehouse_code,item_code,kind,qty,unit_cost,v_date,idempotency_key) values($1,$2,'W1','SKU-B','opening',1,100,'1405/02/01','open|B')", [U, CO]);
  return db;
}

const lines = [
  {accountId: 'A-CASH', debit: 3000, credit: 0},
  {accountId: 'A-REV', debit: 0, credit: 3000},
];
const salePayload = (sourceId, stockLines) => ({
  warehouseCode: 'W1',
  date: '1405/02/01',
  event: {companyId: CO, fiscalYearId: FY, date: '1405/02/01', description: 'فروش', voucherType: 'sale',
    sourceType: 'sale', sourceId, sourceVersion: 1, lines},
  stockLines
});
const postSale = (db, payload) => call(db, 'select public.finora_post_sale($1::jsonb) as j', [JSON.stringify(payload)]);
const count = async (db, sql, params = []) => Number((await db.query(sql, params)).rows[0].c);

async function main() {
  // PS-01: موفقیت ⇒ یک سند، دو حرکت، موجودی درست.
  {
    const db = await fresh();
    const r = await postSale(db, salePayload('SALE-OK', [
      {itemCode: 'SKU-A', qty: 2, unitCost: 100},
      {itemCode: 'SKU-B', qty: 1, unitCost: 100},
    ]));
    record('PS-01', 'فروش دوکالایی با موجودی کافی کامل می‌شود', r.ok && r.j.ok === true, r.ok ? '' : r.code);
    record('PS-02', 'دقیقاً یک سند برای منبع', (await count(db, "select count(*) c from public.records where collection='journalVouchers'")) === 1);
    record('PS-03', 'یک حرکت انبار به‌ازای هر ردیف',
      (await count(db, "select count(*) c from public.finora_stock_movements where source_id='SALE-OK'")) === 2);
    const posA = (await db.query("select qty from public.finora_stock_position('W1','SKU-A') as t(qty,avg_cost,value_total)")).rows[0];
    record('PS-04', 'موجودی پس از فروش درست است', Number(posA.qty) === 3, JSON.stringify(posA));
  }

  // PS-05..PS-07: شکست ⇒ نه سند، نه حرکت (حتی ردیف اول که موجودی داشت).
  {
    const db = await fresh();
    const r = await postSale(db, salePayload('SALE-FAIL', [
      {itemCode: 'SKU-A', qty: 2, unitCost: 100},
      {itemCode: 'SKU-B', qty: 4, unitCost: 100},
    ]));
    record('PS-05', 'رد موجودی ردیف دوم با کد صریح', !r.ok && r.code === 'FINORA_STOCK_INSUFFICIENT', r.code);
    record('PS-06', 'پس از شکست هیچ سندی نوشته نشده است',
      (await count(db, "select count(*) c from public.records where collection='journalVouchers'")) === 0);
    record('PS-07', 'پس از شکست هیچ حرکتی — حتی برای ردیف اول — نوشته نشده است',
      (await count(db, "select count(*) c from public.finora_stock_movements where source_id='SALE-FAIL'")) === 0);
    const posA2 = (await db.query("select qty from public.finora_stock_position('W1','SKU-A') as t(qty,avg_cost,value_total)")).rows[0];
    record('PS-08', 'موجودی ردیف اول دست‌نخورده مانده است', Number(posA2.qty) === 5, JSON.stringify(posA2));
  }

  // PS-09..PS-11: تأمین موجودی و تکرار همان عملیات.
  {
    const db = await fresh();
    const payload = salePayload('SALE-RETRY', [
      {itemCode: 'SKU-A', qty: 2, unitCost: 100},
      {itemCode: 'SKU-B', qty: 4, unitCost: 100},
    ]);
    await postSale(db, payload);
    await call(db, "select public.finora_stock_move($1::jsonb) as j",
      [JSON.stringify({warehouseCode: 'W1', itemCode: 'SKU-B', kind: 'opening', qty: 10, unitCost: 100, date: '1405/02/01', idempotencyKey: 'topup|B'})]);
    const again = await postSale(db, payload);
    record('PS-09', 'پس از تأمین موجودی همان عملیات کامل می‌شود', again.ok && again.j.ok === true, again.ok ? '' : again.code);
    record('PS-10', 'پس از تکرار هنوز یک سند', (await count(db, "select count(*) c from public.records where collection='journalVouchers'")) === 1);
    record('PS-11', 'پس از تکرار هنوز یک حرکت برای هر ردیف',
      (await count(db, "select count(*) c from public.finora_stock_movements where source_id='SALE-RETRY'")) === 2);
  }

  // PS-12..PS-13: تکرار کامل (پاسخ گم‌شده) ⇒ idempotent، بدون سند/حرکت دوم.
  {
    const db = await fresh();
    const payload = salePayload('SALE-DUP', [
      {itemCode: 'SKU-A', qty: 1, unitCost: 100},
      {itemCode: 'SKU-B', qty: 1, unitCost: 100},
    ]);
    const first = await postSale(db, payload);
    const second = await postSale(db, payload);
    record('PS-12', 'تکرار همان درخواست با idempotent:true برمی‌گردد',
      first.ok && second.ok && second.j.idempotent === true, second.ok ? String(second.j && second.j.idempotent) : second.code);
    record('PS-13', 'تکرار سند دوم و حرکت دوم نمی‌سازد',
      (await count(db, "select count(*) c from public.records where collection='journalVouchers'")) === 1
      && (await count(db, "select count(*) c from public.finora_stock_movements where source_id='SALE-DUP'")) === 2);
  }

  // PS-14..PS-16: پیش‌شرط‌های صریح قرارداد.
  {
    const db = await fresh();
    const noWarehouse = await postSale(db, Object.assign(salePayload('SALE-NOWH', [{itemCode: 'SKU-A', qty: 1}]), {warehouseCode: ''}));
    record('PS-14', 'فروش با ردیف انبار و بدون انبار با کد صریح رد می‌شود',
      !noWarehouse.ok && noWarehouse.code === 'FINORA_WAREHOUSE_REQUIRED', noWarehouse.code);

    const noSource = await postSale(db, {warehouseCode: 'W1', date: '1405/02/01', event: {companyId: CO, fiscalYearId: FY, lines}, stockLines: []});
    record('PS-15', 'فروش بدون شناسهٔ منبع رد می‌شود', !noSource.ok && noSource.code === 'FINORA_SOURCE_REQUIRED', noSource.code);

    const badShape = await postSale(db, Object.assign(salePayload('SALE-SHAPE', []), {stockLines: 'not-an-array'}));
    record('PS-16', 'شکل نامعتبر ردیف‌های انبار رد می‌شود', !badShape.ok && badShape.code === 'FINORA_STOCK_LINES_SHAPE', badShape.code);

    const zeroQty = await postSale(db, salePayload('SALE-ZERO', [{itemCode: 'SKU-A', qty: 0}]));
    record('PS-17', 'مقدار صفر در گردش انبار رد می‌شود', !zeroQty.ok && zeroQty.code === 'FINORA_STOCK_QTY_INVALID', zeroQty.code);

    const noItem = await postSale(db, salePayload('SALE-NOITEM', [{itemCode: '', qty: 1}]));
    record('PS-18', 'ردیف بدون کد کالا رد می‌شود', !noItem.ok && noItem.code === 'FINORA_STOCK_ITEM_REQUIRED', noItem.code);
  }

  // PS-19..PS-21: نوشتن بدون organization_id (مسیر موتور ثبت) به سازمان جاری
  // نسبت داده می‌شود. بدون این گارد، سیاست RLS با سازمانِ تهی هر نوشتن را رد
  // می‌کند و مسیر سند اتمیک برای هر کاربر واقعی می‌میرد.
  {
    const db = await fresh();
    await db.query(`insert into public.records(owner_id,collection,id,data)
      values($1,'journalVouchers','NOORG-DRAFT',$2)`,[U, JSON.stringify({id:'NOORG-DRAFT',status:'draft'})]);
    const filled = (await db.query("select organization_id, owner_id from public.records where id='NOORG-DRAFT'")).rows[0];

    record('PS-19', 'رکورد بدون سازمان، سازمان جاری کاربر را می‌گیرد',
      String(filled.organization_id) === ORG, String(filled.organization_id));

    // پوشش «لایسنس غیرفعال» عمداً این‌جا نیست: سیاست‌های RLS در این هارنس
    // (PGlite) نصب نمی‌شوند و همان مورد در هارنس یکپارچگی PostgreSQL واقعی
    // سنجیده می‌شود. سنجیدنش این‌جا فقط یک سبزِ دروغ می‌ساخت.
    await db.query("update public.organization_members set status='inactive' where organization_id=$1 and user_id=$2",[ORG,U]);
    const noMember = await call(db, `insert into public.records(owner_id,collection,id,data)
      values($1,'journalVouchers','NOORG-NOMEMBER',$2)`,[U, JSON.stringify({id:'NOORG-NOMEMBER',status:'draft'})]);
    // کد صریح، نه «error» عمومی: بدون عضویت فعال هیچ سازمانی برای نسبت‌دادن نیست.
    record('PS-21', 'بدون عضویت فعال، رکورد بدون سازمان با کد صریح رد می‌شود',
      !noMember.ok && noMember.code === 'FINORA_ORGANIZATION_REQUIRED', String(noMember.code));
  }

  console.log(`\nTOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
  if (failures) process.exit(1);
}
main().catch((e) => { console.error('HARNESS_ERROR', e); process.exit(2); });
