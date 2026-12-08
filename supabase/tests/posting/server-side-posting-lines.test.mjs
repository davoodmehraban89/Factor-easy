// ============================================================================
// F03 — تعیین حساب/آرتیکل سمت سرور.
//
// معیار پذیرش کتابچه: «تعیین حساب سمت سرور، نه در کلاینت».
// سنجه‌ها:
//   * سرور می‌تواند آرتیکل را از پروفایل ثبت خودکار سازمان بسازد
//     (پیش‌نمایش، بی‌نوشتن) و همان تصمیم مرجع است.
//   * سندی با حسابی بیرون از پروفایل، صریح رد می‌شود و **هیچ اثری** نمی‌گذارد
//     (نه سند، نه حرکت انبار — موجودی ردیف اول هم دست‌نخورده می‌ماند).
//   * مبلغ ادعایی کلاینت مرجع نیست: فقط مبلغ ثبت‌شدهٔ همان فاکتور روی سرور.
//   * نبودِ پروفایل = مسیر قبلی حفظ می‌شود (سازگاری عقب‌رو).
// ============================================================================
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, setSession, installProfilesSchema, installOrganizationSchema} from './pgcompat.mjs';

const M1 = readFileSync(new URL('../../migrations/20261206000000_finora_atomic_posting_engine.sql', import.meta.url), 'utf8');
const M7 = readFileSync(new URL('../../migrations/20261206060000_finora_stock_kardex.sql', import.meta.url), 'utf8');
const M8 = readFileSync(new URL('../../migrations/20261208000000_finora_posting_rls_organization.sql', import.meta.url), 'utf8');
const M9 = readFileSync(new URL('../../migrations/20261209000000_finora_post_sale_atomic.sql', import.meta.url), 'utf8');
// F03: مرجع تعیین آرتیکل + گاردهای فروش.
const MF1 = readFileSync(new URL('../../migrations/20261210000000_finora_server_side_posting_lines.sql', import.meta.url), 'utf8');
const MF2 = readFileSync(new URL('../../migrations/20261210010000_finora_post_sale_authoritative_lines.sql', import.meta.url), 'utf8');

const U = '11111111-1111-1111-1111-111111111111';
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CO = 'CO-1';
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
    if (process.env.F03_DEBUG) console.log('DBG ' + String((e && e.message) || e).split('\n').slice(0, 6).join(' | '));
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

const rec = (db, collection, id, data) =>
  db.query('insert into public.records(owner_id,collection,id,data) values($1,$2,$3,$4)',
    [U, collection, id, JSON.stringify(data)]);

