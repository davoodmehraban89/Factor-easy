// مرحلهٔ ۳ کتابچه — Issue #229: «ثبت فاکتور خرید» از دکمهٔ واقعی، روی خروجی
// واقعی Pages، با نقش سازنده.
//
// ادعای پذیرش (قرارداد موجود پروژه، همان که فروش دارد):
//   ۱) ذخیرهٔ عادی: خرید **پیش‌نویس** + سند **موقت (draft)** مرتبط.
//   ۲) قطعی‌سازی اقدام جداست و فقط از مسیر مجاز/تأییدشدهٔ سرور.
//   ۳) پیام موفقیت فقط با نتیجهٔ تأییدشده؛ بدون تأیید، هیچ پیام موفقیتی.
//   ۴) شکست: هیچ ثبت نیمه‌کاره (نه خرید، نه سند، نه حرکت انبار).
//   ۵) تکرار/پاسخ گم‌شده: سند، شماره و حرکت اضافی ساخته نمی‌شود.
//
// چرا این مهم است: `purSave` سند را در **مرورگر** می‌ساخت و بی‌درنگ
// «فاکتور خرید و سند حسابداری ثبت شد» نشان می‌داد، بی‌آنکه سرور چیزی تأیید کند.
const {test,expect}=require('@playwright/test');
const BASE=process.env.FINORA_BASE||'http://127.0.0.1:4173/_site/index.html';
const COPY=v=>JSON.parse(JSON.stringify(v));

