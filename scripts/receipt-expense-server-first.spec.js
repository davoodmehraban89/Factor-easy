// مرحلهٔ ۳ کتابچه — Issue #238: دریافت/پرداخت و هزینه/درآمد
// قرارداد: ثبت = پیش‌نویس + سند **موقت** با تأیید سرور؛ هیچ سند مرورگری،
// هیچ پیام موفقیت بی‌تأیید.
const {test,expect}=require('@playwright/test');
const BASE=process.env.FINORA_BASE||'http://127.0.0.1:4173/_site/index.html';
const COPY=v=>JSON.parse(JSON.stringify(v));

async function openApp(page){
  const st={vouchers:[],alerts:[],calls:[],fail:false};
  const post=async args=>{
    st.calls.push('post_event');
    if(st.fail)return {error:{message:'FINORA_POSTING_PROFILE_MISSING: receipt',code:'22023'}};
    const ev=args.p_event||{};
    const v={id:'JV-'+(st.vouchers.length+1),state:ev.mode==='draft'?'draft':'posted',
      sourceType:ev.sourceType,sourceId:ev.sourceId,lines:COPY(ev.lines||[])};
    st.vouchers.push(v);
    return {data:{ok:true,idempotent:false,voucherId:v.id,status:v.state},error:null};
  };
  await page.exposeFunction('qaPost',post);
  // قطعی‌سازی: همان سند موقت posted می‌شود (مهاجرت 20261212110000). سند دوم
  // ساخته نمی‌شود؛ اگر کلاینت شناسهٔ پیش‌نویس را نفرستد، این fixture قرمز می‌کند.
  await page.exposeFunction('qaFinalize',async args=>{
    st.calls.push('post_source_event');
    const ev=args.p_event||{};
    // قرارداد sb.rpc همیشه {data,error} است؛ برگرداندن شیء خالی، موتور را
    // به «پاسخ خالی» می‌برد و آزمون بی‌دلیل قرمز می‌شود.
    if(st.fail)return {data:null,error:{message:'FINORA_SOURCE_EVENT_CONFLICT: x',code:'22023'}};
    const v=st.vouchers.find(x=>x.id===ev.voucherId);
    if(!v)return {data:null,error:{message:'FINORA_SOURCE_LINK_INVALID: missing',code:'22023'}};
    v.state='posted';
    return {data:{ok:true,idempotent:false,voucherId:v.id,status:'posted'},error:null};
  });
  await page.exposeFunction('qaRead',async()=>[]);
  await page.exposeFunction('qaWrite',async()=>({error:null}));
  await page.route(/https:\/\/[^/]*supabase\.co\//,r=>r.abort());
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof enterApp==='function'&&window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  await page.evaluate(async()=>{
    window.__f0Alerts=[];window.alert=m=>window.__f0Alerts.push(String(m));window.confirm=()=>true;
    fetchCurrentUser=async()=>({id:'FINORA_RX_QA',username:'qa',email:'qa@example.invalid',fullName:'QA',role:'admin',maxCompanies:2,subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
    maybeMigrateLegacyData=()=>{};
    sb.from=c=>({select:()=>({order(){return this;},async range(){return {data:[],error:null};}})});
    sb.rpc=async(n,a)=>{
      if(n==='finora_post_event')return await window.qaPost(a);
      if(n==='finora_post_source_event')return await window.qaFinalize(a);
      if(n==='finora_sync_records'){const r=await window.qaWrite(a);return {data:null,error:r.error||null};}
      throw Error('Unexpected RPC '+n);
    };
    await enterApp();
    const u=currentUser.id;
    datastore.companies=[{id:'CO-RX',ownerUserId:u,name:'شرکت آزمون',isActive:true}];
    datastore.settings=[{id:'SET-RX',ownerUserId:u,default_company_id:'CO-RX',active_company_id:'CO-RX'}];
    datastore.fiscalYears=[{id:'FY-RX',ownerUserId:u,companyId:'CO-RX',title:'۱۴۰۵',startDate:'1405/01/01',endDate:'1405/12/29',status:'open'}];
    datastore.accounts=[
      {id:'A-CASH',ownerUserId:u,companyId:'CO-RX',code:'1101',title:'صندوق',isActive:true,postingAllowed:true,systemRole:'cash_default'},
      {id:'A-BANK',ownerUserId:u,companyId:'CO-RX',code:'1102',title:'بانک',isActive:true,postingAllowed:true,systemRole:'bank_default'},
      {id:'A-EXP',ownerUserId:u,companyId:'CO-RX',code:'6101',title:'هزینه',isActive:true,postingAllowed:true,systemRole:'expense_default'},
      {id:'A-INC',ownerUserId:u,companyId:'CO-RX',code:'7101',title:'درآمد',isActive:true,postingAllowed:true,systemRole:'income_default'}];
    datastore.postingProfiles=[
      {id:'PP-EXP',ownerUserId:u,companyId:'CO-RX',kind:'expense',debitAccountId:'A-EXP',creditAccountId:'A-CASH',active:true},
      {id:'PP-INC',ownerUserId:u,companyId:'CO-RX',kind:'income',debitAccountId:'A-CASH',creditAccountId:'A-INC',active:true}];
    datastore.contacts=[{id:'C-1',ownerUserId:u,companyId:'CO-RX',name:'طرف حساب آزمون',type:'customer',isActive:true}];
    if(typeof afSetCompanyId==='function'){try{afSetCompanyId('CO-RX');}catch(_){}}
    refreshAllSurfaces();
  });
  return st;
}

test('expense save creates a draft voucher through the server, never a browser posted entry',async({page})=>{
  const st=await openApp(page);
  const r=await page.evaluate(async()=>{
    document.getElementById('trx-amount-input').value='250,000';
    document.getElementById('trx-kind-input').value='expense';
    document.getElementById('trx-category-input').value='اجاره';
    document.getElementById('trx-desc-input').value='اجارهٔ دفتر';
    commitSaveExpense();
    await new Promise(r=>setTimeout(r,1200));
    return {alerts:window.__f0Alerts.slice(),
      rows:(datastore.expenses||[]).map(e=>({id:e.id,accountingStatus:e.accountingStatus||'',jv:e.journalVoucherId||''}))};
  });
  console.log('EXPENSE_SAVE '+JSON.stringify({r,vouchers:st.vouchers}));
  expect(r.rows.length,'هزینه ذخیره شود').toBe(1);
  expect(r.rows[0].accountingStatus,'هزینه باید پیش‌نویس باشد').toBe('draft');
  expect(st.vouchers.length,'یک سند موقت').toBe(1);
  expect(st.vouchers[0].state,'سند باید موقت باشد').toBe('draft');
  expect(r.rows[0].jv,'پیوند به سند موقت').toBe(st.vouchers[0].id);
  expect(r.alerts.join(' | '),'پیام باید پیش‌نویس بگوید').toMatch(/پیش‌نویس/);
  expect(r.alerts.join(' | '),'نباید ثبت قطعی ادعا شود').not.toMatch(/با موفقیت ثبت شد/);
});

test('a server rejection on expense leaves nothing stored',async({page})=>{
  const st=await openApp(page);
  st.fail=true;
  const r=await page.evaluate(async()=>{
    document.getElementById('trx-amount-input').value='100,000';
    document.getElementById('trx-kind-input').value='income';
    document.getElementById('trx-category-input').value='فروش متفرقه';
    document.getElementById('trx-desc-input').value='x';
    commitSaveExpense();
    await new Promise(r=>setTimeout(r,1000));
    return {alerts:window.__f0Alerts.slice(),rows:(datastore.expenses||[]).length};
  });
  console.log('EXPENSE_REJECT '+JSON.stringify({r,vouchers:st.vouchers.length}));
  expect(r.rows,'هیچ هزینه‌ای ذخیره نشود').toBe(0);
  expect(st.vouchers.length,'هیچ سندی ساخته نشود').toBe(0);
});

test('receipt save goes through the server as a draft and is not claimed as posted',async({page})=>{
  const st=await openApp(page);
  const r=await page.evaluate(async()=>{
    const payload={id:'PAY-QA-1',ownerUserId:currentUser.id,companyId:'CO-RX',contactId:'C-1',contactName:'طرف حساب آزمون',
      direction:'inbound',amount:500000,method:'cash',reference:'R-1',note:'',invoiceType:'',invoiceId:'',date:'1405/09/01'};
    try{
      await window.paymentPersistDraft(payload);
      return {ok:true,rows:(datastore.payments||[]).map(p=>({id:p.id,st:p.accountingStatus||'',jv:p.journalVoucherId||''}))};
    }catch(e){return {ok:false,message:String(e&&e.message)};}
  });
  console.log('RECEIPT_SAVE '+JSON.stringify({r,vouchers:st.vouchers}));
  expect(r.ok,'ثبت دریافت باید موفق شود').toBe(true);
  expect(st.vouchers.length,'یک سند موقت').toBe(1);
  expect(st.vouchers[0].state,'سند باید موقت باشد').toBe('draft');
  expect(r.rows[0].st,'دریافت باید پیش‌نویس باشد').toBe('draft');
});

test('expense finalize promotes the same draft and never claims a second voucher',async({page})=>{
  const st=await openApp(page);
  const r=await page.evaluate(async()=>{
    document.getElementById('trx-amount-input').value='90,000';
    document.getElementById('trx-kind-input').value='expense';
    document.getElementById('trx-category-input').value='آب و برق';
    document.getElementById('trx-desc-input').value='x';
    commitSaveExpense();
    await new Promise(r=>setTimeout(r,1000));
    // همان شیء رکورد را نگه می‌داریم: بازخوانی سرور (pullAll) شیءهای تازه
    // می‌سازد و fixture این آزمون مخزن کامل ندارد.
    const rec=(datastore.expenses||[])[0];
    const before=rec&&rec.accountingStatus;
    let res=null,err='';
    try{res=await finalizeExpenseDocument(rec.id);}catch(e){err=String((e&&e.code)||(e&&e.message)||e);}
    return {id:rec.id,before,res,err,after:rec.accountingStatus,alerts:window.__f0Alerts.slice()};
  });
  console.log('EXPENSE_FINALIZE '+JSON.stringify({r,vouchers:st.vouchers,calls:st.calls}));
  expect(r.before,'قبل از اقدام باید پیش‌نویس باشد').toBe('draft');
  expect(r.err,'قطعی‌سازی نباید خطا بدهد').toBe('');
  expect(r.after,'پس از تأیید سرور posted می‌شود').toBe('posted');
  expect(st.vouchers.length,'همان یک سند، بدون سند دوم').toBe(1);
  expect(st.vouchers[0].state,'همان سند posted شده است').toBe('posted');
  expect(st.calls.filter(x=>x==='post_source_event').length,'یک درخواست قطعی‌سازی').toBe(1);
});

test('expense finalize is refused by the server without changing the record',async({page})=>{
  const st=await openApp(page);
  const r=await page.evaluate(async()=>{
    document.getElementById('trx-amount-input').value='70,000';
    document.getElementById('trx-kind-input').value='income';
    document.getElementById('trx-category-input').value='متفرقه';
    document.getElementById('trx-desc-input').value='x';
    commitSaveExpense();
    await new Promise(r=>setTimeout(r,1000));
    const rec=(datastore.expenses||[])[0];
    return {id:rec.id,before:rec.accountingStatus};
  });
  st.fail=true;
  const r2=await page.evaluate(async id=>{
    const rec=(datastore.expenses||[]).find(x=>x.id===id);
    let err='';
    try{await finalizeExpenseDocument(id);}catch(e){err=String((e&&e.code)||(e&&e.message)||e);}
    return {err,after:rec.accountingStatus,alerts:window.__f0Alerts.slice()};
  },r.id);
  console.log('EXPENSE_FINALIZE_REJECT '+JSON.stringify({r2,vouchers:st.vouchers}));
  expect(r.before,'قبل از اقدام پیش‌نویس').toBe('draft');
  expect(r2.after,'رد سرور وضعیت را عوض نمی‌کند').toBe('draft');
  expect(r2.err,'خطای سرور به کاربر برسد').toMatch(/CONFLICT|تأیید نکرد/);
  expect(r2.alerts.join(' | '),'پیام موفقیت ندهد').not.toMatch(/قطعی شد/);
});
