let editingCompanyId='';
const COMPANY_ACTIVITY_LABELS={trading:'بازرگانی',service:'خدماتی',manufacturing:'تولیدی',contracting:'پیمانکاری',retail:'فروشگاهی',distribution:'پخش',nonprofit:'غیرانتفاعی',professional:'خدمات حرفه‌ای'};
const COMPANY_LEGAL_FORM_LABELS={natural_person:'شخص حقیقی',private_joint_stock:'سهامی خاص',public_joint_stock:'سهامی عام',limited_liability:'با مسئولیت محدود',general_partnership:'تضامنی',relative_partnership:'نسبی',mixed_non_stock:'مختلط غیرسهامی',mixed_stock:'مختلط سهامی',cooperative:'تعاونی',noncommercial_institution:'مؤسسه غیرتجاری',other:'سایر / نامشخص'};
const COMPANY_SECTOR_LABELS={private:'خصوصی',cooperative:'تعاونی',public_non_government:'عمومی غیردولتی',government:'دولتی / حکومتی',other:'سایر'};
function handleCompanyOrganizationRoleChange(){const role=document.getElementById('company-organization-role')?.value||'standalone',box=document.getElementById('company-parent-box'),sel=document.getElementById('company-parent-id');if(box)box.style.display=role==='subsidiary'?'':'none';if(sel){const current=sel.value,editing=editingCompanyId;sel.innerHTML='<option value="">— انتخاب شرکت مادر —</option>'+getMyCompanies().filter(c=>c.id!==editing&&(c.organizationRole==='holding_parent'||c.organizationRole==='standalone')).map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name)+'</option>').join('');if([...sel.options].some(o=>o.value===current))sel.value=current;}}
function handleCompanyEntityTypeChange(){
  const entity=document.getElementById('company-entity-type'),sectorBox=document.getElementById('company-sector-box'),legalBox=document.getElementById('company-legal-form-box'),orgBox=document.getElementById('company-organization-box'),parentBox=document.getElementById('company-parent-box'),registrationBox=document.getElementById('company-registration-box'),sector=document.getElementById('company-sector'),legal=document.getElementById('company-legal-form'),orgRole=document.getElementById('company-organization-role'),parent=document.getElementById('company-parent-id'),reg=document.getElementById('company-reg-input'),nameLabel=document.getElementById('company-name-label'),nationalLabel=document.getElementById('company-national-label');
  const isLegal=(entity?.value||'legal')==='legal';
  if(sectorBox)sectorBox.style.display=isLegal?'':'none';if(legalBox)legalBox.style.display=isLegal?'':'none';if(orgBox)orgBox.style.display=isLegal?'':'none';if(registrationBox)registrationBox.style.display=isLegal?'':'none';
  if(nameLabel)nameLabel.textContent=isLegal?'نام شرکت / مؤسسه':'نام شخص / کسب‌وکار فردی';if(nationalLabel)nationalLabel.textContent=isLegal?'شناسه ملی':'کد ملی';
  if(!isLegal){if(sector)sector.value='private';if(legal)legal.value='natural_person';if(orgRole)orgRole.value='standalone';if(parent)parent.value='';if(parentBox)parentBox.style.display='none';if(reg)reg.value='';}
  else{if(legal&&(!legal.value||legal.value==='natural_person'))legal.value='limited_liability';handleCompanyOrganizationRoleChange();}
}
function companyLegalSummary(c){
  if((c.entity_type||'legal')==='natural')return 'حقیقی / کسب‌وکار فردی';
  const sector=COMPANY_SECTOR_LABELS[c.organizationSector||'private']||'خصوصی',form=COMPANY_LEGAL_FORM_LABELS[c.legalForm||'other']||'سایر / نامشخص';
  return sector+' · '+form;
}

