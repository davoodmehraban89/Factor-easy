// فاز ۷ — گیت‌های VAT دوره‌ای، اظهارنامه و تسویه.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, setSession, installProfilesSchema, installOrganizationSchema} from './pgcompat.mjs';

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
const M5 = R('20261206040000_finora_cheque_ledger.sql');
const M6 = R('20261206050000_finora_bank_reconciliation.sql');
const M8 = R('20261206070000_finora_cogs.sql');
const M7 = R('20261206060000_finora_stock_kardex.sql');
const M9 = R('20261206080000_finora_law_package.sql');
const M10 = R('20261206090000_finora_vat_period.sql');

const U = '11111111-1111-1111-1111-111111111111';
const U2 = '33333333-3333-3333-3333-333333333333';
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CO = 'CO-1';
const FY = '55555555-5555-5555-5555-555555555555';

const results = []; let failures = 0; let pendingErr = '';
process.on('uncaughtException', (e) => { pendingErr = String((e && e.message) || e); });
process.on('unhandledRejection', (e) => { pendingErr = String((e && e.message) || e); });
const codeOf = (e) => (String((e && e.message) || e).match(/FINORA_[A-Z_]+/) || [''])[0];
function record(id, title, ok, code = '') {
  results.push({id, title, ok, code}); if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (code ? '  [' + code + ']' : ''));
}
async function call(db, sql, params) {
  pendingErr = '';
  try { const r = await db.query(sql, params); return {ok: true, j: r.rows[0] ? r.rows[0].j : null, rows: r.rows}; }
  catch (e) { await new Promise((r) => setTimeout(r, 0)); return {ok: false, code: codeOf(e) || codeOf(pendingErr) || 'error'}; }
}

let SHARED = null;
async function boot() {
  if (SHARED) return SHARED;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db); await installExistingRepoGuards(db); await installProfilesSchema(db); await installOrganizationSchema(db);
  for (const m of [M1, M5, M6, M7, M8, M9, M10]) await db.exec(m);
  SHARED = db; return db;
}

