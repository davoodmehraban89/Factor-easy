// پیش‌نمایش آرتیکل هزینه/درآمد از پروفایل ثبت خودکار، **بدون هیچ نوشتن**.
// همان الگوی `invoicePostingLinesPreview`: موتور موقتاً خالی می‌شود و در
// finally دقیقاً به حالت قبل برمی‌گردد.
function expensePostingLinesPreview(kind,source){
  if(typeof datastore==='undefined'||!datastore)throw new Error('چیدمان داده آماده نیست.');
  if(typeof jeAutoPost!=='function')throw new Error('موتور سند در دسترس نیست.');
  const snap={v:(datastore.journalVouchers||[]).slice(),l:(datastore.journalLines||[]).slice(),
    d:(datastore.journalLineDimensions||[]).slice()};
  try{
    datastore.journalVouchers=[];datastore.journalLines=[];datastore.journalLineDimensions=[];
    const v=jeAutoPost(kind,source);
    // تفصیلی حفظ می‌شود (همان دلیل payments.js): سند سرورساخته باید بدون
    // از دست دادن تفصیلی، در مسیر اصلاح/برگشت قابل استفاده باشد.
    const lines=(datastore.journalLines||[]).filter(l=>l.voucherId===v.id).map(l=>({
      accountId:l.accountId,debit:Number(l.debit||0),credit:Number(l.credit||0),
      description:l.description||'',
      dimensions:(datastore.journalLineDimensions||[]).filter(d=>d.journalLineId===l.id)
        .map(d=>({dimensionTypeId:d.dimensionTypeId,dimensionValueId:d.dimensionValueId}))}));
    if(!lines.length)throw new Error('آرتیکل‌های سند قابل ساخت نیستند.');
    return lines;
  }finally{
    datastore.journalVouchers=snap.v;datastore.journalLines=snap.l;datastore.journalLineDimensions=snap.d;
  }
}
window.expensePostingLinesPreview=expensePostingLinesPreview;

// ذخیرهٔ پیش‌نویس هزینه/درآمد با تأیید سرور (قرارداد مشترک با خرید).
async function expensePersistDraft(record){
  if(typeof requireWrite==='function'&&!requireWrite())throw new Error('مجوز ثبت هزینه/درآمد ندارید.');
  const engine=window.FinoraPostingEngine;
  if(!engine||typeof engine.postEvent!=='function')
    throw new Error('لایهٔ ارتباط با موتور ثبت بارگذاری نشده است؛ بدون تأیید سرور ذخیره نمی‌شود.');
  const kind=record.kind==='income'?'income':'expense';
  const lines=expensePostingLinesPreview(kind,record);
  if(!lines||!lines.length)throw new Error('آرتیکل‌های سند قابل ساخت نیستند؛ پروفایل ثبت خودکار را بررسی کنید.');
  const fy=typeof jeFiscalForDate==='function'?jeFiscalForDate(record.date):null;
  if(!fy)throw new Error('برای این تاریخ سال مالی باز وجود ندارد.');
  const created=await engine.postEvent({companyId:record.companyId,fiscalYearId:fy.id,date:record.date,
    description:(kind==='income'?'درآمد':'هزینه')+' — '+(record.category||record.id),
    reference:String(record.id),voucherType:kind,postingKind:kind,sourceType:kind,sourceId:record.id,
    sourceVersion:1,sourceCollection:'expenses',mode:'draft',
    sourceData:{amount:record.amount,kind,date:record.date},lines});
  if(!created||created.ok!==true||!created.voucherId)
    throw new Error('سرور سند موقت هزینه/درآمد را تأیید نکرد.');
  if(created.status!=='draft')throw new Error('سند باید موقت باشد؛ سرور '+String(created.status)+' برگرداند.');
  record.journalVoucherId=created.voucherId;record.accountingStatus='draft';record.documentStatus='draft';
  datastore.expenses.push(record);
  if(typeof saveDatastore==='function')saveDatastore();
  if(typeof runSync==='function')await runSync();
  return record;
}
window.expensePersistDraft=expensePersistDraft;

function commitSaveExpense(){
  if(!requireWrite())return;
  if(!currentUser)return;
  const amount=parseFormattedNumber(document.getElementById('trx-amount-input').value);
  if(amount<=0){alert('مبلغ معتبر نیست.');return;}
  const kind=document.getElementById('trx-kind-input').value,contactId=document.getElementById('trx-contact-select')?.value||'',projectId=document.getElementById('trx-project-select')?.value||'',record={id:'TRX_'+Date.now(),ownerUserId:currentUser.id,companyId:typeof afCompanyId==='function'?afCompanyId():'',kind,category:document.getElementById('trx-category-input').value,amount,desc:document.getElementById('trx-desc-input').value,contactId,projectId,date:getJalaliNumeric(),accountingVersion:1};
  // قرارداد مرحلهٔ ۳: ثبت = پیش‌نویس + سند **موقت** با تأیید سرور.
  // پیش از این سند در مرورگر ساخته و پیام «سند حسابداری ثبت شد» بی‌تأیید داده می‌شد.
  void expensePersistDraft(record).then(saved=>{
    alert('هزینه/درآمد به‌صورت پیش‌نویس ذخیره شد (سند موقت '+(saved.journalVoucherId||'')+'). برای ثبت قطعی، از «مدیریت اسناد» قطعی‌سازی کنید.');
    refreshAllSurfaces();
  }).catch(e=>{
    alert('هزینه/درآمد ثبت نشد: '+String((e&&e.message)||e));
    refreshAllSurfaces();
  });
}
function renderExpenses(){
  const tbody=document.getElementById('expenses-ledger-table-body');
  const myExpenses=getMyExpenses();
  tbody.innerHTML=myExpenses.length===0?'<tr><td colspan="4" style="text-align:center;padding:20px;color:var(--text-muted)">موردی ثبت نشده است.</td></tr>':myExpenses.map(e=>`<tr><td>${esc(e.kind)}</td><td>${esc(e.category)}</td><td>${esc(e.desc)}</td><td>${e.amount.toLocaleString('fa-IR')}</td></tr>`).join('');
}