// Form-action state: required input, actual changes, and write permission are distinct.
let companyEditBaseline='';
const COMPANY_FORM_FIELDS=['company-entity-type','company-sector','company-legal-form','company-organization-role','company-parent-id','company-activity-type','company-accounting-template','company-name-input','company-phone-input','company-national-input','company-economic-input','company-reg-input','company-postal-input','company-address-input','company-footer-input'];
function companyFormSnapshot(){
  return JSON.stringify(COMPANY_FORM_FIELDS.map(id=>document.getElementById(id)?.value??''));
}
function updateCompanyFormAction(){
  const button=document.getElementById('company-save-btn');
  if(!button)return;
  const hasName=!!document.getElementById('company-name-input')?.value.trim();
  const role=document.getElementById('company-organization-role')?.value;
  const isSubsidiary=document.getElementById('company-entity-type')?.value==='legal'&&role==='subsidiary';
  const valid=hasName&&(!isSubsidiary||!!document.getElementById('company-parent-id')?.value);
  const changed=!editingCompanyId||companyFormSnapshot()!==companyEditBaseline;
  const writeAllowed=typeof canWrite==='function'&&canWrite();
  button.disabled=!(valid&&changed&&writeAllowed);
  button.style.opacity=button.disabled?'0.45':'1';
  button.style.cursor=button.disabled?'not-allowed':'pointer';
  button.title=!writeAllowed?'امکان ثبت یا اصلاح شرکت وجود ندارد؛ وضعیت اشتراک سازمان فعال را بررسی کنید.':button.disabled?(editingCompanyId&&!changed?'ابتدا اطلاعات شرکت را تغییر دهید':'نام شرکت و سایر فیلدهای الزامی را تکمیل کنید'):'';
}
function installCompanyFormActionState(){
  const button=document.getElementById('company-save-btn');
  if(!button||button.dataset.actionStateBound)return;
  button.dataset.actionStateBound='1';
  const form=button.closest('.accordion-item')||button.parentElement;
  form?.addEventListener('input',updateCompanyFormAction);
  form?.addEventListener('change',updateCompanyFormAction);
  updateCompanyFormAction();
}
function resetCompanyForm(){
  editingCompanyId='';
  ['company-name-input','company-phone-input','company-national-input','company-economic-input','company-reg-input','company-postal-input','company-address-input','company-footer-input'].forEach(id=>{
    const el=document.getElementById(id);if(el)el.value='';
  });
  const entity=document.getElementById('company-entity-type');if(entity)entity.value='legal';
  const sector=document.getElementById('company-sector');if(sector)sector.value='private';
  const legal=document.getElementById('company-legal-form');if(legal)legal.value='limited_liability';
  handleCompanyEntityTypeChange();const orgRole=document.getElementById('company-organization-role');if(orgRole)orgRole.value='standalone';const parent=document.getElementById('company-parent-id');if(parent)parent.value='';handleCompanyOrganizationRoleChange();
  const activity=document.getElementById('company-activity-type');if(activity)activity.value='trading';
  const template=document.getElementById('company-accounting-template');if(template){template.value='recommended';template.disabled=false;}
  const saveBtn=document.getElementById('company-save-btn');
  if(saveBtn){saveBtn.innerHTML='➕ ثبت شرکت جدید';saveBtn.className='btn btn-success';}
  const cancelBtn=document.getElementById('company-edit-cancel-btn');if(cancelBtn)cancelBtn.style.display='none';
  companyEditBaseline='';updateCompanyFormAction();
}

