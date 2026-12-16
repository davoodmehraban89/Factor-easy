(function(){
const $=id=>document.getElementById(id),fmt=n=>Number(n||0).toLocaleString('fa-IR');
function modal(){if($('finora-drill-modal'))return;const d=document.createElement('div');d.id='finora-drill-modal';d.className='modal-backdrop';d.innerHTML='<div class="modal-card" style="max-width:1000px;max-height:85vh;overflow:auto"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><h3 id="finora-drill-title"></h3><button class="btn btn-secondary btn-inline" onclick="closeFinoraDrill()">✕ بستن</button></div><div id="finora-drill-body"></div></div>';document.body.appendChild(d);}
window.closeFinoraDrill=function(){if($('finora-drill-modal'))$('finora-drill-modal').classList.remove('active');};
function show(title,html){modal();$('finora-drill-title').innerText=title;$('finora-drill-body').innerHTML=html;$('finora-drill-modal').classList.add('active');}
function rowsTable(rows){return `<div class="table-responsive"><table><thead><tr><th>تاریخ</th><th>نوع</th><th>مرجع</th><th>طرف حساب / پروژه</th><th>مبلغ</th><th>عملیات</th></tr></thead><tbody>${rows.length?rows.map(r=>`<tr><td>${esc(r.date||'—')}</td><td>${esc(r.type||'—')}</td><td>${esc(r.ref||'—')}</td><td>${esc(r.name||'—')}</td><td>${fmt(r.amount)}</td><td>${r.action||''}</td></tr>`).join(''):'<tr><td colspan="6" style="text-align:center;padding:18px">موردی وجود ندارد.</td></tr>'}</tbody></table></div>`;}
function invAction(i){return `<button class="btn btn-secondary btn-inline" onclick="closeFinoraDrill();editInvoice('${i.id}')">باز کردن</button> <button class="btn btn-secondary btn-inline" onclick="renderAndPrintDirect('${i.id}')">چاپ</button>`;}
function purAction(p){return `<button class="btn btn-secondary btn-inline" onclick="closeFinoraDrill();purEdit('${p.id}')">باز کردن</button>`;}
function chqAction(q){return `<button class="btn btn-secondary btn-inline" onclick="closeFinoraDrill();editCheque('${q.id}')">باز کردن</button>`;}
// Operational trade summary only: opening/manual journals are shown in accounting.
// Never infer settlement from a cheque's amount, contact name or lifecycle label.
// ── دفتر طرف‌حساب از بُعد (فاز ۳) ───────────────────────────────────────────
// ماندهٔ هر طرف‌حساب از آرتیکل‌های دفتر که بُعد COUNTERPARTY با همان مقدار
// دارند حساب می‌شود — نه از فاکتورها. دو عدد لازم است:
//   ۱) «شامل اسناد موقت» — برای بازبینی حساب؛ برچسبش «غیررسمی» است.
//   ۲) «فقط قطعی» — همان عددی که گزارش رسمی و ترازنامه می‌دهند.
// اختلاف این دو دقیقاً اثر اسناد منتظر قطعی‌سازی است؛ اگر تفاوت را نشان ندهیم،
// کاربر صفر بودن ماندهٔ رسمی را «چک ثبت نشده» می‌خواند.
function counterpartyDimensionType(){
 try{return getMyDimensionTypes().find(t=>t.code==='COUNTERPARTY')||null}catch(_){return null}
}
function counterpartyLedgerLines(contactId,companyId){
 if(!contactId||!companyId)return [];
 const type=counterpartyDimensionType();
 if(!type)return [];
 // مقدار بُعد ممکن است خودِ شناسهٔ طرف‌حساب باشد یا یک مقدار dimensionValue
 // هم‌نام؛ هر دو پذیرفته می‌شود چون نگاشت قدیمی و جدید با هم زندگی می‌کنند.
 const ids=new Set([contactId]);
 try{getMyDimensionValues().filter(v=>v.dimensionTypeId===type.id&&(v.title||'')===(getMyContacts().find(c=>c.id===contactId)?.name||'')).forEach(v=>ids.add(v.id))}catch(_){}
 const dims=getMyJournalLineDimensions().filter(d=>d.dimensionTypeId===type.id&&ids.has(d.dimensionValueId)&&(!d.companyId||d.companyId===companyId));
 if(!dims.length)return [];
 const byLine=new Map(dims.map(d=>[d.journalLineId,d]));
 const voucherById=new Map(getMyJournalVouchers().filter(v=>v.companyId===companyId).map(v=>[v.id,v]));
 return getMyJournalLines().filter(l=>byLine.has(l.id)&&voucherById.has(l.voucherId)&&(!l.companyId||l.companyId===companyId))
  .map(l=>({line:l,voucher:voucherById.get(l.voucherId)}));
}
function counterpartyLedgerSummary(contactId,includeDrafts,companyId=dashboardCompanyId()){
 const scoped=getMyCompanies().some(r=>r.id===companyId)?companyId:'';
 if(!scoped)return {totalDebit:0,totalCredit:0,balance:0,lineCount:0,draftCount:0,pendingCount:0,available:false};
 const rows=counterpartyLedgerLines(contactId,scoped);
 const finalStates=['posted','reversed'];
 const draftStates=['draft','submitted','reviewed'];
 const counted=rows.filter(r=>finalStates.includes(r.voucher.status)||(includeDrafts&&draftStates.includes(r.voucher.status)));
 const totalDebit=counted.reduce((n,r)=>n+Number(r.line.debit||0),0);
 const totalCredit=counted.reduce((n,r)=>n+Number(r.line.credit||0),0);
 // سند برگشت (reversal) و سند برگشت‌خورده هر دو در دفتر می‌مانند؛ خالصشان صفر
 // می‌شود، که همان معنای «برگشت» است. پس فیلتر جدا لازم نیست.
 const draftVouchers=new Set(rows.filter(r=>draftStates.includes(r.voucher.status)).map(r=>r.voucher.id));
 return {totalDebit,totalCredit,balance:totalDebit-totalCredit,lineCount:counted.length,
  draftCount:draftVouchers.size,
  pendingCount:pendingDraftVouchers(scoped).length,
  available:counterpartyDimensionType()!==null};
}
// سندهای منتظر اقدام (موقت/ارسال‌شده/بازبینی‌شده) در همین شرکت.
function pendingDraftVouchers(companyId){
 try{return getMyJournalVouchers().filter(v=>v.companyId===companyId&&['draft','submitted','reviewed'].includes(v.status))}catch(_){return []}
}
// نشانگر متنی وضعیت سند؛ برای اینکه «موقت» از «قطعی» در فهرست چشمی جدا شود.
function draftMarker(status){
 if(status==='draft')return '<span class="badge badge-warning" title="سند موقت است">موقت</span>';
 if(status==='submitted')return '<span class="badge badge-warning" title="منتظر بازبینی">ارسال‌شده</span>';
 if(status==='reviewed')return '<span class="badge badge-warning" title="بازبینی‌شده، منتظر قطعی‌سازی">بازبینی‌شده</span>';
 return '';
}

function contactOperationalSummary(contactId,companyId){
 companyId=companyId||dashboardCompanyId();
 const validCompany=!!companyId&&getMyCompanies().some(r=>r.id===companyId);
 const scoped=r=>validCompany&&r.companyId===companyId;
 const sales=getMyInvoices().filter(r=>r.contactId===contactId&&scoped(r));
 const purchases=getMyPurchases().filter(r=>r.supplierId===contactId&&scoped(r));
 const cheques=getMyCheques().filter(r=>r.contactId===contactId&&scoped(r));
 const payments=paymentVisibleRecords().filter(r=>(r.contactId===contactId||r.supplierId===contactId)&&scoped(r));
 // A source record is operationally posted only when its linked journal voucher
 // is posted in this same company. Keep the company boundary explicit.
 const linkedPosted=r=>{const v=jeSourceVoucher(r);return v?.status==='posted'&&v.companyId===companyId;};
 const postedSales=sales.filter(r=>invoiceCreatesAccountingEntry(r.kind)&&invoiceDocumentStatus(r)==='posted'&&linkedPosted(r,companyId));
 const postedPurchases=purchases.filter(r=>purchaseDocumentStatus(r)==='posted'&&linkedPosted(r,companyId));
 // Preserve historical non-cheque settlements for operational balances, but do not
 // trust an unlinked cheque or an allocation whose target is outside this company/contact.
 const validInvoiceAllocation=r=>{
  const amount=Number(r.amount||0);
  if(!Number.isFinite(amount)||amount<=0||!r.invoiceId)return false;
  if(r.direction==='inbound'&&r.invoiceType==='sale'){
   const inv=sales.find(x=>x.id===r.invoiceId&&x.companyId===companyId&&x.contactId===contactId);
   return !!inv&&inv.paymentMethod==='credit'&&invoiceCreatesAccountingEntry(inv.kind)&&
    invoiceDocumentStatus(inv)==='posted'&&linkedPosted(inv,companyId);
  }
  if(r.direction==='outbound'&&r.invoiceType==='purchase'){
   const inv=purchases.find(x=>x.id===r.invoiceId&&x.companyId===companyId&&x.supplierId===contactId);
   return !!inv&&inv.paymentMethod==='credit'&&purchaseDocumentStatus(inv)==='posted'&&linkedPosted(inv,companyId);
  }
  return false;
 };
 const effectivePayments=payments.filter(r=>{
  const state=paymentPostingStatus(r),amount=Number(r.amount||0);
  if(state==='reversed'||r.accountingStatus==='reversed'||r.accountingStatus==='draft')return false;
  if(!['inbound','outbound'].includes(r.direction)||!Number.isFinite(amount)||amount<=0)return false;
  if(state==='posted'&&!linkedPosted(r,companyId))return false;
  if(state!=='posted'&&(state!=='legacy_review'||!['cash','bank','card'].includes(r.method)))return false;
  if(r.invoiceId||r.invoiceType)return validInvoiceAllocation(r);
  return true;
 });
 const gross=rows=>rows.filter(r=>r.paymentMethod==='credit').reduce((n,r)=>n+Number(r.grandTotal||0),0);
 const inbound=effectivePayments.filter(r=>r.direction==='inbound').reduce((n,r)=>n+Number(r.amount||0),0);
 const outbound=effectivePayments.filter(r=>r.direction==='outbound').reduce((n,r)=>n+Number(r.amount||0),0);
 // Derive cheque effects from the same dimensioned journal lines used by the
 // counterparty ledger. This keeps the operational summary and ledger aligned.
 const ledgerRows=counterpartyLedgerLines(contactId,companyId);
 const vouchers=getMyJournalVouchers().filter(scoped);
 const chequeIds=cheques.map(r=>String(r.id||'')).filter(Boolean);
 const sourceVouchers=vouchers.filter(v=>v.sourceType==='cheque_event'&&chequeIds.some(id=>String(v.sourceId||'').startsWith(id+':')));
 const sourceVoucherIds=new Set(sourceVouchers.map(v=>String(v.id)));
 const reversalVouchers=vouchers.filter(v=>v.sourceType==='reversal'&&sourceVoucherIds.has(String(v.sourceId||'')));
 const relatedVoucherIds=new Set([...sourceVoucherIds,...reversalVouchers.map(v=>String(v.id))]);
 const chequeRows=ledgerRows.filter(r=>relatedVoucherIds.has(String(r.voucher?.id||'')));
 const chequeVoucherToId=new Map();
 sourceVouchers.forEach(v=>{
  const id=chequeIds.find(x=>String(v.sourceId||'').startsWith(x+':'));
  if(id)chequeVoucherToId.set(String(v.id),id);
 });
 reversalVouchers.forEach(v=>{
  const id=chequeVoucherToId.get(String(v.sourceId||''));
  if(id)chequeVoucherToId.set(String(v.id),id);
 });
 const receivableAccountId=typeof jeReceivableAccount==='function'?jeReceivableAccount()?.id:null;
 const payableAccountId=typeof jePayableAccount==='function'?jePayableAccount()?.id:null;
 const withDraftStates=['draft','submitted','reviewed','posted','reversed'];
 const finalStates=['posted','reversed'];
 const impact=(accountId,states)=>accountId?chequeRows
  .filter(r=>String(r.line?.accountId||'')===String(accountId)&&states.includes(r.voucher?.status))
  .reduce((n,r)=>n+Number(r.line?.debit||0)-Number(r.line?.credit||0),0):0;
 const chequeReceivableEffect=impact(receivableAccountId,withDraftStates);
 const chequePayableEffect=impact(payableAccountId,withDraftStates);
 const chequeReceivableFinal=impact(receivableAccountId,finalStates);
 const chequePayableFinal=impact(payableAccountId,finalStates);
 const receivable=gross(postedSales)-inbound+chequeReceivableEffect;
 const payable=gross(postedPurchases)-outbound-chequePayableEffect;
 const receivableFinal=gross(postedSales)-inbound+chequeReceivableFinal;
 const payableFinal=gross(postedPurchases)-outbound-chequePayableFinal;
 const net=receivable-payable;
 const draftChequeIds=new Set(chequeRows.filter(r=>['draft','submitted','reviewed'].includes(r.voucher?.status))
  .map(r=>chequeVoucherToId.get(String(r.voucher?.id||''))).filter(Boolean));
 const controlAccountIds=[receivableAccountId,payableAccountId].filter(Boolean).map(String);
 const unpostedCheques=cheques.filter(r=>{
  if(['bounced','cancelled'].includes(String(r.status||'')))return false;
  const registration=sourceVouchers.find(v=>String(v.sourceId||'')===String(r.id||'')+':registration');
  if(!registration)return true;
  return !chequeRows.some(row=>String(row.voucher?.id||'')===String(registration.id)&&controlAccountIds.includes(String(row.line?.accountId||'')));
 }).length;
 const ledgerFinal=counterpartyLedgerSummary(contactId,false,companyId);
 const ledgerWithDrafts=counterpartyLedgerSummary(contactId,true,companyId);
 const ledgerDifference=Number(ledgerWithDrafts.balance||0)-Number(ledgerFinal.balance||0);
 const review=sales.filter(r=>invoiceCreatesAccountingEntry(r.kind)&&
  (invoiceDocumentStatus(r)!=='posted'||!linkedPosted(r,companyId))).length
  +purchases.filter(r=>purchaseDocumentStatus(r)!=='posted'||!linkedPosted(r,companyId)).length
  +payments.filter(r=>{
   const state=paymentPostingStatus(r),amount=Number(r.amount||0);
   if(state==='reversed'||r.accountingStatus==='reversed')return false;
   if(r.accountingStatus==='draft'||!['inbound','outbound'].includes(r.direction)||!Number.isFinite(amount)||amount<=0)return true;
   if(state!=='posted'||!linkedPosted(r,companyId))return true;
   return !!(r.invoiceId||r.invoiceType)&&!validInvoiceAllocation(r);
  }).length;
 return {sales,purchases,cheques,payments,postedSales,postedPurchases,effectivePayments,
  receivable,payable,net,receivableFinal,payableFinal,netFinal:receivableFinal-payableFinal,
  chequeReceivableEffect,chequePayableEffect,chequeEffect:chequeReceivableEffect+chequePayableEffect,
  draftChequeEffect:(chequeReceivableEffect-chequeReceivableFinal)+(chequePayableEffect-chequePayableFinal),
  draftCheques:draftChequeIds.size,unpostedCheques,review,ledgerFinal,ledgerWithDrafts,ledgerDifference};
}
function contactSummaryNotice(summary){
 const parts=[];
 if(summary.review)parts.push('<div class="af-alert" style="margin-bottom:10px">تعداد '+fmt(summary.review)+' سند عملیاتی هنوز موقت است و در مانده قطعی محاسبه نشده است.</div>');
 if(summary.unpostedCheques)parts.push('<div class="af-alert" style="margin-bottom:10px">'+fmt(summary.unpostedCheques)+' چک ثبت‌شده فاقد سطر کنترلِ دارای بُعد طرف‌حساب است و در مانده عملیاتی محاسبه نشده است.</div>');
 if(summary.draftCheques)parts.push('<div class="af-hint" style="margin-bottom:10px">اثر '+fmt(summary.draftCheques)+' چک ثبت‌شده با سند موقت (اثر خالص '+fmt(summary.draftChequeEffect)+') در مانده عملیاتی و ستون «شامل موقت» لحاظ شده است؛ مانده قطعی تا بازبینی و قطعی‌سازی سند تغییر نمی‌کند.</div>');
 return parts.join('');
}
function counterpartyLedgerBlock(summary){
 const w=summary.ledgerWithDrafts,f=summary.ledgerFinal;
 if(!w.available){
  return '<div class="af-hint" data-ledger-unavailable="1">بُعد «طرف حساب» برای این شرکت تعریف نشده است؛ ماندهٔ دفتری قابل محاسبه نیست. '+
   'ماندهٔ عملیاتی بالا از فاکتورها محاسبه شده و معتبر است.</div>';
 }
 const diff=summary.ledgerDifference;
 const sign=v=>v>0?'بدهکار':v<0?'بستانکار':'تسویه';
 const pending=w.pendingCount;
 return '<div data-cp-ledger="1" data-final="'+f.balance+'" data-with-drafts="'+w.balance+'" data-final-sign="'+sign(f.balance)+'" data-with-drafts-sign="'+sign(w.balance)+'" data-diff="'+diff+'" data-draft-cheques="'+Number(summary.draftCheques||0)+'" data-draft-cheque-effect="'+Number(summary.draftChequeEffect||0)+'" '+
  'style="padding:12px;margin-bottom:12px;border:1px solid var(--border);border-radius:10px">'+
  '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px">'+
   '<b>دفتر طرف‌حساب (از بُعد حسابداری):</b>'+
   '<span class="af-hint" id="cp-mode-label">شامل اسناد موقت – غیررسمی</span>'+
   '<span style="flex:1"></span>'+
   '<button class="btn btn-ghost" id="cp-ledger-toggle" onclick="toggleCounterpartyLedgerMode()">نمایش فقط قطعی</button>'+
  '</div>'+
  '<div class="grid-kpi">'+
   '<div class="kpi-unit"><div><div class="kpi-lbl" id="cp-primary-label">مانده (شامل موقت)</div><div class="kpi-val" id="cp-with-drafts">'+fmt(Math.abs(w.balance))+'</div></div></div>'+
   '<div class="kpi-unit"><div><div class="kpi-lbl">مانده قطعی</div><div class="kpi-val" id="cp-final">'+fmt(Math.abs(f.balance))+'</div></div></div>'+
   '<div class="kpi-unit"><div><div class="kpi-lbl">اختلاف (اثر اسناد موقت)</div><div class="kpi-val" id="cp-diff">'+fmt(Math.abs(diff))+'</div></div></div>'+
  '</div>'+
  '<p class="af-hint" style="margin:8px 0 0">سمت: <span id="cp-balance-side">'+sign(w.balance)+'</span> · '+fmt(w.lineCount)+' آرتیکل بُعدخورده'+
   (w.draftCount?' · '+fmt(w.draftCount)+' سند موقت روی این حساب':'')+
   (pending?' · '+fmt(pending)+' سند در صف قطعی‌سازی شرکت':'')+'</p>'+
  (diff!==0?'<p class="af-hint" style="margin:6px 0 0">ماندهٔ رسمی (فقط قطعی) تا وقتی اسناد موقت قطعی نشوند حرکت نمی‌کند؛ اختلاف بالا همان اثر است.</p>':'')+
 '</div>';
}
window.toggleCounterpartyLedgerMode=function(){
 const box=document.querySelector('[data-cp-ledger]');if(!box)return;
 const btn=document.getElementById('cp-ledger-toggle'),label=document.getElementById('cp-mode-label');
 const primaryLabel=document.getElementById('cp-primary-label'),side=document.getElementById('cp-balance-side');
 const showingFinal=box.getAttribute('data-mode')==='final';
 const next=showingFinal?'withDrafts':'final';
 box.setAttribute('data-mode',next);
 const value=Number(box.getAttribute(next==='final'?'data-final':'data-with-drafts'))||0;
 if(label)label.textContent=next==='final'?'فقط اسناد قطعی – رسمی':'شامل اسناد موقت – غیررسمی';
 if(primaryLabel)primaryLabel.textContent=next==='final'?'مانده (فقط قطعی)':'مانده (شامل موقت)';
 if(side)side.textContent=box.getAttribute(next==='final'?'data-final-sign':'data-with-drafts-sign')||'';
 if(btn)btn.textContent=next==='final'?'نمایش شامل موقت':'نمایش فقط قطعی';
 const kpi=document.getElementById('cp-with-drafts');
 if(kpi)kpi.textContent=fmt(Math.abs(value));
};
window.openContactLedger=function(contactId){
 const c=getMyContacts().find(x=>x.id===contactId);if(!c)return;
 const summary=contactOperationalSummary(contactId),rows=[];
 // Only accounting-effective source documents belong in the operational ledger.
 // Drafts, unlinked records and non-accounting proformas remain in the review count,
 // but must not appear as posted trade activity.
 summary.postedSales.forEach(i=>rows.push({date:i.date,type:'فروش '+(i.paymentMethod==='credit'?'نسیه':'نقدی'),ref:i.number,name:(i.projectName?i.projectName+' — ':'')+(i.description||c.name),amount:i.grandTotal,action:invAction(i)}));
 summary.postedPurchases.forEach(p=>rows.push({date:p.date,type:'خرید '+(p.paymentMethod==='credit'?'نسیه':'نقدی'),ref:p.number,name:(p.costCenterLabel?p.costCenterLabel+' — ':'')+(p.description||c.name),amount:p.grandTotal,action:purAction(p)}));
 summary.effectivePayments.forEach(p=>rows.push({date:p.date,type:(p.direction==='outbound'?'پرداخت':'دریافت')+(p.invoiceId?' — تخصیص به فاکتور':' — بدون تخصیص'),ref:p.reference,name:c.name,amount:p.amount,action:''}));
 summary.cheques.forEach(q=>rows.push({date:q.due_date,type:(q.direction==='inbound'?'چک دریافتی':'چک پرداختی')+' — '+(q.status==='cleared'?'وصول/پرداخت شده':q.status==='bounced'?'برگشتی':q.status==='cancelled'?'باطل':'در جریان'),ref:q.sayad_id,name:q.bank||c.name,amount:q.amount,action:chqAction(q)}));
 const kpi=(label,value)=>'<div class="kpi-unit"><div><div class="kpi-lbl">'+label+'</div><div class="kpi-val">'+fmt(Math.abs(value))+'</div></div></div>';
 const {receivable,payable,net}=summary;
 show('مرور حساب — '+c.name,contactSummaryNotice(summary)+'<div class="grid-kpi" style="margin-bottom:12px">'+
 kpi('فروش',summary.postedSales.reduce((n,r)=>n+Number(r.grandTotal||0),0))+
 kpi('خرید',summary.postedPurchases.reduce((n,r)=>n+Number(r.grandTotal||0),0))+
 kpi((receivable<0?'پیش‌دریافت':'مطالبات')+' عملیاتی',receivable)+kpi((payable<0?'پیش‌پرداخت':'بدهی')+' عملیاتی',payable)+
 '</div><div data-contact-net="'+net+'" style="padding:10px 12px;margin-bottom:12px;border:1px solid var(--border);border-radius:10px"><b>مانده خالص عملیاتی:</b> '+fmt(Math.abs(net))+' — '+(net>0?'مطالبات از طرف حساب':net<0?'بدهی به طرف حساب':'تسویه')+'</div>'+
 counterpartyLedgerBlock(summary)+rowsTable(rows));
};
window.openDashboardDetail=function(kind){let title='',rows=[];const inv=getMyInvoices();if(kind==='sales'||kind==='settled'||kind==='debtors'){title=kind==='sales'?'جزئیات فروش':kind==='settled'?'فروش/دریافت وصول‌شده':'مطالبات نسیه';inv.filter(i=>kind==='sales'||(kind==='settled'&&i.paymentMethod!=='credit')||(kind==='debtors'&&i.paymentMethod==='credit')).forEach(i=>rows.push({date:i.date,type:i.kindLabel||'فاکتور',ref:i.number,name:(i.contactName||'')+(i.projectName?' — '+i.projectName:''),amount:i.grandTotal,action:invAction(i)}));}else{title='چک‌های باز صیادی';getMyCheques().filter(q=>q.status==='registered').forEach(q=>rows.push({date:q.due_date,type:q.direction==='inbound'?'دریافتی':'پرداختی',ref:q.sayad_id,name:q.contactName,amount:q.amount,action:chqAction(q)}));}show(title,rowsTable(rows));}
window.openReportDetail=function(kind){
  const y=parseInt($('report-year-select')?.value||0);
  const parsed=getMyInvoices().map(i=>{const d=String(i.date||'').replace(/[۰-۹]/g,x=>'۰۱۲۳۴۵۶۷۸۹'.indexOf(x));const p=d.split('/');return {i,year:parseInt(p[0]),month:parseInt(p[1])};}).filter(x=>x.year===y);
  let list=parsed,title='جزئیات گزارش';
  if(kind==='best'&&parsed.length){
    const sums=Array(12).fill(0);parsed.forEach(x=>{if(x.month>=1&&x.month<=12)sums[x.month-1]+=Number(x.i.grandTotal||0);});
    const m=sums.indexOf(Math.max(...sums))+1;list=parsed.filter(x=>x.month===m);title='فاکتورهای پرفروش‌ترین ماه';
  }else if(kind==='year')title='فاکتورهای سال انتخاب‌شده';
  else if(kind==='avg')title='اسناد تشکیل‌دهنده میانگین ماهانه';
  else if(kind==='count')title='فهرست فاکتورهای سال';
  const rows=list.map(x=>({date:x.i.date,type:x.i.kindLabel||'فاکتور',ref:x.i.number,name:(x.i.contactName||'')+(x.i.projectName?' — '+x.i.projectName:''),amount:x.i.grandTotal,action:invAction(x.i)}));
  show(title,rowsTable(rows));
};
window.openFinancialSummaryDetail=function(kind){
  const labels={purchases:'فاکتورهای خرید',expenses:'هزینه‌ها',income:'درآمدها',receipts:'دریافت‌ها',payments:'پرداخت‌ها'};
  let rows=[];
  if(kind==='purchases')getMyPurchases().forEach(p=>rows.push({date:p.date,type:'خرید',ref:p.number,name:p.supplierName||p.costCenterLabel||'',amount:p.grandTotal,action:purAction(p)}));
  if(kind==='expenses'||kind==='income')getMyExpenses().filter(e=>e.kind===(kind==='expenses'?'expense':'income')).forEach(e=>rows.push({date:e.date,type:kind==='expenses'?'هزینه':'درآمد',ref:e.category||'',name:e.contactName||e.projectName||e.description||'',amount:e.amount,action:''}));
  if(kind==='receipts'||kind==='payments')getMyPayments().filter(p=>p.direction===(kind==='receipts'?'inbound':'outbound')).forEach(p=>rows.push({date:p.date,type:kind==='receipts'?'دریافت':'پرداخت',ref:p.reference||'',name:p.contactName||p.projectLabel||'',amount:p.amount,action:''}));
  show(labels[kind]||'جزئیات مالی',rowsTable(rows));
};

function dashboardCompanyId(){
 try{return getMySettings().default_company_id||getMyCompanies()[0]?.id||''}catch(_){return ''}
}
function dashboardCompanyAllowed(row){
 const c=dashboardCompanyId();return !c||row.companyId===c;
}
function dashboardAccounts(kind){
 const tb=window.P6Reports?.rollup?.('','')||[];
 return tb.filter(a=>{
   const title=String(a.title||''),role=String(a.systemRole||''),type=String(a.accountType||'').toLowerCase(),code=String(a.code||'');
   if(kind==='assets')return type==='asset'||(!type&&/دارایی|موجودی|بانک|صندوق|دریافتنی/.test(title+' '+code));
   const cashId=typeof jeCashAccount==='function'?jeCashAccount()?.id||'':'';
   return a.accountId===cashId||/cash|bank|petty|treasury/i.test(role)||/بانک|صندوق|تنخواه|نقد/.test(title);
 });
}
window.openDashboardAccountJournal=function(accountId){
 const account=(typeof getMyAccounts==='function'?getMyAccounts():[]).find(a=>a.id===accountId);
 if(!account)return;
 const rows=window.P6Reports?.ledger?.({accountId})||[];
 const trs=rows.map(r=>({date:r.voucher?.date||'',type:jeStatusLabelSafe(r.voucher?.status),ref:r.voucher?.number||r.voucherId||'',name:r.description||r.voucher?.description||'',amount:Number(r.debit||0)-Number(r.credit||0),action:'<button class="btn btn-secondary btn-inline finora-open-voucher" data-voucher-id="'+esc(r.voucherId||r.voucher?.id||'')+'">مرور سند</button>'}));
 show('گردش حساب — '+String(account.code||'')+' '+String(account.title||''),'<p class="af-hint">گردش سندهای قطعی، بر اساس دفتر کل و معین؛ مبلغ مثبت بدهکار و منفی بستانکار است.</p>'+rowsTable(trs));
};
function jeStatusLabelSafe(status){return status==='posted'?'قطعی':status==='reversed'?'برگشت‌شده':status==='draft'?'پیش‌نویس':status||'سند'}
window.openDashboardVoucher=function(voucherId){
 const v=(typeof getMyJournalVouchers==='function'?getMyJournalVouchers():[]).find(x=>x.id===voucherId&&dashboardCompanyAllowed(x));
 if(!v)return;
 const accounts=new Map((typeof getMyAccounts==='function'?getMyAccounts():[]).map(x=>[x.id,x]));
 const lines=(typeof getMyJournalLines==='function'?getMyJournalLines():[]).filter(x=>x.voucherId===voucherId);
 const content='<p><b>شماره: </b>'+esc(v.number||'—')+' · <b>تاریخ: </b>'+esc(v.date||'—')+' · <b>وضعیت: </b>'+esc(jeStatusLabelSafe(v.status))+'</p>'
 +'<div class="table-responsive"><table><thead><tr><th>حساب</th><th>شرح</th><th>بدهکار</th><th>بستانکار</th></tr></thead><tbody>'
 +(lines.length?lines.map(l=>'<tr><td>'+esc((accounts.get(l.accountId)?.code||'')+' — '+(accounts.get(l.accountId)?.title||l.accountId||''))+'</td><td>'+esc(l.description||v.description||'')+'</td><td>'+fmt(l.debit)+'</td><td>'+fmt(l.credit)+'</td></tr>').join(''):'<tr><td colspan="4">آرتیکلی یافت نشد.</td></tr>')
 +'</tbody></table></div><button type="button" class="btn btn-secondary" id="finora-voucher-register-open">باز کردن مدیریت اسناد</button>';
 show('جزئیات سند حسابداری',content);
 const btn=$('finora-voucher-register-open');
 if(btn)btn.onclick=()=>{closeFinoraDrill();navigateShell('accounting','view-journal','register')};
};
window.openDashboardFinanceKpi=function(kind){
 const titles={assets:'جزئیات دارایی‌ها',cash:'نقد و بانک، صندوق و تنخواه',receivable:'دریافتنی‌های جاری',payable:'پرداختنی‌های جاری'};
 if(kind==='assets'||kind==='cash'){
   const rows=dashboardAccounts(kind);
   const html='<p class="af-hint">مبالغ از آرتیکل‌های قطعی دفترکل استخراج می‌شوند. برای مشاهده آرتیکل‌های هر حساب، روی «مرور حساب» بزنید.</p>'+
   '<div class="table-responsive"><table><thead><tr><th>کد</th><th>حساب</th><th>بدهکار</th><th>بستانکار</th><th>مانده</th><th>مرور</th></tr></thead><tbody>'+
   (rows.length?rows.map(a=>'<tr><td>'+esc(a.code||'')+'</td><td>'+esc(a.title||'')+'</td><td>'+fmt(a.debit)+'</td><td>'+fmt(a.credit)+'</td><td>'+fmt(a.balance)+'</td><td><button type="button" class="btn btn-secondary btn-inline finora-open-account" data-account-id="'+esc(a.accountId)+'">مرور حساب</button></td></tr>').join(''):'<tr><td colspan="6">گردش حساب قطعی برای این بخش ثبت نشده است.</td></tr>')+
   '</tbody></table></div>'+(kind==='cash'?'<p class="af-hint">نکته: کارت مانده نقد و بانک فعلاً براساس حساب مرجع نقد محاسبه می‌شود؛ این فهرست همه حساب‌های مرتبط با بانک، صندوق و تنخواه را برای بررسی تفکیکی نمایش می‌دهد.</p>':'');
   show(titles[kind],html);return;
 }
 const inv=(typeof getMyInvoices==='function'?getMyInvoices():[]).filter(x=>dashboardCompanyAllowed(x)&&typeof invoiceDocumentStatus==='function'&&invoiceDocumentStatus(x)==='posted');
 const pur=(typeof getMyPurchases==='function'?getMyPurchases():[]).filter(x=>dashboardCompanyAllowed(x));
 const rows=kind==='receivable'?inv.filter(i=>i.paymentMethod==='credit').map(i=>({date:i.date,type:'فروش نسیه',ref:i.number,name:i.contactName||'',amount:typeof invoiceOutstanding==='function'?invoiceOutstanding(i):i.grandTotal,action:invAction(i)}))
 :pur.filter(p=>p.paymentMethod==='credit').map(p=>({date:p.date,type:'خرید نسیه',ref:p.number,name:p.supplierName||'',amount:typeof purchaseOutstanding==='function'?purchaseOutstanding(p):p.grandTotal,action:purAction(p)}));
 show(titles[kind]||'جزئیات',rowsTable(rows));
};
document.addEventListener('click',e=>{
 const target=e.target instanceof Element?e.target:null;
 const account=target?.closest('#finora-drill-modal .finora-open-account');
 const voucher=target?.closest('#finora-drill-modal .finora-open-voucher');
 if(account)openDashboardAccountJournal(account.dataset.accountId);
 else if(voucher)openDashboardVoucher(voucher.dataset.voucherId);
});
function wireFinanceDashboard(){
 const ids=[['kpi-assets-sum','assets'],['kpi-cash-sum','cash'],['kpi-receivable-sum','receivable'],['kpi-payable-sum','payable']];
 for(const [id,kind] of ids){
   const card=$(id)?.closest('.fin-kpi-card');if(!card)continue;
   card.style.cursor='pointer';card.title='مرور جزئیات و گردش حساب';card.setAttribute('role','button');card.setAttribute('tabindex','0');
   card.onclick=()=>openDashboardFinanceKpi(kind);
   card.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();card.click()}};
 }
 const tb=$('dashboard-recent-journals');if(!tb)return;
 for(const [i,tr] of [...tb.querySelectorAll('tr')].entries()){
   const id=(typeof getMyJournalVouchers==='function'?getMyJournalVouchers():[]).filter(dashboardCompanyAllowed)
     .slice().sort((a,b)=>String(b.createdAt||b.date||'').localeCompare(String(a.createdAt||a.date||''))).slice(0,5)[i]?.id;
   if(!id||tr.querySelector('.af-empty'))continue;
   tr.style.cursor='pointer';tr.title='مشاهده جزئیات سند';tr.setAttribute('tabindex','0');tr.setAttribute('role','button');
   tr.onclick=()=>openDashboardVoucher(id);
   tr.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();tr.click()}};
 }
}

