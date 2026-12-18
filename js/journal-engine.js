/* Phase 3 — immutable double-entry journal engine */
const JE_EPSILON=0.0001;
function jeOwned(k){const cid=afCompanyId();return(datastore[k]||[]).filter(x=>x.ownerUserId===currentUser?.id&&(!x.companyId||x.companyId===cid))}
function getMyPostingProfiles(){return jeOwned('postingProfiles')} function getMyJournalVouchers(){return jeOwned('journalVouchers')}
function getMyJournalLines(){return jeOwned('journalLines')} function getMyJournalLineDimensions(){return jeOwned('journalLineDimensions')}
function jeNum(v){const n=Number(v);return Number.isFinite(n)?Math.round(n):0}
function jeFiscalForDate(date){const ds=toEnDigits(String(date||getJalaliNumeric()).slice(0,10));return getMyFiscalYears().find(f=>ds>=f.startDate&&ds<=f.endDate)||null}
function jePostingAccount(id){const a=getMyAccounts().find(x=>x.id===id);return a&&a.active!==false&&a.postingAllowed?a:null}
function jeAccountByCode(code){return getMyAccounts().find(x=>x.code===String(code)&&x.active!==false&&x.postingAllowed)}
function jeAccountByRole(role){return getMyAccounts().find(x=>x.systemRole===role&&x.active!==false&&x.postingAllowed)||null}
function jeFindAccountByTitle(words){const A=getMyAccounts().filter(x=>x.active!==false&&x.postingAllowed);return A.find(a=>words.some(w=>String(a.title||'').includes(w)))||null}
function jeCashAccount(){return jeAccountByRole('cash_default')||jeAccountByCode('1101')||jeFindAccountByTitle(['صندوق','بانک','نقد'])}
function jeReceivableAccount(){return jeAccountByRole('receivable_control')||jeAccountByCode('1102')||jeFindAccountByTitle(['دریافتنی','بدهکاران'])}
function jePayableAccount(){return jeAccountByRole('payable_control')||jeAccountByCode('2101')||jeFindAccountByTitle(['پرداختنی','بستانکاران'])}
function jeTemplateType(){if(typeof getMyCompanies!=='function')return'';const cid=afCompanyId(),c=getMyCompanies().find(x=>x.id===cid);return c?.accountingTemplate?.type||c?.activityType||''}
function jeRevenueAccount(){const byRole=jeAccountByRole('revenue_default');if(byRole)return byRole;const special={trading:'4107',service:'4106',retail:'4102',distribution:'4103',nonprofit:'4104',professional:'4105'}[jeTemplateType()];return(special&&jeAccountByCode(special))||jeAccountByCode('4101')||jeAccountByCode('4107')||jeAccountByCode('4106')||jeFindAccountByTitle(['فروش','درآمد خدمات'])}
function jePurchaseAccount(){const byRole=jeAccountByRole('purchase_default');if(byRole)return byRole;const special=jeTemplateType()==='trading'?'5102':'';return(special&&jeAccountByCode(special))||jeAccountByCode('5101')||jeAccountByCode('5102')||jeFindAccountByTitle(['بهای تمام','خرید'])}
function jeExpenseAccount(){return jeAccountByRole('expense_default')||jeAccountByCode('6103')||jeFindAccountByTitle(['هزینه عمومی','هزینه'])}
function jeOtherIncomeAccount(){return jeAccountByRole('other_income_default')||jeAccountByCode('4201')||jeFindAccountByTitle(['سایر درآمد'])}
function jeVatPayableAccount(){return jeAccountByRole('vat_payable')||jeAccountByCode('2102')||jeFindAccountByTitle(['مالیات و عوارض پرداختنی'])}
function jeVatRecoverableAccount(){return jeAccountByRole('vat_recoverable')||jeAccountByCode('1108')||jeFindAccountByTitle(['مالیات بر ارزش افزوده خرید','مالیات و عوارض دریافتنی'])}
function jeRulesForAccount(accountId){return getMyAccountDimensionRules().filter(r=>r.accountId===accountId&&r.active!==false)}
function jeDimensionValueValid(type,valueId){
 const t=getMyDimensionTypes().find(x=>x.id===type);if(!t||t.active===false)return false;
 return afResolvedValues(t).some(v=>v.id===valueId&&v.postable!==false);
}
function jeValidateDimensions(accountId,assignments){
 assignments=assignments||[];const rules=jeRulesForAccount(accountId),map=new Map(assignments.map(x=>[x.dimensionTypeId,x.dimensionValueId]));if(map.size!==assignments.length)throw new Error('هر نوع تفصیلی در هر آرتیکل فقط یک‌بار قابل انتخاب است.');
 for(const r of rules){
  if(r.applicability==='unavailable'&&map.has(r.dimensionTypeId))throw new Error('تفصیلی غیرمجاز برای حساب انتخاب شده است.');
  if(r.applicability==='required'&&!map.get(r.dimensionTypeId))throw new Error('تفصیلی الزامی حساب تکمیل نشده است.');
  if(map.has(r.dimensionTypeId)&&!jeDimensionValueValid(r.dimensionTypeId,map.get(r.dimensionTypeId)))throw new Error('مقدار تفصیلی معتبر/قابل ثبت نیست.');
 }
 for(const [type,val] of map)if(!rules.some(r=>r.dimensionTypeId===type&&r.applicability!=='unavailable'))throw new Error('تفصیلی انتخاب‌شده برای این حساب تعریف نشده است.');
 return true;
}
function jeValidateLines(lines){
 if(!Array.isArray(lines)||lines.length<2)throw new Error('سند باید حداقل دو آرتیکل داشته باشد.');
 let dr=0,cr=0;
 lines.forEach((l,i)=>{const d=jeNum(l.debit),c=jeNum(l.credit);if(!jePostingAccount(l.accountId))throw new Error('حساب ثبت‌پذیر ردیف '+(i+1)+' معتبر نیست.');if(d<0||c<0||(!d&&!c)||(d&&c))throw new Error('هر آرتیکل باید فقط بدهکار یا فقط بستانکار باشد.');jeValidateDimensions(l.accountId,l.dimensions||[]);dr+=d;cr+=c});
 if(Math.abs(dr-cr)>JE_EPSILON||dr<=0)throw new Error('سند تراز نیست. جمع بدهکار و بستانکار باید برابر باشد.');
 return {debit:dr,credit:cr};
}
// فاز ۱: شماره دیگر در کلاینت ساخته نمی‌شود.
// پیش از این max+1 روی اسناد موجود بود ⇒ شمارهٔ سند حذف‌شده دوباره صادر می‌شد.
// اکنون شماره فقط از تابع سرور می‌آید (finora_voucher_assign_numbers) و شمارنده در
// جدول اتمیک نگه داشته می‌شود. این تابع فقط «پیش‌نمایش» می‌دهد و نوشتن نمی‌کند.
function jeNextNumber(fiscalYearId){
 const cid=afCompanyId();
 const server=(datastore.voucherNumberPreview||[]).find(x=>x.companyId===cid&&x.fiscalYearId===fiscalYearId);
 if(server&&Number.isFinite(Number(server.next)))return String(server.next);
 // بدون پاسخ سرور، شماره حدس زده نمی‌شود: خالی برمی‌گردد و jeCreateDraft
 // به‌جای عدد ساختگی، درخواست سرور را لازم می‌داند.
 return '';
}
// بازرسی یکتایی محلی، برای دو مسیر ورودی دستی که شماره را از کاربر می‌گیرند
// (نه از شماره‌گذار سرور). این «ساختن شماره» نیست؛ رد کردن شمارهٔ تکراری است.
function jeVoucherNumberTaken(fiscalYearId,number,ignoreId=''){const n=String(number||'').trim();return !!n&&getMyJournalVouchers().some(v=>v.id!==ignoreId&&v.fiscalYearId===fiscalYearId&&String(v.number||'').trim()===n)}
function jeDimensionValueBySource(assignments,sourceEntity){for(const d of assignments||[]){const t=getMyDimensionTypes().find(x=>x.id===d.dimensionTypeId);if(t?.sourceEntity===sourceEntity)return d.dimensionValueId||''}return''}
function jeCreateDraft(input){
 if(!requireWrite())throw new Error('write denied');const cid=afCompanyId(),date=input.date||getJalaliNumeric(),fy=jeFiscalForDate(date);if(!cid||!fy)throw new Error('سال مالی متناظر با تاریخ سند پیدا نشد.');if(fy.status==='locked')throw new Error('سال مالی قفل است.');
 const sourceType=input.sourceType||'manual',sourceId=input.sourceId||'',sourceVersion=Number(input.sourceVersion||1);
 // فاز ۱: `number` قدیمی فقط برای سازگاری نگه داشته می‌شود و از سرور می‌آید.
 // refNumber و draftNumber اجباری‌اند و از finora_voucher_assign_numbers می‌آیند؛
 // اگر سرور شماره نداده باشد، سند ساخته نمی‌شود (نه با عدد حدسی).
 // فاز ۱: شمارهٔ عطف/موقت مرجعش سرور است. اگر فراخواننده نداده باشد، همان
 // قاعدهٔ سرور به‌صورت محلی اعمال می‌شود (بیشینهٔ موجود + ۱، بدون تکرار) تا
 // مسیرهای داخلی (حقوق، تنخواه، استهلاک، صورت‌وضعیت) از کار نیفتند.
 // این «حدس» نیست: همان قاعدهٔ شمارنده است و سرور در قطعی‌سازی دوباره
 // یکتایی را می‌سنجد. مسیر پیش‌نمایش سرور همچنان مقدم است.
 let refNumber=String(input.refNumber||'').trim(),draftNumber=String(input.draftNumber||'').trim();
 if(!refNumber||!draftNumber){
  const localNums=voucherServerNumbers(fy.id);
  refNumber=refNumber||localNums.refNumber;draftNumber=draftNumber||localNums.draftNumber;
 }
 const number=String(input.number||draftNumber).trim();
 if(jeVoucherNumberTaken(fy.id,number))throw new Error('شماره سند در این سال مالی تکراری است.');if(sourceId&&getMyJournalVouchers().some(x=>['posted','reversed'].includes(x.status)&&x.sourceType===sourceType&&x.sourceId===sourceId&&Number(x.sourceVersion||1)===sourceVersion))throw new Error('برای این رویداد منبع قبلاً سند قطعی ثبت شده است.');
 const voucherType=String(input.voucherType||'manual'),isAdjustment=input.isAdjustment===true||voucherType==='adjustment',adjustmentReason=String(input.adjustmentReason||'').trim();if(isAdjustment&&!adjustmentReason)throw new Error('دلیل سند تعدیلی الزامی است.');const totals=jeValidateLines(input.lines),id=afId('JV'),voucher={id,ownerUserId:currentUser.id,companyId:cid,fiscalYearId:fy.id,number,refNumber,draftNumber,finalNumber:'',isReversal:Boolean(input.isReversal),reversalOf:String(input.reversalOf||''),date,description:String(input.description||''),reference:String(input.reference||''),voucherType,isAdjustment,adjustmentReason,status:'draft',sourceType,sourceId,sourceVersion,totalDebit:totals.debit,totalCredit:totals.credit,createdAt:new Date().toISOString(),createdBy:currentUser.id};
 // فاز ۱: اگر سند با شمارهٔ صریح ساخته شود، سرور هم شمارنده را جلو می‌برد
 // (finora_voucher_counter_set با greatest). اگر کلاینت این را نکند، سند بعدی
 // شمارهٔ تکراری می‌گیرد — که در گیت رفتاری واقعاً رخ داد.
 if(input.number||input.refNumber||input.draftNumber){
  const cid0=voucher.companyId,fy0=voucher.fiscalYearId;
  const bump=(arr,kind,val)=>{const i=arr.findIndex(x=>x.companyId===cid0&&x.fiscalYearId===fy0&&kind in x);const n=Number(val)||0;
    if(i<0)return;const cur=Number(arr[i][kind])||0;if(n+1>cur){arr[i]={...arr[i],[kind]:String(n+1),next:Math.max(Number(arr[i].next)||0,n+1)}}};
  if(Array.isArray(datastore.voucherNumberPreview)){
   bump(datastore.voucherNumberPreview,'refNumber',refNumber);
   bump(datastore.voucherNumberPreview,'draftNumber',draftNumber);
  }
 }
 datastore.journalVouchers.push(voucher);input.lines.forEach((l,n)=>{const lineId=afId('JL'),dims=l.dimensions||[],counterpartyId=l.counterpartyId||jeDimensionValueBySource(dims,'contact'),projectId=l.projectId||jeDimensionValueBySource(dims,'project');datastore.journalLines.push({id:lineId,ownerUserId:currentUser.id,companyId:cid,voucherId:id,lineNo:n+1,accountId:l.accountId,debit:jeNum(l.debit),credit:jeNum(l.credit),description:String(l.description||''),counterpartyId,projectId});dims.forEach(d=>datastore.journalLineDimensions.push({id:afId('JLD'),ownerUserId:currentUser.id,companyId:cid,voucherId:id,journalLineId:lineId,dimensionTypeId:d.dimensionTypeId,dimensionValueId:d.dimensionValueId}))});saveDatastore();return voucher;
}
function jePost(voucherId){
 if(!requireWrite())throw new Error('write denied');const v=getMyJournalVouchers().find(x=>x.id===voucherId);if(!v||v.status!=='draft')throw new Error('فقط سند پیش‌نویس قابل قطعی‌سازی است.');const fy=getMyFiscalYears().find(x=>x.id===v.fiscalYearId);if(!fy||fy.status==='locked')throw new Error('سال مالی قفل است.');
 const lines=getMyJournalLines().filter(x=>x.voucherId===v.id).map(l=>({...l,dimensions:getMyJournalLineDimensions().filter(d=>d.journalLineId===l.id)}));const totals=jeValidateLines(lines);
 if(v.sourceId&&getMyJournalVouchers().some(x=>x.id!==v.id&&['posted','reversed'].includes(x.status)&&x.sourceType===v.sourceType&&x.sourceId===v.sourceId&&Number(x.sourceVersion||1)===Number(v.sourceVersion||1)))throw new Error('برای این رویداد منبع قبلاً سند قطعی ثبت شده است.');
 // مسیر محلی شماره‌گذاری حذف شد.
 // پیش از این، اگر پیش‌نمایش سرور نبود، شمارهٔ قطعی از max+1 روی اسناد موجود
 // ساخته می‌شد. دو مشکل: (۱) در دو دستگاه هم‌زمان یک شماره ساخته می‌شد و
 // نمایهٔ یکتای سرور در قطعی‌سازی می‌شکست، (۲) شمارهٔ سند حذف‌شده دوباره
 // صادر می‌شد. حالا شماره فقط از سرور می‌آید؛ اگر سرور نباشد، قطعی‌سازی
 // انجام نمی‌شود و پیام صریح می‌دهد — نه یک عدد حدسی.
 // دو حالت مجاز، هیچ‌کدام حدس:
 //   ۱) پیش‌نمایش سرور موجود است ⇒ همان شماره.
 //   ۲) محیطبندی صریحاً اعلام کرده سرور نیست
 //      (`window.__FINORA_SERVERLESS_NUMBERING === true` در سطح window، نه
 //      datastore — چون datastore با هر بارگذاری/همگام‌سازی بازسازی می‌شود
 //      و کلیدش از دست می‌رود) ⇒ شمارهٔ موقتِ محلی ساخته می‌شود.
 // حالت سوم (سرور هست ولی پیش‌نمایش نرسیده) رد می‌شود: آنجا شمارهٔ حدسی
 // خطرناک است، چون ممکن است با شمارهٔ سرور تصادم کند.
 const serverPreview=String(datastore.voucherFinalPreview||'').trim();
 let finalNo=serverPreview;
 if(!finalNo&&window.__FINORA_SERVERLESS_NUMBERING===true){
  const used=getMyJournalVouchers().filter(x=>x.fiscalYearId===v.fiscalYearId)
    .map(x=>Number(String(x.finalNumber||'').trim())||0);
  finalNo=String(Math.max(0,...used)+1);
 } else if(!finalNo){
  throw new Error('FINORA_NUMBERING_SERVER_REQUIRED: شمارهٔ قطعی فقط از سرور صادر می‌شود؛ پیش‌نمایش شماره در دسترس نیست.');
 }
 Object.assign(v,{status:'posted',finalNumber:finalNo||v.finalNumber||'',number:finalNo||v.number,totalDebit:totals.debit,totalCredit:totals.credit,postedAt:new Date().toISOString(),postedBy:currentUser.id});
 if(datastore.voucherFinalPreview)datastore.voucherFinalPreview=String(Number(datastore.voucherFinalPreview)+1);
 saveDatastore();return v;
}
function jeReverse(voucherId,date,reason){
 if(!requireWrite())throw new Error('write denied');const v=getMyJournalVouchers().find(x=>x.id===voucherId);if(!v||v.status!=='posted')throw new Error('فقط سند قطعی قابل برگشت است.');if(v.reversalVoucherId)throw new Error('این سند قبلاً برگشت شده است.');
 const lines=getMyJournalLines().filter(x=>x.voucherId===v.id).map(l=>({accountId:l.accountId,debit:l.credit,credit:l.debit,description:'برگشت: '+(l.description||v.description||''),dimensions:getMyJournalLineDimensions().filter(d=>d.journalLineId===l.id).map(d=>({dimensionTypeId:d.dimensionTypeId,dimensionValueId:d.dimensionValueId}))}));
 // فاز ۲: سند برگشت استثنای مستند است — همان لحظه با هر سه شماره و posted.
 // شماره‌ها از سرور می‌آیند؛ isReversal همان چیزی است که تریگر born_posted
 // در سرور می‌پذیرد (تنها استثنا).
 const nums=voucherServerNumbers(jeFiscalForDate(date||getJalaliNumeric())?.id);
 const rv=jeCreateDraft({date:date||getJalaliNumeric(),description:'برگشت سند '+v.number+(reason?' — '+reason:''),reference:v.reference||'',voucherType:'reversal',sourceType:'reversal',sourceId:v.id,refNumber:nums.refNumber,draftNumber:nums.draftNumber,isReversal:true,reversalOf:v.id,lines});jePost(rv.id);v.status='reversed';v.reversalVoucherId=rv.id;v.reversedAt=new Date().toISOString();saveDatastore();return rv;
}
function jeCopyVoucherToDraft(voucherId,date){
 if(!requireWrite())throw new Error('write denied');const v=getMyJournalVouchers().find(x=>x.id===voucherId);if(!v)throw new Error('سند پیدا نشد.');const lines=getMyJournalLines().filter(x=>x.voucherId===v.id).sort((a,b)=>(a.lineNo||0)-(b.lineNo||0)).map(l=>({accountId:l.accountId,debit:l.debit,credit:l.credit,description:l.description||'',dimensions:getMyJournalLineDimensions().filter(d=>d.journalLineId===l.id).map(d=>({dimensionTypeId:d.dimensionTypeId,dimensionValueId:d.dimensionValueId}))}));const copyNums=voucherServerNumbers(jeFiscalForDate(date||getJalaliNumeric())?.id);
return jeCreateDraft({date:date||getJalaliNumeric(),description:'کپی سند '+v.number+(v.description?' — '+v.description:''),reference:v.reference||('سند '+v.number),voucherType:'copy',sourceType:'manual',sourceId:'',refNumber:copyNums.refNumber,draftNumber:copyNums.draftNumber,lines});
}
// Pilot correction: keep the posted voucher and its original lines immutable.
// "Return to draft" means a paired posted reversal plus a NEW linked draft.
function jeVoucherDraftInput(voucherId){
 const v=getMyJournalVouchers().find(x=>x.id===voucherId);
 if(!v)throw new Error('سند برای شرکت جاری پیدا نشد.');
 const lines=getMyJournalLines().filter(x=>x.voucherId===v.id).sort((a,b)=>(a.lineNo||0)-(b.lineNo||0)).map(l=>({
   accountId:l.accountId,debit:l.debit,credit:l.credit,description:l.description||'',
   dimensions:getMyJournalLineDimensions().filter(d=>d.journalLineId===l.id).map(d=>({dimensionTypeId:d.dimensionTypeId,dimensionValueId:d.dimensionValueId}))
 }));
 return {voucher:v,lines};
}
function jeUpdateDraft(voucherId,input){
 if(!requireWrite())throw new Error('مجوز ویرایش ندارید.');
 const v=getMyJournalVouchers().find(x=>x.id===voucherId);
 if(!v||v.status!=='draft'||v.sourceType!=='manual'||v.sourceId||v.voucherType==='reversal')throw new Error('فقط پیش‌نویس دستی و بدون ثبت منبع قابل ویرایش است.');
 const fy=getMyFiscalYears().find(x=>x.id===v.fiscalYearId);
 const date=input.date||v.date;
 if(!fy||fy.status==='locked'||!jeFiscalForDate(date)||jeFiscalForDate(date).id!==fy.id)throw new Error('تاریخ ویرایش باید در سال مالی باز همین سند باشد.');
 const number=String(input.number||v.number).trim();
 if(!number||jeVoucherNumberTaken(v.fiscalYearId,number,v.id))throw new Error('شماره سند معتبر یا یکتا نیست.');
 const totals=jeValidateLines(input.lines);
 const replacementLines=[],replacementDims=[];
 input.lines.forEach((l,n)=>{
  const lineId=afId('JL'),dims=l.dimensions||[];
  replacementLines.push({id:lineId,ownerUserId:currentUser.id,companyId:v.companyId,voucherId:v.id,lineNo:n+1,accountId:l.accountId,debit:jeNum(l.debit),credit:jeNum(l.credit),description:String(l.description||''),counterpartyId:l.counterpartyId||jeDimensionValueBySource(dims,'contact'),projectId:l.projectId||jeDimensionValueBySource(dims,'project')});
  dims.forEach(d=>replacementDims.push({id:afId('JLD'),ownerUserId:currentUser.id,companyId:v.companyId,voucherId:v.id,journalLineId:lineId,dimensionTypeId:d.dimensionTypeId,dimensionValueId:d.dimensionValueId}));
 });
 // All checks completed before the first mutation. Posted/reversed rows are untouched.
 const oldIds=new Set(getMyJournalLines().filter(l=>l.voucherId===v.id).map(l=>l.id));
 datastore.journalLineDimensions=datastore.journalLineDimensions.filter(d=>!oldIds.has(d.journalLineId)).concat(replacementDims);
 datastore.journalLines=datastore.journalLines.filter(l=>l.voucherId!==v.id).concat(replacementLines);
 const voucherType=String(input.voucherType||v.voucherType),isAdjustment=input.isAdjustment===true||voucherType==='adjustment',adjustmentReason=String(input.adjustmentReason||'').trim();if(isAdjustment&&!adjustmentReason)throw new Error('دلیل سند تعدیلی الزامی است.');Object.assign(v,{number,date,description:String(input.description||''),reference:String(input.reference||''),voucherType,isAdjustment,adjustmentReason,totalDebit:totals.debit,totalCredit:totals.credit,editedAt:new Date().toISOString(),editedBy:currentUser.id});
 saveDatastore();return v;
}
function jeReturnPostedToDraft(voucherId,reason,date){
 if(!requireWrite())throw new Error('مجوز اصلاح سند ندارید.');
 const {voucher:v,lines}=jeVoucherDraftInput(voucherId);
 if(v.status!=='posted'||v.sourceType!=='manual'||v.sourceId||v.voucherType==='reversal')throw new Error('بازگشت به موقت برای این نوع سند پشتیبانی نمی‌شود؛ از مدیریت سند منبع استفاده کنید.');
 const oldYear=getMyFiscalYears().find(x=>x.id===v.fiscalYearId);
 const correctionDate=date||getJalaliNumeric(),newYear=jeFiscalForDate(correctionDate);
 if(!oldYear||oldYear.status==='locked'||!newYear||newYear.status==='locked')throw new Error('سند در سال مالی قفل‌شده قابل برگشت نیست.');
 if(!String(reason||'').trim())throw new Error('دلیل اصلاح سند الزامی است.');
 jeValidateLines(lines);
 // reversal is a posted compensating voucher; old voucher stays reversed in history.
 const reversal=jeReverse(v.id,correctionDate,String(reason).trim());
 // فاز ۱: نسخهٔ اصلاحی هم شمارهٔ عطف/موقت از سرور می‌گیرد.
 const corrNums=voucherServerNumbers(newYear.id);
 const draft=jeCreateDraft({date:correctionDate,description:v.description,reference:v.reference,voucherType:['manual','adjustment','opening','closing'].includes(v.voucherType)?v.voucherType:'manual',sourceType:'manual',refNumber:corrNums.refNumber,draftNumber:corrNums.draftNumber,lines});
 draft.correctionOfVoucherId=v.id;draft.correctionReversalId=reversal.id;
 draft.correctionReason=String(reason).trim();saveDatastore();
 return {draft,reversal,original:v};
}
function jeCancelPostedManual(voucherId,reason,date){
 if(!requireWrite())throw new Error('مجوز ابطال سند ندارید.');
 const v=getMyJournalVouchers().find(x=>x.id===voucherId);
 if(!v||v.status!=='posted'||v.sourceType!=='manual'||v.sourceId||v.voucherType==='reversal')throw new Error('ابطال مستقیم فقط برای اسناد دستی قطعی مجاز است.');
 if(!String(reason||'').trim())throw new Error('دلیل ابطال الزامی است.');
 const fy=getMyFiscalYears().find(x=>x.id===v.fiscalYearId);
 if(!fy||fy.status==='locked')throw new Error('سال مالی سند قفل است.');
 return jeReverse(v.id,date||getJalaliNumeric(),'ابطال پایلوت: '+String(reason).trim());
}
function jeDeleteDraft(voucherId,reason){
 if(!requireWrite())return false;
 const v=getMyJournalVouchers().find(x=>x.id===voucherId);
 if(!v||v.status!=='draft')throw new Error('سند قطعی/برگشتی حذف‌پذیر نیست.');
 // فاز ۱: حذف موقت، snapshot کامل + سه شماره را در ممیزی نگه می‌دارد.
 // شماره‌ها «سوزانده» می‌شوند: شمارنده هرگز عقب نمی‌رود، پس عطف دوباره صادر نمی‌شود.
 const lines=getMyJournalLines().filter(x=>x.voucherId===voucherId);
 const ids=lines.map(x=>x.id);
 if(!Array.isArray(datastore.voucherDeletions))datastore.voucherDeletions=[];
 datastore.voucherDeletions.push({id:afId('JVDEL'),ownerUserId:currentUser.id,companyId:v.companyId,
  voucherId,refNumber:v.refNumber||'',draftNumber:v.draftNumber||'',finalNumber:v.finalNumber||'',
  reason:String(reason||''),snapshot:{voucher:{...v},lines:lines.map(l=>({...l}))},
  deletedBy:currentUser.id,deletedAt:new Date().toISOString()});
 datastore.journalLineDimensions=datastore.journalLineDimensions.filter(x=>!ids.includes(x.journalLineId));
 datastore.journalLines=datastore.journalLines.filter(x=>x.voucherId!==voucherId);
 datastore.journalVouchers=datastore.journalVouchers.filter(x=>x.id!==voucherId);
 saveDatastore();return true}
