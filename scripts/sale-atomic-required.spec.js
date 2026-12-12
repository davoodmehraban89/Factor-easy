// ============================================================================
// بند ۲ — مسیر جایگزین فروش باید بسته باشد.
//
// ادعا: وقتی قرارداد اتمیک `finora_post_sale` در دسترس نیست، فروش **پیش از
// نخستین نوشتن** با پیام فارسی قابل‌اقدام متوقف می‌شود. هیچ «چند نوشتن مستقل»
// (انبار جدا، سند جدا) مجاز نیست.
//
// سنجش از **نشست مستقل سرور**، نه از حافظهٔ مرورگر:
//   قبل/بعد: موجودی هر دو کالا، همهٔ حرکت‌های انبار، وضعیت فاکتور، تعداد سند.
//
// پیش‌نیاز: استک محلی (Auth 9999 / PostgREST 3000 / PostgreSQL 5433). بدون آن skip.
// ============================================================================
const {test, expect} = require('@playwright/test');
function pgClient() { try { return require('pg'); } catch (_) { return null; } }
const AUTH = process.env.FINORA_ENV_AUTH || 'http://127.0.0.1:9999';
const REST = process.env.FINORA_ENV_REST || 'http://127.0.0.1:3000';
const EMAIL = process.env.FINORA_ENV_EMAIL || 'owner.test@finora.local';
const PASSWORD = process.env.FINORA_ENV_PASSWORD || 'Local-Test-Pass-1';
const PGPORT = Number(process.env.FINORA_ENV_PG_PORT || 5433);
const BASE = process.env.FINORA_TEST_BASE_URL || 'http://127.0.0.1:4173/_site/index.html';

const ITEM1 = 'SKU-ATOM-1';
const ITEM2 = 'SKU-ATOM-2';
const INVOICE = 'INV_ATOMIC_REQ';

async function db() {
  const pg = pgClient();
  if (!pg) throw new Error('pg-not-installed');
  const c = new pg.Client({host: '127.0.0.1', port: PGPORT, user: 'postgres', database: 'postgres'});
  await c.connect();
  return c;
}

// وضعیت کامل و مستقل: همه چیز از سرور خوانده می‌شود.
// موجودی هر کالا از سرور: جمع حرکت‌های واقعی همان کالا (نه فیلد stock محلی).
async function stockOf(c, ownerId, codes) {
  const rows = (await c.query(`select item_code, coalesce(sum(
      case when kind in ('in','opening','adjustment_in','transfer_in') then qty
           when kind in ('out','adjustment_out','transfer_out') then -qty else 0 end),0) qty
    from public.finora_stock_movements where owner_id=$1 and item_code = any($2::text[])
    group by item_code`, [ownerId, codes])).rows;
  return Object.fromEntries(rows.map(r => [r.item_code, Number(r.qty)]));
}

// موجودی اولیه با حرکت «opening» ساخته می‌شود؛ همان چیزی که سرور می‌خواند.
async function seedOpening(c, ownerId, code, qty) {
  // حرکت انبار **append-only** است و حذف ندارد؛ پس درج idempotent می‌شود.
  // اگر موجودی فعلی کمتر از هدف است، فقط مابه‌التفاوت به‌صورت opening اضافه می‌شود.
  const current = (await stockOf(c, ownerId, [code]))[code] || 0;
  if (current >= qty) return;
  const delta = qty - current;
  await c.query(`insert into public.finora_stock_movements
      (owner_id, company_id, warehouse_code, item_code, kind, qty, unit_cost, v_date, source_type, source_id, idempotency_key)
    values ($1,'C_LOCAL_1','WH_ATOM',$2,'opening',$3,500,'1405/01/01','opening','OPEN_'||$2,$4)`,
    // کلید idempotency یکتاست: حرکت انبار حذف‌شدنی نیست و هر «پرکردن» سهم
    // خودش را دارد؛ کلید ثابت باعث برخورد با اجرای قبلی می‌شد.
    [ownerId, code, delta, 'opening|' + code + '|' + qty + '|' + Date.now() + '|' + Math.random().toString(36).slice(2, 8)]);
}

