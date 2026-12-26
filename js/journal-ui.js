/* Phase 3 / P0 — journal UI */
function ensureJournalView(){
 if(document.getElementById('view-journal'))return;const s=document.createElement('section');s.id='view-journal';s.className='view-pane';s.innerHTML=`<div class="af-head"><div><h1>اسناد حسابداری</h1><p>ثبت دوبل، ابعاد تحلیلی، قطعی‌سازی و برگشت اسناد</p></div></div>
 <div class="card" data-finora-task="new"><h3>ثبت سند حسابداری</h3><div class="form-row"><div class="form-group"><label>شماره سند</label><input id="je-number" class="form-control" placeholder="خودکار"></div><div class="form-group"><label>تاریخ</label><input id="je-date" class="form-control"></div><div class="form-group"><label>نوع سند</label><select id="je-voucher-type" class="form-control" onchange="jeToggleAdjustmentFields()"><option value="manual">عادی</option><option value="adjustment">اصلاحی</option><option value="opening">افتتاحیه</option><option value="closing">اختتامیه</option></select></div><div class="form-group"><label>مرجع</label><input id="je-reference" class="form-control" placeholder="شماره فاکتور/قرارداد/نامه"></div></div>
 <div id="je-adjustment-fields" class="form-row" style="display:none"><div class="form-group" style="flex:1"><label>دلیل سند تعدیلی خارج از دوره</label><input id="je-adjustment-reason" class="form-control" maxlength="1000" placeholder="دلیل مستند و قابل حسابرسی"></div><small class="af-hint">سند تعدیلی خارج از دوره فقط پس از بازبینی مستقل و تأیید بازبین قابل قطعی‌سازی است.</small></div><div class="form-row"><div class="form-group" style="flex:1"><label>شرح سند</label><input id="je-desc" class="form-control"></div></div><div id="je-lines"></div>
 <div id="je-totals" class="af-hint" style="margin:10px 0;font-weight:700"></div><input type="hidden" id="je-edit-voucher-id" value=""><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-secondary" onclick="jeAddRow()">＋ آرتیکل</button><button id="je-save-draft-button" class="btn btn-success" onclick="jeSaveManual()">ثبت پیش‌نویس</button><button id="je-cancel-edit-button" class="btn btn-secondary" onclick="jeClearManualForm()" style="display:none">انصراف از ویرایش</button></div></div>
 <div class="card no-print" id="je-queues">
<h3>صف کار سند</h3>
<p class="af-hint">این صف‌ها وضعیت اسناد منتظر بازبینی، قطعی‌سازی و بازگشت برای اصلاح را نشان می‌دهند. تنظیم اجباری بودن بازبینی در سطح هر شرکت اعمال می‌شود.</p>
<div style="display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">
 <div>
  <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px"><b>منتظر بازبینی</b><span class="badge badge-warning" id="je-review-count">۰</span></div>
  <div class="table-responsive"><table><thead><tr><th>شماره</th><th>تاریخ رسمی</th><th>شرح</th><th>مبلغ</th><th>عملیات</th></tr></thead><tbody id="je-review-queue"><tr><td colspan="5" class="af-empty">چیزی در صف نیست.</td></tr></tbody></table></div>
 </div>
 <div>
  <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px"><b>منتظر قطعی‌سازی</b><span class="badge badge-warning" id="je-finalize-count">۰</span></div>
  <div class="table-responsive"><table><thead><tr><th>شماره</th><th>تاریخ رسمی</th><th>شرح</th><th>مبلغ</th><th>عملیات</th></tr></thead><tbody id="je-finalize-queue"><tr><td colspan="5" class="af-empty">چیزی در صف نیست.</td></tr></tbody></table></div>
 </div>
 <div>
  <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px"><b>اسناد ردشده</b><span class="badge badge-warning" id="je-rejected-count">۰</span></div>
  <div class="table-responsive"><table><thead><tr><th>شماره</th><th>تاریخ رسمی</th><th>شرح</th><th>مبلغ</th><th>عملیات</th></tr></thead><tbody id="je-rejected-queue"><tr><td colspan="5" class="af-empty">چیزی در صف نیست.</td></tr></tbody></table></div>
 </div>
</div>
</div>
<div class="card" data-finora-task="register"><h3>فهرست اسناد حسابداری</h3><div class="table-responsive"><table><thead><tr><th>شماره</th><th>تاریخ رسمی</th><th>نوع</th><th>مرجع</th><th>شرح</th><th>وضعیت</th><th>بدهکار</th><th>بستانکار</th><th>منبع</th><th>عملیات</th></tr></thead><tbody id="je-vouchers"></tbody></table></div></div>
 <div class="card" data-finora-task="documents"><h3>مدیریت اسناد — فروش، خرید، دریافت و پرداخت</h3>
 <p class="af-hint">«اصلاح» همان سند را در فرم اصلی باز می‌کند. هنگام ذخیره، سابقه حسابداری به‌صورت قابل‌ردیابی حفظ می‌شود؛ بازکردن یا انصراف هیچ ثبت جدیدی ایجاد نمی‌کند. دریافت/پرداختِ دارای تخصیص به فاکتور یا چک، ابتدا نیازمند تطبیق مستقل است. ابطال فقط ثبت نرم‌افزاری را خنثی می‌کند و تراکنش واقعی بانکی را برگشت نمی‌دهد.</p>
 <label for="document-status-filter">نمایش وضعیت</label> <select id="document-status-filter" class="form-control" style="max-width:200px" onchange="renderDocumentManagement()"><option value="all">همه</option><option value="draft">پیش‌نویس</option><option value="posted">قطعی</option><option value="reversed">ابطال/برگشت‌شده</option><option value="legacy_review">قدیمی و نیازمند تطبیق</option></select>
 <div class="table-responsive"><table><thead><tr><th>شماره</th><th>تاریخ</th><th>شرکت</th><th>طرف حساب</th><th>مبلغ</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody id="finora-document-management-body"></tbody></table></div><h4 style="margin:16px 0 8px">فاکتورهای خرید — مدیریت وضعیت حسابداری</h4><div class="table-responsive"><table><thead><tr><th>شماره</th><th>تاریخ</th><th>تأمین‌کننده</th><th>مبلغ</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody id="finora-purchase-document-management-body"></tbody></table></div>
 <h4 style="margin:16px 0 8px">دریافت و پرداخت — مدیریت ثبت‌های حسابداری</h4>
 <div class="table-responsive"><table><thead><tr><th>تاریخ</th><th>نوع</th><th>طرف حساب</th><th>مبلغ</th><th>مرجع</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody id="finora-treasury-document-management-body"></tbody></table></div></div>
 <div class="card" data-finora-task="trial"><h3>تراز آزمایشی</h3><div class="table-responsive"><table><thead><tr><th>کد</th><th>حساب</th><th>بدهکار</th><th>بستانکار</th><th>مانده</th></tr></thead><tbody id="je-trial"></tbody></table></div></div>`;const main=document.querySelector('.main-surface'),p=document.getElementById('printable-invoice');p?main.insertBefore(s,p):main.appendChild(s);
}
function jeAccountOptions(){return getMyAccounts().filter(x=>x.postingAllowed&&x.active!==false).map(x=>'<option value="'+x.id+'">'+esc(x.code)+' — '+esc(x.title)+'</option>').join('')}
function jeAddRow(seed={}){
 const box=document.getElementById('je-lines');if(!box)return;const row=document.createElement('div');row.className='form-row je-line';row.innerHTML='<div class="form-group"><label>جستجوی حساب</label><input class="form-control je-account-search" placeholder="کد یا نام حساب" oninput="jeFilterAccounts(this)"><select class="form-control je-account" onchange="jeRenderDims(this.closest(\'.je-line\'))"><option value="">انتخاب حساب</option>'+jeAccountOptions()+'</select></div><div class="form-group"><label>بدهکار</label><input class="form-control je-debit" inputmode="decimal" oninput="jeUpdateTotals()"></div><div class="form-group"><label>بستانکار</label><input class="form-control je-credit" inputmode="decimal" oninput="jeUpdateTotals()"></div><div class="form-group"><label>شرح</label><input class="form-control je-line-desc"></div><div style="display:flex;gap:4px;align-items:end"><button type="button" class="btn btn-secondary btn-inline" title="کپی ردیف" onclick="jeCopyRow(this)">⧉</button><button type="button" class="btn btn-danger btn-inline" title="حذف ردیف" onclick="jeRemoveRow(this)">×</button></div><div class="je-dims" style="width:100%"></div>';box.appendChild(row);
 row.querySelector('.je-account').value=seed.accountId||'';row.querySelector('.je-debit').value=seed.debit||'';row.querySelector('.je-credit').value=seed.credit||'';row.querySelector('.je-line-desc').value=seed.description||'';jeRenderDims(row);(seed.dimensions||[]).forEach(d=>{const el=row.querySelector('.je-dim[data-type="'+d.dimensionTypeId+'"]');if(el)el.value=d.dimensionValueId||''});jeUpdateTotals();return row;
}
function jeFilterAccounts(input){const q=String(input.value||'').trim().toLowerCase(),sel=input.closest('.je-line')?.querySelector('.je-account');if(!sel)return;[...sel.options].forEach((o,i)=>{if(i===0){o.hidden=false;return}o.hidden=!!q&&!o.text.toLowerCase().includes(q)})}
function jeRenderDims(row){
 const aid=row.querySelector('.je-account').value,box=row.querySelector('.je-dims'),rules=jeRulesForAccount(aid).filter(x=>x.applicability!=='unavailable');box.innerHTML=rules.map(r=>{const t=getMyDimensionTypes().find(x=>x.id===r.dimensionTypeId),vals=t?afResolvedValues(t).filter(v=>v.postable!==false):[];return t?'<label style="display:inline-block;margin:5px 8px">'+esc(t.title)+(r.applicability==='required'?' *':'')+' <select class="form-control je-dim" data-type="'+t.id+'" style="min-width:180px"><option value="">— انتخاب —</option>'+vals.map(v=>'<option value="'+v.id+'">'+esc(v.title||v.name)+'</option>').join('')+'</select></label>':''}).join('');
}
function jeToggleAdjustmentFields(){const type=document.getElementById('je-voucher-type')?.value,box=document.getElementById('je-adjustment-fields');if(box)box.style.display=type==='adjustment'?'flex':'none'}
function jeCollectRows(){return[...document.querySelectorAll('#je-lines .je-line')].map(r=>({accountId:r.querySelector('.je-account').value,debit:parseFormattedNumber(r.querySelector('.je-debit').value),credit:parseFormattedNumber(r.querySelector('.je-credit').value),description:r.querySelector('.je-line-desc').value,dimensions:[...r.querySelectorAll('.je-dim')].filter(x=>x.value).map(x=>({dimensionTypeId:x.dataset.type,dimensionValueId:x.value}))}))}
function jeUpdateTotals(){const rows=jeCollectRows(),d=rows.reduce((s,x)=>s+(Number(x.debit)||0),0),c=rows.reduce((s,x)=>s+(Number(x.credit)||0),0),diff=d-c,box=document.getElementById('je-totals');if(box)box.textContent='جمع بدهکار: '+d.toLocaleString('fa-IR')+' | جمع بستانکار: '+c.toLocaleString('fa-IR')+' | اختلاف: '+Math.abs(diff).toLocaleString('fa-IR')+(d>0&&Math.abs(diff)<0.0001?' ✓ تراز':'')}
function jeRemoveRow(btn){const rows=document.querySelectorAll('#je-lines .je-line');if(rows.length<=2)return alert('سند باید حداقل دو آرتیکل داشته باشد.');btn.closest('.je-line').remove();jeUpdateTotals()}
function jeCopyRow(btn){const row=btn.closest('.je-line'),seed={accountId:row.querySelector('.je-account').value,debit:row.querySelector('.je-debit').value,credit:row.querySelector('.je-credit').value,description:row.querySelector('.je-line-desc').value,dimensions:[...row.querySelectorAll('.je-dim')].filter(x=>x.value).map(x=>({dimensionTypeId:x.dataset.type,dimensionValueId:x.value}))};jeAddRow(seed)}
function jeClearManualForm(){['je-number','je-reference','je-desc','je-edit-voucher-id','je-adjustment-reason'].forEach(id=>{const e=document.getElementById(id);if(e)e.value=''});const type=document.getElementById('je-voucher-type');if(type)type.value='manual';jeToggleAdjustmentFields();const box=document.getElementById('je-lines');if(box)box.innerHTML='';const btn=document.getElementById('je-save-draft-button');if(btn)btn.textContent='ثبت پیش‌نویس';const cancel=document.getElementById('je-cancel-edit-button');if(cancel)cancel.style.display='none';jeAddRow();jeAddRow();jeUpdateTotals()}
function jeLoadDraftUi(id){
 try{
  const {voucher:v,lines}=jeVoucherDraftInput(id);
  if(v.status!=='draft'||v.sourceType!=='manual'||v.sourceId)throw new Error('این سند موقت از نوع قابل‌ویرایش دستی نیست.');
  const values=[['je-edit-voucher-id',v.id],['je-number',v.number],['je-date',v.date],['je-voucher-type',v.voucherType],['je-reference',v.reference||''],['je-desc',v.description||'']];
  values.forEach(([name,value])=>{const el=document.getElementById(name);if(el)el.value=value});
  const reason=document.getElementById('je-adjustment-reason');if(reason)reason.value=v.adjustmentReason||'';jeToggleAdjustmentFields();
  const box=document.getElementById('je-lines');if(box)box.innerHTML='';
  lines.forEach(l=>jeAddRow(l));
  const btn=document.getElementById('je-save-draft-button');if(btn)btn.textContent='ذخیره اصلاحات سند موقت';
  const cancel=document.getElementById('je-cancel-edit-button');if(cancel)cancel.style.display='inline-flex';
  jeUpdateTotals();document.getElementById('je-lines')?.scrollIntoView({block:'nearest'});
 }catch(e){alert(e.message)}
}
async function jeReturnToDraftUi(id){
 const why=prompt('دلیل بازگردانی سند قطعی به پیش‌نویس (فقط حالت آزمون):','اصلاح سند در دوره پایلوت');
 if(why===null)return false;
 if(!String(why).trim()){alert('دلیل اصلاح الزامی است.');return false;}
 if(!confirm('در حالت آزمون، وضعیت همین سند با snapshot ممیزی به پیش‌نویس بازمی‌گردد و وضعیت سند مبدأ نیز بازنشانی می‌شود. ادامه؟'))return false;
 try{
  if(typeof window.finoraTestModeState!=='function')throw new Error('وضعیت حالت آزمون از سرور قابل خواندن نیست.');
  const testMode=await window.finoraTestModeState();
  if(!testMode||testMode.known!==true)throw new Error('وضعیت حالت آزمون نامعلوم است؛ بازگشایی انجام نشد.');
  if(testMode.enabled!==true)throw new Error('بازگشایی مستقیم فقط در حالت آزمون مجاز است؛ برای اصلاح عادی از برگشت سروری و کپی به پیش‌نویس استفاده کنید.');
  const engine=window.FinoraPostingEngine;
  if(!engine||typeof engine.returnVoucherToDraft!=='function')throw new Error('دروازهٔ سرور برای بازگشایی سند در دسترس نیست.');
  const out=await engine.returnVoucherToDraft(id,why);
  if(!out||out.ok!==true||out.to!=='draft')throw new Error('سرور بازگشایی سند را تأیید نکرد.');
  if(typeof pullAll==='function')await pullAll();
  refreshAllSurfaces();
  alert('سند در حالت آزمون به پیش‌نویس بازگشت؛ snapshot ممیزی حفظ شد.');
  return true;
 }catch(e){alert('بازگشایی انجام نشد: '+String(e.persian||e.message||e));return false;}
}
function jeCancelPostedUi(id){
 const why=prompt('دلیل ابطال سند قطعی:','ابطال سند در دوره پایلوت');
 if(why===null)return false;
 if(!String(why).trim()){alert('دلیل ابطال الزامی است.');return false;}
 if(!confirm('درخواست برگشت به سرور ارسال شود و سابقهٔ سند حفظ گردد؟'))return false;
 return jeTransitionUi(id,'reverse',why);
}
function jeSaveManual(){try{const voucherType=document.getElementById('je-voucher-type').value,adjustmentReason=String(document.getElementById('je-adjustment-reason')?.value||'').trim();if(voucherType==='adjustment'&&!adjustmentReason)throw new Error('برای سند تعدیلی، دلیل مستند الزامی است.');const input={number:document.getElementById('je-number').value,date:document.getElementById('je-date').value||getJalaliNumeric(),voucherType,isAdjustment:voucherType==='adjustment',adjustmentReason,reference:document.getElementById('je-reference').value,description:document.getElementById('je-desc').value,lines:jeCollectRows()};const editId=document.getElementById('je-edit-voucher-id')?.value;const v=editId?jeUpdateDraft(editId,input):jeCreateDraft(input);alert('پیش‌نویس سند '+v.number+' ذخیره شد.');jeClearManualForm();renderJournal()}catch(e){alert(e.message)}}
function jePostUi(id){return jeTransitionUi(id,'submit','برای بازبینی')}
function jeReverseUi(id){const why=prompt('علت برگشت سند:','اصلاح ثبت');if(why===null)return false;if(!String(why).trim()){alert('دلیل برگشت الزامی است.');return false;}return jeTransitionUi(id,'reverse',why)}
function jeCopyVoucherUi(id){try{const v=jeCopyVoucherToDraft(id,getJalaliNumeric());alert('کپی سند به پیش‌نویس '+v.number+' ایجاد شد.');renderJournal()}catch(e){alert(e.message)}}
async function jeDeleteUi(id){
 const voucher=getMyJournalVouchers().find(v=>v.id===id);
 if(!voucher||!jeWorkflowManagedVoucher(voucher)||String(voucher.sourceType||'manual')!=='manual'){
  alert('فقط پیش‌نویس دستیِ بدون سند منبع از این مسیر حذف می‌شود؛ سندهای منبع را از ماژول خودشان مدیریت کنید.');
  return false;
 }
 const why=prompt('دلیل حذف پیش‌نویس:');
 if(why===null)return false;
 if(!String(why).trim()){alert('دلیل حذف الزامی است.');return false;}
 if(!confirm('فقط سند پیش از قطعی‌سازی حذف می‌شود؛ رویداد حذف در ممیزی ثبت خواهد شد. ادامه؟'))return false;
 try{
  if(typeof jeFlushPendingWrites!=='function')throw new Error('دروازهٔ همگام‌سازی سرور آماده نیست؛ حذف انجام نشد.');
  await jeFlushPendingWrites();
  const engine=window.FinoraPostingEngine;
  if(!engine||typeof engine.deleteVoucher!=='function')throw new Error('دروازهٔ سرور برای حذف ممیزی‌شده در دسترس نیست.');
  const out=await engine.deleteVoucher(id,why);
  if(!out||out.ok!==true||out.deleted!==id)throw new Error('سرور حذف سند را تأیید نکرد.');
  if(typeof pullAll==='function')await pullAll();
  refreshAllSurfaces();
  alert('پیش‌نویس حذف شد؛ رویداد حذف در ممیزی حفظ شد.');
  return true;
 }catch(e){alert('حذف انجام نشد: '+String(e.persian||e.message||e));return false;}
}
function jeStatusLabel(v){return({draft:'پیش‌نویس',submitted:'در انتظار بازبینی',reviewed:'بازبینی‌شده',rejected:'ردشده',posted:'قطعی',reversed:'برگشت‌شده'})[v]||v}
function jeTypeLabel(v){return({manual:'عادی',adjustment:'اصلاحی',opening:'افتتاحیه',closing:'اختتامیه',copy:'کپی',reversal:'برگشت'})[v]||v||'عادی'}
// ── صف‌های بازبینی و قطعی‌سازی (فاز ۲ ادامه) ────────────────────────────────
// صف از وضعیت سند پاسخ می‌دهد: submitted ⇒ منتظر بازبینی، reviewed ⇒ منتظر
// قطعی‌سازی. اقدام‌ها از همان دروازهٔ سرور (finora_voucher_transition) می‌گذرند؛
// کلاینت هیچ وضعیتی را خودش عوض نمی‌کند.
// شرکت فعال: هر سه منبع ممکن است در مسیرهای boot هنوز نباشند (پوسته پیش از
// بارگذاری تنظیمات رندر می‌شود). بی‌قید صدا زدن getMySettings کل نما را با
// ReferenceError می‌اندازد — همان چیزی که آزمون مرورگر گرفت.
function jeQueueCompanyId(){
 try{
  if(typeof dashboardCompanyId==='function'){const c=dashboardCompanyId();if(c)return c}
 }catch(e){}
 try{
  if(typeof getMySettings==='function'){const s=getMySettings();if(s&&s.default_company_id)return s.default_company_id}
 }catch(e){}
 return '';
}
// تاریخ رسمی سند = روز قطعی‌سازی. تاریخ صدور حفظ می‌شود و وقتی با تاریخ رسمی
// فرق دارد، زیرش نشان داده می‌شود. پنهان‌کردن این تفاوت یعنی کاربر نمی‌فهمد چرا
// سند در دوره‌ای است که انتظار ندارد.
function jeDateCell(v){
 const official=String(v.officialDate||v.date||'');
 const issue=String(v.issueDate||'');
 if(!issue||issue===official)return esc(official||'—');
 return '<span title="تاریخ صدور">'+esc(official||'—')+'</span>'+
   '<div style="font-size:10px;color:var(--text-muted)">صدور: '+esc(issue)+'</div>';
}

