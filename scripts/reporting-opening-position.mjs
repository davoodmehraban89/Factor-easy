// مرحلهٔ ۴ — گزارش مالی: ماندهٔ افتتاحیهٔ داخل دوره نباید از «وضعیت مالی» بیفتد.
//
// قاعدهٔ حسابداری: صورت سود و زیان = حرکت دوره؛ وضعیت مالی = مانده تا تاریخ.
// پس سندی که «افتتاحیه» است و تاریخش داخل دورهٔ گزارش است:
//  - از سود/زیان دوره حذف می‌شود (درست است)،
//  - ولی باید در وضعیت مالی همان تاریخ دیده شود.
// اجرا روی موتور واقعی دفتر و گزارش (VM)، بدون هیچ نوشتن یا ارسال شبکه.
import fs from 'node:fs';
import vm from 'node:vm';

const ownerUserId='P4_QA', companyId='P4_COMPANY';
const accounts=[
  {id:'CASH',code:'1101',title:'صندوق',accountType:'asset',postingAllowed:true,systemRole:'cash_default'},
  {id:'AR',code:'1102',title:'حساب‌های دریافتنی',accountType:'asset',postingAllowed:true,systemRole:'receivable_control'},
  {id:'AP',code:'2101',title:'حساب‌های پرداختنی',accountType:'liability',postingAllowed:true,systemRole:'payable_control'},
  {id:'EQ',code:'3101',title:'سرمایه',accountType:'equity',postingAllowed:true},
  {id:'REV',code:'4101',title:'فروش',accountType:'revenue',postingAllowed:true,systemRole:'revenue_default'},
  {id:'EXP',code:'5101',title:'هزینه',accountType:'expense',postingAllowed:true},
];
const book={journalVouchers:[],journalLines:[],journalLineDimensions:[]};
const add=(id,date,status,sourceType,lines)=>{
  book.journalVouchers.push({id,number:String(book.journalVouchers.length+1),date,status,sourceType,
    ownerUserId,companyId,totalDebit:lines.reduce((s,l)=>s+l.debit,0),totalCredit:lines.reduce((s,l)=>s+l.credit,0)});
  lines.forEach((l,i)=>book.journalLines.push({id:id+'-'+(i+1),voucherId:id,accountId:l.accountId,
    debit:l.debit,credit:l.credit,lineNo:i+1,ownerUserId,companyId}));
};
// افتتاحیه داخل دورهٔ گزارش: دارایی ۵۰۰ در برابر سرمایه.
add('OPEN','1405/01/02','posted','opening',[{accountId:'CASH',debit:500,credit:0},{accountId:'EQ',debit:0,credit:500}]);
// فروش نقدی دوره.
add('SALE','1405/01/10','posted','sale',[{accountId:'CASH',debit:100,credit:0},{accountId:'REV',debit:0,credit:100}]);
// پیش‌نویس نباید در هیچ گزارشی بیاید.
add('DRAFT','1405/01/11','draft','sale',[{accountId:'AR',debit:999,credit:0},{accountId:'REV',debit:0,credit:999}]);

const ctx={window:{},console,datastore:book,currentUser:{id:ownerUserId},
  afCompanyId:()=>companyId,getMyAccounts:()=>accounts,getMyJournalLineDimensions:()=>[],
  getMyDimensionTypes:()=>[],getMyGlobalProjects:()=>[],getMyContracts:()=>[],getMyContractStatements:()=>[],
  p4ContractProfit:()=>({profit:0}),getMyInvoices:()=>[],jeActiveSourceVoucher:()=>null,
  jeReceivableAccount:()=>accounts[1],jePayableAccount:()=>accounts[2],jeRevenueAccount:()=>accounts[4],
  jeCashAccount:()=>accounts[0],getJalaliNumeric:()=>'1405/01/31',requireWrite:()=>true,confirm:()=>false,
  esc:x=>String(x)};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync('js/journal-engine.js','utf8'),ctx);
vm.runInContext(fs.readFileSync('js/phase6-reporting.js','utf8'),ctx);
const P=ctx.window.P6Reports;
const fail=m=>{console.log('FAIL '+m);process.exit(1)};
const f=P.financials('1405/01/01','1405/01/31');