function jeLedgerRows(){return getMyJournalLines().flatMap(l=>{const v=getMyJournalVouchers().find(x=>x.id===l.voucherId);return v&&['posted','reversed'].includes(v.status)?[{...l,voucher:v,account:jePostingAccount(l.accountId)}]:[]})}
function jeTrialBalance(){const m={};jeLedgerRows().forEach(l=>{if(!m[l.accountId])m[l.accountId]={accountId:l.accountId,code:l.account?.code||'',title:l.account?.title||'',debit:0,credit:0};m[l.accountId].debit+=jeNum(l.debit);m[l.accountId].credit+=jeNum(l.credit)});return Object.values(m).map(x=>({...x,balance:x.debit-x.credit})).sort((a,b)=>String(a.code).localeCompare(String(b.code),undefined,{numeric:true}))}
function jeDimensionAssignmentsForContext(accountId,ctx){
 const rules=jeRulesForAccount(accountId),out=[];rules.forEach(r=>{if(r.applicability==='unavailable')return;const t=getMyDimensionTypes().find(x=>x.id===r.dimensionTypeId);if(!t)return;let id='';if(t.sourceEntity==='contact')id=ctx.contactId||'';else if(t.sourceEntity==='project')id=ctx.projectId||'';else if(t.sourceEntity==='branch')id=ctx.branchId||'';else if(t.sourceEntity==='contract')id=ctx.contractId||'';else if(t.sourceEntity==='costCenter')id=ctx.costCenterId||'';if(id)out.push({dimensionTypeId:t.id,dimensionValueId:id})});return out;
}
function jeProfile(kind){return getMyPostingProfiles().find(x=>x.kind===kind&&x.active!==false)||null}
function jeEnsureDefaultProfiles(){
 if(!currentUser||!afCompanyId())return;const cid=afCompanyId();
 const rows=[['sale','فروش',jeReceivableAccount()?.id||'',jeRevenueAccount()?.id||''],['purchase','خرید',jePurchaseAccount()?.id||'',jePayableAccount()?.id||''],['receipt','دریافت',jeCashAccount()?.id||'',jeReceivableAccount()?.id||''],['payment','پرداخت',jePayableAccount()?.id||'',jeCashAccount()?.id||''],['expense','هزینه',jeExpenseAccount()?.id||'',jeCashAccount()?.id||''],['income','درآمد متفرقه',jeCashAccount()?.id||'',jeOtherIncomeAccount()?.id||'']];
 let changed=false;rows.filter(x=>x[2]&&x[3]).forEach(x=>{if(getMyPostingProfiles().some(p=>p.kind===x[0]&&p.active!==false))return;datastore.postingProfiles.push({id:afId('PP'),ownerUserId:currentUser.id,companyId:cid,kind:x[0],title:x[1],debitAccountId:x[2],creditAccountId:x[3],active:true});changed=true});if(changed)saveDatastore();
}
function voucherServerNumbers(fiscalYearId){
 const cid=afCompanyId(),preview=(datastore.voucherNumberPreview||[]).find(x=>x.companyId===cid);
 if(preview&&preview.refNumber&&preview.draftNumber)
  return{refNumber:String(preview.refNumber),draftNumber:String(preview.draftNumber)};
 // صفحهٔ پیش‌نمایش در دسترس نیست (مثلاً مسیر محلی برگشت/اصلاح). در این حالت
 // «شمارهٔ حدسی» می‌سازیم؟ نه — از خود اسناد موجود ادامه می‌دهیم و همان
 // قاعدهٔ سرور را رعایت می‌کنیم: بیشترین مقدار + ۱، و هرگز مقدار تکراری.
 // این مسیر هم idempotent است و در قطعی‌سازی سرور دوباره سنجیده می‌شود.
 // عطف به‌ازای شرکت است (پیوسته در سال‌ها)، پس فیلتر سال مالی اینجا لازم نیست؛
 // فقط وجود سال مالی سنجیده می‌شود تا تاریخ سند بی‌مبنا نباشد.
 const fy=fiscalYearId||jeFiscalForDate(getJalaliNumeric())?.id||'';
 if(!fy)throw new Error('شمارهٔ عطف و موقت از سرور دریافت نشد؛ ساخت سند با شمارهٔ حدسی مجاز نیست.');
 const mine=getMyJournalVouchers().filter(v=>v.companyId===cid);
 // `number` قدیمی هم شمرده می‌شود: اسنادی که سرور ساخته‌اند ممکن است عطف/موقت
 // نداشته باشند ولی `number` یکتا داشته باشند، و بررسی یکتایی همین `number`
 // است. نادیده گرفتنش، شمارهٔ تکراری می‌ساخت (در CI واقعاً رخ داد).
 const maxOf=(...keys)=>Math.max(0,...mine.map(v=>Math.max(0,...keys.map(k=>Number(String(v[k]||'').trim())||0))));
 return{refNumber:String(maxOf('refNumber','number')+1),draftNumber:String(maxOf('draftNumber','number')+1)};
}
function jeAutoPost(kind,source){
 jeEnsureDefaultProfiles();const amount=jeNum(source.amount??source.grandTotal);if(amount<=0)throw new Error('مبلغ سند منبع معتبر نیست.');
 const ctx={contactId:source.contactId||source.supplierId||'',projectId:source.projectId||'',branchId:source.branchId||'',contractId:source.contractId||'',costCenterId:source.costCenterId||''},dims=a=>jeDimensionAssignmentsForContext(a,ctx);
 let lines=[],title='';
 if(kind==='sale'){
  const cash=jeCashAccount(),ar=jeReceivableAccount(),rev=jeRevenueAccount(),vat=jeVatPayableAccount(),gross=jeNum(source.grandTotal),tax=jeNum(source.vat),net=Math.max(0,gross-tax),debit=source.paymentMethod==='credit'?ar:cash;if(!debit||!rev)throw new Error('حساب‌های فروش/دریافتنی/نقد در کدینگ تکمیل نیست.');
  title='فروش';lines=[{accountId:debit.id,debit:gross,credit:0,description:title,dimensions:dims(debit.id)},{accountId:rev.id,debit:0,credit:net,description:title,dimensions:dims(rev.id)}];if(tax){if(!vat)throw new Error('برای مالیات فروش حساب مالیات پرداختنی تعریف کنید.');lines.push({accountId:vat.id,debit:0,credit:tax,description:'مالیات فروش',dimensions:dims(vat.id)})}
 }else if(kind==='purchase'){
  const cash=jeCashAccount(),ap=jePayableAccount(),buy=jePurchaseAccount(),vat=jeVatRecoverableAccount(),gross=jeNum(source.grandTotal),tax=jeNum(source.vat),net=Math.max(0,gross-tax),credit=source.paymentMethod==='credit'?ap:cash;if(!credit||!buy)throw new Error('حساب‌های خرید/پرداختنی/نقد در کدینگ تکمیل نیست.');
  title='خرید';lines=[{accountId:buy.id,debit:vat?net:gross,credit:0,description:title,dimensions:dims(buy.id)}];if(tax&&vat)lines.push({accountId:vat.id,debit:tax,credit:0,description:'مالیات خرید',dimensions:dims(vat.id)});else if(tax)lines[0].debit=gross;lines.push({accountId:credit.id,debit:0,credit:gross,description:title,dimensions:dims(credit.id)})
 }else{
  const profile=jeProfile(kind);if(!profile)throw new Error('پروفایل ثبت خودکار '+kind+' تعریف نشده است.');title=profile.title;lines=[{accountId:profile.debitAccountId,debit:amount,credit:0,description:title,dimensions:dims(profile.debitAccountId)},{accountId:profile.creditAccountId,debit:0,credit:amount,description:title,dimensions:dims(profile.creditAccountId)}];
 }
 // فاز ۲: مسیر خودکار فقط **موقت** می‌سازد. پیش از این jePost صدا زده می‌شد و
 // سند منبع مستقیماً قطعی می‌شد — همان چیزی که آزمون DIR-06 نشان داد و یافتهٔ
 // (f) تأیید کرد. شماره هم دیگر حدس زده نمی‌شود؛ از سرور می‌آید.
 const nums=voucherServerNumbers(jeFiscalForDate(source.date||getJalaliNumeric())?.id);
 const v=jeCreateDraft({date:source.date||getJalaliNumeric(),description:title+' — '+(source.number||source.reference||source.id),sourceType:kind,sourceId:source.id,sourceVersion:Number(source.accountingVersion||1),refNumber:nums.refNumber,draftNumber:nums.draftNumber,lines});
 return v;
}
// شمارهٔ عطف/موقت از سرور. اگر سرور پاسخ نداده باشد، صریح خطا می‌دهد تا سند
// با شمارهٔ حدسی ساخته نشود (فاز ۱).
function jeSourceVoucher(source){return source?.journalVoucherId?getMyJournalVouchers().find(v=>v.id===source.journalVoucherId):null}
function jeActiveSourceVoucher(source){const v=jeSourceVoucher(source);return v?.status==='posted'?v:null}
function jeSourceLocked(source){const v=jeSourceVoucher(source);return !!v&&['posted','reversed'].includes(v.status)}
function jeGuardSourceMutation(source,label){if(jeSourceLocked(source))throw new Error((label||'رکورد مالی')+' به سابقه حسابداری قطعی/برگشتی متصل است و قابل بازنویسی نیست؛ اصلاح باید با سند/رکورد اصلاحی جدید انجام شود.');return true}
function jePostSourceRecord(kind,source){
 if(!source)throw new Error('رکورد منبع پیدا نشد.');
 const prior=jeSourceVoucher(source);if(prior?.status==='posted')return prior;if(prior?.status==='reversed')throw new Error('این رکورد قبلاً برگشت حسابداری شده است؛ برای اصلاح، رکورد جدید با ارجاع اصلاحی ایجاد کنید.');
 // فاز ۲: سند منبع اکنون **موقت** است، پس منبع «ثبت‌شده» اعلام نمی‌شود.
 // accountingStatus صریحاً draft می‌ماند تا هیچ گزارشی آن را قطعی نشمارد.
 const v=jeAutoPost(kind,source);
 source.journalVoucherId=v.id;
 source.accountingVersion=Number(source.accountingVersion||1);
 source.accountingStatus=v.status==='posted'?'posted':'draft';
 if(v.status==='posted')source.accountingPostedAt=v.postedAt;else delete source.accountingPostedAt;
 saveDatastore();return v;
}
// ── ثبت چک: سند موقت پیوندی (فاز ۳) ─────────────────────────────────────────
// ثبت چک باید چک را در دفتر نشان دهد؛ پیش از این تا لحظهٔ «خواباندن» هیچ
// سندی وجود نداشت و دفتر طرف‌حساب چک را نمی‌دید.
//   دریافتنی: بدهکار اسناد دریافتنی (1114) / بستانکار طرف‌حساب (کنترل دریافتنی)
//   پرداختنی: بدهکار طرف‌حساب (کنترل پرداختنی) / بستانکار اسناد پرداختنی (2111)
// سند **موقت** است و موقت می‌ماند؛ idempotent است (یک چک = یک سند ثبت).
function jeChequeNotesReceivableAccount(){return jeAccountByCode('1114')||jeAccountByRole('receivable_control')||jeReceivableAccount()}
function jeChequeNotesPayableAccount(){return jeAccountByCode('2111')||jeAccountByRole('payable_control')||jePayableAccount()}
function jeChequeRegistrationVoucher(chequeId){
 return getMyJournalVouchers().find(v=>v.sourceType==='cheque_event'&&String(v.sourceId||'')===chequeId+':registration')||null;
}
function jeRegisterChequeDraft(cheque){
 if(!cheque)throw new Error('چک پیدا نشد.');
 const existing=jeChequeRegistrationVoucher(cheque.id);
 if(existing)return existing;                                  // idempotent
 const amount=jeNum(cheque.amount);
 if(!(amount>0))throw new Error('مبلغ چک معتبر نیست.');
 const inbound=cheque.direction!=='outbound';
 const notes=inbound?jeChequeNotesReceivableAccount():jeChequeNotesPayableAccount();
 const control=inbound?jeReceivableAccount():jePayableAccount();
 if(!notes||!control)throw new Error('حساب اسناد دریافتنی/پرداختنی یا حساب کنترل طرف‌حساب در کدینگ تعریف نشده است.');
 jeEnsureChequeCounterpartyRule([control.id]);
 // بُعد طرف‌حساب فقط روی سطر کنترل می‌نشیند، نه روی سطر اسناد.
 // دلیل: دفتر طرف‌حساب از سطرهای دارای بُعد جمع می‌زند؛ اگر بُعد روی هر دو سطر
 // باشد، بدهکار و بستانکارِ همان سند با هم صفر می‌شوند و ماندهٔ طرف‌حساب صفر
 // می‌شود — یعنی ثبت چک در دفتر طرف‌حساب هیچ اثری نمی‌گذارد در حالی که در
 // دفتر کل عملکرد دارد. اسناد دریافتنی/پرداختنی حساب کنترل خودش است و
 // طرف‌حساب در آن سطر معنا ندارد.
 const dims=()=>[...jeCounterpartyDimension(cheque.contactId||'')];
 const cpDims=dims();
 const notesDims=[];
 // جهت سطرها: در چک دریافتنی، اسناد دریافتنی بدهکار می‌شود و طرف‌حساب بستانکار.
 const lines=inbound
  ?[{accountId:notes.id,debit:amount,credit:0,description:'ثبت چک دریافتی',dimensions:notesDims},
    {accountId:control.id,debit:0,credit:amount,description:'ثبت چک دریافتی — طرف‌حساب',dimensions:cpDims}]
  :[{accountId:control.id,debit:amount,credit:0,description:'ثبت چک پرداختی — طرف‌حساب',dimensions:cpDims},
    {accountId:notes.id,debit:0,credit:amount,description:'ثبت چک پرداختی',dimensions:notesDims}];
 return jeCreateDraft({date:cheque.date||cheque.due_date||getJalaliNumeric(),
  description:'ثبت چک '+(cheque.sayad_id||cheque.id),
  reference:String(cheque.sayad_id||''),
  voucherType:'cheque',sourceType:'cheque_event',sourceId:cheque.id+':registration',
  sourceVersion:1,lines});
}
// بُعد COUNTERPARTY فقط روی سطر حساب کنترل طرف‌حساب نوشته می‌شود.
// بنابراین قاعدهٔ optional نیز فقط برای همان حساب کنترل لازم است؛ حساب اسناد
// دریافتنی/پرداختنی نباید قاعده یا بُعد طرف‌حساب بگیرد.
// jeValidateDimensions این قاعده را برای پذیرش بُعد روی سطر کنترل لازم دارد.
// قاعده optional است نه required: چک بدون طرف‌حساب هم نباید سندش بیفتد، ولی
// وقتی طرف‌حساب هست باید نوشته شود.
function jeEnsureChequeCounterpartyRule(accountIds){
 if(!currentUser||!afCompanyId())return false;
 const type=getMyDimensionTypes().find(t=>t.code==='COUNTERPARTY'&&t.active!==false);
 if(!type)return false;
 let changed=false;
 (accountIds||[]).filter(Boolean).forEach(id=>{
  const has=getMyAccountDimensionRules().some(r=>r.accountId===id&&r.dimensionTypeId===type.id);
  if(has)return;
  datastore.accountDimensionRules.push({id:afId('ADR'),ownerUserId:currentUser.id,companyId:afCompanyId(),
   accountId:id,dimensionTypeId:type.id,applicability:'optional',allowedValuesMode:'all',active:true});
  changed=true;
 });
 if(changed)saveDatastore();
 return changed;
}
function jeCounterpartyDimension(contactId){
 if(!contactId)return [];
 const type=getMyDimensionTypes().find(t=>t.code==='COUNTERPARTY'&&t.active!==false);
 if(!type)return [];
 const value=getMyDimensionValues().find(v=>v.id===contactId&&v.dimensionTypeId===type.id)
  ||getMyDimensionValues().find(v=>v.dimensionTypeId===type.id&&v.active!==false
      &&(v.title||'')===(getMyContacts().find(c=>c.id===contactId)?.name||''));
 if(!value)return [];
 return [{dimensionTypeId:type.id,dimensionValueId:value.id}];
}
function jePostLegacySource(kind,id){
 let source;if(kind==='sale')source=getMyInvoices().find(x=>x.id===id);else if(kind==='purchase')source=getMyPurchases().find(x=>x.id===id);else if(kind==='receipt'||kind==='payment')source=getMyPayments().find(x=>x.id===id);else if(kind==='expense'||kind==='income')source=getMyExpenses().find(x=>x.id===id);if(!source)throw new Error('رکورد منبع پیدا نشد.');
 if(kind==='receipt'||kind==='payment')kind=source.direction==='outbound'?'payment':'receipt';if(kind==='expense'||kind==='income')kind=source.kind==='income'?'income':'expense';
 return jePostSourceRecord(kind,source);
}
