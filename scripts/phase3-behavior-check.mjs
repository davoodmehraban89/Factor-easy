import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync('js/journal-engine.js','utf8');
let seq=0;
// فاز ۱: شمارهٔ سند دیگر در کلاینت ساخته نمی‌شود؛ از سرور می‌آید.
// در این هارنس، سرور با یک شمارندهٔ ساده شبیه‌سازی می‌شود.
const datastore={postingProfiles:[],journalVouchers:[],journalLines:[],journalLineDimensions:[],voucherNumberPreview:[{companyId:'C1',fiscalYearId:'FY1',next:1}]};
let serverRef=0,serverDraft=0;
// سرور پیش‌نمایش می‌دهد؛ پس از هر ساخت، عدد بعدی اعلام می‌شود.
const bumpPreview=()=>{datastore.voucherNumberPreview=[{companyId:'C1',fiscalYearId:'FY1',
  refNumber:String(serverRef+1),draftNumber:String(serverDraft+1),next:serverRef+1}]};
// شمارندهٔ قطعی سرور (فاز ۱): فقط در لحظهٔ قطعی‌سازی صادر می‌شود.
// شمارندهٔ قطعی از بیشترین مقدار موجود ادامه می‌دهد (فاز ۱: هرگز عقب نمی‌رود).
datastore.voucherFinalPreview=null;
const nextNumbers=()=>{serverRef+=1;serverDraft+=1;bumpPreview();return {refNumber:String(serverRef),draftNumber:String(serverDraft)}};
bumpPreview();
const accounts=[
{id:'cash',code:'1101',title:'بانک',active:true,postingAllowed:true},{id:'ar',code:'1102',title:'دریافتنی',active:true,postingAllowed:true},
{id:'ap',code:'2101',title:'پرداختنی',active:true,postingAllowed:true},{id:'vatp',code:'2102',title:'مالیات پرداختنی',active:true,postingAllowed:true},
{id:'rev',code:'4101',title:'فروش عمومی',active:true,postingAllowed:true},{id:'revTrading',code:'4107',title:'فروش کالا',active:true,postingAllowed:true},{id:'buy',code:'5101',title:'بهای عمومی',active:true,postingAllowed:true},{id:'buyTrading',code:'5102',title:'خرید و بهای کالای فروش‌رفته',active:true,postingAllowed:true},
{id:'exp',code:'6103',title:'هزینه',active:true,postingAllowed:true},{id:'inc',code:'4201',title:'سایر درآمد',active:true,postingAllowed:true}];
const fiscal=[{id:'FY1',startDate:'1405/01/01',endDate:'1405/12/29',status:'open'}];
const rules=[],dimensions=[],dimensionValues=[];
const ctx={console,datastore,currentUser:{id:'U1'},requireWrite:()=>true,afCompanyId:()=> 'C1',afId:p=>p+'_'+(++seq),toEnDigits:String,getJalaliNumeric:()=> '1405/07/07',
getMyFiscalYears:()=>fiscal,getMyAccounts:()=>accounts,getMyCompanies:()=>[{id:'C1',activityType:'trading',accountingTemplate:{type:'trading'}}],getMyAccountDimensionRules:()=>rules,getMyDimensionTypes:()=>dimensions,afResolvedValues:t=>dimensionValues.filter(v=>v.dimensionTypeId===t.id),saveDatastore:()=>true,
getMyInvoices:()=>[],getMyPurchases:()=>[],getMyPayments:()=>[],getMyExpenses:()=>[]};
vm.createContext(ctx);vm.runInContext(source,ctx);
const assert=(ok,msg)=>{if(!ok)throw new Error(msg)};
ctx.jeEnsureDefaultProfiles();const firstProfiles=datastore.postingProfiles.slice();datastore.postingProfiles=firstProfiles.filter(x=>x.kind==='receipt');ctx.jeEnsureDefaultProfiles();assert(datastore.postingProfiles.some(x=>x.kind==='receipt')&&datastore.postingProfiles.some(x=>x.kind==='payment')&&datastore.postingProfiles.some(x=>x.kind==='expense')&&datastore.postingProfiles.some(x=>x.kind==='income'),'default posting profiles must fill missing kinds incrementally');
let unbalanced=false;try{ctx.jeCreateDraft({...nextNumbers(),date:'1405/07/07',description:'bad',sourceType:'manual',sourceId:'BAD1',lines:[{accountId:'cash',debit:100,credit:0,dimensions:[]},{accountId:'rev',debit:0,credit:90,dimensions:[]}]})}catch(_){unbalanced=true}assert(unbalanced,'unbalanced journal must be rejected');
dimensions.push({id:'D_PARTY',sourceEntity:'contact',active:true});dimensionValues.push({id:'CUST1',dimensionTypeId:'D_PARTY',postable:true},{id:'OTHER',dimensionTypeId:'D_PARTY',postable:false});rules.push({accountId:'ar',dimensionTypeId:'D_PARTY',applicability:'required',active:true});
let missingDim=false;try{ctx.jeCreateDraft({...nextNumbers(),date:'1405/07/07',description:'missing dim',sourceType:'manual',sourceId:'BAD2',lines:[{accountId:'ar',debit:100,credit:0,dimensions:[]},{accountId:'rev',debit:0,credit:100,dimensions:[]}]})}catch(_){missingDim=true}assert(missingDim,'required analytic dimension must be enforced');
let invalidDim=false;try{ctx.jeCreateDraft({...nextNumbers(),date:'1405/07/07',description:'invalid dim',sourceType:'manual',sourceId:'BAD3',lines:[{accountId:'ar',debit:100,credit:0,dimensions:[{dimensionTypeId:'D_PARTY',dimensionValueId:'OTHER'}]},{accountId:'rev',debit:0,credit:100,dimensions:[]}]})}catch(_){invalidDim=true}assert(invalidDim,'non-postable analytic value must be rejected');
rules.push({accountId:'rev',dimensionTypeId:'D_PARTY',applicability:'unavailable',active:true});
let forbiddenDim=false;try{ctx.jeCreateDraft({...nextNumbers(),date:'1405/07/07',description:'forbidden dim',sourceType:'manual',sourceId:'BAD4',lines:[{accountId:'cash',debit:100,credit:0,dimensions:[]},{accountId:'rev',debit:0,credit:100,dimensions:[{dimensionTypeId:'D_PARTY',dimensionValueId:'CUST1'}]}]})}catch(_){forbiddenDim=true}assert(forbiddenDim,'unavailable analytic dimension must be rejected');
let duplicateDim=false;try{ctx.jeCreateDraft({...nextNumbers(),date:'1405/07/07',description:'duplicate dim',sourceType:'manual',sourceId:'BAD5',lines:[{accountId:'ar',debit:100,credit:0,dimensions:[{dimensionTypeId:'D_PARTY',dimensionValueId:'CUST1'},{dimensionTypeId:'D_PARTY',dimensionValueId:'CUST1'}]},{accountId:'rev',debit:0,credit:100,dimensions:[]}]})}catch(_){duplicateDim=true}assert(duplicateDim,'duplicate analytic assignment must be rejected');
rules.push({accountId:'cash',dimensionTypeId:'D_PARTY',applicability:'optional',active:true});assert(ctx.jeValidateDimensions('cash',[])===true,'optional analytic dimension must allow omission');
dimensions.push({id:'D_PROJECT',sourceEntity:'project',active:true},{id:'D_CC',sourceEntity:'costCenter',active:true});dimensionValues.push({id:'PR1',dimensionTypeId:'D_PROJECT',postable:true},{id:'CC1',dimensionTypeId:'D_CC',postable:true});rules.push({accountId:'buyTrading',dimensionTypeId:'D_PROJECT',applicability:'optional',active:true},{accountId:'buyTrading',dimensionTypeId:'D_CC',applicability:'optional',active:true});
const numbered=ctx.jeCreateDraft({number:'77',refNumber:'77',draftNumber:'77',date:'1405/07/07',description:'numbered',lines:[{accountId:'cash',debit:10,credit:0,dimensions:[]},{accountId:'rev',debit:0,credit:10,dimensions:[]}]});assert(numbered.number==='77','explicit journal number was not retained');let duplicateNumber=false;try{ctx.jeCreateDraft({number:'77',refNumber:'77',draftNumber:'77',date:'1405/07/07',description:'duplicate number',lines:[{accountId:'cash',debit:10,credit:0,dimensions:[]},{accountId:'rev',debit:0,credit:10,dimensions:[]}]})}catch(_){duplicateNumber=true}assert(duplicateNumber,'duplicate journal number in fiscal year must fail');
let unknownDim=false;try{ctx.jeValidateDimensions('cash',[{dimensionTypeId:'UNKNOWN',dimensionValueId:'CUST1'}])}catch(_){unknownDim=true}assert(unknownDim,'undefined analytic dimension must be rejected');
const receipt={id:'PAY1',date:'1405/07/07',amount:125000,contactId:'CUST1'};
// فاز ۲: سند منبع اکنون **موقت** زاده می‌شود، نه قطعی.
// پیش از این، jePostSourceRecord سند را مستقیماً posted می‌ساخت و همین
// «برگهٔ قطعیِ زاده‌شده» نقض هدف مالک بود (یافتهٔ f و آزمون DIR-06).
const receiptDraft=ctx.jePostSourceRecord('receipt',receipt);
assert(receiptDraft.status==='draft','source record must give birth to a draft, not a posted voucher');
assert(receipt.accountingStatus==='draft','source accounting status must stay draft until finalization');
// قطعی‌سازی باید از دروازهٔ مجاز (بازبینی ⇒ قطعی) بگذرد؛ در این هارنس
// (بدون سرور گردش) با jePost انجام می‌شود و همان سند را posted می‌کند.
//
// شمارهٔ قطعی دیگر محلی ساخته نمی‌شود: مسیر max+1 برداشته شد چون در دو دستگاه
// شمارهٔ تکراری می‌ساخت. jePost حالا پیش‌نمایش شمارهٔ سرور را می‌خواهد. این
// هارنس سرور ندارد، پس پیش‌نمایش را همان‌جوری که سرور می‌داد تأمین می‌کند —
// گارد برداشته نمی‌شود، ورودی درست داده می‌شود.
datastore.voucherFinalPreview='1';
const v=ctx.jePost(receiptDraft.id);
assert(v.status==='posted','explicitly posted draft must become posted');
const lines=datastore.journalLines.filter(x=>x.voucherId===v.id);
assert(lines.reduce((s,x)=>s+x.debit,0)===lines.reduce((s,x)=>s+x.credit,0),'receipt must balance');
assert(v.fiscalYearId==='FY1','Jalali fiscal year resolution failed');
const voucherCountBeforeDup=datastore.journalVouchers.length,lineCountBeforeDup=datastore.journalLines.length;let dup=false;try{ctx.jePostSourceRecord('receipt',{...receipt,journalVoucherId:''})}catch(_){dup=true}assert(dup,'duplicate source/version must fail');assert(datastore.journalVouchers.length===voucherCountBeforeDup&&datastore.journalLines.length===lineCountBeforeDup,'duplicate source rejection must not leave orphan draft/lines');
const rv=ctx.jeReverse(v.id,'1405/07/08','test reversal');
assert(v.status==='reversed'&&rv.status==='posted','reversal lifecycle failed');
let mutationBlocked=false;try{ctx.jeGuardSourceMutation(receipt,'receipt')}catch(_){mutationBlocked=true}assert(mutationBlocked,'reversed source mutation must fail');
let repostBlocked=false;try{ctx.jePostSourceRecord('receipt',receipt)}catch(_){repostBlocked=true}assert(repostBlocked,'reversed source repost must fail');
assert(ctx.jeTrialBalance().every(x=>Math.abs(x.balance)<0.0001),'reversal must net original ledger to zero');
const copied=ctx.jeCopyVoucherToDraft(v.id,'1405/07/09');assert(copied.status==='draft'&&copied.sourceType==='manual'&&!copied.sourceId&&copied.voucherType==='copy','voucher copy must create an independent manual draft');const copiedDims=datastore.journalLineDimensions.filter(x=>x.voucherId===copied.id);assert(copiedDims.some(x=>x.dimensionTypeId==='D_PARTY'&&x.dimensionValueId==='CUST1'),'voucher copy must preserve analytic dimensions');assert(datastore.journalLines.filter(x=>x.voucherId===copied.id).some(x=>x.counterpartyId==='CUST1'),'generic counterparty dimension must populate compatibility field');
const saleTrading=ctx.jePostSourceRecord('sale',{id:'SALE_TRADING',date:'1405/07/07',grandTotal:100,vat:0,paymentMethod:'cash'});assert(datastore.journalLines.some(x=>x.voucherId===saleTrading.id&&x.accountId==='revTrading'&&x.credit===100),'trading sale did not use activity-specific revenue account');
const purchaseTrading=ctx.jePostSourceRecord('purchase',{id:'PUR_TRADING',date:'1405/07/07',grandTotal:80,vat:0,paymentMethod:'cash',projectId:'PR1',costCenterId:'CC1'});assert(datastore.journalLines.some(x=>x.voucherId===purchaseTrading.id&&x.accountId==='buyTrading'&&x.debit===80),'trading purchase did not use activity-specific purchase account');const purchaseDims=datastore.journalLineDimensions.filter(x=>x.voucherId===purchaseTrading.id);assert(purchaseDims.some(x=>x.dimensionTypeId==='D_PROJECT'&&x.dimensionValueId==='PR1'),'purchase project dimension was not posted independently');assert(purchaseDims.some(x=>x.dimensionTypeId==='D_CC'&&x.dimensionValueId==='CC1'),'purchase cost-center dimension was not posted independently');assert(!purchaseDims.some(x=>x.dimensionTypeId==='D_PROJECT'&&x.dimensionValueId==='CC1'),'cost center must never be substituted as project');
// فاز ۲: منابع خودکار موقت می‌سازند؛ قطعی‌سازی فقط از دروازهٔ مجاز.
const ev=ctx.jePostSourceRecord('expense',{id:'EXP_OK',date:'1405/07/08',amount:700});assert(ev.status==='draft','expense source must give birth to a draft');const iv=ctx.jePostSourceRecord('income',{id:'INC_OK',date:'1405/07/08',amount:900});assert(iv.status==='draft','income source must give birth to a draft');
fiscal[0].status='locked';let locked=false;try{ctx.jePostSourceRecord('expense',{id:'EXP1',date:'1405/07/09',amount:1000})}catch(_){locked=true}assert(locked,'locked fiscal year must reject posting');
console.log('Phase 3 behavioral accounting scenarios passed.');