// ۱) سود دوره فقط از حرکت دوره است، نه از افتتاحیه.
if(f.revenue!==100)fail('درآمد دوره باید ۱۰۰ باشد، شد '+f.revenue);
if(f.profit!==100)fail('سود دوره باید ۱۰۰ باشد، شد '+f.profit);
// ۲) و مهم‌تر: وضعیت مالی باید افتتاحیه را داشته باشد (۵۰۰ نقد + ۱۰۰ فروش = ۶۰۰).
if(f.assets!==600)fail('دارایی تا تاریخ گزارش باید ۶۰۰ باشد (۵۰۰ افتتاحیه + ۱۰۰ فروش)، شد '+f.assets);
if(f.equity!==500)fail('سرمایه باید ۵۰۰ باشد، شد '+f.equity);
// ۳) معادلهٔ ترازنامه: دارایی = بدهی + حقوق صاحبان (شامل سود انباشته).
if(Math.round(f.assets-f.liabilities-f.totalEquity)!==0)
  fail('ترازنامه تراز نیست: '+JSON.stringify({assets:f.assets,liabilities:f.liabilities,totalEquity:f.totalEquity}));
// ۴) جداسازی شرکت: سند شرکت دیگر نباید در گزارش این شرکت دیده شود.
// (این همان شکاف #262 است: «تطبیق با ماندهٔ افتتاحیه در حالت چندشرکتی».)
const beforeOther=JSON.stringify(f);
book.journalVouchers.push({id:'OTHER',number:'9',date:'1405/01/15',status:'posted',sourceType:'sale',
  ownerUserId,companyId:'P4_OTHER',totalDebit:700,totalCredit:700});
book.journalLines.push({id:'OTHER-D',voucherId:'OTHER',accountId:'CASH',debit:700,credit:0,ownerUserId,companyId:'P4_OTHER'},
  {id:'OTHER-C',voucherId:'OTHER',accountId:'REV',debit:0,credit:700,ownerUserId,companyId:'P4_OTHER'});
const f2=P.financials('1405/01/01','1405/01/31');
if(JSON.stringify(f2)!==beforeOther)
  fail('سند شرکت دیگر در گزارش این شرکت اثر گذاشت: '+JSON.stringify({before:f.assets,after:f2.assets,revenueAfter:f2.revenue}));
// ۴ب) پیش‌نویس در هیچ گزارشی نیامده است.
if(f.revenue!==100||f.assets!==600)fail('پیش‌نویس در گزارش اثر گذاشته است');

console.log('TOTAL 5 | PASS 5 | FAIL 0');
console.log('گزارش: درآمد دوره ۱۰۰، دارایی ۶۰۰، سرمایه ۵۰۰، سود ۱۰۰ (افتتاحیه در وضعیت مالی هست، در سود دوره نیست).');

// ---------------------------------------------------------------------------
// ۶) کنترل انتقال سوابق: لیست «آماده انتقال» نباید پیش‌نویس را پیشنهاد دهد.
// متن خود صفحه می‌گوید «فقط اسناد فروش قطعی فاقد سند حسابداری نمایش داده
// می‌شوند»؛ ولی فیلتر فقط وجود سند را می‌بیند، نه قطعی‌بودن سند را.
// ---------------------------------------------------------------------------
{
  book.invoices=[
    {id:'INV-DRAFT',ownerUserId,companyId,kind:'formal',number:'D1',date:'1405/01/05',grandTotal:1000,
      accountingStatus:'draft',documentStatus:'draft'},
    {id:'INV-LEGACY',ownerUserId,companyId,kind:'formal',number:'L1',date:'1404/10/01',grandTotal:2000},
  ];
  ctx.getMyInvoices=()=>book.invoices;
  // invoiceDocumentStatus در برنامهٔ واقعی در invoices.js است؛ در این هارنس همان
  // قاعدهٔ واقعی را می‌دهیم تا رفتار گزارش با وضعیت سند سنجیده شود.
  ctx.invoiceDocumentStatus=inv=>{
    if(!inv)return 'unknown';
    if(inv.accountingStatus==='posted'||inv.documentStatus==='posted')return 'posted';
    if(inv.documentStatus==='draft'||inv.accountingStatus==='draft')return 'draft';
    return 'legacy_review';
  };
  const cut=P.legacyCutoverPreview();
  const draft=cut.find(x=>x.id==='INV-DRAFT');
  const legacy=cut.find(x=>x.id==='INV-LEGACY');
  if(!draft)fail('پیش‌نویس از فهرست حذف شده و قابل سنجش نیست');
  if(draft.readiness==='ready')
    fail('پیش‌نویس قطعی‌نشده «آماده انتقال» اعلام شد — فهرست انتقال سوابق نباید پیش‌نویس را پیشنهاد دهد');
  // حتی وقتی وضعیت در هارنس موجود نباشد، پیش‌نویس نباید «آماده» باشد.
  if(!legacy||legacy.readiness!=='ready')
    fail('سند تاریخی قطعی باید «آماده انتقال» باشد: '+JSON.stringify(legacy));
  console.log('PASS انتقال سوابق: پیش‌نویس پیشنهاد نمی‌شود، سند قطعی بدون سند آماده است.');
}