// با پروفایل یا بدون پروفایل؛ بقیهٔ پیش‌شرط‌ها ثابت است.
async function fresh({withProfile = true} = {}) {
  const db = await boot();
  await db.exec('truncate table public.finora_stock_movements; truncate table public.finora_warehouses;');
  await db.exec('truncate table public.records;');
  await db.query("insert into public.organizations(id,owner_user_id,name) values($1,$2,'org') on conflict (id) do nothing", [ORG, U]);
  await db.query("insert into public.organization_members(organization_id,user_id,is_owner) values($1,$2,true) on conflict do nothing", [ORG, U]);
  await db.query("insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing", [U]);
  await setSession(db, {uid: U, license: 'on'});
  await db.query("insert into public.finora_warehouses(owner_id,company_id,code,title) values($1,$2,'W1','انبار مرکزی')", [U, CO]);
  await rec(db, 'companies', CO, {id: CO, name: 'شرکت آزمون', isActive: true});
  await rec(db, 'fiscalYears', FY, {id: FY, title: '۱۴۰۵', companyId: CO, startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'});
  await rec(db, 'accounts', 'A-CASH', {id: 'A-CASH', companyId: CO, code: '1101', title: 'صندوق', postingAllowed: true, active: true});
  await rec(db, 'accounts', 'A-REV', {id: 'A-REV', companyId: CO, code: '4101', title: 'فروش', postingAllowed: true, active: true});
  await rec(db, 'accounts', 'A-OTHER', {id: 'A-OTHER', companyId: CO, code: '4200', title: 'درآمد متفرقه', postingAllowed: true, active: true});
  // فاکتور منبع با مبلغ رسمی ۳۰۰۰ (مرجع مبلغ سمت سرور).
  await rec(db, 'invoices', 'INV-1', {id: 'INV-1', companyId: CO, grandTotal: 3000, status: 'draft'});
  if (withProfile) {
    await rec(db, 'postingProfiles', 'PP-SALE', {
      id: 'PP-SALE', kind: 'sale', companyId: CO, title: 'ثبت خودکار فروش',
      debitAccountId: 'A-CASH', creditAccountId: 'A-REV', active: true,
    });
  }
  await db.query("insert into public.finora_stock_movements(owner_id,company_id,warehouse_code,item_code,kind,qty,unit_cost,v_date,idempotency_key) values($1,$2,'W1','SKU-A','opening',5,100,'1405/02/01','open|A')", [U, CO]);
  await db.query("insert into public.finora_stock_movements(owner_id,company_id,warehouse_code,item_code,kind,qty,unit_cost,v_date,idempotency_key) values($1,$2,'W1','SKU-B','opening',1,100,'1405/02/01','open|B')", [U, CO]);
  return db;
}

const salePayload = (sourceId, lines, stockLines = [{itemCode: 'SKU-A', qty: 1}]) => ({
  warehouseCode: 'W1',
  date: '1405/02/01',
  event: {companyId: CO, fiscalYearId: FY, date: '1405/02/01', description: 'فروش', voucherType: 'sale',
    sourceType: 'sale', sourceId, sourceVersion: 1, lines},
  stockLines,
});
const postSale = (db, payload) => call(db, 'select public.finora_post_sale($1::jsonb) as j', [JSON.stringify(payload)]);
const preview = (db, event) => call(db, 'select public.finora_posting_preview($1::jsonb) as j', [JSON.stringify(event)]);
const count = async (db, sql) => Number((await db.query(sql)).rows[0].c);
const goodLines = [
  {accountId: 'A-CASH', debit: 3000, credit: 0},
  {accountId: 'A-REV', debit: 0, credit: 3000},
];

async function main() {
  // F03-01..F03-03: تصمیم سرور، پیش‌نمایش بی‌نوشتن.
  {
    const db = await fresh();
    const p = await preview(db, {companyId: CO, fiscalYearId: FY, postingKind: 'sale', amount: 3000, description: 'فروش'});
    record('F03-01', 'سرور آرتیکل را از پروفایل ثبت خودکار می‌سازد', p.ok && p.j.lines.length === 2, p.ok ? '' : p.code);
    record('F03-02', 'آرتیکل ساختهٔ سرور همان حساب‌های پروفایل است',
      p.ok && p.j.lines[0].accountId === 'A-CASH' && p.j.lines[1].accountId === 'A-REV'
      && Number(p.j.lines[0].debit) === 3000 && Number(p.j.lines[1].credit) === 3000);
    record('F03-03', 'پیش‌نمایش چیزی نمی‌نویسد',
      (await count(db, "select count(*) c from public.records where collection='journalVouchers'")) === 0
      && (await count(db, "select count(*) c from public.finora_stock_movements where source_id is not null")) === 0);

    // سال مالی همان شرکت، ولی نوع ثبتی که پروفایل ندارد ⇒ باید «نبود پروفایل» بدهد.
    const noProfile = await preview(db, {companyId: CO, fiscalYearId: FY, postingKind: 'purchase', amount: 3000});
    record('F03-04', 'نبودِ پروفایل کد صریح می‌دهد، نه سند حدسی',
      !noProfile.ok && noProfile.code === 'FINORA_POSTING_PROFILE_MISSING', noProfile.code);
  }

  // F03-05..F03-08: حساب بیرون از پروفایل ⇒ رد، بی‌هیچ اثر.
  {
    const db = await fresh();
    const bad = await postSale(db, salePayload('SALE-BADACCT', [
      {accountId: 'A-OTHER', debit: 3000, credit: 0},
      {accountId: 'A-REV', debit: 0, credit: 3000},
    ], [{itemCode: 'SKU-A', qty: 1}, {itemCode: 'SKU-B', qty: 1}]));
    record('F03-05', 'حساب بیرون از پروفایل با کد صریح رد می‌شود',
      !bad.ok && bad.code === 'FINORA_ACCOUNT_NOT_IN_PROFILE', bad.code);
    record('F03-06', 'پس از رد، هیچ سندی نوشته نشده است',
      (await count(db, "select count(*) c from public.records where collection='journalVouchers'")) === 0);
    record('F03-07', 'پس از رد، هیچ حرکت انباری نوشته نشده است',
      (await count(db, "select count(*) c from public.finora_stock_movements where source_id='SALE-BADACCT'")) === 0);
    const pos = (await db.query("select qty from public.finora_stock_position('W1','SKU-A') as t(qty,avg_cost,value_total)")).rows[0];
    record('F03-08', 'موجودی ردیف اول دست‌نخورده مانده است', Number(pos.qty) === 5, JSON.stringify(pos));
  }

  // F03-09..F03-11: مبلغ ادعایی کلاینت مرجع نیست.
  {
    const db = await fresh();
    // حساب‌ها مجاز پروفایل‌اند (پس گارد اول رد نمی‌کند) ولی مبلغ از فاکتور بیشتر
    // است. شناسهٔ منبع همان فاکتور ثبت‌شده روی سرور است — چون مرجع مبلغ همان است.
    const inflated = await postSale(db, salePayload('INV-1', [
      {accountId: 'A-CASH', debit: 9000, credit: 0},
      {accountId: 'A-REV', debit: 0, credit: 9000},
    ]));
    record('F03-09', 'مبلغ بزرگ‌تر از فاکتور سرور رد می‌شود',
      !inflated.ok && inflated.code === 'FINORA_AMOUNT_NOT_AUTHORITATIVE', inflated.code);
    record('F03-10', 'رد مبلغ، سند و حرکت نمی‌سازد',
      (await count(db, "select count(*) c from public.records where collection='journalVouchers'")) === 0
      && (await count(db, "select count(*) c from public.finora_stock_movements where source_id='SALE-INFLATE'")) === 0);

    const exact = await postSale(db, salePayload('INV-1', goodLines));
    record('F03-11', 'مبلغ برابر با فاکتور سرور قطعی می‌شود', exact.ok && exact.j.ok === true, exact.ok ? '' : exact.code);
  }

  // F03-12..F03-13: سازگاری عقب‌رو — بدون پروفایل، مسیر قبلی دست‌نخورده.
  // (این مسیر عمداً بی‌پروفایل است: سنجش رگرسیون مسیرهای قبلی.)
  {
    const db = await fresh({withProfile: false});
    const legacy = await postSale(db, salePayload('SALE-LEGACY', goodLines));
    record('F03-12', 'بدون پروفایل، ثبت قبلی کار می‌کند (هیچ رگرسیونی)', legacy.ok && legacy.j.ok === true, legacy.ok ? '' : legacy.code);
    record('F03-13', 'و همچنان دقیقاً یک سند و یک حرکت دارد',
      (await count(db, "select count(*) c from public.records where collection='journalVouchers'")) === 1
      && (await count(db, "select count(*) c from public.finora_stock_movements where source_id='SALE-LEGACY'")) === 1);
  }

  // F03-14..F03-15: تطبیق آرتیکل، ترتیب-ناوابسته؛ و سال مالی بسته.
  {
    const db = await fresh();
    const m1 = (await db.query("select public.finora_lines_match($1::jsonb,$2::jsonb) m",
      [JSON.stringify(goodLines), JSON.stringify([goodLines[1], goodLines[0]])])).rows[0].m;
    record('F03-14', 'تطبیق آرتیکل مستقل از ترتیب است', m1 === true, String(m1));
    const m2 = (await db.query("select public.finora_lines_match($1::jsonb,$2::jsonb) m",
      [JSON.stringify(goodLines), JSON.stringify([{accountId: 'A-OTHER', debit: 3000, credit: 0}, goodLines[1]])])).rows[0].m;
    record('F03-15', 'حساب متفاوت تطبیق نمی‌خورد', m2 === false, String(m2));
  }

  // F03-16..F03-21: هر کد خطای تازهٔ سرور، سنجهٔ خودش را دارد (گیت ERR-01).
  {
    const db = await fresh();
    const base = {companyId: CO, fiscalYearId: FY, postingKind: 'sale', amount: 3000};
    const noKind = await preview(db, Object.assign({}, base, {postingKind: ''}));
    record('F03-16', 'نوع ثبت بدون نوع، کد صریح می‌دهد',
      !noKind.ok && noKind.code === 'FINORA_POSTING_KIND_REQUIRED', noKind.code);

    const badAmount = await preview(db, Object.assign({}, base, {amount: 0}));
    record('F03-17', 'مبلغ صفر/کسری، کد صریح می‌دهد',
      !badAmount.ok && badAmount.code === 'FINORA_AMOUNT_INVALID', badAmount.code);

    const closedFy = await preview(db, Object.assign({}, base, {fiscalYearId: 'Fy-CLOSED'}));
    record('F03-18', 'سال مالی ناموجود/بسته، کد صریح می‌دهد',
      !closedFy.ok && closedFy.code === 'FINORA_FISCAL_YEAR_CLOSED', closedFy.code);

    // پروفایل دوم برای همان شرکت/نوع ⇒ انتخاب پنهان ممنوع.
    await rec(db, 'postingProfiles', 'PP-SALE-2', {
      id: 'PP-SALE-2', kind: 'sale', companyId: CO, title: 'پروفایل دوم',
      debitAccountId: 'A-CASH', creditAccountId: 'A-REV', active: true,
    });
    const ambiguous = await preview(db, base);
    record('F03-19', 'دو پروفایل فعال برای یک نوع ثبت، صریح رد می‌شود',
      !ambiguous.ok && ambiguous.code === 'FINORA_POSTING_PROFILE_AMBIGUOUS', ambiguous.code);
    await db.query("delete from public.records where id='PP-SALE-2'");

    // پروفایل ناقص (بدون حساب بستانکار) ⇒ نه سند حدسی.
    await db.query("update public.records set data = data - 'creditAccountId' where id='PP-SALE'");
    const incomplete = await preview(db, base);
    record('F03-20', 'پروفایل ناقص، کد صریح می‌دهد',
      !incomplete.ok && incomplete.code === 'FINORA_POSTING_PROFILE_INCOMPLETE', incomplete.code);

    // پروفایل با هر دو طرف یک حساب ⇒ سند بی‌معنا.
    await db.query("update public.records set data = data || '{\"creditAccountId\":\"A-CASH\"}'::jsonb where id='PP-SALE'");
    const self = await preview(db, base);
    record('F03-21', 'پروفایل با یک حساب در دو طرف، صریح رد می‌شود',
      !self.ok && self.code === 'FINORA_POSTING_PROFILE_SELF', self.code);
  }

  console.log(`\nTOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
  if (failures) process.exit(1);
}
main().catch((e) => { console.error('HARNESS_ERROR', e); process.exit(2); });
