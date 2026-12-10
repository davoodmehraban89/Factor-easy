// ============================================================================
// مرحلهٔ ۴/۵ کتابچه — چاپ رسمی A4 و غیررسمی A5 با قلم و مبلغ فارسی.
//
// شکاف واقعی که این فایل می‌بندد: هیچ آزمونی اندازهٔ کاغذ را در **خروجی PDF
// واقعی** بررسی نمی‌کرد. تنها آزمون چاپ فقط برای قالب رسمی A4 بود؛
// getInvoicePrintSpec و مسیر A5 غیررسمی هیچ گیتی نداشتند.
//
// سه چیز در هر قالب سنجیده می‌شود:
//   ۱) اندازهٔ صفحه در PDF واقعی (نه فقط رشتهٔ CSS)
//   ۲) ارقام و مبلغ فارسی در خروجی
//   ۳) نبود سرریز افقی (scrollWidth <= clientWidth) با یک ردیف بلند واقعی
// ============================================================================
const {test, expect} = require('@playwright/test');
const BASE = process.env.FINORA_PRINT_BASE || 'http://127.0.0.1:4173/_site/index.html';

// یک ردیف عمداً بلند + مبلغ بزرگ: همان چیزی که در عمل باعث سرریز می‌شود.
const ITEM = {
  prodName: 'اجاره خودروهای سواری/اجاره و تامین خودرو با راننده — شرح بلند برای سنجش سرریز',
  unit: 'ماه', qty: 1, price: 31033548841, lineTotal: 31033548841,
};
const INVOICE = {
  number: '140507', date: '۱۴۰۵/۰۷/۰۸', kind: 'formal',
  items: [ITEM], subtotal: 31033548841, discount: 0, vat: 3103354884, vatRate: 10,
  grandTotal: 34136903725, paymentMethod: 'cash',
};
const SELLER = {name: 'زرین مهر کوهرنگ', economic_code: '10860921396', national_id: '10860921396',
  postal_code: '6173663446', branch_code: '0000'};
const BUYER = {name: 'مهدی جمشیدی دانا', economic_code: '10101918813', national_id: '10101918813',
  postal_code: '1967917661', branch_code: '0000'};

async function boot(page) {
  await page.goto(BASE);
  await page.waitForFunction(
    () => typeof buildFormalPage === 'function' && typeof buildNonFormalPage === 'function' &&
      typeof getInvoicePrintSpec === 'function' && typeof buildIsolatedPrintDocument === 'function',
    {timeout: 25000});
  await page.addStyleTag({content: '@media print{html,body{margin:0!important}}'});
}

async function renderAndMeasure(page, {paper, kind}) {
  return page.evaluate(async ({paper, kind, INVOICE, SELLER, BUYER, ITEM}) => {
    const inv = {...INVOICE, kind};
    const spec = getInvoicePrintSpec(inv);
    const row = {rowNo: 1, prodName: ITEM.prodName, unit: ITEM.unit, qty: ITEM.qty,
      price: ITEM.price, lineSubtotal: ITEM.lineTotal, lineDiscount: 0,
      lineVat: Math.round(ITEM.lineTotal * 0.1), lineNet: ITEM.lineTotal};
    const option = {pageNum: 1, totalPages: 1, isFirstPage: true, isLastPage: true,
      cumulativeSubtotal: ITEM.lineTotal, cumulativeDiscount: 0,
      cumulativeVat: Math.round(ITEM.lineTotal * 0.1), cumulativeNet: ITEM.lineTotal * 1.1};
    const content = kind === 'non_formal'
      ? buildNonFormalPage([row], SELLER, BUYER, inv, option)
      : buildFormalPage([row], SELLER, BUYER, inv, option);
    const html = buildIsolatedPrintDocument(content, spec);
    // رندر در همان ساختار نهایی چاپ
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1200px;height:900px;border:0';
    document.body.appendChild(frame);
    frame.contentDocument.open();
    frame.contentDocument.write(html);
    frame.contentDocument.close();
    await new Promise((r) => setTimeout(r, 250));
    const doc = frame.contentDocument;
    const root = doc.getElementById('finora-print-document');
    const pageEl = doc.querySelector('.invoice-a4-page') || root.firstElementChild;
    const text = (root.textContent || '');
    const pageStyle = getComputedStyle(pageEl);
    const out = {
      spec, paper,
      rootPaper: root.getAttribute('data-paper'),
      rootOrientation: root.getAttribute('data-orientation'),
      pageWidthPx: Math.round(pageEl.getBoundingClientRect().width),
      pageOverflowX: pageEl.scrollWidth > pageEl.clientWidth + 1,
      rootOverflowX: root.scrollWidth > root.clientWidth + 1,
      fontFamily: pageStyle.fontFamily,
      // ارقام لاتین نباید در متن دیده شوند
      latinDigits: (text.match(/[0-9]/g) || []).length,
      persianDigits: (text.match(/[۰-۹]/g) || []).length,
      hasRial: /ریال/.test(text),
      textLength: text.length,
    };
    frame.remove();
    out.__html = html;
    return out;
  }, {paper, kind, INVOICE, SELLER, BUYER, ITEM});
}