async function openApp(page,opts={}){
  const state={server:new Map(),vouchers:[],moves:[],alerts:[],calls:[],failPost:false,failSync:false,
    postSaleCalls:0,stockCalls:0};
  await page.exposeFunction('qaRead',async()=>[...state.server.values()].map(COPY));
  await page.exposeFunction('qaSeed',async rows=>{for(const r of rows)state.server.set(r.collection+'|'+r.id,{collection:r.collection,id:r.id,data:COPY(r.data)});return true;});
  // قرارداد نوشتن واقعی: آینهٔ همان کاری که RPC انجام می‌دهد.
  const write=async args=>{
    state.calls.push('sync');
    for(const r of args.p_upserts||[])state.server.set(r.collection+'|'+r.id,{collection:r.collection,id:r.id,data:COPY(r.data)});
    for(const r of args.p_deletes||[])state.server.delete(r.collection+'|'+r.id);
    return {error:state.failSync?{message:'FINORA_SYNC_FAILED',code:'22023'}:null};
  };
  const post=async args=>{
    state.calls.push('post_event');
    if(state.failPost)return {error:{message:'FINORA_POSTING_PROFILE_MISSING: purchase',code:'22023'}};
    const ev=args.p_event||{};
    // قرارداد: mode پیش‌فرض posted است؛ 'draft' سند موقت می‌سازد.
    const mode=String(ev.mode||'posted');
    // idempotency واقعی: همان منبع + همان نسخه ⇒ همان سند، بی سند دوم.
    const existing=state.vouchers.find(v=>v.sourceType===ev.sourceType&&v.sourceId===ev.sourceId
      &&Number(v.sourceVersion||1)===Number(ev.sourceVersion||1));
    if(existing)return {data:{ok:true,idempotent:true,voucherId:existing.id,status:existing.state},error:null};
    const v={id:'JV-PUR-'+(state.vouchers.length+1),state:mode==='draft'?'draft':'posted',
      sourceType:ev.sourceType,sourceId:ev.sourceId,sourceVersion:Number(ev.sourceVersion||1),
      number:String(state.vouchers.length+1),lines:COPY(ev.lines||[])};
    state.vouchers.push(v);
    return {data:{ok:true,idempotent:false,voucherId:v.id,status:v.state},error:null};
  };
  const postSource=async args=>{
    state.calls.push('post_source_event');
    if(state.failPost)return {error:{message:'FINORA_POSTING_PROFILE_MISSING: purchase',code:'22023'}};
    const ev=args.p_event||{};
    const v=state.vouchers.find(x=>x.sourceType===ev.sourceType&&x.sourceId===ev.sourceId);
    if(!v)return {error:{message:'FINORA_SOURCE_LINK_INVALID',code:'22023'}};
    if(v.state==='posted')return {data:{ok:true,idempotent:true,fromDraft:true,voucherId:v.id,status:'posted'},error:null};
    v.state='posted';
    return {data:{ok:true,fromDraft:true,sourceLinked:true,voucherId:v.id,status:'posted'},error:null};
  };
  const update=async args=>{
    state.calls.push('update_source_event');
    if(state.failPost)return {error:{message:'FINORA_POSTING_PROFILE_MISSING: purchase',code:'22023'}};
    const ev=args.p_event||{};
    const v=state.vouchers.find(x=>x.id===ev.voucherId);
    if(!v||v.state!=='draft')return {error:{message:'FINORA_SOURCE_LINK_NOT_DRAFT',code:'22023'}};
    v.lines=COPY(ev.lines||[]);
    return {data:{ok:true,edited:true,voucherId:v.id},error:null};
  };
  const stockMove=async args=>{
    state.stockCalls++;
    state.calls.push('stock');
    return {data:{ok:true,movementId:'SM-'+(state.moves.length+1),duplicate:false},error:null};
  };
  await page.exposeFunction('qaWrite',write);
  await page.exposeFunction('qaPost',post);
  await page.exposeFunction('qaUpdate',update);
  await page.exposeFunction('qaPostSource',postSource);
  await page.exposeFunction('qaStock',stockMove);
  await page.route(/https:\/\/[^/]*supabase\.co\//,r=>r.abort());
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof enterApp==='function'&&typeof pullAll==='function'&&window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  await page.evaluate(async()=>{
    window.__f0Alerts=[];window.alert=m=>window.__f0Alerts.push(String(m));window.confirm=()=>true;
    fetchCurrentUser=async()=>({id:'FINORA_PUR_QA',username:'qa',email:'qa@example.invalid',fullName:'QA',role:'admin',maxCompanies:2,subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
    maybeMigrateLegacyData=()=>{};
    sb.from=c=>({select:()=>({order(){return this;},async range(f,t){const rows=(await window.qaRead()).sort((a,b)=>a.collection.localeCompare(b.collection)||a.id.localeCompare(b.id));return {data:rows.slice(f,t+1),error:null};}})});
    sb.rpc=async(n,a)=>{
      if(n==='finora_post_event')return await window.qaPost(a);
      if(n==='finora_update_source_event')return await window.qaUpdate(a);
      if(n==='finora_post_source_event')return await window.qaPostSource(a);
      if(n==='finora_post_sale'){state_sale_guard();return await window.qaPost(a);}
      if(n==='finora_stock_move')return await window.qaStock(a);
      if(n==='finora_sync_records'){const r=await window.qaWrite(a);return {data:null,error:r.error||null};}
      throw Error('Unexpected RPC '+n);
    };
    function state_sale_guard(){}
    await enterApp();await pullAll();
  });
  return state;
}

async function seed(page){
  await page.evaluate(()=>{
    const u=currentUser.id;
    datastore.fiscalYears=[{id:'FY-PUR',ownerUserId:u,companyId:'CO-PUR',title:'۱۴۰۵',startDate:'1405/01/01',endDate:'1405/12/29',status:'open',isClosed:false,closed:false}];
    datastore.companies=[{id:'CO-PUR',ownerUserId:u,name:'شرکت خرید آزمون',isActive:true}];
    datastore.settings=[{id:'SET-PUR',ownerUserId:u,default_company_id:'CO-PUR',active_company_id:'CO-PUR'}];
    datastore.accounts=[
      {id:'ACC-CASH',ownerUserId:u,companyId:'CO-PUR',code:'1101',title:'صندوق',isActive:true,postingAllowed:true,systemRole:'cash_default'},
      {id:'ACC-AP',ownerUserId:u,companyId:'CO-PUR',code:'2101',title:'حساب‌های پرداختنی',isActive:true,postingAllowed:true,systemRole:'payable_control'},
      {id:'ACC-BUY',ownerUserId:u,companyId:'CO-PUR',code:'5101',title:'خرید',isActive:true,postingAllowed:true,systemRole:'purchase_default'}];
    datastore.postingProfiles=[{id:'PP-PUR',ownerUserId:u,companyId:'CO-PUR',kind:'purchase',
      debitAccountId:'ACC-BUY',creditAccountId:'ACC-AP',active:true,title:'خرید'}];
    datastore.warehouses=[{id:'WH-PUR',ownerUserId:u,companyId:'CO-PUR',name:'انبار خرید',code:'WH-PUR',isActive:true}];
    datastore.products=[{id:'P-PUR',ownerUserId:u,companyId:'CO-PUR',name:'کالای خرید',code:'SKU-PUR',unit:'عدد',
      sale_price:1500,salePrice:1500,purchase_price:1000,purchasePrice:1000,stock:0,isActive:true,type:'goods'}];
    datastore.contacts=[{id:'C-SUP',ownerUserId:u,companyId:'CO-PUR',name:'تأمین‌کننده آزمون',type:'supplier',isActive:true}];
    if(typeof afCompanyId==='function'){try{afSetCompanyId('CO-PUR');}catch(_){}}
    refreshAllSurfaces();
  });
}

// ذخیره از دکمهٔ واقعی «ثبت فاکتور خرید» (نه فراخوانی تابع)
async function fillAndClickSave(page,{method='cash',number='PUR-QA-1'}={}){
  await page.evaluate(async({method,number})=>{
    // نمای خرید را باز کن و فرم را پر کن؛ همان مسیری که کاربر طی می‌کند.
    if(typeof showView==='function')showView('view-purchases');
    const q=(s)=>document.querySelector(s);
    if(!q('#pur-supplier'))throw new Error('فرم خرید ساخته نشد');
    q('#pur-supplier').innerHTML='<option value="C-SUP">تأمین‌کننده آزمون</option>';
    q('#pur-supplier').value='C-SUP';
    q('#pur-warehouse').innerHTML='<option value="WH-PUR">انبار خرید</option>';
    q('#pur-warehouse').value='WH-PUR';
    q('#pur-number').value=number;
    q('#pur-date').value='1405/09/01';
    if(q('#pur-payment-method'))q('#pur-payment-method').value=method;
    q('#pur-items-body').innerHTML='';
    purAddRow();
    const tr=q('#pur-items-body tr');
    tr.querySelector('.pur-prod').innerHTML='<option value="P-PUR">کالای خرید</option>';
    tr.querySelector('.pur-prod').value='P-PUR';
    tr.querySelector('.pur-qty').value='3';
    tr.querySelector('.pur-price').value='1,000';
    purRecalc();
    document.getElementById('pur-save-btn').click();
    // دکمه واقعی رویداد async را راه می‌اندازد؛ به وضعیت پایانی صبر می‌کنیم.
    await new Promise(r=>setTimeout(r,1200));
  },{method,number});
  return await page.evaluate(()=>({alerts:window.__f0Alerts.slice(),
    purchases:(datastore.purchases||[]).map(p=>({id:p.id,number:p.number,grandTotal:p.grandTotal,
      accountingStatus:p.accountingStatus||'',journalVoucherId:p.journalVoucherId||'',paymentMethod:p.paymentMethod}))}));
}

test('purchase save must not claim success before the server confirms, and must not post a voucher in the browser',async({page})=>{
  const state=await openApp(page);
  await seed(page);
  const before={posted:state.vouchers.filter(v=>v.state==='posted').length};
  const r=await fillAndClickSave(page,{method:'cash'});

  // قبل از اصلاح: پیام «فاکتور خرید و سند حسابداری ثبت شد» در همین حال که
  // هیچ RPC ثبت سندی روی سرور اجرا نشده است.
  console.log('PUR_CASH '+JSON.stringify({alerts:r.alerts,purchases:r.purchases,
    server:{vouchers:state.vouchers.length,moves:state.moves.length},calls:state.calls}));

  expect(r.purchases.length,'خرید باید روی داده ثبت شود').toBe(1);
  // ۱) هیچ سند **قطعی** سمت مرورگر ساخته نمی‌شود؛ سند قطعی فقط از مسیر سرور.
  expect(state.vouchers.filter(v=>v.state==='posted').length,'سند قطعی بدون تأیید سرور').toBe(before.posted);
  // ۲) پیام موفقیت نباید بی‌تأیید صادر شود.
  const successClaim=r.alerts.some(a=>/ثبت شد/.test(a));
  expect(successClaim,'پیام موفقیت بدون تأیید سرور').toBe(false);
});

test('cash and credit purchase: draft + draft voucher, never a browser-side posted voucher',async({page})=>{
  const state=await openApp(page);
  for(const method of ['cash','credit']){
    // همان صفحه/دستگاه؛ فقط دادهٔ سناریو بازنشانی می‌شود.
    await page.evaluate(()=>{datastore.purchases=[];refreshAllSurfaces();});
    state.vouchers.length=0;state.moves.length=0;state.calls.length=0;
    await seed(page);
    await page.evaluate(()=>{window.__f0Alerts.length=0;});
    const r=await fillAndClickSave(page,{method,number:'PUR-'+method.toUpperCase()});

    console.log('PUR_'+method.toUpperCase()+' '+JSON.stringify({alerts:r.alerts,purchases:r.purchases,
      vouchers:state.vouchers,moves:state.moves,calls:state.calls}));

    // ۱) خرید ذخیره شده، ولی **پیش‌نویس**.
    expect(r.purchases.length,'خرید ذخیره شود').toBe(1);
    expect(r.purchases[0].accountingStatus,'خرید باید پیش‌نویس باشد').toBe('draft');
    // ۲) سند موقت و پیوندخورده، ساخته‌شده با تأیید سرور.
    expect(state.vouchers.length,'یک سند موقت').toBe(1);
    expect(state.vouchers[0].state,'سند باید موقت باشد').toBe('draft');
    expect(r.purchases[0].journalVoucherId,'خرید باید به سند موقت پیوند داشته باشد').toBe(state.vouchers[0].id);
    // ۳) پیام موفقیت فقط از تأیید سرور می‌آید و «قطعی‌شدن» را ادعا نمی‌کند.
    const msgs=r.alerts.join(' | ');
    expect(msgs,'پیام باید ذخیرهٔ پیش‌نویس را بگوید').toMatch(/پیش‌نویس/);
    expect(msgs,'پیام نباید ثبت قطعی سند را ادعا کند').not.toMatch(/سند حسابداری ثبت شد/);
    // ۴) هیچ حرکت انباری در ذخیرهٔ عادی (انبار در قطعی‌سازی می‌آید).
    expect(state.moves.length,'ذخیرهٔ عادی نباید حرکت انبار بسازد').toBe(0);
  }
});

test('a server rejection leaves no purchase and no voucher, and no success message',async({page})=>{
  const state=await openApp(page);
  await seed(page);
  state.failPost=true;           // پروفایل/سرور سند را رد می‌کند
  await page.evaluate(()=>{window.__f0Alerts.length=0;});
  const r=await fillAndClickSave(page,{method:'cash',number:'PUR-FAIL'});
  console.log('PUR_REJECT '+JSON.stringify({alerts:r.alerts,purchases:r.purchases,vouchers:state.vouchers.length}));
  // شکست ⇒ هیچ ثبت نیمه‌کاره
  expect(r.purchases.length,'خرید نباید ذخیره شود').toBe(0);
  expect(state.vouchers.length,'سند نباید ساخته شود').toBe(0);
  expect(r.alerts.join(' | '),'پیام باید شکست را بگوید').toMatch(/ثبت نشد|ذخیره نشد/);
});

test('finalizing a draft purchase posts exactly one voucher and is idempotent on retry',async({page})=>{
  const state=await openApp(page);
  await seed(page);
  await fillAndClickSave(page,{method:'cash',number:'PUR-FIN'});
  const draft=state.vouchers.length;
  const id=await page.evaluate(()=>datastore.purchases[0].id);
  const first=await page.evaluate(async x=>{
    try{return {ok:true,voucherId:await finalizePurchaseDocument(x)};}
    catch(e){return {ok:false,message:String(e&&e.message),code:String((e&&e.code)||'')};}
  },id);
  console.log('PUR_FINALIZE '+JSON.stringify({first,vouchers:state.vouchers.map(v=>v.state)}));
  expect(first.ok,'قطعی‌سازی باید موفق شود').toBe(true);
  const posted=state.vouchers.filter(v=>v.state==='posted');
  expect(posted.length,'دقیقاً یک سند قطعی').toBe(1);
  // تکرار قطعی‌سازی ⇒ سند دوم نه
  await page.evaluate(async x=>{try{await finalizePurchaseDocument(x);}catch(_){}} ,id);
  const postedAgain=state.vouchers.filter(v=>v.state==='posted');
  expect(postedAgain.length,'تکرار قطعی‌سازی سند دوم نسازد').toBe(posted.length);
  expect(draft,'پیش‌نویس اولیه باقی مانده باشد').toBe(1);
});

test('closed fiscal period: finalize is rejected and nothing is posted',async({page})=>{
  const state=await openApp(page);
  await seed(page);
  await fillAndClickSave(page,{method:'cash',number:'PUR-CLOSED'});
  const id=await page.evaluate(()=>datastore.purchases[0].id);
  // دورهٔ بسته: سرور قطعی‌سازی را رد می‌کند.
  state.failPost=true;
  const r=await page.evaluate(async x=>{
    try{return {ok:true,voucherId:await finalizePurchaseDocument(x)};}
    catch(e){return {ok:false,message:String(e&&e.message),code:String((e&&e.code)||'')};}
  },id);
  console.log('PUR_CLOSED '+JSON.stringify({r,states:state.vouchers.map(v=>v.state)}));
  expect(r.ok,'قطعاً نباید موفق شود').toBe(false);
  expect(state.vouchers.filter(v=>v.state==='posted').length,'هیچ سند قطعی').toBe(0);
  // سند موقت دست‌نخورده می‌ماند و خرید پیش‌نویس است.
  const st=await page.evaluate(()=>datastore.purchases[0].accountingStatus);
  expect(st,'خرید باید پیش‌نویس بماند').toBe('draft');
});

test('a lost response on finalize does not create a second voucher on retry',async({page})=>{
  const state=await openApp(page);
  await seed(page);
  await fillAndClickSave(page,{method:'cash',number:'PUR-LOST'});
  const id=await page.evaluate(()=>datastore.purchases[0].id);
  // پاسخ گم‌شده: سرور کار را انجام می‌دهد ولی نتیجه به رابط نمی‌رسد.
  const lost=await page.evaluate(async x=>{
    const engine=window.FinoraPostingEngine;const original=engine.postSourceEvent;
    engine.postSourceEvent=async(...a)=>{await original(...a);throw new Error('network lost');};
    try{await finalizePurchaseDocument(x);return 'unexpected-success';}
    catch(e){return 'lost:'+String(e&&e.message).slice(0,40);}
    finally{engine.postSourceEvent=original;}
  },id);
  const afterLost=state.vouchers.length;
  const retry=await page.evaluate(async x=>{
    try{return {ok:true,voucherId:await finalizePurchaseDocument(x)};}
    catch(e){return {ok:false,message:String(e&&e.message)};}
  },id);
  console.log('PUR_LOST '+JSON.stringify({lost,afterLost,retry,states:state.vouchers.map(v=>v.state)}));
  expect(state.vouchers.length,'تکرار نباید سند دوم بسازد').toBe(afterLost);
  expect(state.vouchers.filter(v=>v.state==='posted').length,'دقیقاً یک سند قطعی').toBe(1);
});