function wire(){
  [['kpi-sales-sum','sales'],['kpi-settled-sum','settled'],['kpi-debtors-sum','debtors'],['kpi-cheques-count','cheques']].forEach(([id,k])=>{const card=$(id)?.closest('.kpi-unit');if(card){card.style.cursor='pointer';card.title='مشاهده جزئیات';card.onclick=()=>openDashboardDetail(k);}});
  [['rep-year-total','year'],['rep-year-avg','avg'],['rep-best-month','best'],['rep-invoice-count','count']].forEach(([id,k])=>{const card=$(id)?.closest('.kpi-unit');if(card){card.style.cursor='pointer';card.title='مشاهده اسناد تشکیل‌دهنده';card.onclick=()=>openReportDetail(k);}});
  [['rep-purchase-total','purchases'],['rep-expense-total','expenses']].forEach(([id,k])=>{const card=$(id)?.closest('.kpi-unit');if(card){card.style.cursor='pointer';card.title='مشاهده جزئیات';card.onclick=()=>openFinancialSummaryDetail(k);}});
  document.querySelectorAll('#report-top-customers tr').forEach(tr=>{const id=tr.dataset?.contactId;const name=tr.cells?.[0]?.textContent;const c=(id&&getMyContacts().find(x=>x.id===id))||getMyContacts().find(x=>x.name===name);if(c){tr.style.cursor='pointer';tr.title='مرور حساب';tr.onclick=()=>openContactLedger(c.id);}});
}
const rd=window.renderDashboard;window.renderDashboard=function(){rd();wire();wireFinanceDashboard();const tb=$('dashboard-recent-table');if(tb)tb.querySelectorAll('tr').forEach(tr=>{const num=(tr.cells?.[0]?.textContent||'').replace(/^#/,'');const i=getMyInvoices().find(x=>String(x.number)===num);if(i&&tr.lastElementChild&&!tr.lastElementChild.querySelector('.dash-open')){const b=document.createElement('button');b.className='btn btn-secondary btn-inline dash-open';b.style.cssText='padding:4px 8px;font-size:11px;margin-left:4px';b.textContent='جزئیات';b.onclick=()=>editInvoice(i.id);tr.lastElementChild.prepend(b);}});};
const rr=window.renderFinancialReports;if(typeof rr==='function')window.renderFinancialReports=function(){rr();wire();};
const rc=window.renderContacts;window.renderContacts=function(){
 rc();const cs=getMyContacts(),trs=document.querySelectorAll('#contacts-ledger-table-body tr');
 trs.forEach((tr,i)=>{
  const c=cs[i];if(!c||!tr.cells||tr.cells.length<7)return;
  tr.cells[0].style.cursor='pointer';tr.cells[0].title='مرور حساب';tr.cells[0].onclick=()=>openContactLedger(c.id);
  const summary=contactOperationalSummary(c.id),net=summary.net;
  tr.cells[6].dataset.contactNet=String(net);tr.cells[6].title=summary.draftCheques?'با احتساب چک ثبت‌شده با سند موقت':'';tr.cells[6].innerHTML='<div style="font-weight:bold">'+fmt(Math.abs(net))+'</div><small>مانده عملیاتی'+(summary.draftCheques?' (شامل چک موقت)':'')+(summary.draftCheques?' — در انتظار بازبینی':summary.review||summary.unpostedCheques?' — نیازمند تطبیق':'')+'</small><br>';
  const b=document.createElement('button');b.className='btn btn-secondary btn-inline';b.style.cssText='padding:2px 7px;font-size:11px;margin-top:3px';
  b.textContent=(net>0?'مطالبات':net<0?'بدهی':'مرور حساب')+' ↗';b.addEventListener('click',()=>openContactLedger(c.id));tr.cells[6].appendChild(b);
 });
};
// فاز ۳: توابع دفتر طرف‌حساب برای آزمون و استفادهٔ بیرونی صادر می‌شوند.
// بدون این، منطق مانده در بستهٔ بستهٔ IIFE می‌ماند و آزمون نمی‌تواند آن را
// بسنجد — و چیزی که آزموده نشود، وجود ندارد.
try{
 window.FinoraCounterpartyLedger=Object.freeze({
  summary:counterpartyLedgerSummary,
  lines:counterpartyLedgerLines,
  pendingDraftVouchers:pendingDraftVouchers,
  draftMarker:draftMarker,
  block:counterpartyLedgerBlock,
 });
}catch(e){console.error('counterparty ledger export',e);}
try{if(currentUser)refreshAllSurfaces();}catch(e){console.error('drilldown init',e);}
})();