async function snapshot(c, ownerId, invoiceId = INVOICE) {
  const q = async (sql, args) => (await c.query(sql, args)).rows;
  const stock = await stockOf(c, ownerId, [ITEM1, ITEM2]);
  const moves = await q(`select id, item_code item, coalesce(qty,0) qty
      from public.finora_stock_movements where owner_id=$1 and source_id=$2 order by item_code`, [ownerId, invoiceId]);
  const vouchers = await q(`select id from public.records where owner_id=$1 and collection='journalVouchers'
      and data->>'sourceId'=$2`, [ownerId, invoiceId]);
  const inv = (await q(`select data from public.records where owner_id=$1 and collection='invoices' and id=$2`,
    [ownerId, invoiceId]))[0];
  return {
    stock,
    moves: moves.length,
    moveRows: moves.map(m => m.item + ':' + m.qty).sort(),
    vouchers: vouchers.length,
    invoice: inv ? {accountingStatus: inv.data.accountingStatus || '', documentStatus: inv.data.documentStatus || '',
      voucherId: inv.data.journalVoucherId || ''} : null
  };
}

async function stackUp() {
  if (!pgClient()) return false;
  for (const u of [`${AUTH}/health`, `${REST}/`]) {
    try { const r = await fetch(u); if (!r.ok && r.status >= 500) return false; } catch (_) { return false; }
  }
  try { const c = await db(); await c.end(); } catch (_) { return false; }
  return true;
}

async function openSignedIn(page, ownerId, orgId) {
  await page.route('https://hcsixhqbyuhpshfwqpjx.supabase.co/**', async route => {
    const url = new URL(route.request().url());
    const target = (url.pathname.startsWith('/auth/v1') ? AUTH : REST) +
      url.pathname.replace(/^\/auth\/v1/, '').replace(/^\/rest\/v1/, '') + url.search;
    const resp = await route.fetch({url: target, headers: {...route.request().headers(), host: new URL(target).host}});
    await route.fulfill({response: resp});
  });
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.FinoraLoginActionsBound === true
    && document.getElementById('auth-login-button')?.disabled === false, null, {timeout: 60000});
  await page.fill('#auth-email', EMAIL);
  await page.fill('#auth-password', PASSWORD);
  await page.evaluate(() => document.getElementById('auth-login-button').click());
  await page.waitForFunction(() => !window.FinoraLoginIncident.current() && window.authBusy !== true, null, {timeout: 90000});
  expect(await page.evaluate(() => window.__finoraLastEnterApp?.ok)).toBe(true);
  expect(await page.evaluate(() => currentUser.id)).toBe(ownerId);
}