// Pages dispatches DOM elements safely; read the data attribute inside the handler.
function editCompanyFromButton(button){editCompany(button.dataset.companyId);}
function editCompany(id){
  if(!currentUser)return;
  const comp=getMyCompanies().find(c=>c.id===id);
  if(!comp)return;
  editingCompanyId=id;
  // The company editor is inside a collapsed accordion. Make it visible on edit.
  const editor=document.getElementById('company-save-btn')?.closest('.accordion-item');
  if(editor)editor.classList.add('open');
  const values={'company-entity-type':comp.entity_type||'legal','company-sector':comp.organizationSector||'private','company-legal-form':comp.legalForm||'other','company-organization-role':comp.organizationRole||'standalone','company-parent-id':comp.parentCompanyId||'','company-activity-type':comp.activityType||'trading','company-name-input':comp.name||'','company-phone-input':comp.phone||'','company-national-input':comp.national_id||'','company-economic-input':comp.economic_code||'','company-reg-input':comp.reg_number||'','company-postal-input':comp.postal_code||'','company-address-input':comp.address||'','company-footer-input':comp.footer||''};
  Object.keys(values).forEach(id=>{const el=document.getElementById(id);if(el)el.value=values[id];});
  handleCompanyEntityTypeChange();handleCompanyOrganizationRoleChange();const parentSel=document.getElementById('company-parent-id');if(parentSel&&comp.parentCompanyId)parentSel.value=comp.parentCompanyId;
  const template=document.getElementById('company-accounting-template');if(template){const hasChart=(datastore.accounts||[]).some(a=>a.ownerUserId===currentUser.id&&a.companyId===comp.id);template.value=comp.accountingTemplate?'recommended':'empty';template.disabled=!!comp.accountingTemplate||hasChart;}
  const saveBtn=document.getElementById('company-save-btn');
  if(saveBtn){saveBtn.innerHTML='💾 ذخیره اصلاحات';saveBtn.className='btn btn-primary';}
  const cancelBtn=document.getElementById('company-edit-cancel-btn');if(cancelBtn)cancelBtn.style.display='inline-flex';
  companyEditBaseline=companyFormSnapshot();updateCompanyFormAction();
  const nameInput=document.getElementById('company-name-input');
  if(nameInput){nameInput.focus();nameInput.scrollIntoView({behavior:'smooth',block:'center'});}
}

