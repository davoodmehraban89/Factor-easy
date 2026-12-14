import fs from 'node:fs';
import vm from 'node:vm';

let seq=0;
// فاز ۱: شمارهٔ سند از سرور می‌آید؛ سرور با پیش‌نمایش ساده شبیه‌سازی می‌شود.
const datastore={postingProfiles:[],journalVouchers:[],journalLines:[],journalLineDimensions:[],
  voucherNumberPreview:[{companyId:'C1',fiscalYearId:'FY1',refNumber:'1',draftNumber:'1',next:1}],voucherFinalPreview:null};
const accounts=[
 {id:'cash',code:'X-CASH',systemRole:'cash_default',title:'منبع مالی الف',accountType:'asset',active:true,postingAllowed:true},
 {id:'ar',code:'X-AR',systemRole:'receivable_control',title:'کنترل دارایی ب',accountType:'asset',active:true,postingAllowed:true},
 {id:'vatrec',code:'X-VATREC',systemRole:'vat_recoverable',title:'کنترل دارایی ج',accountType:'asset',active:true,postingAllowed:true},
 {id:'ap',code:'X-AP',systemRole:'payable_control',title:'کنترل بدهی د',accountType:'liability',active:true,postingAllowed:true},
 {id:'vatpay',code:'X-VATPAY',systemRole:'vat_payable',title:'کنترل بدهی ه',accountType:'liability',active:true,postingAllowed:true},
 {id:'rev',code:'X-REV',systemRole:'revenue_default',title:'عملیات ر',accountType:'revenue',active:true,postingAllowed:true},
 {id:'inc',code:'X-INC',systemRole:'other_income_default',title:'عملیات ز',accountType:'revenue',active:true,postingAllowed:true},
 {id:'buy',code:'X-BUY',systemRole:'purchase_default',title:'عملیات س',accountType:'expense',active:true,postingAllowed:true},
 {id:'exp',code:'X-EXP',systemRole:'expense_default',title:'عملیات ش',accountType:'expense',active:true,postingAllowed:true}
];
const fiscal=[{id:'FY1',startDate:'1405/01/01',endDate:'1405/12/29',status:'open'}];
const ctx={window:{},console,datastore,currentUser:{id:'U1'},requireWrite:()=>true,afCompanyId:()=> 'C1',afId:p=>p+'_'+(++seq),toEnDigits:String,getJalaliNumeric:()=> '1405/07/07',
 getMyFiscalYears:()=>fiscal,getMyAccounts:()=>accounts,getMyAccountDimensionRules:()=>[],getMyDimensionTypes:()=>[],afResolvedValues:()=>[],saveDatastore:()=>true,
 getMyJournalLineDimensions:()=>datastore.journalLineDimensions,getMyGlobalProjects:()=>[],getMyContracts:()=>[],getMyInvoices:()=>[],confirm:()=>false,esc:String};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync('js/journal-engine.js','utf8'),ctx);
ctx.jeEnsureDefaultProfiles();

const assert=(ok,msg)=>{if(!ok)throw new Error(msg)};
// پس از هر سند، سرور شمارهٔ بعدی را اعلام می‌کند (همان قرارداد فاز ۱).
const bumpServer=()=>{const p=datastore.voucherNumberPreview[0];
  datastore.voucherNumberPreview=[{companyId:'C1',fiscalYearId:'FY1',
    refNumber:String(Number(p.refNumber)+1),draftNumber:String(Number(p.draftNumber)+1),next:Number(p.refNumber)+1}]};
const src=(kind,rec)=>{const v=ctx.jePostSourceRecord(kind,rec);bumpServer();return v};
const sale={id:'S1',date:'1405/07/01',grandTotal:110,vat:10,paymentMethod:'credit',accountingVersion:1};
const saleV=src('sale',sale);
const receiptV=src('receipt',{id:'R1',date:'1405/07/02',amount:110,accountingVersion:1});
const purchase={id:'P1',date:'1405/07/03',grandTotal:55,vat:5,paymentMethod:'credit',accountingVersion:1};
const purchaseV=src('purchase',purchase);
const paymentV=src('payment',{id:'PAY1',date:'1405/07/04',amount:55,accountingVersion:1});
const expense={id:'E1',date:'1405/07/05',amount:20,accountingVersion:1};
const expenseV=src('expense',expense);
const incomeV=src('income',{id:'I1',date:'1405/07/06',amount:7,accountingVersion:1});
// فاز ۲: منابع خودکار موقت می‌سازند، پس برای برگشت ابتدا از دروازهٔ مجاز
// قطعی می‌شوند. (پیش از فاز ۲ خودِ ساخت منبع، سند را posted می‌کرد.)
// شمارهٔ قطعی از سرور می‌آید، نه از max+1 محلی. این هارنس سرور ندارد، پس
// پیش‌نمایش را همان‌جوری که سرور می‌داد تأمین می‌کند.
let goldenFinal = 100;
for(const v of [saleV,receiptV,purchaseV,paymentV,expenseV,incomeV]){
  assert(v.status==='draft','source '+v.id+' must give birth to a draft, not a posted voucher');
  ctx.datastore.voucherFinalPreview=String(++goldenFinal);
  ctx.jePost(v.id);
}
ctx.jeReverse(expenseV.id,'1405/07/07','golden journey reversal');

for(const v of [saleV,receiptV,purchaseV,paymentV,expenseV,incomeV]){
 const lines=datastore.journalLines.filter(x=>x.voucherId===v.id);
 assert(lines.reduce((s,x)=>s+x.debit,0)===lines.reduce((s,x)=>s+x.credit,0),'voucher '+v.id+' is not balanced');
}
const tb=ctx.jeTrialBalance(),by=id=>tb.find(x=>x.accountId===id)||{debit:0,credit:0,balance:0};
assert(by('ar').balance===0,'receivable did not settle to zero');
assert(by('ap').balance===0,'payable did not settle to zero');
assert(by('vatpay').balance===-10,'sales VAT liability mismatch');
assert(by('vatrec').balance===5,'recoverable purchase VAT mismatch');
assert(by('cash').balance===62,'cash reconciliation mismatch');
assert(Math.abs(tb.reduce((s,x)=>s+x.balance,0))<0.0001,'trial balance does not reconcile');

vm.runInContext(fs.readFileSync('js/phase6-reporting.js','utf8'),ctx);
const f=ctx.window.P6Reports.financials('1405/07/01','1405/07/31');
assert(f.revenue===107,'revenue report mismatch: expected 107, got '+f.revenue);
assert(f.expense===50,'expense report mismatch after reversal: expected 50, got '+f.expense);
assert(f.profit===57,'profit report mismatch: expected 57, got '+f.profit);
console.log('Golden accounting core journey passed: sale -> receipt -> purchase -> payment -> expense/income -> reversal -> trial balance -> financial statements.');