function jeWorkflowManagedVoucher(v){
 const type=String(v?.sourceType||'manual');
 const sourceId=String(v?.sourceId||'');
 const isReversal=v?.isReversal===true||v?.isReversal==='true';
 if(type==='manual')return !sourceId&&v?.voucherType!=='reversal'&&!isReversal;
 if(type==='cheque_event')return v?.voucherType==='cheque'&&sourceId.endsWith(':registration')&&!isReversal;
 return type==='reversal'&&v.voucherType==='reversal'&&isReversal&&!!sourceId;
}
function jeQueueRows(status, action, actionLabel, options={}){
 const companyId=jeQueueCompanyId();
 const rows=getMyJournalVouchers().filter(v=>jeWorkflowManagedVoucher(v)&&(!companyId||v.companyId===companyId)&&v.status===status);
 if(!rows.length)return {html:'<tr><td colspan="5" class="af-empty">چیزی در صف نیست.</td></tr>',count:0};
 // بدون هندلر inline: شناسه و اقدام در data-* می‌نشینند و یک شنوندهٔ واگذارشده
 // آن‌ها را می‌خواند. هندلر inline پویا با سیاست CSP سازگار نیست.
 return {count:rows.length,html:rows.map(v=>'<tr data-voucher="'+esc(v.id)+'"><td>'+esc(v.number||v.draftNumber||'—')+
  '</td><td>'+jeDateCell(v)+'</td><td>'+esc(v.description||'—')+
  '</td><td>'+Number(v.totalDebit||0).toLocaleString('fa-IR')+
  '</td><td><button class="btn btn-success btn-inline" data-je-queue-action="'+action+'" data-je-queue-id="'+esc(v.id)+'">'+actionLabel+'</button> '+
  (options.showReturn?'<button class="btn btn-secondary btn-inline" data-je-queue-action="return_to_draft" data-je-queue-id="'+esc(v.id)+'">پس‌گرفتن</button> ':'')+
  (options.showReject===false?'':'<button class="btn btn-danger btn-inline" data-je-queue-action="reject" data-je-queue-id="'+esc(v.id)+'">رد</button>')+
  '</td></tr>').join('')};
}
// شنوندهٔ واگذارشده: یک‌بار نصب می‌شود، برای هر دو صف کار می‌کند.
function jeInstallQueueDelegation(){
 if(jeInstallQueueDelegation.done)return;jeInstallQueueDelegation.done=true;
 document.addEventListener('click',function(ev){
  const btn=ev.target instanceof Element?ev.target.closest('[data-je-queue-action]'):null;
  if(!btn)return;
  const id=btn.getAttribute('data-je-queue-id'),action=btn.getAttribute('data-je-queue-action');
  if(action==='review')jeReviewUi(id);
  else if(action==='finalize')jeFinalizeUi(id);
  else if(action==='reject')jeRejectUi(id);
  else if(action==='return_to_draft')jeReturnRejectedToDraftUi(id);
 });
}
function renderJournalQueues(){
 if(!currentUser)return;
 jeInstallQueueDelegation();
 const review=jeQueueRows('submitted','review','تأیید بازبینی',{showReturn:true});
 const finalize=jeQueueRows('reviewed','finalize','قطعی‌سازی');
 const rejected=jeQueueRows('rejected','return_to_draft','بازگشت به پیش‌نویس',{showReject:false});
 const rb=document.getElementById('je-review-queue'),fb=document.getElementById('je-finalize-queue'),xb=document.getElementById('je-rejected-queue');
 if(rb)rb.innerHTML=review.html;if(fb)fb.innerHTML=finalize.html;if(xb)xb.innerHTML=rejected.html;
 const rc=document.getElementById('je-review-count'),fc=document.getElementById('je-finalize-count'),xc=document.getElementById('je-rejected-count');
 if(rc)rc.textContent=Number(review.count).toLocaleString('fa-IR');
 if(fc)fc.textContent=Number(finalize.count).toLocaleString('fa-IR');
 if(xc)xc.textContent=Number(rejected.count).toLocaleString('fa-IR');
}
// اقدام‌های صف. اگر مسیر سرور در دسترس نباشد، صریح خطا می‌دهد — نه نوشتن محلی.
// قبل از انتقال وضعیت، هر ذخیرهٔ debounce‌شده باید روی سرور تأیید شود؛
// وگرنه کلیک سریع پس از «ثبت پیش‌نویس» می‌تواند RPC را پیش از رسیدن سند اجرا کند.
async function jeFlushPendingWrites(timeoutMs=15000){
 if(typeof runSync!=='function'||typeof syncPending==='undefined'||typeof syncRunning==='undefined')
  throw new Error('دروازهٔ همگام‌سازی سرور آماده نیست؛ وضعیت سند تغییر نکرد.');
 const deadline=Date.now()+timeoutMs;
 const pause=()=>new Promise(resolve=>setTimeout(resolve,25));
 while(syncRunning&&Date.now()<deadline)await pause();
 if(syncPending&&!syncRunning){
  if(typeof syncTimer!=='undefined')clearTimeout(syncTimer);
  const flushed=await runSync();
  if(flushed!==true||syncLastError)throw new Error('ذخیرهٔ پیش‌نویس روی سرور ناموفق بود؛ انتقال وضعیت انجام نشد.');
 }
 while((syncRunning||syncPending)&&Date.now()<deadline)await pause();
 if(syncRunning||syncPending||syncLastError)
  throw new Error('ذخیرهٔ پیش‌نویس روی سرور تأیید نشد؛ انتقال وضعیت انجام نشد.');
 const remaining=computeDiff();
 if(remaining.up.length||remaining.del.length)
  throw new Error('همهٔ تغییرات پیش‌نویس روی سرور تأیید نشد؛ انتقال وضعیت انجام نشد.');
 return true;
}
async function jeTransitionUi(voucherId,action,reason){
 if(!voucherId){alert('شناسهٔ سند نامعتبر است.');return false;}
 if(typeof jeServerTransition!=='function'){
  alert('دروازهٔ سرور گردش سند در دسترس نیست؛ وضعیت محلی تغییر داده نشد.');
  return false;
 }
 const actorId=currentUser?.id||null;
 const orgId=currentUser?.organizationId||null;
 const sameContext=()=>!!currentUser&&currentUser.id===actorId&&(currentUser.organizationId||null)===orgId;
 if(typeof pullAll!=='function'){
  alert('بازخوانی داده‌های سرور در دسترس نیست؛ انتقال سند اجرا نشد.');
  return false;
 }
 let result;
 try{
  await jeFlushPendingWrites();
  if(!sameContext())throw new Error('سازمان فعال هنگام ذخیره تغییر کرد؛ انتقال سند اجرا نشد.');
  result=await jeServerTransition(voucherId,action,reason);
  if(!result||result.ok!==true)throw new Error('سرور انتقال وضعیت را تأیید نکرد.');
 }catch(e){
  const detail=sameContext()?String(e.persian||e.message||e):'سازمان فعال هنگام ذخیره تغییر کرد؛ انتقال سند اجرا نشد.';
  alert('اقدام توسط سرور انجام نشد: '+detail);
  return false;
 }
 if(!sameContext()){
  alert('سرور انتقال سند را ثبت کرد، اما سازمان فعال تغییر کرده است. برای بررسی نتیجه به سازمان قبلی برگردید و صفحه را تازه‌سازی کنید؛ انتقال را دوباره اجرا نکنید.');
  return true;
 }
 try{
  if(!sameContext())throw new Error('سازمان فعال پس از ثبت انتقال تغییر کرد.');
  await pullAll();
  if(!sameContext())throw new Error('سازمان فعال هنگام بازخوانی تغییر کرد.');
  refreshAllSurfaces();
  if(typeof renderJournal==='function')renderJournal();
  return true;
 }catch(e){
  const detail=sameContext()?String(e.message||e):'سازمان فعال هنگام بازخوانی تغییر کرد.';
  alert('سرور اقدام را تأیید کرد، اما تازه‌سازی داده‌ها ناموفق بود. پیش از تکرار، صفحه را تازه‌سازی کنید. '+detail);
  return false;
 }
}
window.jeSubmitUi=function(id){return jeTransitionUi(id,'submit','برای بازبینی')};
window.jeReviewUi=function(id){return jeTransitionUi(id,'review','بازبینی شد')};
window.jeFinalizeUi=function(id){return jeTransitionUi(id,'finalize','')};
window.jeRejectUi=function(id){const r=prompt('دلیل رد سند:');if(r===null)return false;if(!String(r).trim()){alert('دلیل رد الزامی است.');return false;}return jeTransitionUi(id,'reject',r)};
window.jeReturnRejectedToDraftUi=function(id){const r=prompt('دلیل بازگشت سند به پیش‌نویس:');if(r===null)return false;if(!String(r).trim()){alert('دلیل بازگشت الزامی است.');return false;}return jeTransitionUi(id,'return_to_draft',r)};
// ── حالت آزمون: بنر از سرور خوانده می‌شود (فاز ۵) ──────────────────────────
// پرچم در سرور است، نه در localStorage. نسخهٔ قبلی پرچم محلی را می‌خواند؛
// هر کسی با کنسول مرورگر می‌توانست روشنش کند و هیچ نوشتنی سنجیده نمی‌شد.
// اگر وضعیت در دسترس نباشد، بنر «نامعلوم» نشان داده می‌شود — ندانستن با
// خاموش‌بودن یکی نیست.
function renderTestModeBanner(){
 const slot=document.getElementById('finora-test-mode-slot');if(!slot)return;
 if(typeof window.finoraPaintTestMode==='function'){window.finoraPaintTestMode();return;}
 slot.innerHTML='';
}
window.finoraRenderTestModeBanner=renderTestModeBanner;
function renderJournal(){
 ensureJournalView();
 renderJournalQueues();
 renderTestModeBanner();
 if(!currentUser)return;
 if(typeof afEnsureAccountingP0Compatibility==='function')afEnsureAccountingP0Compatibility();
 jeEnsureDefaultProfiles();
 const body=document.getElementById('je-vouchers');
 const vs=getMyJournalVouchers().slice().sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
 if(body)body.innerHTML=vs.length?vs.map(v=>{
  const workflow=jeWorkflowManagedVoucher(v);
  const type=String(v.sourceType||'manual');
  const manual=type==='manual'&&!String(v.sourceId||'')&&v.voucherType!=='reversal';
  let actions='';
  if(workflow&&v.status==='draft'){
   actions+='<button class="btn btn-success btn-inline" onclick="jeSubmitUi(\''+v.id+'\')">ارسال برای بازبینی</button> ';
   if(manual){
    actions+='<button class="btn btn-secondary btn-inline" onclick="jeLoadDraftUi(\''+v.id+'\')">ویرایش موقت</button> ';
    actions+='<button class="btn btn-danger btn-inline" onclick="jeDeleteUi(\''+v.id+'\')">حذف موقت</button> ';
   }
  }else if(workflow&&v.status==='posted'&&manual){
   actions+='<button class="btn btn-secondary btn-inline" onclick="jeReturnToDraftUi(\''+v.id+'\')">بازگشایی آزمون</button> ';
   actions+='<button class="btn btn-danger btn-inline" onclick="jeCancelPostedUi(\''+v.id+'\')">ابطال</button> ';
  }
  if(!workflow)actions+='<span class="af-hint">مدیریت از ماژول سند منبع</span> ';
  actions+='<button class="btn btn-secondary btn-inline" onclick="jeCopyVoucherUi(\''+v.id+'\')">کپی</button>';
  return '<tr data-voucher="'+esc(v.id)+'"><td>'+esc(v.number)+'</td><td>'+jeDateCell(v)+'</td><td>'+esc(jeTypeLabel(v.voucherType))+'</td><td>'+esc(v.reference||'—')+'</td><td>'+esc(v.description)+'</td><td>'+esc(jeStatusLabel(v.status))+'</td><td>'+Number(v.totalDebit).toLocaleString('fa-IR')+'</td><td>'+Number(v.totalCredit).toLocaleString('fa-IR')+'</td><td>'+esc(v.sourceType||'manual')+'</td><td>'+actions+'</td></tr>';
 }).join(''):'<tr><td colspan="10" class="af-empty">سندی ثبت نشده است.</td></tr>';
 const tb=document.getElementById('je-trial'),rows=jeTrialBalance();
 if(tb)tb.innerHTML=rows.length?rows.map(x=>'<tr><td>'+esc(x.code)+'</td><td>'+esc(x.title)+'</td><td>'+x.debit.toLocaleString('fa-IR')+'</td><td>'+x.credit.toLocaleString('fa-IR')+'</td><td>'+x.balance.toLocaleString('fa-IR')+'</td></tr>').join(''):'<tr><td colspan="5" class="af-empty">گردشی وجود ندارد.</td></tr>';
 const d=document.getElementById('je-date');if(d&&!d.value)d.value=getJalaliNumeric();
 if(!document.querySelector('#je-lines .je-line')){jeAddRow();jeAddRow()}
 jeUpdateTotals();
 if(typeof renderDocumentManagement==='function')renderDocumentManagement();
}
document.addEventListener('DOMContentLoaded',ensureJournalView);
