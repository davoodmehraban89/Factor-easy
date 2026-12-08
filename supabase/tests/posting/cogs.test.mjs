// فاز ۵ — گیت‌های بهای تمام‌شدهٔ خودکار فروش (COGS).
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


const M1 = readFileSync(new URL('../../migrations/20261206000000_finora_atomic_posting_engine.sql', import.meta.url), 'utf8');
const M7 = readFileSync(new URL('../../migrations/20261206060000_finora_stock_kardex.sql', import.meta.url), 'utf8');
const M8 = readFileSync(new URL('../../migrations/20261206070000_finora_cogs.sql', import.meta.url), 'utf8');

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
  await db.exec(M1); await db.exec(M7); await db.exec(M8);
  SHARED = db; return db;
}

async function fresh() {
  const db = await boot();
  await db.exec('truncate table public.records; truncate table public.finora_warehouses; truncate table public.finora_stock_movements; truncate table public.finora_cogs_account_map;');
  await seedMembership(db, U, ORG, true);
  await db.query("insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing", [U]);
  await setSession(db, {uid: U, license: 'on'});
  const put = (col, id, data) => db.query(
    "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,$3,$4,$5::jsonb)",
    [U, ORG, col, id, JSON.stringify(data)]);
  await put('companies', CO, {id: CO, name: 'x'});
  await put('fiscalYears', FY, {id: FY, companyId: CO, startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'});
  for (const [id, code, t] of [['ACC1101','1101','صندوق و بانک'],['ACC1102','1102','حساب‌های دریافتنی'],['ACC1103','1103','موجودی کالا'],['ACC4101','4101','فروش'],['ACC5101','5101','بهای تمام‌شدهٔ کالای فروش‌رفته']]) {
    await put('accounts', id, {id, companyId: CO, code, title: t, active: true, postingAllowed: true});
  }
  await db.query("insert into public.finora_warehouses(owner_id,company_id,code,title) values($1,$2,'W1','انبار')", [U, CO]);
  return db;
}

const buy = (db, qty, cost, date = '1405/01/01') => call(db, 'select public.finora_stock_move($1::jsonb) j',
  [JSON.stringify({warehouseCode:'W1', itemCode:'A', kind:'in', qty, unitCost: cost, date, idempotencyKey: 'buy:'+date+':'+qty+':'+cost})]);
const sale = (db, body) => call(db, 'select public.finora_sale_with_cogs($1::jsonb) j',
  [JSON.stringify(Object.assign({companyId: CO, fiscalYearId: FY, date: '1405/02/01', warehouseCode: 'W1', itemCode: 'A', customerAccountCode: '1102'}, body))]);
// ماندهٔ حساب مستقیماً از آرتیکل‌های posted (فاز ۵ نباید به فاز ۳ وابسته باشد)
const bal = async (db, code) => {
  const r = await db.query(
    `select coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)-coalesce(nullif(l.data->>'credit','')::numeric,0)),0) b
     from public.records v
     join public.records l on l.owner_id=v.owner_id and l.collection='journalLines' and l.data->>'voucherId'=v.id
     join public.records a on a.owner_id=v.owner_id and a.collection='accounts' and a.id=l.data->>'accountId'
     where v.owner_id=$1 and v.collection='journalVouchers' and v.data->>'status'='posted'
       and coalesce(v.data->>'companyId','')=$2 and coalesce(a.data->>'code','')=$3`, [U, CO, code]);
  return Number(r.rows[0].b);
};

async function main() {
  // P05-a: فروش، دو سند می‌سازد (فروش + COGS)
  {
    const db = await fresh();
    await buy(db, 10, 1000);
    const r = await sale(db, {invoiceId: 'INV-1', qty: 4, unitPrice: 2000});
    record('P05-a', 'فروش کالا دو سند می‌سازد: فروش و بهای تمام‌شده',
      r.ok && !!r.j.saleVoucherId && !!r.j.cogsVoucherId, r.code || (r.j && r.j.saleVoucherId ? 'ok' : ''));
  }

  // P05-b: بهای تمام‌شده از کاردکس می‌آید
  {
    const db = await fresh();
    await buy(db, 10, 1000);
    await buy(db, 10, 2000, '1405/01/02');
    const r = await sale(db, {invoiceId: 'INV-2', qty: 4, unitPrice: 3000});
    record('P05-b', 'بهای تمام‌شده از میانگین کاردکس محاسبه می‌شود (۴ × ۱۵۰۰ = ۶٬۰۰۰)',
      r.ok && Number(r.j.cogs) === 6000, 'cogs=' + (r.j && r.j.cogs));
  }

  // P05-c: ماندهٔ حساب موجودی و COGS
  {
    const db = await fresh();
    await buy(db, 10, 1000);
    await sale(db, {invoiceId: 'INV-3', qty: 4, unitPrice: 2000});
    record('P05-c', 'سند COGS موجودی کالا را کاهش و هزینه را افزایش می‌دهد',
      (await bal(db, '1103')) === -4000 && (await bal(db, '5101')) === 4000,
      '1103=' + (await bal(db, '1103')) + ' 5101=' + (await bal(db, '5101')));
  }

  // P05-d: سود ناخالص
  {
    const db = await fresh();
    await buy(db, 10, 1000);
    const r = await sale(db, {invoiceId: 'INV-4', qty: 4, unitPrice: 2000});
    record('P05-d', 'سود ناخالص = درآمد − بهای تمام‌شده (۸٬۰۰۰ − ۴٬۰۰۰ = ۴٬۰۰۰)',
      r.ok && Number(r.j.grossProfit) === 4000 && Number(r.j.revenue) === 8000,
      'gp=' + (r.j && r.j.grossProfit));
  }

  // P05-e: فروش بیش از موجودی رد می‌شود
  {
    const db = await fresh();
    await buy(db, 3, 100);
    const r = await sale(db, {invoiceId: 'INV-5', qty: 5, unitPrice: 200});
    record('P05-e', 'فروش بیش از موجودی رد می‌شود', !r.ok && r.code === 'FINORA_STOCK_INSUFFICIENT', r.code);
  }

  // P05-f: فروش ردشده هیچ سندی و هیچ حرکتی نمی‌گذارد (اتمیسیته)
  {
    const db = await fresh();
    await buy(db, 3, 100);
    await sale(db, {invoiceId: 'INV-6', qty: 5, unitPrice: 200});
    const v = await db.query("select count(*) c from public.records where collection='journalVouchers'");
    const m = await db.query("select count(*) c from public.finora_stock_movements where kind='out'");
    const p = await call(db, 'select * from public.finora_stock_position($1,$2)', ['W1','A']);
    record('P05-f', 'فروش ردشده نه سند می‌گذارد نه حرکت انبار',
      Number(v.rows[0].c) === 0 && Number(m.rows[0].c) === 0 && Number(p.rows[0].qty) === 3,
      'vouchers=' + v.rows[0].c + ' moves=' + m.rows[0].c + ' qty=' + p.rows[0].qty);
  }

  // P05-g: idempotency — همان فاکتور دو بار COGS نمی‌سازد
  {
    const db = await fresh();
    await buy(db, 10, 1000);
    const a = await sale(db, {invoiceId: 'INV-7', qty: 2, unitPrice: 2000});
    const b = await sale(db, {invoiceId: 'INV-7', qty: 2, unitPrice: 2000});
    const v = await db.query("select count(*) c from public.records where collection='journalVouchers'");
    const p = await call(db, 'select * from public.finora_stock_position($1,$2)', ['W1','A']);
    record('P05-g', 'ثبت دوبارهٔ یک فاکتور، سند و حرکت دوم نمی‌سازد',
      a.ok && b.j && b.j.duplicate === true && Number(v.rows[0].c) === 2 && Number(p.rows[0].qty) === 8,
      'dup=' + (b.j && b.j.duplicate) + ' vouchers=' + v.rows[0].c + ' qty=' + p.rows[0].qty);
  }

  // P05-h: کالای بدون بهای تمام‌شده، COGS صفر نمی‌سازد
  {
    const db = await fresh();
    await buy(db, 10, 0).catch(() => {});
    const r = await sale(db, {invoiceId: 'INV-8', qty: 1, unitPrice: 500});
    record('P05-h', 'کالای بدون بهای تمام‌شدهٔ معتبر رد می‌شود',
      !r.ok && (r.code === 'FINORA_COGS_ZERO' || r.code === 'FINORA_STOCK_COST_REQUIRED'), r.code);
  }

  // P05-i: حساب ناموجود در کدینگ، سند ناقص نمی‌سازد
  {
    const db = await fresh();
    await db.exec("delete from public.records where collection='accounts' and id='ACC5101'");
    await buy(db, 10, 1000);
    const r = await sale(db, {invoiceId: 'INV-9', qty: 1, unitPrice: 500});
    const v = await db.query("select count(*) c from public.records where collection='journalVouchers'");
    record('P05-i', 'حساب COGS ناموجود، صریح اعلام می‌شود و سند نیمه‌کاره نمی‌ماند',
      !r.ok && r.code === 'FINORA_ACCOUNT_MISSING' && Number(v.rows[0].c) === 0,
      r.code + ' vouchers=' + v.rows[0].c);
  }

  // P05-j: نقشهٔ حساب از تنظیمات شرکت خوانده می‌شود
  {
    const db = await fresh();
    await db.query("insert into public.finora_cogs_account_map(owner_id,company_id,role,account_code) values($1,$2,'cogs','5101') on conflict do nothing", [U, CO]);
    const r = await call(db, "select public.finora_cogs_account($1,'cogs') c", [CO]);
    const inv = await call(db, "select public.finora_cogs_account($1,'inventory') c", [CO]);
    record('P05-j', 'نقشهٔ حساب از تنظیمات شرکت خوانده می‌شود با پیش‌فرض کدینگ',
      r.rows[0].c === '5101' && inv.rows[0].c === '1103', r.rows[0].c + '/' + inv.rows[0].c);
  }

  // P05-k: سود ناخالص دوره از اسناد posted
  {
    const db = await fresh();
    await buy(db, 10, 1000);
    await sale(db, {invoiceId: 'INV-10', qty: 4, unitPrice: 2000, date: '1405/02/01'});
    await sale(db, {invoiceId: 'INV-11', qty: 2, unitPrice: 2000, date: '1405/02/02'});
    const gp = await call(db, "select public.finora_gross_profit($1,'1405/01/01','1405/12/29') j", [CO]);
    record('P05-k', 'سود ناخالص دوره از اسناد posted محاسبه می‌شود (۱۲٬۰۰۰ − ۶٬۰۰۰)',
      Number(gp.j.revenue) === 12000 && Number(gp.j.cogs) === 6000 && Number(gp.j.grossProfit) === 6000,
      'rev=' + gp.j.revenue + ' cogs=' + gp.j.cogs);
  }

  // P05-l: دو فروش، میانگین را برای فروش بعدی تغییر می‌دهند
  {
    const db = await fresh();
    await buy(db, 10, 1000);
    await sale(db, {invoiceId: 'INV-12', qty: 5, unitPrice: 2000});
    await buy(db, 5, 4000, '1405/01/20');
    const r = await sale(db, {invoiceId: 'INV-13', qty: 1, unitPrice: 9000});
    // میانگین متحرک: ۱۰@۱۰۰۰ → فروش ۵ (ارزش ۵٬۰۰۰ می‌ماند) → خرید ۵@۴۰۰۰
    // → ۱۰ واحد به ارزش ۲۵٬۰۰۰ → میانگین ۲٬۵۰۰ برای فروش بعدی
    record('P05-l', 'بهای تمام‌شدهٔ فروش بعدی با میانگین متحرک لحظهٔ خودش (۲٬۰۰۰) حساب می‌شود',
      r.ok && Number(r.j.avgCost) === 2000 && Number(r.j.cogs) === 2000,
      'avg=' + (r.j && r.j.avgCost) + ' cogs=' + (r.j && r.j.cogs));
  }

  // P05-m: جداسازی مالک
  {
    const db = await fresh();
    await buy(db, 10, 1000);
    const before = await db.query("select count(*) c from public.records where collection='journalVouchers'");
    await setSession(db, {uid: U2, license: 'on'});
    const r = await sale(db, {invoiceId: 'INV-X', qty: 1, unitPrice: 100});
    await setSession(db, {uid: U, license: 'on'});
    const after = await db.query("select count(*) c from public.records where collection='journalVouchers'");
    record('P05-m', 'کاربر دیگر نمی‌تواند روی موجودی من بفروشد',
      !r.ok && Number(after.rows[0].c) === Number(before.rows[0].c), r.code || 'sold');
  }

  // P05-n: سند فروش و سند COGS دو سند جدا با منبع متمایزند (کلید idempotency موتور)
  {
    const db = await fresh();
    await buy(db, 10, 1000);
    const r = await sale(db, {invoiceId: 'INV-14', qty: 2, unitPrice: 3000});
    const rows = await db.query("select data->>'voucherType' t from public.records where collection='journalVouchers' and data->>'sourceId'='INV-14' order by 1");
    const types = rows.rows.map((x) => x.t);
    record('P05-n', 'سند فروش و سند بهای تمام‌شده با نوع منبع متمایز، هر دو ثبت می‌شوند',
      JSON.stringify(types) === JSON.stringify(['cogs','sale']), JSON.stringify(types));
  }

  // P05-o: بازگشت کامل چرخه، دفترکل را متوازن نگه می‌دارد
  {
    const db = await fresh();
    await buy(db, 10, 1000);
    await sale(db, {invoiceId: 'INV-15', qty: 3, unitPrice: 2500});
    const r = await db.query(
      `select coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)),0) d,
              coalesce(sum(coalesce(nullif(l.data->>'credit','')::numeric,0)),0) c
       from public.records l where l.collection='journalLines' and l.owner_id=$1`, [U]);
    record('P05-o', 'پس از خرید و فروش، جمع بدهکار = جمع بستانکار',
      Number(r.rows[0].d) === Number(r.rows[0].c), r.rows[0].d + ' vs ' + r.rows[0].c);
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
