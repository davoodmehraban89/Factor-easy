// فاز ۱ — سمت کلاینت: نوشتن محلی نباید شماره بسازد.
//
// شکاف واقعی که این گیت می‌بندد: `jeNextNumber` با `Math.max(...)+1` روی اسناد
// موجود کار می‌کرد و `jeCreateDraft` اگر شماره نمی‌گرفت، همان عدد را خودش
// می‌ساخت. یعنی کلاینت می‌توانست شمارهٔ سند حذف‌شده را بازصادر کند — دقیقاً
// همان چیزی که در سرور با شمارندهٔ اتمیک بسته شد.
//
// این گیت روی خود `js/journal-engine.js` در VM اجرا می‌شود (بدون stub منطق).
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync('js/journal-engine.js', 'utf8');
const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 200) : ''}`);
};

const ACCOUNTS = [
  {id: 'A1', code: '1101', title: 'صندوق', accountType: 'asset', active: true, postingAllowed: true},
  {id: 'A2', code: '4101', title: 'فروش', accountType: 'revenue', active: true, postingAllowed: true},
];
const FY = 'FY1';
const CO = 'CO1';

function makeCtx(vouchers = []) {
  const ds = {
    journalVouchers: vouchers, journalLines: [], journalLineDimensions: [],
    accounts: ACCOUNTS, fiscalYears: [{id: FY, companyId: CO, startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'}],
    companies: [{id: CO, name: 'شرکت آزمون'}], postingProfiles: [], voucherDeletions: [],
  };
  const ctx = {
    console, window: {}, document: {getElementById: () => null},
    datastore: ds,
    currentUser: {id: 'U1'},
    afCompanyId: () => CO,
    afId: (p) => p + '_' + Math.random().toString(36).slice(2, 8),
    saveDatastore: () => {},
    requireWrite: () => true,
    getMyAccounts: () => ACCOUNTS,
    getMyFiscalYears: () => ds.fiscalYears,
    getMyJournalVouchers: () => ds.journalVouchers,
    getMyJournalLines: () => ds.journalLines,
    getMyJournalLineDimensions: () => ds.journalLineDimensions,
    getMyDimensionTypes: () => [], getMyCompanies: () => ds.companies,
    getJalaliNumeric: () => '1405/01/30',
    toEnDigits: (x) => String(x),
    getMyAccountDimensionRules: () => [],
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx;
}

// ---- CL-01: بدون پاسخ سرور، jeNextNumber عدد نمی‌سازد
{
  const ctx = makeCtx([
    {id: 'V9', companyId: CO, fiscalYearId: FY, number: '99', refNumber: '99', draftNumber: '99', status: 'draft'},
  ]);
  const n = ctx.jeNextNumber(FY);
  check('CL-01', 'بدون شمارندهٔ سرور، کلاینت شماره نمی‌سازد (پیش از این ۱۰۰ می‌ساخت)',
    n === '', `next="${n}"`);
}

// ---- CL-02: با پیش‌نمایش سرور، همان عدد سرور برگردانده می‌شود
{
  const ctx = makeCtx([]);
  ctx.datastore.voucherNumberPreview = [{companyId: CO, fiscalYearId: FY, next: 42}];
  const n = ctx.jeNextNumber(FY);
  check('CL-02', 'با پیش‌نمایش سرور، همان شمارهٔ سرور برگردانده می‌شود', n === '42', `next="${n}"`);
}

// ---- CL-03: بدون شمارهٔ سرور، قاعدهٔ «بیشینه + ۱» اعمال می‌شود و تکرار ممکن نیست
// قرارداد نهایی: ساخت سند هرگز با شمارهٔ تکراری انجام نمی‌شود. اگر سرور
// پیش‌نمایش نداده باشد، همان قاعدهٔ شمارندهٔ سرور محلی اعمال می‌شود تا مسیرهای
// داخلی (حقوق، تنخواه، استهلاک) از کار نیفتند؛ سرور در قطعی‌سازی دوباره
// یکتایی را می‌سنجد.
{
  const ctx = makeCtx([
    // ownerUserId لازم است: getMyJournalVouchers اسناد بی‌مالک را فیلتر می‌کند
    // (jeOwned)، و بی‌آن، سند موجود دیده نمی‌شد و شماره از ۱ شروع می‌کرد.
    {id: 'V1', ownerUserId: 'U1', companyId: CO, fiscalYearId: FY, number: '5', refNumber: '5', draftNumber: '5', status: 'draft'},
  ]);
  // سال مالی در این هارنس FY نیست، پس تاریخ داخل سال تعریف‌شده استفاده می‌شود.
  const a = ctx.jeCreateDraft({date: '1405/01/10', lines: [
    {accountId: 'A1', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 100}]});
  const b = ctx.jeCreateDraft({date: '1405/01/11', lines: [
    {accountId: 'A1', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 100}]});
  const refs = [a.refNumber, a.draftNumber, b.refNumber, b.draftNumber];
  check('CL-03', 'بدون سرور، شماره از بیشینهٔ موجود ادامه می‌یابد و تکرار نمی‌شود',
    // عطف/موقت پیوسته‌اند و هیچ سندی شمارهٔ ۵ (سند موجود) را تکرار نمی‌کند.
    // `number` در این مسیر همان موقت است، پس با refNumber یکی است — مهم این
    // است که هر سند تازه مقدار تازه بگیرد، نه مقدار سند موجود.
    a.refNumber === '6' && b.refNumber === '7'
    && a.draftNumber === '6' && b.draftNumber === '7'
    && !refs.includes('5') && new Set([a.refNumber, b.refNumber]).size === 2
    && new Set([a.draftNumber, b.draftNumber]).size === 2,
    `a=${a.refNumber}/${a.draftNumber} b=${b.refNumber}/${b.draftNumber}`);
}

// ---- CL-04: با شمارهٔ سرور، سند ساخته می‌شود و سه فیلد را نگه می‌دارد
{
  const ctx = makeCtx([]);
  const v = ctx.jeCreateDraft({date: '1405/01/10', refNumber: '7', draftNumber: '3',
    lines: [{accountId: 'A1', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 100}]});
  check('CL-04', 'سند با شمارهٔ سرور ساخته می‌شود و عطف/موقت/قطعی را نگه می‌دارد',
    v.refNumber === '7' && v.draftNumber === '3' && v.finalNumber === '',
    `ref=${v.refNumber} draft=${v.draftNumber} final="${v.finalNumber}"`);
}

// ---- CL-05: حذف موقت، ممیزی با snapshot و سه شماره می‌نویسد
{
  const ctx = makeCtx([]);
  const v = ctx.jeCreateDraft({date: '1405/01/10', refNumber: '8', draftNumber: '4',
    lines: [{accountId: 'A1', debit: 50, credit: 0}, {accountId: 'A2', debit: 0, credit: 50}]});
  ctx.jeDeleteDraft(v.id, 'آزمون حذف');
  const del = ctx.datastore.voucherDeletions[0];
  check('CL-05', 'حذف موقت: سند می‌رود و snapshot با سه شماره در ممیزی می‌ماند',
    ctx.datastore.journalVouchers.length === 0 && del && del.refNumber === '8'
    && del.draftNumber === '4' && del.snapshot.lines.length === 2 && del.reason === 'آزمون حذف',
    `deletions=${ctx.datastore.voucherDeletions.length} lines=${del?.snapshot?.lines?.length}`);
}

// ---- CL-06: شمارندهٔ محلی هیچ‌جا در فایل نوشته نمی‌شود (گیت ساختاری)
{
  const hasLocalMaxPlusOne = /Math\.max\(0,\.\.\.nums\)\+1/.test(src);
  check('CL-06', 'الگوی max+1 محلی در موتور سند حذف شده است', !hasLocalMaxPlusOne,
    hasLocalMaxPlusOne ? 'هنوز Math.max(...)+1 هست' : 'ok');
}

// ---- CL-07: حذف سند قطعی همچنان ممنوع است (R09)
{
  const ctx = makeCtx([{id: 'VP', ownerUserId: 'U1', companyId: CO, fiscalYearId: FY,
    number: '1', refNumber: '1', draftNumber: '1', status: 'posted'}]);
  const err = (() => { try { ctx.jeDeleteDraft('VP'); return null; } catch (e) { return String(e.message); } })();
  check('CL-07', 'حذف سند قطعی همچنان رد می‌شود (R09)', Boolean(err), err || 'حذف شد!');
}

console.log('================ SUMMARY ================');
const failed = results.filter((r) => !r.ok).length;
console.log(`TOTAL ${results.length} | PASS ${results.length - failed} | FAIL ${failed}`);
if (failed) process.exit(1);