for (const [label, kind, expectPaper] of [
  ['رسمی', 'formal', 'A4'],
  ['غیررسمی', 'non_formal', 'A5'],
]) {
  test(`PRT-${expectPaper} — فاکتور ${label}: کاغذ ${expectPaper} در PDF واقعی، مبلغ فارسی، بدون سرریز`, async ({page}) => {
    test.setTimeout(120000);
    await boot(page);
    const m = await renderAndMeasure(page, {paper: expectPaper, kind});
    const printable = m.__html;
    delete m.__html;
    console.log(`PRT_${expectPaper}`, JSON.stringify(m));

    // (۱) اندازهٔ کاغذ: هم در spec، هم در خود سند ساخته‌شده
    expect(m.spec.paper, 'کاغذ انتخاب‌شده برای این نوع فاکتور').toBe(expectPaper);
    expect(m.spec.orientation).toBe('landscape');
    expect(m.rootPaper).toBe(expectPaper);
    expect(m.spec.widthMm > m.spec.heightMm, 'افقی است').toBeTruthy();

    // (۲) ارقام و مبلغ فارسی؛ هیچ رقم لاتینی در متن دیده نشود
    expect(m.latinDigits, 'رقم لاتین در متن چاپی').toBe(0);
    expect(m.persianDigits).toBeGreaterThan(0);
    expect(m.hasRial, 'واحد ریال').toBeTruthy();

    // (۳) بدون سرریز افقی با ردیف بلند
    expect(m.pageOverflowX, 'سرریز افقی صفحه').toBe(false);
    expect(m.rootOverflowX, 'سرریز افقی سند').toBe(false);

    // (۴) اندازهٔ واقعی PDF (چاپ) — از خودِ سند ایزوله، نه صفحهٔ بیرونی.
    // نکته: page.pdf روی صفحهٔ بیرونی، @page خود اپ (A4) را می‌دهد و اندازهٔ
    // واقعی سند چاپی را پنهان می‌کند؛ همین یک بار باعث نتیجهٔ گمراه‌کننده شد.
    const {PDFDocument} = require('pdf-lib');
    const printPage = await page.context().newPage();
    await printPage.setContent(printable, {waitUntil: 'load'});
    await printPage.emulateMedia({media: 'print'});
    const pdf = await printPage.pdf({preferCSSPageSize: true});
    await printPage.close();
    const doc = await PDFDocument.load(pdf);
    const p0 = doc.getPage(0);
    const wMm = Math.round(p0.getWidth() / 72 * 25.4);
    const hMm = Math.round(p0.getHeight() / 72 * 25.4);
    console.log(`PRT_${expectPaper}_PDF`, JSON.stringify({pages: doc.getPageCount(), wMm, hMm}));
    expect(doc.getPageCount(), 'تعداد صفحه').toBe(1);
    expect(wMm, 'عرض کاغذ در PDF').toBe(m.spec.widthMm);
    expect(hMm, 'ارتفاع کاغذ در PDF').toBe(m.spec.heightMm);
  });
}

test('PRT-NEG — اگر انتخاب کاغذ خراب شود، این گیت باید قرمز شود (نه اینکه هر اندازه‌ای را بپذیرد)', async ({page}) => {
  test.setTimeout(60000);
  await boot(page);
  // خراب‌کاری عمدی: A5 را به A4 تغییر می‌دهیم تا ببینیم assert اندازه واقعاً فعال است.
  const m = await page.evaluate(() => {
    const original = getInvoicePrintSpec;
    window.__originalSpec = original;
    // noinspection JSValidateTypes
    getInvoicePrintSpec = (inv) => ({paper: 'A4', orientation: 'landscape',
      widthMm: 297, heightMm: 210, marginMm: 5});
    const spec = getInvoicePrintSpec({kind: 'non_formal'});
    const html = buildIsolatedPrintDocument('<div class="invoice-a4-page">x</div>', spec);
    getInvoicePrintSpec = original;
    return {paper: spec.paper, html};
  });
  // سند ساخته‌شده با spec غلط، خودش A4 است — پس assert «A5» باید رد کند.
  const {PDFDocument} = require('pdf-lib');
  const printPage = await page.context().newPage();
  await printPage.setContent(m.html, {waitUntil: 'load'});
  await printPage.emulateMedia({media: 'print'});
  const pdf = await printPage.pdf({preferCSSPageSize: true});
  await printPage.close();
  const doc = await PDFDocument.load(pdf);
  const p0 = doc.getPage(0);
  const wMm = Math.round(p0.getWidth() / 72 * 25.4);
  console.log('PRT_NEG', JSON.stringify({paperFromSpec: m.paper, pdfWidthMm: wMm}));
  // انتظار درست: spec غلط ⇒ عرض A4 ⇒ assert برابری با ۲۱۰ شکست می‌خورد.
  expect(m.paper).toBe('A4');
  expect(wMm).not.toBe(210);
});