function cancelCompanyEdit(){resetCompanyForm();}
function commitSaveCompany(){
  updateCompanyFormAction();
  if(document.getElementById('company-save-btn')?.disabled)return;
  if(!requireWrite())return;
  if(!currentUser)return;
  const entity_type=document.getElementById('company-entity-type').value;
  const raw_name=document.getElementById('company-name-input').value;
  if(!raw_name.trim()){alert('نام شرکت الزامی است.');return;}
  const activityType=document.getElementById('company-activity-type')?.value||'trading';
  const organizationSector=entity_type==='legal'?(document.getElementById('company-sector')?.value||'private'):'private';
  const legalForm=entity_type==='legal'?(document.getElementById('company-legal-form')?.value||'other'):'natural_person';
  const organizationRole=entity_type==='legal'?(document.getElementById('company-organization-role')?.value||'standalone'):'standalone',parentCompanyId=entity_type==='legal'&&organizationRole==='subsidiary'?(document.getElementById('company-parent-id')?.value||''):'';if(entity_type==='legal'&&organizationRole==='subsidiary'&&!parentCompanyId){alert('برای شرکت تابعه، شرکت مادر را مشخص کنید.');return;}
  const templateChoice=document.getElementById('company-accounting-template')?.value||'empty';
  const payload={entity_type,organizationSector,legalForm,organizationRole,parentCompanyId,activityType,name:formatEntityName(raw_name,entity_type),phone:document.getElementById('company-phone-input').value||'',national_id:document.getElementById('company-national-input').value||'',economic_code:document.getElementById('company-economic-input').value||'',reg_number:entity_type==='legal'?(document.getElementById('company-reg-input').value||''):'',postal_code:document.getElementById('company-postal-input').value||'',address:document.getElementById('company-address-input').value||'',footer:document.getElementById('company-footer-input')?.value||'از خرید شما سپاسگزاریم.'};
  if(payload.national_id&&getMyCompanies().some(x=>x.id!==editingCompanyId&&x.national_id===payload.national_id)){alert('شناسه ملی شرکت تکراری است.');return;}
  if(editingCompanyId){
    const comp=datastore.companies.find(c=>c.id===editingCompanyId&&c.ownerUserId===currentUser.id);
    if(!comp){alert('شرکت موردنظر پیدا نشد.');resetCompanyForm();refreshAllSurfaces();return;}
    if(comp.accountingTemplate&&comp.activityType&&comp.activityType!==activityType){alert('نوع فعالیت این شرکت مبنای کدینگ پیشنهادی اعمال‌شده است و تغییر مستقیم آن می‌تواند معنای حساب‌ها را ناسازگار کند. ابتدا باید مهاجرت کنترل‌شده کدینگ انجام شود.');return;}
    const hadChart=(datastore.accounts||[]).some(a=>a.ownerUserId===currentUser.id&&a.companyId===comp.id),hadTemplate=!!comp.accountingTemplate;
    Object.assign(comp,payload);
    saveDatastore();
    if(!hadChart&&!hadTemplate&&templateChoice==='recommended'&&typeof afApplyTemplate==='function')afApplyTemplate(comp.id,activityType);
    alert(templateChoice==='recommended'&&!hadChart&&!hadTemplate?'اطلاعات شرکت اصلاح شد و کدینگ پیشنهادی متناسب با نوع فعالیت اعمال گردید.':'اطلاعات شرکت با موفقیت اصلاح شد.');
  }else{
    const limit=Math.max(1,Number(currentUser.maxCompanies||1)),count=getMyCompanies().length;if(count>=limit){alert('ظرفیت این لایسنس '+toPersianDigits(limit)+' شرکت است. برای تعریف شرکت بیشتر، ظرفیت لایسنس باید توسط مدیر سیستم افزایش یابد.');return;}
    const newComp={id:'COMP_'+Date.now(),ownerUserId:currentUser.id,...payload};
    datastore.companies.push(newComp);
    const s=getMySettings();
    s.default_company_id=newComp.id;
    saveDatastore();
    if(typeof afEnsureFloatingSlotCompatibility==='function')afEnsureFloatingSlotCompatibility();
    if(templateChoice==='recommended'&&typeof afApplyTemplate==='function')afApplyTemplate(newComp.id,activityType);
    alert(templateChoice==='recommended'?'شرکت ثبت شد و کدینگ پیشنهادی متناسب با نوع فعالیت اعمال گردید.':'شرکت ثبت شد؛ هسته حسابداری برای تعریف دستی کدینگ خالی باقی ماند.');
  }
  resetCompanyForm();
  refreshAllSurfaces();
}
function renderCompanies(){
  installCompanyFormActionState();
  const tbody=document.getElementById('companies-table-body');
  const invoiceCompSelect=document.getElementById('invoice-company-id');
  const filterCompSelect=document.getElementById('filter-invoice-company');
  const myCompanies=getMyCompanies();
  const mySettings=getMySettings();
  const defCompId=mySettings.default_company_id||(myCompanies[0]?.id);
  if(tbody){
    if(myCompanies.length===0){
      tbody.innerHTML='<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:20px">هیچ شرکتی ثبت نشده است. لطفاً ابتدا شرکت خود را ثبت کنید.</td></tr>';
    }else{
      tbody.innerHTML=myCompanies.map(c=>`<tr><td><strong>${esc(c.name)}</strong></td><td>${esc(companyLegalSummary(c))}</td><td>${esc(COMPANY_ACTIVITY_LABELS[c.activityType||'trading']||c.activityType||'—')}</td><td>${esc(c.national_id||'—')}</td><td>${esc(c.economic_code||'—')}</td><td>${c.id===defCompId?'<span class="badge badge-success">پیش‌فرض</span>':`<button class="btn btn-secondary btn-inline" style="padding:2px 8px;font-size:11px" onclick="setDefaultCompany('${c.id}')">انتخاب</button>`}</td><td><button class="btn btn-secondary btn-inline" style="padding:2px 8px;font-size:11px;margin-left:5px" data-company-id="${esc(c.id)}" onclick="editCompanyFromButton(this)">✏️ اصلاح</button>${myCompanies.length>1?`<button class="btn btn-danger btn-inline" style="padding:2px 8px;font-size:11px" onclick="deleteCompany('${c.id}')">حذف</button>`:'—'}</td></tr>`).join('');
    }
  }
  // Company selection is owned by Settings, not the invoice archive or
  // seller header. Never offer an "ALL" option that leaks another company's rows.
  const activeCompany=myCompanies.find(c=>c.id===defCompId);
  if(invoiceCompSelect){
    invoiceCompSelect.innerHTML=activeCompany?`<option value="${esc(activeCompany.id)}">${esc(activeCompany.name)}</option>`:'<option value="">شرکت فعالی انتخاب نشده است</option>';
    invoiceCompSelect.disabled=true;
  }
  if(filterCompSelect){
    filterCompSelect.innerHTML=activeCompany?`<option value="${esc(activeCompany.id)}">فقط ${esc(activeCompany.name)}</option>`:'<option value="">شرکت فعالی انتخاب نشده است</option>';
    filterCompSelect.disabled=true;
  }
}
function setDefaultCompany(id){
 if(!requireWrite())return;
 const owned=getMyCompanies().find(c=>c.id===id);
 if(!owned){alert('شرکت انتخابی متعلق به حساب جاری نیست.');return;}
 const s=getMySettings();
 if(s.default_company_id!==owned.id){
  if(document.getElementById('edit-invoice-id')?.value&&typeof cancelInvoiceEdit==='function')cancelInvoiceEdit();
  if(document.getElementById('pur-edit-id')?.value&&typeof purCancelEdit==='function')purCancelEdit();
  s.default_company_id=owned.id;saveDatastore();
 }
 refreshAllSurfaces();
 const topbar=document.getElementById('topbar-company');
 if(topbar)topbar.textContent=owned.name||'انتخاب شرکت';
 if(typeof renderDocumentManagement==='function')renderDocumentManagement();
}
// Only master-data setup records may be removed together with an unused company.
// Financial/operational history is never silently purged, even in a pilot.
const COMPANY_SETUP_COLLECTIONS=new Set(['accounts','dimensionTypes','dimensionValues','accountDimensionRules','fiscalYears','postingProfiles']);
function companyDeleteDependencies(id){
  const setup=[],blocking=[];
  Object.entries(datastore).forEach(([key,rows])=>{
    if(key==='companies'||key==='settings'||!Array.isArray(rows))return;
    rows.forEach(r=>{
      if(!r||r.ownerUserId!==currentUser.id||r.companyId!==id)return;
      (COMPANY_SETUP_COLLECTIONS.has(key)?setup:blocking).push({key,id:r.id});
    });
  });
  const subsidiaries=getMyCompanies().filter(c=>c.id!==id&&c.parentCompanyId===id);
  if(subsidiaries.length)blocking.push({key:'subsidiaries',id:subsidiaries.map(c=>c.id).join(',')});
  return {setup,blocking};
}
function deleteCompany(id){
  if(!requireWrite()||!currentUser)return;
  if(!finoraDeleteCapability())return finoraRefuseUnauthorizedDelete('شرکت');
  const company=getMyCompanies().find(c=>c.id===id);
  if(!company)return alert('شرکت موردنظر پیدا نشد.');
  const {setup,blocking}=companyDeleteDependencies(id);
  if(blocking.length){
    const types=[...new Set(blocking.map(x=>x.key))].join('، ');
    alert('حذف شرکت ممکن نیست؛ ابتدا سوابق عملیاتی/مالی و وابستگی‌های آن را با گردش کار مجاز پاک‌سازی کنید. موارد موجود: '+types+'. کدینگ به‌تنهایی مانع حذف نیست.');
    return;
  }
  const msg='شرکت «'+company.name+'»'+(setup.length?' و '+setup.length+' رکورد کدینگ/اطلاعات پایه وابسته':'')+' برای همیشه حذف شوند؟ این عملیات قابل بازگشت نیست.';
  if(!confirm(msg))return;
  // Recheck before mutation; protect against new dependencies while confirmation was open.
  if(companyDeleteDependencies(id).blocking.length)return alert('اطلاعات وابسته جدید ثبت شده است؛ حذف متوقف شد.');
  const prior=JSON.stringify(datastore);
  try{
    COMPANY_SETUP_COLLECTIONS.forEach(key=>{if(Array.isArray(datastore[key]))datastore[key]=datastore[key].filter(r=>!(r&&r.ownerUserId===currentUser.id&&r.companyId===id));});
    datastore.companies=datastore.companies.filter(c=>!(c.id===id&&c.ownerUserId===currentUser.id));
    const settings=getMySettings();
    if(settings.default_company_id===id)settings.default_company_id=getMyCompanies()[0]?.id||'';
    finoraAuditDelete('company',id,company.name);
    if(saveDatastore()===false)throw new Error('ذخیره‌سازی حذف پذیرفته نشد');
    if(editingCompanyId===id)resetCompanyForm();
    refreshAllSurfaces();
  }catch(err){
    datastore=JSON.parse(prior);
    refreshAllSurfaces();
    alert('حذف انجام نشد: '+String(err.message||err));
  }
}
