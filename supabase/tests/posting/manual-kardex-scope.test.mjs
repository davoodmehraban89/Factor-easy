// گیت #223 — کاردکس دستی: دامنهٔ شرکت، وضعیت posted، و علامت درست گردش.
//
// چرا این فایل وجود دارد: پیش از اصلاح، productKardexRows هر گردش دستی را
// مثبت جمع می‌کرد، شرکت و status را فیلتر نمی‌کرد و انتقال را دو بار ورودی
// نشان می‌داد. این گیت همان سه سناریوی RED ثبت‌شده در Issue #223 را روی
// تابع واقعی (نه stub) اجرا می‌کند.
//
// دامنه: فقط پیش‌نمایش خواندنی محصول؛ هیچ نوشتن، هیچ RPC، هیچ تغییر داده.
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync('js/products.js', 'utf8');
const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 200) : ''}`);
};

function makeContext(movements, purchases = [], invoices = []) {
  const ctx = {
    console,
    window: {},
    document: {getElementById: () => null},
    datastore: {stockMovements: movements},
    currentUser: {id: 'U1'},
    afCompanyId: () => 'CA',
    // انبار فعال شرکت A
    p5DefaultWarehouse: () => ({id: 'WA'}),
    getMyPurchases: () => purchases,
    getMyInvoices: () => invoices,
    invoiceDocumentStatus: () => 'posted',
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx;
}

// ---- سناریوی ۱: گردش شرکت دیگر نباید در کاردکس این شرکت بیاید
{
  const ctx = makeContext([
    {id: 'M1', ownerUserId: 'U1', companyId: 'CB', productId: 'P1', kind: 'adjustment_in', qty: 5, status: 'posted', date: '1405/01/01', warehouseId: 'WB'},
    {id: 'M2', ownerUserId: 'U1', companyId: 'CA', productId: 'P1', kind: 'adjustment_in', qty: 3, status: 'posted', date: '1405/01/02', warehouseId: 'WA'},
  ]);
  const rows = ctx.productKardexRows('P1');
  check('KX-01', 'گردش شرکت دیگر در کاردکس شرکت فعال نمی‌آید',
    rows.length === 1 && rows[0].doc === 'M2', `rows=${rows.map((r) => r.doc).join(',') || '—'}`);
}

// ---- سناریوی ۲: گردش draft نباید موجودی را جابه‌جا کند
{
  const ctx = makeContext([
    {id: 'D1', ownerUserId: 'U1', companyId: 'CA', productId: 'P1', kind: 'adjustment_in', qty: 9, status: 'draft', date: '1405/01/03', warehouseId: 'WA'},
    {id: 'P1m', ownerUserId: 'U1', companyId: 'CA', productId: 'P1', kind: 'adjustment_in', qty: 2, status: 'posted', date: '1405/01/04', warehouseId: 'WA'},
  ]);
  const rows = ctx.productKardexRows('P1');
  const total = rows.reduce((s, r) => s + r.qty, 0);
  check('KX-02', 'گردش draft حذف می‌شود و فقط posted جمع می‌زند',
    rows.length === 1 && total === 2, `rows=${rows.length} total=${total}`);
}

// ---- سناریوی ۳: علامت خروجی‌ها (adjustment_out و انتقال)
{
  const ctx = makeContext([
    {id: 'O1', ownerUserId: 'U1', companyId: 'CA', productId: 'P1', kind: 'adjustment_out', qty: 4, status: 'posted', date: '1405/01/05', warehouseId: 'WA'},
    {id: 'T1', ownerUserId: 'U1', companyId: 'CA', productId: 'P1', kind: 'transfer', qty: 6, status: 'posted', date: '1405/01/06', warehouseId: 'WA', toWarehouseId: 'WA2'},
  ]);
  const rows = ctx.productKardexRows('P1');
  const out = rows.find((r) => r.doc === 'O1');
  const transferOut = rows.filter((r) => r.doc === 'T1' && r.qty < 0);
  check('KX-03', 'adjustment_out منفی ثبت می‌شود (کاهش موجودی)',
    Boolean(out) && out.qty === -4, `qty=${out ? out.qty : 'غایب'}`);
  check('KX-04', 'انتقال از انبار فعال، خروجی منفی دارد',
    transferOut.length === 1 && transferOut[0].qty === -6, `rows=${JSON.stringify(rows.map((r) => [r.doc, r.qty]))}`);
}

// ---- سناریوی ۴: گردش کاربر دیگر نشت نکند
{
  const ctx = makeContext([
    {id: 'X1', ownerUserId: 'U2', companyId: 'CA', productId: 'P1', kind: 'adjustment_in', qty: 7, status: 'posted', date: '1405/01/07', warehouseId: 'WA'},
  ]);
  const rows = ctx.productKardexRows('P1');
  check('KX-05', 'گردش کاربر دیگر دیده نمی‌شود', rows.length === 0, `rows=${rows.length}`);
}

// ---- سناریوی ۵: مسیر خرید/فروش قبلی دست‌نخورده (بدون رگرسیون)
{
  const ctx = makeContext([], [{id: 'BUY1', date: '1405/01/08', number: '8', items: [{prodId: 'P1', qty: 10}]}],
    [{id: 'INV1', date: '1405/01/09', number: '9', items: [{prodId: 'P1', qty: 3}]}]);
  const rows = ctx.productKardexRows('P1');
  const buy = rows.find((r) => r.doc === 'BUY1');
  const sale = rows.find((r) => r.doc === 'INV1');
  check('KX-06', 'خرید مثبت و فروش منفی می‌ماند (رفتار قبلی حفظ شد)',
    Boolean(buy) && buy.qty === 10 && Boolean(sale) && sale.qty === -3,
    `buy=${buy && buy.qty} sale=${sale && sale.qty}`);
}

console.log('================ SUMMARY ================');
const failed = results.filter((r) => !r.ok).length;
console.log(`TOTAL ${results.length} | PASS ${results.length - failed} | FAIL ${failed}`);
if (failed) process.exit(1);
