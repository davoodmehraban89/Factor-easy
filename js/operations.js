(function(){
let ec='',ep='',eq='',ee='';
const $=id=>document.getElementById(id),fmt=n=>Number(n||0).toLocaleString('fa-IR');
function btn(save,cancel,on,a,b){const s=$(save),c=$(cancel);if(s){s.innerHTML=on?b:a;s.className=on?'btn btn-primary':'btn btn-success';}if(c)c.style.display=on?'inline-flex':'none';}
function clr(ids){ids.forEach(id=>{if($(id))$(id).value='';});}

// طرف حساب
function resetContact(){ec='';clr(['contact-name-input','contact-mobile-input','contact-national-input','contact-economic-input','contact-reg-input','contact-postal-input','contact-address-input']);if($('contact-entity-type'))$('contact-entity-type').value='natural';if($('contact-role-input'))$('contact-role-input').value='customer';if($('contact-project-mode'))$('contact-project-mode').value='single';handleContactEntityChange();btn('contact-save-btn','contact-edit-cancel-btn',false,'➕ ثبت طرف حساب','💾 ذخیره اصلاحات');}
window.cancelContactEdit=resetContact;
window.editContact=function(id){const c=getMyContacts().find(x=>x.id===id);if(!c)return;ec=id;const v={'contact-entity-type':c.entity_type||'natural','contact-name-input':c.name||'','contact-role-input':c.role||'customer','contact-mobile-input':c.mobile||'','contact-national-input':c.national_id||'','contact-economic-input':c.economic_code||'','contact-reg-input':c.reg_number||'','contact-postal-input':c.postal_code||'','contact-address-input':c.address||'','contact-project-mode':c.project_mode||'single'};Object.keys(v).forEach(k=>{if($(k))$(k).value=v[k];});if(c.entity_type==='natural'&&$('contact-prefix-select'))$('contact-prefix-select').value=String(c.name||'').startsWith('فروشگاه')?'فروشگاه':'آقا/خانم';handleContactEntityChange();btn('contact-save-btn','contact-edit-cancel-btn',true,'','💾 ذخیره اصلاحات');$('contact-name-input')?.scrollIntoView({behavior:'smooth',block:'center'});};
window.commitSaveContact=function(){if(!requireWrite()||!currentUser)return;const type=$('contact-entity-type').value,raw=$('contact-name-input').value,prefix=type==='natural'?$('contact-prefix-select')?.value:'';if(!raw.trim()){alert('نام طرف حساب الزامی است.');return;}const p={entity_type:type,name:formatEntityName(raw,type,prefix),role:$('contact-role-input').value,mobile:$('contact-mobile-input').value||'',national_id:$('contact-national-input').value||'',economic_code:type==='natural'?'':$('contact-economic-input').value||'',reg_number:type==='natural'?'':$('contact-reg-input').value||'',postal_code:$('contact-postal-input').value||'',address:$('contact-address-input').value||'',project_mode:$('contact-project-mode').value||'single'};if(p.national_id&&getMyContacts().some(x=>x.id!==ec&&x.national_id===p.national_id)){alert('این شناسه/کد ملی قبلاً برای طرف حساب دیگری ثبت شده است.');return;}if(ec){const c=datastore.contacts.find(x=>x.id===ec&&x.ownerUserId===currentUser.id);if(!c)return;Object.assign(c,p);if(!Array.isArray(c.projects))c.projects=[];alert('طرف حساب اصلاح شد.');}else datastore.contacts.push({id:'C_'+Date.now(),ownerUserId:currentUser.id,...p,balance:0,projects:[]});saveDatastore();resetContact();refreshAllSurfaces();};
const dc=window.deleteContact;window.deleteContact=function(id){
  const sales=getMyInvoices().some(i=>i.contactId===id);
  const buys=(datastore.purchases||[]).some(p=>p.ownerUserId===currentUser?.id&&p.supplierId===id);
  const chqs=getMyCheques().some(q=>q.contactId===id);
  const pays=typeof getMyPayments==='function'&&getMyPayments().some(p=>p.contactId===id);
  if(sales||buys||chqs||pays){alert('این طرف حساب در اسناد مالی استفاده شده و برای حفظ سابقه قابل حذف نیست. ابتدا اسناد مرتبط را حذف یا به طرف حساب دیگری منتقل کنید.');return;}
  if(ec===id)resetContact();return dc(id);
};
const rc=window.renderContacts;window.renderContacts=function(){rc();document.querySelectorAll('#contacts-ledger-table-body tr').forEach(tr=>{const del=tr.querySelector('button.btn-danger');if(!del)return;const m=(del.getAttribute('onclick')||'').match(/deleteContact\('([^']+)'\)/);if(!m)return;const id=m[1],cell=del.parentElement;if(!cell.querySelector('.edit-contact')){const b=document.createElement('button');b.className='btn btn-secondary btn-inline edit-contact';b.style.cssText='padding:4px 8px;font-size:12px;min-height:30px;margin-left:5px';b.textContent='✏️ اصلاح';b.onclick=()=>editContact(id);cell.insertBefore(b,del);}});};

// کالا/خدمت
function resetProduct(){ep='';clr(['prod-code-input','prod-name-input','prod-spec-input','prod-internal-id-input','prod-category-input','prod-barcode-input']);if($('prod-type-input'))$('prod-type-input').value='good';if($('prod-min-stock-input'))$('prod-min-stock-input').value='0';if($('prod-unit-input'))$('prod-unit-input').value='عدد';if($('prod-buy-input'))$('prod-buy-input').value='0';if($('prod-sale-input'))$('prod-sale-input').value='0';btn('product-save-btn','product-edit-cancel-btn',false,'➕ ثبت کالا','💾 ذخیره اصلاحات');}
window.cancelProductEdit=resetProduct;
window.editProduct=function(id){const p=getMyProducts().find(x=>x.id===id);if(!p)return;ep=id;const v={'prod-code-input':p.code||'','prod-name-input':p.name||'','prod-spec-input':p.spec||'','prod-unit-input':p.unit||'عدد','prod-buy-input':fmt(p.buy_price),'prod-sale-input':fmt(p.sale_price),'prod-internal-id-input':p.internal_id||'','prod-type-input':p.type||'good','prod-category-input':p.category||'','prod-barcode-input':p.barcode||'','prod-min-stock-input':p.minStock||0};Object.keys(v).forEach(k=>{if($(k))$(k).value=v[k];});btn('product-save-btn','product-edit-cancel-btn',true,'','💾 ذخیره اصلاحات');};
window.commitSaveProduct=function(){if(!requireWrite()||!currentUser)return;const name=$('prod-name-input').value.trim();if(!name){alert('عنوان کالا الزامی است.');return;}const p={code:$('prod-code-input').value||String(getMyProducts().length+1),name,spec:$('prod-spec-input').value||'',unit:$('prod-unit-input').value||'عدد',buy_price:parseFormattedNumber($('prod-buy-input').value),sale_price:parseFormattedNumber($('prod-sale-input').value),internal_id:$('prod-internal-id-input').value||'',type:$('prod-type-input')?.value||'good',category:$('prod-category-input')?.value||'',barcode:$('prod-barcode-input')?.value||'',minStock:Math.max(0,parseFormattedNumber($('prod-min-stock-input')?.value||0))};if(getMyProducts().some(x=>x.id!==ep&&String(x.code||'')===String(p.code))){alert('کد کالا/خدمت تکراری است.');return;}if(ep){const x=datastore.products.find(x=>x.id===ep&&x.ownerUserId===currentUser.id);if(!x)return;Object.assign(x,p);alert('کالا/خدمت اصلاح شد.');}else datastore.products.push({id:'P_'+Date.now(),ownerUserId:currentUser.id,...p,stock:0});saveDatastore();resetProduct();refreshAllSurfaces();};
const dp=window.deleteProduct;window.deleteProduct=function(id){
  const sales=getMyInvoices().some(i=>(i.items||[]).some(it=>it.prodId===id));
  const buys=(datastore.purchases||[]).some(p=>p.ownerUserId===currentUser?.id&&(p.items||[]).some(it=>it.prodId===id));
  if(sales||buys){alert('این کالا/خدمت در فاکتور استفاده شده و برای حفظ سابقه قابل حذف نیست. ابتدا اسناد مرتبط را اصلاح یا حذف کنید.');return;}
  if(ep===id)resetProduct();return dp(id);
};
const rp=window.renderProducts;window.renderProducts=function(){rp();document.querySelectorAll('#products-catalog-table-body tr').forEach(tr=>{const del=tr.querySelector('button.btn-danger');if(!del)return;const m=(del.getAttribute('onclick')||'').match(/deleteProduct\('([^']+)'\)/);if(!m)return;const id=m[1],cell=del.parentElement;if(!cell.querySelector('.edit-product')){const b=document.createElement('button');b.className='btn btn-secondary btn-inline edit-product';b.style.cssText='padding:4px 8px;font-size:12px;min-height:30px;margin-left:5px';b.textContent='✏️ اصلاح';b.onclick=()=>editProduct(id);cell.insertBefore(b,del);}});};

// چک
function resetCheque(){eq='';clr(['chq-sayad-input','chq-bank-input','chq-amount-input','chq-due-input']);if($('chq-direction-input'))$('chq-direction-input').value='inbound';if($('chq-status-input'))$('chq-status-input').value='registered';btn('cheque-save-btn','cheque-edit-cancel-btn',false,'➕ ثبت چک','💾 ذخیره اصلاحات');}
window.cancelChequeEdit=resetCheque;
window.editCheque=function(id){const q=getMyCheques().find(x=>x.id===id);if(!q)return;if(q.status&&q.status!=='registered')return alert('چک تعیین‌تکلیف‌شده قابل بازنویسی نیست؛ اصلاح باید با رویداد/رکورد اصلاحی انجام شود.');eq=id;const v={'chq-direction-input':q.direction||'inbound','chq-contact-select':q.contactId||'','chq-sayad-input':q.sayad_id||'','chq-bank-input':q.bank||'','chq-amount-input':fmt(q.amount),'chq-due-input':q.due_date||'','chq-status-input':q.status||'registered'};Object.keys(v).forEach(k=>{if($(k))$(k).value=v[k];});btn('cheque-save-btn','cheque-edit-cancel-btn',true,'','💾 ذخیره اصلاحات');switchView('view-cheques');};
window.commitSaveCheque=async function(){
  if(!requireWrite()||!currentUser)return;
  // ADR-018: وضعیت از فرم خوانده نمی‌شود. چک همیشه registered متولد می‌شود و
  // تغییر وضعیت فقط از تابع سرور (`finora_cheque_transition`) انجام می‌شود.
  // نسخهٔ قبلی این dropdown را مستقیم در datastore می‌نوشت و ماشین حالت را
  // دور می‌زد (گیت G10-w/v).
  const s=$('chq-contact-select');
  const amount=parseFormattedNumber($('chq-amount-input').value);
  const sayad=$('chq-sayad-input').value.trim();
  const adp=window.FinoraChequeAdapter;
  if(!adp){alert('آداپتر چک بارگذاری نشده است.');return;}
  let base;
  try{
    base=adp.initialChequeRecord({
      direction:$('chq-direction-input').value,contactId:s?.value||'',
      contactName:s?.options[s.selectedIndex]?.text||'',sayad_id:sayad,
      bank:$('chq-bank-input').value||'',amount,due_date:$('chq-due-input').value||''});
  }catch(e){alert(e.message);return;}
  const companyId=getMySettings().default_company_id||getMyCompanies()[0]?.id||'';
  const p={...base,companyId};
  if(getMyCheques().some(x=>x.id!==eq&&String(x.sayad_id||'')===sayad)){alert('شناسهٔ صیادی تکراری است.');return;}
  let needsServerRegistration=null;
  if(eq){
    const q=datastore.cheques.find(x=>x.id===eq&&x.ownerUserId===currentUser.id);
    if(!q)return;
    if(!adp.isChequeEditable(q))return alert('چک دارای سند حسابداری یا تعیین‌تکلیف‌شده قابل بازنویسی نیست؛ ابتدا باید از گردش مجاز سند استفاده شود.');
    Object.assign(q,adp.applyEditableFields(q,p));
    if(!q.journalVoucherId)needsServerRegistration=q; // retry امن و idempotent پس از شکست قبلی
    alert('چک اصلاح شد.');
  }else{
    const created={id:'CHQ_'+Date.now(),ownerUserId:currentUser.id,...p};
    datastore.cheques.push(created);
    needsServerRegistration=created;
  }
  if(needsServerRegistration){
    try{
      await jeRegisterChequeDraft(needsServerRegistration);
      window.__finoraChequeDraftError='';
    }catch(e){
      window.__finoraChequeDraftError=String(e.message||e);
      alert('چک در فهرست ثبت شد، اما سند حسابداری موقت از سرور تأیید نشد: '+String(e.message||e));
    }
  }
  saveDatastore();resetCheque();refreshAllSurfaces();
};
// تغییر وضعیت چک — فقط از سرور. تابع همگام نیست و نتیجهٔ سرور منبع حقیقت است.
window.changeChequeStatus=async function(id,toStatus,reason){
  if(!requireWrite()||!currentUser)return false;
  const adp=window.FinoraChequeAdapter;
  if(!adp){alert('آداپتر چک بارگذاری نشده است.');return false;}
  const q=getMyCheques().find(x=>x.id===id);
  if(!q)return false;
  const from=q.status||'registered';
  const actorId=currentUser.id;
  const orgId=currentUser.organizationId||null;
  const sameContext=()=>!!currentUser&&currentUser.id===actorId&&(currentUser.organizationId||null)===orgId;
  let res;
  try{
    if(typeof jeFlushPendingWrites!=='function')
      throw new Error('دروازهٔ ذخیرهٔ تغییرات معلق در دسترس نیست؛ وضعیت چک تغییر نکرد.');
    const flushed=await jeFlushPendingWrites();
    if(flushed!==true)throw new Error('ذخیرهٔ تغییرات معلق تأیید نشد؛ وضعیت چک تغییر نکرد.');
    if(!sameContext())throw new Error('سازمان فعال هنگام ذخیره تغییر کرد؛ انتقال چک اجرا نشد.');
    res=await adp.changeChequeStatus(id,toStatus,{from,direction:q.direction,reason,occurredAt:getJalaliNumeric()});
  }catch(e){
    alert('تغییر وضعیت انجام نشد: '+String(e.message||e));
    return false;
  }
  if(!sameContext()){
    alert('سرور انتقال چک را ثبت کرد، اما سازمان فعال تغییر کرده است. برای بررسی نتیجه به سازمان قبلی برگردید و صفحه را تازه‌سازی کنید؛ انتقال را دوباره اجرا نکنید.');
    return res;
  }
  const confirmedStatus=(res&&(res.toStatus||res.to||res.status))||toStatus;
  const voucherId=(res&&res.voucherId)||'';
  const appendLocalEvent=()=>{
    if(!Array.isArray(datastore.chequeEvents))datastore.chequeEvents=[];
    datastore.chequeEvents.push({id:'CHEV_'+Date.now(),ownerUserId:actorId,chequeId:id,
      fromStatus:from,toStatus:confirmedStatus,reason:reason||'',at:getJalaliNumeric(),voucherId});
  };
  let readbackSucceeded=false;
  try{
    if(!sameContext())throw new Error('سازمان فعال پس از ثبت انتقال تغییر کرد.');
    if(typeof pullAll!=='function')throw new Error('بازخوانی داده‌های سرور در دسترس نیست.');
    await pullAll();
    readbackSucceeded=true;
    if(!sameContext())throw new Error('سازمان فعال هنگام بازخوانی تغییر کرد.');
    const serverCheque=getMyCheques().find(x=>x.id===id);
    if(!serverCheque||String(serverCheque.status||'')!==String(confirmedStatus))
      throw new Error('وضعیت تأییدشدهٔ چک در snapshot سرور دیده نشد.');
    appendLocalEvent();
    refreshAllSurfaces();
    if(typeof renderJournal==='function')renderJournal();
    return res;
  }catch(e){
    if(sameContext()&&!readbackSucceeded){
      // RPC succeeded; keep only an in-memory mirror. Never schedule a generic write.
      const localCheque=getMyCheques().find(x=>x.id===id)||q;
      if(!localCheque.status||String(localCheque.status)===String(from))
        localCheque.status=confirmedStatus;
      if(voucherId&&!localCheque.journalVoucherId)localCheque.journalVoucherId=voucherId;
      appendLocalEvent();
      try{refreshAllSurfaces();}catch(refreshError){console.error('cheque surface refresh failed',refreshError);}
    }else if(sameContext()&&readbackSucceeded){
      // A fresh server snapshot exists but did not confirm the requested state; never overwrite it.
      try{refreshAllSurfaces();}catch(refreshError){console.error('cheque surface refresh failed',refreshError);}
      try{if(typeof renderJournal==='function')renderJournal();}catch(renderError){console.error('journal refresh failed',renderError);}
    }
    const detail=sameContext()?String(e.message||e):'سازمان فعال در این فاصله تغییر کرده است.';
    alert('سرور انتقال را ثبت کرد، اما بازخوانی وضعیت/دفترکل کامل نشد. صفحه را تازه‌سازی کنید؛ انتقال را دوباره اجرا نکنید. '+detail);
    return res;
  }
};
window.deleteCheque=function(id){if(!requireWrite())return;const q=getMyCheques().find(x=>x.id===id);if(!q)return;const adp=window.FinoraChequeAdapter;if(!adp||!adp.isChequeEditable(q))return alert('چک تعیین‌تکلیف‌شده برای حفظ سابقه قابل حذف نیست؛ چکی که سند حسابداری موقت/قطعی دارد نیز قابل حذف نیست.');if(!confirm('این چک ثبت‌شده حذف شود؟'))return;if(eq===id)resetCheque();datastore.cheques=datastore.cheques.filter(x=>!(x.id===id&&x.ownerUserId===currentUser.id));saveDatastore();refreshAllSurfaces();};
function chequeStatusLabel(status){return status==='cleared'?'وصول / پرداخت شده':status==='bounced'?'برگشتی / ناموفق':status==='cancelled'?'باطل شده':status==='deposited'?'خوابانده شده':status==='settled'?'تسویه‌شده':status==='endorsed'?'واگذارشده':status==='returned'?'عودت‌شده':status==='redeposited'?'وصول مجدد':status==='registered'?'در جریان':'—';}

// دکمه‌های رویداد چک — هر دکمه فقط اگر سرور آن انتقال را مجاز بداند نشان داده
// می‌شود (ADR-018). لیست انتقال‌ها آینهٔ گراف سرور است، نه حدس رابط کاربری.
const CHEQUE_NEXT = {
  registered: ['deposited', 'cleared', 'endorsed', 'cancelled'],
  deposited: ['cleared', 'bounced', 'cancelled'],
  bounced: ['returned', 'redeposited'],
  redeposited: ['cleared', 'bounced'],
  cleared: ['settled'],
  endorsed: ['cleared', 'bounced'],
};
const CHEQUE_EVENT_LABEL = {
  deposited: '🏦 خواباندن', cleared: '✅ وصول', bounced: '↩️ برگشت',
  returned: '📤 عودت به مشتری', redeposited: '🔁 وصول مجدد',
  settled: '🏁 تسویه', endorsed: '🤝 واگذاری', cancelled: '🚫 ابطال',
};
// این انتقال‌ها بی دلیل پذیرفته نمی‌شوند (سرور هم همین را می‌خواهد)
const CHEQUE_NEEDS_REASON = ['bounced', 'cancelled', 'returned', 'redeposited'];

function chequeEventButtons(q){
  const adp = window.FinoraChequeAdapter;
  if(!adp) return '';
  const next = CHEQUE_NEXT[q.status || 'registered'] || [];
  return next.filter(to => adp.canChangeStatus(q.status || 'registered', to, q.direction))
    .map(to => `<button class="btn btn-secondary btn-inline" onclick="requestChequeEvent('${q.id}','${to}')">${CHEQUE_EVENT_LABEL[to] || to}</button>`)
    .join(' ');
}

window.requestChequeEvent = async function(id, to){
  if(!requireWrite() || !currentUser) return;
  const q = getMyCheques().find(x => x.id === id);
  if(!q) return;
  let reason = null;
  if(CHEQUE_NEEDS_REASON.includes(to)){
    reason = prompt('دلیل «' + (CHEQUE_EVENT_LABEL[to] || to) + '» را بنویسید (اجباری):', '');
    if(reason === null) return;                       // کاربر انصراف داد
    reason = String(reason).trim();
    if(!reason) return alert('این رویداد بدون دلیل ثبت نمی‌شود.');
  }
  try{
    await window.changeChequeStatus(id, to, reason);
    if(typeof renderChequeHistory === 'function') Promise.resolve(renderChequeHistory(id)).catch(() => {});
  }catch(e){ /* changeChequeStatus خودش پیام می‌دهد */ }
};

// نشانگر «سند موقت» روی چک (فاز ۳): چک تازه سند موقت دارد و تا قطعی‌سازی
// اثر رسمی ندارد. برچسب باید چشمی باشد، نه فقط در جزئیات.
function chequeDraftBadge(q){
 const v=q.journalVoucherId?getMyJournalVouchers().find(x=>x.id===q.journalVoucherId):null;
 if(!v)return q.status==='registered'?' <span class="badge badge-warning" title="این چک هنوز سند حسابداری ندارد">بدون سند</span>':'';
 if(['draft','submitted','reviewed'].includes(v.status))
  return ' <span class="badge badge-warning" title="سند موقت است و در ماندهٔ رسمی شمرده نمی‌شود">سند موقت</span>';
 return '';
}
window.renderCheques=function(){const tb=$('cheques-ledger-table-body'),list=getMyCheques();if(!tb)return;tb.innerHTML=list.length?list.map(q=>`<tr><td>${q.direction==='inbound'?'دریافتی':'پرداختی'}</td><td>${esc(q.contactName||'—')}</td><td>${esc(q.bank)} - ${esc(q.sayad_id)}</td><td>${fmt(q.amount)}</td><td>${esc(q.due_date)}</td><td>${esc(chequeStatusLabel(q.status))}${chequeDraftBadge(q)}</td><td><button class="btn btn-secondary btn-inline" onclick="openChequeHistory('${q.id}')">🕘 تاریخچه</button> ${q.status==='registered'?`<button class="btn btn-secondary btn-inline" onclick="editCheque('${q.id}')">✏️ اصلاح</button> <button class="btn btn-danger btn-inline" onclick="deleteCheque('${q.id}')">حذف</button>`:''} ${chequeEventButtons(q)}</td></tr>`).join(''):'<tr><td colspan="7" style="text-align:center;padding:20px">چکی ثبت نشده است.</td></tr>';};
// تاریخچه: منبع حقیقت جدول سرور است، نه آینهٔ محلی.
// آینهٔ محلی (datastore.chequeEvents) فقط بازتاب لحظه‌ای است و با رویدادهای
// ثبت‌شده در دستگاه دیگر هم‌گام نمی‌شود؛ پس اگر اتصال باشد از سرور می‌خوانیم.
window.renderChequeHistory = async function(id){
  const q = getMyCheques().find(x => x.id === id);
  const box = $('cheque-history-body');
  if(!box || !q) return;
  const row = (e) => `<div class="mini-row"><span>${esc(chequeStatusLabel(e.from_status || e.fromStatus))} → ${esc(chequeStatusLabel(e.to_status || e.toStatus))}</span><span>${esc(e.reason || '—')}</span><span style="color:var(--text-muted)">${esc(e.created_at || e.at || '')}</span></div>`;
  box.innerHTML = '<div style="color:var(--text-muted);padding:8px">در حال خواندن…</div>';
  const mirror = (datastore.chequeEvents || []).filter(e => e.chequeId === id);
  let server = null;
  try{
    if(typeof sb !== 'undefined' && sb && typeof sb.from === 'function'){
      const {data, error} = await sb.from('finora_cheque_events')
        .select('from_status,to_status,reason,created_at')
        .eq('cheque_id', id)
        .order('created_at', {ascending: true});
      if(!error) server = data || [];
    }
  }catch(e){ /* پایین‌تر صادقانه اعلام می‌شود */ }
  const list = server && server.length ? server : mirror;
  const source = server && server.length
    ? 'منبع: سرور'
    : (server ? 'سرور: بدون رویداد' : 'سرور در دسترس نیست — نمایش از نسخهٔ محلی');
  box.innerHTML = (list.length ? list.map(row).join('') : '<div style="color:var(--text-muted);padding:8px">رویدادی ثبت نشده است.</div>')
    + `<div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border);font-size:11px;color:var(--text-muted)">${esc(source)}</div>`;
};
window.openChequeHistory = function(id){
  const q = getMyCheques().find(x => x.id === id);
  if(!q) return;
  if(!$('cheque-history-modal')) return;
  $('cheque-history-title').textContent = 'تاریخچهٔ چک ' + (q.sayad_id || '');
  Promise.resolve(window.renderChequeHistory(id)).catch(() => {});
  $('cheque-history-modal').classList.add('active');
};
window.closeChequeHistory = function(){ if($('cheque-history-modal')) $('cheque-history-modal').classList.remove('active'); };


// هزینه/درآمد
function refreshExpenseProjects(){
  const cs=$('trx-contact-select'),ps=$('trx-project-select');if(!cs||!ps)return;
  const prev=ps.value,c=getMyContacts().find(x=>x.id===cs.value),projects=Array.isArray(c?.projects)?c.projects:[];
  const opts=[];projects.forEach(p=>{opts.push({id:p.id,name:p.name});(p.subprojects||[]).forEach(s=>opts.push({id:s.id,name:(p.name+' / '+s.name)}));});
  ps.innerHTML='<option value="">بدون پروژه</option>'+opts.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name)+'</option>').join('');
  if([...ps.options].some(o=>o.value===prev))ps.value=prev;
}
function refreshExpenseContacts(){
  const s=$('trx-contact-select');if(!s)return;const prev=s.value;
  s.innerHTML='<option value="">بدون طرف حساب</option>'+getMyContacts().map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name)+'</option>').join('');
  if([...s.options].some(o=>o.value===prev))s.value=prev;refreshExpenseProjects();
}
window.refreshExpenseProjects=refreshExpenseProjects;
function resetExpense(){ee='';clr(['trx-amount-input','trx-desc-input']);if($('trx-contact-select'))$('trx-contact-select').value='';refreshExpenseProjects();btn('expense-save-btn','expense-edit-cancel-btn',false,'➕ ثبت سند','💾 ذخیره اصلاحات');}
window.cancelExpenseEdit=resetExpense;
window.editExpense=function(id){const e=getMyExpenses().find(x=>x.id===id);if(!e)return;ee=id;refreshExpenseContacts();$('trx-kind-input').value=e.kind;$('trx-category-input').value=e.category;$('trx-contact-select').value=e.contactId||'';refreshExpenseProjects();$('trx-project-select').value=e.projectId||'';$('trx-amount-input').value=fmt(e.amount);$('trx-desc-input').value=e.desc||'';btn('expense-save-btn','expense-edit-cancel-btn',true,'','💾 ذخیره اصلاحات');switchView('view-expenses');};
window.commitSaveExpense=function(){if(!requireWrite()||!currentUser)return;const amount=parseFormattedNumber($('trx-amount-input').value);if(amount<=0){alert('مبلغ معتبر نیست.');return;}const contactId=$('trx-contact-select')?.value||'',contact=getMyContacts().find(x=>x.id===contactId),projectId=$('trx-project-select')?.value||'',companyId=getMySettings().default_company_id||getMyCompanies()[0]?.id||'';const p={kind:$('trx-kind-input').value,category:$('trx-category-input').value,companyId,contactId,contactName:contact?.name||'',projectId,amount,desc:$('trx-desc-input').value||''};if(ee){const e=datastore.expenses.find(x=>x.id===ee&&x.ownerUserId===currentUser.id);if(!e)return;if(typeof jeGuardSourceMutation==='function'){try{jeGuardSourceMutation(e,'هزینه/درآمد');}catch(err){alert(err.message);return;}}Object.assign(e,p);alert('سند اصلاح شد.');}else{
    // قرارداد مرحلهٔ ۳: ثبت = پیش‌نویس + سند **موقت** با تأیید سرور.
    // این تعریف، تعریف هم‌نام در expenses.js را سایه می‌اندازد (بارگذاری دیرتر)،
    // پس اصلاح باید همین‌جا باشد؛ وگرنه اصلاح آن فایل در زمان اجرا بی‌اثر است.
    const rec={id:'TRX_'+Date.now(),ownerUserId:currentUser.id,...p,date:getJalaliNumeric()};
    if(typeof window.expensePersistDraft!=='function'){alert('مسیر ثبت هزینه/درآمد بارگذاری نشده است.');return;}
    void window.expensePersistDraft(rec).then(saved=>{
      alert('هزینه/درآمد به‌صورت پیش‌نویس ذخیره شد (سند موقت '+(saved.journalVoucherId||'')+'). برای ثبت قطعی، از «مدیریت اسناد» قطعی‌سازی کنید.');
      resetExpense();refreshAllSurfaces();
    }).catch(err=>{alert('رکورد ثبت نشد: '+String((err&&err.message)||err));refreshAllSurfaces();});
    return;
  }
  saveDatastore();resetExpense();refreshAllSurfaces();};
window.deleteExpense=async function(id){
  if(!requireWrite())return;
  const source=getMyExpenses().find(x=>x.id===id);
  if(typeof jeGuardSourceMutation==='function'){try{jeGuardSourceMutation(source,'هزینه/درآمد');}catch(e){alert(e.message);return;}}
  if(typeof finoraDeleteCapability==='function'&&!finoraDeleteCapability())return finoraRefuseUnauthorizedDelete('هزینه/درآمد');
  if(!confirm('این سند و سند حسابداری وابسته‌اش حذف شود؟'))return;
  const r=await window.FinoraSourceDelete.remove(source?.kind==='income'?'income':'expense',id,source?.companyId||'');
  if(!r.ok){alert(window.FinoraSourceDelete.explain(r));return;}
  if(ee===id)resetExpense();
  datastore.expenses=datastore.expenses.filter(x=>!(x.id===id&&x.ownerUserId===currentUser.id));
  if(typeof window.FinoraSourceDelete.resync==='function')await window.FinoraSourceDelete.resync();
  else saveDatastore();
};
window.renderExpenses=function(){const tb=$('expenses-ledger-table-body'),list=getMyExpenses();if(!tb)return;refreshExpenseContacts();const projectName=e=>{const c=getMyContacts().find(x=>x.id===e.contactId);for(const p of (c?.projects||[])){if(p.id===e.projectId)return p.name;const s=(p.subprojects||[]).find(x=>x.id===e.projectId);if(s)return p.name+' / '+s.name;}return e.projectId?'پروژه حذف/تغییر یافته':'—';};tb.innerHTML=list.length?list.map(e=>`<tr><td>${esc(e.kind)}</td><td>${esc(e.category)}</td><td>${esc(e.contactName||'—')}</td><td>${esc(projectName(e))}</td><td>${esc(e.desc)}</td><td>${fmt(e.amount)}</td><td><button class="btn btn-secondary btn-inline" onclick="editExpense('${e.id}')">✏️ اصلاح</button> <button class="btn btn-danger btn-inline" onclick="deleteExpense('${e.id}')">حذف</button></td></tr>`).join(''):'<tr><td colspan="7" style="text-align:center;padding:20px">موردی ثبت نشده است.</td></tr>';};

// فاکتور فروش: حذف در کنار ویرایش/چاپ
window.deleteInvoice=async function(id){
  const source=getMyInvoices().find(x=>x.id===id);
  if(typeof invoiceDocumentStatus==='function'&&(!source||!['draft','operational'].includes(invoiceDocumentStatus(source)))){alert('حذف مستقیم اسناد قطعی یا قدیمی مجاز نیست؛ از مدیریت اسناد استفاده کنید.');return;}
  if(typeof jeGuardSourceMutation==='function'){try{jeGuardSourceMutation(source,'فاکتور فروش');}catch(e){alert(e.message);return;}}
  if(typeof getMyPayments==='function'&&getMyPayments().some(p=>p.invoiceType==='sale'&&p.invoiceId===id)){alert('برای این فاکتور دریافت ثبت شده است؛ برای حفظ سابقه مالی ابتدا تخصیص دریافت را اصلاح کنید.');return;}
  if(!requireWrite())return;
  if(typeof finoraDeleteCapability==='function'&&!finoraDeleteCapability())return finoraRefuseUnauthorizedDelete('فاکتور');
  if(!confirm('این فاکتور و سند وابسته‌اش حذف شود؟'))return;
  const r=await window.FinoraSourceDelete.remove('invoice',id,source?.companyId||'');
  if(!r.ok){alert(window.FinoraSourceDelete.explain(r));return;}
  // پس از تأیید سرور، آینهٔ محلی به‌روز می‌شود؛ حسابرسی را سرور نوشته است.
  datastore.invoices=datastore.invoices.filter(x=>!(x.id===id&&x.ownerUserId===currentUser.id));
  if(typeof window.FinoraSourceDelete.resync==='function')await window.FinoraSourceDelete.resync();
  else saveDatastore();
};
const ri=window.renderInvoices;window.renderInvoices=function(){ri();document.querySelectorAll('#invoice-archive-table-body tr').forEach(tr=>{const edit=tr.querySelector('button[onclick^="editInvoice"]');if(!edit)return;const m=(edit.getAttribute('onclick')||'').match(/editInvoice\('([^']+)'\)/);if(!m)return;const cell=tr.lastElementChild;if(cell&&!cell.querySelector('.delete-invoice')){const b=document.createElement('button');b.className='btn btn-danger btn-inline delete-invoice';b.style.cssText='padding:4px 8px;font-size:12px;min-height:30px';b.textContent='حذف';b.onclick=()=>deleteInvoice(m[1]);cell.appendChild(b);}});};
try{if(currentUser)refreshAllSurfaces();}catch(e){console.error('crud init',e);}
})();
// ============================================================================
// F02 (سمت رابط) — حذف سند دارای سند وابسته فقط از سرور.
//
// چرا: پیش‌تر حذف فاکتور/هزینه در خود مرورگر انجام می‌شد و سند دفتری و
// ردیف‌های وابسته دست‌نخورده در پایگاه‌داده می‌ماندند (یا برعکس). حالا:
//   ۱) قابلیت «حذف» در رابط سنجیده می‌شود (تجربهٔ کاربر)؛
//   ۲) تصمیم نهایی و حذف اتمیک در سرور انجام می‌شود
//      (`finora_delete_source_with_dependents`)؛
//   ۳) اگر سرور رد کند، **هیچ چیز** در رابط حذف نمی‌شود و هیچ رکورد حسابرسی
//      ساختگی ساخته نمی‌شود؛ پیام همان کد سرور است؛
//   ۴) پس از موفقیت، وضعیت از خود سرور بازخوانی می‌شود (نه از حافظهٔ مرورگر).
// ============================================================================
window.FinoraSourceDelete = (function () {
  const COLLECTION_OF = {invoice: 'invoices', sale: 'invoices', purchase: 'purchases',
    payment: 'payments', receipt: 'payments', expense: 'expenses', income: 'expenses'};
  function rpc() { return (typeof sb !== 'undefined' && sb && sb.rpc) ? sb.rpc.bind(sb) : null; }
  // حذف از سرور؛ نتیجه همیشه صریح است: {ok:true,...} یا {ok:false,code}
  async function remove(entity, id, companyId) {
    const collection = COLLECTION_OF[String(entity || '').toLowerCase()] || '';
    if (!collection) return {ok: false, code: 'FINORA_SOURCE_TYPE_INVALID'};
    const call = rpc();
    if (!call) return {ok: false, code: 'FINORA_SERVER_UNAVAILABLE'};
    try {
      const {data, error} = await call('finora_delete_source_with_dependents',
        {p_collection: collection, p_id: id, p_company: companyId || null});
      if (error) {
        // PostgREST کد SQLSTATE را در `code` و متن پایدار FINORA_* را در
        // `message` می‌گذارد؛ برای کاربر، متن پایدار گویاست نه SQLSTATE.
        const text = String(error.message || '');
        const stable = text.match(/FINORA_[A-Z_]+/);
        const fallback = String(error.code || 'FINORA_DELETE_FAILED');
        return {ok: false, code: stable ? stable[0] : fallback, message: text};
      }
      return Object.assign({ok: true}, data || {});
    } catch (e) {
      const known = (String(e && e.message || e).match(/FINORA_[A-Z_]+/) || ['FINORA_NETWORK'])[0];
      return {ok: false, code: known, message: String(e && e.message || e)};
    }
  }
  const MESSAGES = {
    FINORA_SOURCE_POSTED_IMMUTABLE: 'این سند سند حسابداری قطعی دارد و برای حفظ سابقه قابل حذف نیست.',
    FINORA_SOURCE_NOT_FOUND: 'این سند پیدا نشد یا دسترسی حذف آن را ندارید.',
    FINORA_DELETE_FORBIDDEN: 'برای حذف این سند دسترسی «حذف» لازم است؛ از مدیر سازمان درخواست شود.',
    FINORA_SOURCE_COMPANY_MISMATCH: 'این سند به شرکت جاری تعلق ندارد.',
    FINORA_LICENSE_REQUIRED: 'اشتراک فعال لازم است.',
    FINORA_AUTH_REQUIRED: 'نشست شما معتبر نیست؛ دوباره وارد شوید.',
    FINORA_SERVER_UNAVAILABLE: 'ارتباط با سرور برقرار نشد؛ چیزی حذف نشد.'
  };
  function explain(result) {
    return MESSAGES[result.code] || ('حذف انجام نشد (' + result.code + ').');
  }
  // پس از موفقیت: بازخوانی از سرور تا رابط آینهٔ واقعیت باشد.
  async function resync() {
    try { if (typeof pullAll === 'function') await pullAll({}); } catch (_) {}
    try { if (typeof refreshAllSurfaces === 'function') refreshAllSurfaces(); } catch (_) {}
  }
  return {remove, explain, resync, COLLECTION_OF};
})();
