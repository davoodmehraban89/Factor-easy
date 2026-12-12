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

// ---- CL-03: ساخت سند بدون شمارهٔ سرور رد می‌شود
{
  const ctx = makeCtx([]);
  const err = (() => {
    try {
      ctx.jeCreateDraft({date: '1405/01/10', lines: [
        {accountId: 'A1', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 100}]});
      return null;
    } catch (e) { return String(e.message); }
  })();
  check('CL-03', 'ساخت سند بدون عطف/موقت سرور رد می‌شود (نه با عدد حدسی)',
    Boolean(err) && /سرور/.test(err), err || 'سند بی‌شمارهٔ سرور ساخته شد');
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