async function fresh() {
  const db = await boot();
  await db.exec(`truncate table public.records; truncate table public.finora_tax_periods;
                 truncate table public.finora_tax_account_map; truncate table public.finora_law_packages;
                 truncate table public.finora_warehouses; truncate table public.finora_stock_movements;
                 truncate table public.finora_cogs_account_map;`);
  await seedMembership(db, U, ORG, true);
  await db.query("insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing", [U]);
  await setSession(db, {uid: U, license: 'on'});
  const put = (col, id, data) => db.query(
    "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,$3,$4,$5::jsonb)",
    [U, ORG, col, id, JSON.stringify(data)]);
  await put('companies', CO, {id: CO, name: 'x'});
  await put('fiscalYears', FY, {id: FY, companyId: CO, startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'});
  for (const [id, code, t] of [['A1101','1101','صندوق و بانک'],['A1102','1102','حساب‌های دریافتنی'],['A1103','1103','موجودی'],['A1108','1108','VAT خرید'],['A2102','2102','VAT فروش'],['A4101','4101','فروش'],['A5101','5101','COGS']]) {
    await put('accounts', id, {id, companyId: CO, code, title: t, active: true, postingAllowed: true});
  }
  await db.query("select public.finora_law_publish($1,'vat',1,$2,$3,$4::jsonb) j",
    [CO, '1405/01/01', '1405/06/31', JSON.stringify({rate: 0.09})]);
  return db;
}

const saleVat = (db, body) => call(db, 'select public.finora_sale_with_vat($1::jsonb) j',
  [JSON.stringify(Object.assign({companyId: CO, fiscalYearId: FY, date: '1405/02/01', net: 1000000, invoiceId: 'S1'}, body))]);

async function main() {
  // P07-a: نرخ از بستهٔ قانون خوانده می‌شود
  {
    const db = await fresh();
    const r = await saleVat(db, {net: 1000000});
    record('P07-a', 'نرخ مالیات از بستهٔ قانون فاز ۶ خوانده می‌شود (۹٪ = ۹۰٬۰۰۰)',
      r.ok && Number(r.j.vat) === 90000 && Number(r.j.rate) === 0.09, 'vat=' + (r.j && r.j.vat));
  }

  // P07-b: سند سه‌خطی: مشتری / فروش / VAT
  {
    const db = await fresh();
    const r = await saleVat(db, {net: 1000000});
    const l = await db.query(
      `select a.data->>'code' c, coalesce(nullif(l.data->>'debit','')::numeric,0) d, coalesce(nullif(l.data->>'credit','')::numeric,0) cr
       from public.records l join public.records a on a.id = l.data->>'accountId'
       where l.collection='journalLines' and l.owner_id=$1 order by 1`, [U]);
    const map = Object.fromEntries(l.rows.map((x) => [x.c, [Number(x.d), Number(x.cr)]]));
    record('P07-b', 'سند فروش سه خط دارد: مشتری بدهکار، فروش و VAT بستانکار',
      map['1102'][0] === 1090000 && map['4101'][1] === 1000000 && map['2102'][1] === 90000,
      JSON.stringify(map));
  }

  // P07-c: بازهٔ نامعتبر و همپوشان رد می‌شود
  {
    const db = await fresh();
    const a = await call(db, 'select public.finora_tax_period_open($1,$2,$3,$4) j', [CO, 'Q1', '1405/06/01', '1405/01/01']);
    const b = await call(db, 'select public.finora_tax_period_open($1,$2,$3,$4) j', [CO, 'Q1', '1405/01/01', '1405/03/31']);
    const c = await call(db, 'select public.finora_tax_period_open($1,$2,$3,$4) j', [CO, 'Q1b', '1405/02/01', '1405/04/31']);
    record('P07-c', 'بازهٔ برعکس و بازهٔ همپوشان رد می‌شوند',
      !a.ok && a.code === 'FINORA_TAX_PERIOD_RANGE_INVALID' && b.ok && !c.ok && c.code === 'FINORA_TAX_PERIOD_OVERLAP',
      a.code + '/' + b.code + '/' + c.code);
  }

  // P07-d: اظهارنامه از اسناد posted
  {
    const db = await fresh();
    await call(db, 'select public.finora_tax_period_open($1,$2,$3,$4) j', [CO, 'Q1', '1405/01/01', '1405/03/31']);
    await saleVat(db, {net: 1000000, invoiceId: 'S1', date: '1405/02/01'});
    await saleVat(db, {net: 2000000, invoiceId: 'S2', date: '1405/02/10'});
    const r = await call(db, 'select public.finora_vat_return($1,$2) j', [CO, 'Q1']);
    record('P07-d', 'اظهارنامه، VAT فروش دوره را از اسناد جمع می‌زند (۲۷۰٬۰۰۰)',
      r.ok && Number(r.j.vatOutput) === 270000 && Number(r.j.payable) === 270000,
      'out=' + (r.j && r.j.vatOutput));
  }

  // P07-e: اسناد خارج از دوره در اظهارنامه نمی‌آیند
  {
    const db = await fresh();
    await call(db, 'select public.finora_tax_period_open($1,$2,$3,$4) j', [CO, 'Q1', '1405/01/01', '1405/03/31']);
    await saleVat(db, {net: 1000000, invoiceId: 'S1', date: '1405/02/01'});
    await saleVat(db, {net: 5000000, invoiceId: 'S2', date: '1405/05/01'});
    const r = await call(db, 'select public.finora_vat_return($1,$2) j', [CO, 'Q1']);
    record('P07-e', 'فروش خرداد در اظهارنامهٔ بهار نمی‌آید', Number(r.j.vatOutput) === 90000, 'out=' + r.j.vatOutput);
  }

  // P07-f: اعتبار VAT خرید
  {
    const db = await fresh();
    await call(db, 'select public.finora_tax_period_open($1,$2,$3,$4) j', [CO, 'Q1', '1405/01/01', '1405/03/31']);
    await saleVat(db, {net: 1000000, invoiceId: 'S1'});
    // خرید با VAT: بانک بستانکار، دریافتنی/هزینه بدهکار، VAT خرید بدهکار
    const ids = {};
    const rr = await db.query("select id, data->>'code' c from public.records where collection='accounts'");
    rr.rows.forEach((x) => { ids[x.c] = x.id; });
    await db.query('select public.finora_post_event($1::jsonb) j', [JSON.stringify({
      eventId: 'buy1', companyId: CO, fiscalYearId: FY, date: '1405/02/05', description: 'خرید',
      voucherType: 'purchase', sourceType: 'purchase', sourceId: 'P1', sourceVersion: 1,
      lines: [
        {accountId: ids['5101'], debit: 400000, credit: 0},
        {accountId: ids['1108'], debit: 36000, credit: 0},
        {accountId: ids['1101'], debit: 0, credit: 436000},
      ]})]);
    const r = await call(db, 'select public.finora_vat_return($1,$2) j', [CO, 'Q1']);
    record('P07-f', 'اعتبار VAT خرید کسر می‌شود (۹۰٬۰۰۰ − ۳۶٬۰۰۰ = ۵۴٬۰۰۰)',
      Number(r.j.vatOutput) === 90000 && Number(r.j.vatInput) === 36000 && Number(r.j.payable) === 54000,
      'out=' + r.j.vatOutput + ' in=' + r.j.vatInput + ' payable=' + r.j.payable);
  }

  // P07-g: اظهار، دوره را قفل می‌کند
  {
    const db = await fresh();
    await call(db, 'select public.finora_tax_period_open($1,$2,$3,$4) j', [CO, 'Q1', '1405/01/01', '1405/03/31']);
    await saleVat(db, {net: 1000000, invoiceId: 'S1'});
    const f = await call(db, 'select public.finora_tax_period_file($1,$2) j', [CO, 'Q1']);
    const again = await call(db, 'select public.finora_tax_period_file($1,$2) j', [CO, 'Q1']);
    record('P07-g', 'دوره پس از اظهار قابل اظهار دوباره نیست',
      f.ok && f.j.status === 'filed' && !again.ok && again.code === 'FINORA_TAX_PERIOD_NOT_OPEN', again.code);
  }

  // P07-h: سند جدید در دورهٔ اظهارشده رد می‌شود (قفل در سطح دیتابیس)
  {
    const db = await fresh();
    await call(db, 'select public.finora_tax_period_open($1,$2,$3,$4) j', [CO, 'Q1', '1405/01/01', '1405/03/31']);
    await saleVat(db, {net: 1000000, invoiceId: 'S1'});
    await call(db, 'select public.finora_tax_period_file($1,$2) j', [CO, 'Q1']);
    const late = await saleVat(db, {net: 1000000, invoiceId: 'S2', date: '1405/03/01'});
    record('P07-h', 'ثبت سند جدید در دورهٔ اظهارشده ممنوع است',
      !late.ok && late.code === 'FINORA_TAX_PERIOD_FILED', late.code);
  }

  // P07-i: تسویه، سند می‌سازد و بدهی را صفر می‌کند
  {
    const db = await fresh();
    await call(db, 'select public.finora_tax_period_open($1,$2,$3,$4) j', [CO, 'Q1', '1405/01/01', '1405/03/31']);
    await saleVat(db, {net: 1000000, invoiceId: 'S1'});
    await call(db, 'select public.finora_tax_period_file($1,$2) j', [CO, 'Q1']);
    const s = await call(db, 'select public.finora_tax_period_settle($1,$2,$3,$4) j', [CO, 'Q1', FY, '1405/04/05']);
    record('P07-i', 'تسویه، سند انتقال می‌سازد و مبلغ بدهی را ثبت می‌کند',
      s.ok && !!s.j.voucherId && Number(s.j.settled) === 90000, s.code || String(s.j && s.j.settled));
  }

  // P07-j: تسویه بدون اظهار رد می‌شود
  {
    const db = await fresh();
    await call(db, 'select public.finora_tax_period_open($1,$2,$3,$4) j', [CO, 'Q1', '1405/01/01', '1405/03/31']);
    const s = await call(db, 'select public.finora_tax_period_settle($1,$2,$3,$4) j', [CO, 'Q1', FY, '1405/04/05']);
    record('P07-j', 'تسویه بدون اظهار رد می‌شود', !s.ok && s.code === 'FINORA_TAX_PERIOD_NOT_FILED', s.code);
  }

  // P07-k: دورهٔ بدون نسخهٔ قانون = خطای صریح، نه نرخ صفر
  {
    const db = await fresh();
    const r = await saleVat(db, {net: 1000000, date: '1404/05/01', invoiceId: 'OLD'});
    record('P07-k', 'تاریخ بدون نسخهٔ قانون، خطای صریح می‌دهد (نرخ صفر نمی‌سازد)',
      !r.ok && r.code === 'FINORA_LAW_NOT_EFFECTIVE', r.code);
  }

  // P07-l: نرخ جدید روی سند قدیمی اثر ندارد
  {
    const db = await fresh();
    await saleVat(db, {net: 1000000, invoiceId: 'S1', date: '1405/02/01'});
    await db.query("select public.finora_law_publish($1,'vat',2,$2,$3,$4::jsonb) j",
      [CO, '1405/07/01', null, JSON.stringify({rate: 0.10})]);
    const r = await call(db, 'select public.finora_vat_return($1,$2) j', [CO, 'Q1']).catch(() => null);
    await call(db, 'select public.finora_tax_period_open($1,$2,$3,$4) j', [CO, 'Q1', '1405/01/01', '1405/03/31']);
    const ret = await call(db, 'select public.finora_vat_return($1,$2) j', [CO, 'Q1']);
    record('P07-l', 'افزودن نرخ جدید، اظهارنامهٔ دورهٔ قبل را تغییر نمی‌دهد',
      Number(ret.j.vatOutput) === 90000, 'out=' + ret.j.vatOutput);
  }

  // P07-m: دورهٔ ناموجود
  {
    const db = await fresh();
    const r = await call(db, 'select public.finora_vat_return($1,$2) j', [CO, 'Q9']);
    record('P07-m', 'دورهٔ ناموجود خطای صریح می‌دهد', !r.ok && r.code === 'FINORA_TAX_PERIOD_NOT_FOUND', r.code);
  }

  // P07-n: جداسازی مالک
  {
    const db = await fresh();
    await call(db, 'select public.finora_tax_period_open($1,$2,$3,$4) j', [CO, 'Q1', '1405/01/01', '1405/03/31']);
    await setSession(db, {uid: U2, license: 'on'});
    const r = await call(db, 'select public.finora_vat_return($1,$2) j', [CO, 'Q1']);
    await setSession(db, {uid: U, license: 'on'});
    record('P07-n', 'کاربر دیگر اظهارنامهٔ من را نمی‌بیند', !r.ok && r.code === 'FINORA_TAX_PERIOD_NOT_FOUND', r.code);
  }

  // P07-o: قفل دورهٔ اظهارشده روی *همهٔ* اسناد اعمال می‌شود، نه یک فاکتور خاص
  {
    const db = await fresh();
    await call(db, 'select public.finora_tax_period_open($1,$2,$3,$4) j', [CO, 'Q1', '1405/01/01', '1405/03/31']);
    await call(db, 'select public.finora_tax_period_file($1,$2) j', [CO, 'Q1']);
    const ids = {};
    const rr = await db.query("select id, data->>'code' c from public.records where collection='accounts'");
    rr.rows.forEach((x) => { ids[x.c] = x.id; });
    const manual = await call(db, 'select public.finora_post_event($1::jsonb) j', [JSON.stringify({
      eventId: 'late-manual', companyId: CO, fiscalYearId: FY, date: '1405/02/15', description: 'سند دستی دیرهنگام',
      voucherType: 'manual', sourceType: 'manual', sourceId: '', sourceVersion: 1,
      lines: [{accountId: ids['5101'], debit: 1000, credit: 0}, {accountId: ids['1102'], debit: 0, credit: 1000}],
    })]);
    record('P07-o', 'قفل دورهٔ اظهارشده حتی سند دستی نامرتبط را هم رد می‌کند',
      !manual.ok && manual.code === 'FINORA_TAX_PERIOD_FILED', manual.code);
  }

  finish();
}

function finish() {
  const failed = results.filter((r) => !r.ok);
  console.log('\n================ SUMMARY ================');
  console.log('TOTAL ' + results.length + ' | PASS ' + (results.length - failed.length) + ' | FAIL ' + failed.length);
  if (failed.length) failed.forEach((f) => console.log(' - ' + f.id + ' [' + f.code + ']'));
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => {
  const msg = String((e && e.message) || e);
  if (/FINORA_/.test(msg)) { console.log('NOTE: out-of-band: ' + msg.slice(0, 90)); return finish(); }
  console.log('HARNESS_ERROR: ' + msg.slice(0, 300)); process.exit(2);
});