test('with no atomic sale contract the sale stops before any write, with an actionable Persian message', async ({page}) => {
  test.setTimeout(300000);
  if (!(await stackUp())) test.skip(true, 'محیط آزمایشگاهی محلی بالا نیست.');

  const c = await db();
  const owner = (await c.query(`select id from auth.users where email=$1`, [EMAIL])).rows[0];
  expect(owner).toBeTruthy();
  const org = (await c.query(`select id from organizations where owner_user_id=$1 order by created_at limit 1`,
    [owner.id])).rows[0];
  expect(org).toBeTruthy();

  // ---- دادهٔ ساختگی مستقیم در پایگاه‌داده (نه در localStorage)
  await c.query(`delete from public.records where owner_id=$1 and (id = any($2::text[])
      or data->>'sourceId'=$3 or data->>'voucherId'=$4)`,
    [owner.id, [INVOICE, 'INV_ATOMIC_OK'], INVOICE, INVOICE]);
  const products = [
    {id: 'P_ATOM_1', code: ITEM1, name: 'کالای یک', stock: 10},
    {id: 'P_ATOM_2', code: ITEM2, name: 'کالای دو', stock: 7}];
  for (const p of products) {
    await c.query(`insert into public.records(owner_id,organization_id,collection,id,data)
      values ($1,$2,'products',$3,$4::jsonb) on conflict (organization_id,collection,id) do update set data=excluded.data`,
      [owner.id, org.id, p.id, JSON.stringify({companyId: 'C_LOCAL_1', code: p.code, name: p.name,
        unit: 'عدد', salePrice: 1000, sale_price: 1000, purchasePrice: 500, purchase_price: 500,
        cost: 500, stock: 0, minStock: 0, isActive: true, type: 'goods'})]);
  }
  // کدینگ لازم برای ساخت آرتیکل فروش (سبز شدن سند، نه شکست پیش از موضوع آزمون).
  const accounts = [
    {id: 'ACC_ATOM_CASH', code: '1101', title: 'صندوق', role: 'cash_default'},
    {id: 'ACC_ATOM_REV', code: '4101', title: 'فروش', role: 'revenue_default'},
    {id: 'ACC_ATOM_AR', code: '1102', title: 'حساب‌های دریافتنی', role: 'receivable_control'}];
  for (const a of accounts) {
    await c.query(`insert into public.records(owner_id,organization_id,collection,id,data)
      values ($1,$2,'accounts',$3,$4::jsonb) on conflict (organization_id,collection,id) do update set data=excluded.data`,
      [owner.id, org.id, a.id, JSON.stringify({companyId: 'C_LOCAL_1', code: a.code, title: a.title,
        isActive: true, postingAllowed: true, systemRole: a.role})]);
  }
  // پروفایل ثبت خودکار فروش: مرجع حساب و جهت (گارد F03 روی مسیر فروش).
  await c.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values ($1,$2,'postingProfiles','PP_ATOM_SALE',$3::jsonb)
    on conflict (organization_id,collection,id) do update set data=excluded.data`,
    [owner.id, org.id, JSON.stringify({companyId: 'C_LOCAL_1', kind: 'sale', debitAccountId: 'ACC_ATOM_AR',
      creditAccountId: 'ACC_ATOM_REV', active: true})]);
  // سال مالی باز با شناسهٔ uuid (مهاجرت‌های F03 شناسه را uuid می‌خوانند؛ دادهٔ
  // نمایشی استک شناسهٔ متنی دارد و برای این آزمون به کار نمی‌آید).
  await c.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values ($1,$2,'fiscalYears','3f1c9a72-0000-4000-8000-0000000000f7',$3::jsonb)
    on conflict (organization_id,collection,id) do update set data=excluded.data`,
    [owner.id, org.id, JSON.stringify({companyId: 'C_LOCAL_1', title: '۱۴۰۵ آزمون',
      startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'})]);
  await c.query(`insert into public.finora_warehouses(owner_id,company_id,code,title,active)
    values ($1,'C_LOCAL_1','WH_ATOM','انبار آزمون',true)
    on conflict (owner_id,company_id,code) do update set active=true`, [owner.id]);
  await c.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values ($1,$2,'invoices',$3,$4::jsonb) on conflict (organization_id,collection,id) do update set data=excluded.data`,
    [owner.id, org.id, INVOICE, JSON.stringify({
      companyId: 'C_LOCAL_1', number: 'ATOM-1', kind: 'formal', date: '1405/09/01',
      warehouseId: 'WH_ATOM', contactName: 'مشتری آزمون',
      items: [{productId: 'P_ATOM_1', qty: 2, price: 1000}, {productId: 'P_ATOM_2', qty: 1, price: 1000}],
      itemsText: 'کالای یک و دو', grandTotal: 3000, vat: 0,
      accountingStatus: 'draft', documentStatus: 'draft'})]);

  await seedOpening(c, owner.id, ITEM1, 10);
  await seedOpening(c, owner.id, ITEM2, 7);
  const before = await snapshot(c, owner.id);
  expect(before.stock[ITEM1]).toBeGreaterThan(0);
  expect(before.stock[ITEM2]).toBeGreaterThan(0);
  expect(before.vouchers).toBe(0);
  expect(before.invoice.accountingStatus).toBe('draft');

  await openSignedIn(page, owner.id, org.id);

  // ---- بازتولید شرط بند ۲: آداپتور postSale در دسترس نیست
  const out = await page.evaluate(async (invoiceId) => {
    window.__alerts = []; window.alert = m => window.__alerts.push(String(m));
    window.confirm = () => true;
    if (!window.FinoraPostingEngine || typeof window.FinoraPostingEngine.postSale !== 'function')
      return {precondition: 'postSale already absent'};
    delete window.FinoraPostingEngine.postSale;
    window.__finoraReachedFallback = false;
    // نشانه‌گذاری روی همان شاخه‌ای که باید بسته شود: فراخوانی stockMove مجاز نیست
    // و تنها راه رسیدن به آن، شاخهٔ جایگزین است.
    const originalStockMove = window.FinoraPostingEngine.stockMove;
    window.FinoraPostingEngine.stockMove = function () {
      window.__finoraReachedFallback = true;
      return originalStockMove.apply(this, arguments);
    };
    const voucherOrError = await finalizeInvoiceDocument(invoiceId)
      .then(v => ({ok: true, voucherId: v}))
      .catch(e => {
        window.__finoraLastFinalizeError = String(e && e.code || '');
        return {ok: false, message: String(e && e.message || e), code: String(e && e.code || '')};
      });
    const inv = getMyInvoices().find(i => i.id === invoiceId) || {};
    return {enteredLegacyWrites: window.__finoraReachedFallback === true,
      code: (window.__finoraLastFinalizeError || ''), voucherOrError,
      invoice: {accountingStatus: inv.accountingStatus || '', documentStatus: inv.documentStatus || ''},
      alerts: window.__alerts.slice()};
  }, INVOICE);
  console.log('ATOMIC_REQUIRED ' + JSON.stringify(out));

  const after = await snapshot(c, owner.id);
  console.log('ATOMIC_REQUIRED_STATE ' + JSON.stringify({before, after}));

  // ---- پذیرش شکست: هیچ چیز عوض نشده باشد
  expect(after.stock).toEqual(before.stock);        // موجودی هر دو کالا دقیقاً برابر قبل
  expect(after.moves).toBe(before.moves);           // صفر حرکت جدید
  expect(after.vouchers).toBe(0);                   // صفر سند قطعی
  expect(after.invoice.accountingStatus).toBe('draft');
  expect(after.invoice.documentStatus).not.toBe('posted');

  // پیش‌شرط: دلیل توقف باید **نبود قرارداد اتمیک** باشد، و مسیر جایگزین
  // (نوشتن‌های مستقل) اصلاً اجرا نشود. اگر stockMove صدا زده می‌شد، یعنی
  // «چند نوشتن مستقل» برگشته است و آزمون باید شکست بخورد.
  expect(out.code, 'کد خطا همان قرارداد الزامی است').toBe('SALE_ATOMIC_REQUIRED');
  expect(out.enteredLegacyWrites, 'هیچ حرکت انبار/سند مستقلی نوشته نشد').toBe(false);
  // ---- پیام فارسی قابل‌اقدام، نه کد فنی خام
  const message = (out.voucherOrError && out.voucherOrError.message) || (out.alerts || []).join(' ');
  expect(out.voucherOrError.ok).toBe(false);
  expect(message).toMatch(/[\u0600-\u06FF]/);       // فارسی
  expect(message).not.toMatch(/Unexpected RPC|undefined is not a function/);
  await c.end();
});

test('the atomic sale path records exactly one voucher and one movement per row, and a repeated attempt after a lost response does not duplicate them', async ({page}) => {
  test.setTimeout(300000);
  if (!(await stackUp())) test.skip(true, 'محیط آزمایشگاهی محلی بالا نیست.');
  const c = await db();
  const owner = (await c.query(`select id from auth.users where email=$1`, [EMAIL])).rows[0];
  const org = (await c.query(`select id from organizations where owner_user_id=$1 order by created_at limit 1`, [owner.id])).rows[0];
  // شناسهٔ یکتا برای هر اجرا: سند قطعی/حرکت انبار append-only و تغییرناپذیر است
  // و اجرای دوم نباید به بازماندهٔ اجرای قبلی تکیه کند.
  const RUN = String(Date.now()).slice(-9);
  const OK = 'INV_ATOMIC_OK_' + RUN;
  // همان اجزای مستقل (کدینگ، انبار، پروفایل ثبت، کالا) — چون این آزمون مستقل است.
  for (const a of [
    {id: 'ACC_ATOM_CASH', code: '1101', title: 'صندوق', role: 'cash_default'},
    {id: 'ACC_ATOM_REV', code: '4101', title: 'فروش', role: 'revenue_default'},
    {id: 'ACC_ATOM_AR', code: '1102', title: 'حساب‌های دریافتنی', role: 'receivable_control'}]) {
    await c.query(`insert into public.records(owner_id,organization_id,collection,id,data)
      values ($1,$2,'accounts',$3,$4::jsonb) on conflict (organization_id,collection,id) do update set data=excluded.data`,
      [owner.id, org.id, a.id, JSON.stringify({companyId: 'C_LOCAL_1', code: a.code, title: a.title,
        isActive: true, postingAllowed: true, systemRole: a.role})]);
  }
  for (const p of [{id: 'P_ATOM_1', code: ITEM1, stock: 10}, {id: 'P_ATOM_2', code: ITEM2, stock: 7}]) {
    await c.query(`insert into public.records(owner_id,organization_id,collection,id,data)
      values ($1,$2,'products',$3,$4::jsonb) on conflict (organization_id,collection,id) do update set data=excluded.data`,
      [owner.id, org.id, p.id, JSON.stringify({companyId: 'C_LOCAL_1', code: p.code, name: p.code,
        unit: 'عدد', salePrice: 1000, sale_price: 1000, purchasePrice: 500, purchase_price: 500,
        cost: 500, stock: 0, minStock: 0, isActive: true, type: 'goods'})]);
  }
  await c.query(`insert into public.finora_warehouses(owner_id,company_id,code,title,active)
    values ($1,'C_LOCAL_1','WH_ATOM','انبار آزمون',true)
    on conflict (owner_id,company_id,code) do update set active=true`, [owner.id]);
  await c.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values ($1,$2,'postingProfiles','PP_ATOM_SALE',$3::jsonb)
    on conflict (organization_id,collection,id) do update set data=excluded.data`,
    [owner.id, org.id, JSON.stringify({companyId: 'C_LOCAL_1', kind: 'sale', debitAccountId: 'ACC_ATOM_AR',
      creditAccountId: 'ACC_ATOM_REV', active: true})]);
  // هیچ حذفی لازم نیست: شناسهٔ فاکتور هر اجرا یکتاست و سند قطعی دست‌نخورده می‌ماند.
  await c.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values ($1,$2,'invoices',$3,$4::jsonb) on conflict (organization_id,collection,id) do update set data=excluded.data`,
    [owner.id, org.id, OK, JSON.stringify({
      companyId: 'C_LOCAL_1', number: 'ATOM-OK', kind: 'formal', date: '1405/09/01', paymentMethod: 'credit',
      warehouseId: 'WH_ATOM', contactName: 'مشتری آزمون',
      items: [{productId: 'P_ATOM_1', qty: 2, price: 1000}, {productId: 'P_ATOM_2', qty: 1, price: 1000}],
      itemsText: 'کالای یک و دو', grandTotal: 3000, vat: 0,
      accountingStatus: 'draft', documentStatus: 'draft'})]);
  await seedOpening(c, owner.id, ITEM1, 20);
  await seedOpening(c, owner.id, ITEM2, 20);
  const before = await snapshot(c, owner.id, OK);
  await openSignedIn(page, owner.id, org.id);

  // ۱) فروش واقعی از مسیر اتمیک
  const first = await page.evaluate(async (id) => {
    try { return {ok: true, voucherId: await finalizeInvoiceDocument(id)}; }
    catch (e) { return {ok: false, message: String(e && e.message || e), code: String(e && e.code || '')}; }
  }, OK);
  console.log('ATOMIC_OK_FIRST ' + JSON.stringify(first));
  const afterFirst = await snapshot(c, owner.id, OK);
  console.log('ATOMIC_OK_STATE ' + JSON.stringify({before, afterFirst}));
  expect(first.ok, 'پیام: ' + first.message).toBe(true);
  // دقیقاً یک سند و یک حرکت صحیح برای هر ردیف
  expect(afterFirst.vouchers).toBe(1);
  expect(afterFirst.moves).toBe(2);
  expect(afterFirst.moveRows).toEqual(['SKU-ATOM-1:2', 'SKU-ATOM-2:1']);
  expect(afterFirst.stock['SKU-ATOM-1']).toBe(before.stock['SKU-ATOM-1'] - 2);
  expect(afterFirst.stock['SKU-ATOM-2']).toBe(before.stock['SKU-ATOM-2'] - 1);
  // منبع باید در همان تراکنش قطعی و پیوندخورده باشد (نقص اثبات‌شدهٔ F03-5).
  expect(afterFirst.invoice.accountingStatus).toBe('posted');
  expect(afterFirst.invoice.voucherId).toBeTruthy();

  // ۲) تکرار پس از «پاسخ ازدست‌رفته»: همان درخواست دوباره، ولی پاسخ اول به
  //    کاربر نرسیده. قرارداد: هیچ سند دوم و هیچ حرکت دوم.
  await page.evaluate(async (id) => {
    // پاسخ ازدست‌رفته: همان درخواست واقعاً می‌رود، ولی نتیجه به رابط نمی‌رسد.
    window.__finoraLostResponse = true;
    try { await finalizeInvoiceDocument(id); } catch (_) {}
    window.__finoraLostResponse = false;
  }, OK);
  const replay = await page.evaluate(async (id) => {
    try { return {ok: true, voucherId: await finalizeInvoiceDocument(id)}; }
    catch (e) { return {ok: false, message: String(e && e.message || e)}; }
  }, OK);
  const afterReplay = await snapshot(c, owner.id, OK);
  console.log('ATOMIC_OK_REPLAY ' + JSON.stringify({replay, afterReplay}));
  expect(afterReplay.vouchers).toBe(1);
  expect(afterReplay.moves).toBe(2);
  expect(afterReplay.stock).toEqual(afterFirst.stock);
  await c.end();
});
