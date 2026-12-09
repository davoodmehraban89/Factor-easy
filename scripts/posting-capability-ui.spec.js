// F02/F03 — کنترل دسترسی «ثبت» و «ویرایش» از خودِ رابط، نه فقط لایهٔ آداپتور.
//
// ادعای پذیرش:
//   ۱) عضوی که مجوز «ایجاد» ندارد، دکمهٔ قطعی‌سازی را می‌زند و **هیچ درخواستی**
//      به سرور نمی‌رود؛ فاکتور هم posted نمی‌شود و پیام فارسی روشن می‌بیند.
//   ۲) همان عضو با مجوز «ایجاد» همان کار را انجام می‌دهد (گارد مانع کار مجاز نیست).
const {test,expect}=require('@playwright/test');
const BASE=process.env.FINORA_BASE||'http://127.0.0.1:4173/_site/index.html';
const COPY=v=>JSON.parse(JSON.stringify(v));

async function openApp(page){
  const server=new Map();
  const calls=[];
  await page.exposeFunction('qaSeed',async rows=>{
    for(const r of rows)server.set(r.collection+'|'+r.id,{collection:r.collection,id:r.id,data:COPY(r.data)});
    return true;
  });
  await page.exposeFunction('qaRead',async()=>[...server.values()].map(COPY));
  await page.exposeFunction('qaWrite',async args=>{
    for(const r of args.p_upserts||[])server.set(r.collection+'|'+r.id,{collection:r.collection,id:r.id,data:COPY(r.data)});
    for(const r of args.p_deletes||[])server.delete(r.collection+'|'+r.id);
    return {error:null};
  });
  await page.exposeFunction('qaPostSale',async()=>{
    calls.push('post_sale');
    return {data:{ok:true,idempotent:false,voucherId:'JV-CAP',sourceLinked:true,movements:[]},error:null};
  });
  await page.exposeFunction('qaPost',async()=>{
    calls.push('post_source_event');
    return {data:{ok:true,idempotent:false,voucherId:'JV-CAP'},error:null};
  });
  await page.exposeFunction('qaStock',async()=>{
    calls.push('stock_move');
    return {data:{ok:true,movementId:'SM-CAP'},error:null};
  });
  await page.route(/https:\/\/[^/]*supabase\.co\//,r=>r.abort());
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof enterApp==='function'&&typeof pullAll==='function'&&window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  await page.evaluate(async()=>{
    window.__alerts=[];window.alert=m=>window.__alerts.push(String(m));window.confirm=()=>true;
    fetchCurrentUser=async()=>({id:'FINORA_CAP_MEMBER',username:'m',email:'m@example.invalid',fullName:'عضو',
      role:'user',maxCompanies:2,isOrganizationOwner:false,
      subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
    maybeMigrateLegacyData=()=>{};
    sb.from=c=>({select:()=>({order(){return this;},async range(f,t){
      const rows=(await window.qaRead()).sort((a,b)=>a.collection.localeCompare(b.collection)||a.id.localeCompare(b.id));
      return {data:rows.slice(f,t+1),error:null};}})});
    sb.rpc=async(n,a)=>{
      if(n==='finora_post_sale')return await window.qaPostSale(a);
      if(n==='finora_post_source_event')return await window.qaPost(a);
      if(n==='finora_stock_move')return await window.qaStock(a);
      if(n==='finora_sync_records'){const r=await window.qaWrite(a);return {data:null,error:r.error||null};}
      throw Error('Unexpected RPC '+n);
    };
    await enterApp();await pullAll();
  });
  return {server,calls};
}

async function seed(page,capabilities){
  await page.evaluate(caps=>{
    // عضو سازمان، با مجوزهای سازمانیِ آمده از سرور (fn_my_module_permissions).
    currentUser=Object.assign({},currentUser||{id:'FINORA_CAP_MEMBER',username:'m',
      fullName:'عضو',role:'user',maxCompanies:2,isOrganizationOwner:false,
      subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
    currentUser.organizationId='11111111-1111-1111-1111-111111111111';
    currentUser.isOrganizationOwner=false;
    currentUser.modulePermissions=[{module_key:'accounting',capabilities:caps}];
    currentUser.commercialModules=['accounting'];
    datastore.fiscalYears=[{id:'FY-C',ownerUserId:currentUser.id,companyId:'CO-C',title:'۱۴۰۵',startDate:'1405/01/01',endDate:'1405/12/29',status:'open',isClosed:false,closed:false}];
    datastore.companies=[{id:'CO-C',ownerUserId:currentUser.id,name:'شرکت آزمون',isActive:true}];
    datastore.settings=[{id:'SET-C',ownerUserId:currentUser.id,default_company_id:'CO-C',active_company_id:'CO-C'}];
    datastore.accounts=[
      {id:'ACC-CASH',ownerUserId:currentUser.id,companyId:'CO-C',code:'1101',title:'صندوق',isActive:true,postingAllowed:true,systemRole:'cash_default'},
      {id:'ACC-REV',ownerUserId:currentUser.id,companyId:'CO-C',code:'4101',title:'فروش',isActive:true,postingAllowed:true,systemRole:'revenue_default'}];
    datastore.warehouses=[{id:'WH-C',ownerUserId:currentUser.id,companyId:'CO-C',name:'انبار',code:'WH-C',isActive:true}];
    datastore.products=[{id:'PC',ownerUserId:currentUser.id,companyId:'CO-C',name:'کالا',code:'SKU-C',unit:'عدد',
      sale_price:1000,salePrice:1000,purchase_price:600,stock:10,isActive:true,type:'goods'}];
    datastore.invoices=[{id:'INV-CAP',ownerUserId:currentUser.id,companyId:'CO-C',kind:'formal',number:'C-1',date:getJalaliNumeric(),
      warehouseId:'WH-C',contactName:'مشتری',items:[{productId:'PC',qty:1,price:1000}],itemsText:'کالا',
      grandTotal:1000,vat:0,accountingStatus:'draft',documentStatus:'draft'}];
    if(typeof afCompanyId==='function'){try{afSetCompanyId('CO-C');}catch(_){}}
    refreshAllSurfaces();
  },capabilities);
}

// همان تابعی که دکمهٔ «قطعی‌سازی» صدا می‌زند؛ پس پیام واقعی رابط سنجیده می‌شود.
async function clickFinalize(page){
  return await page.evaluate(async()=>{
    if(!window.FinoraPostingEngine||typeof window.FinoraPostingEngine.postSourceEvent!=='function')
      return {precondition:'posting engine not loaded',alerts:[],status:null};
    window.__alerts.length=0;
    await finalizeInvoiceDocumentUi('INV-CAP');
    const inv=getMyInvoices().find(i=>i.id==='INV-CAP')||{};
    return {alerts:window.__alerts.slice(),
      status:{accountingStatus:inv.accountingStatus||'',documentStatus:inv.documentStatus||''}};
  });
}

test('a member without the create capability never reaches the server and the invoice stays draft',async({page})=>{
  const {calls}=await openApp(page);
  await seed(page,['read']);
  const res=await clickFinalize(page);
  expect(res.precondition).toBeUndefined();
  // هیچ درخواستی به سرور نرفت.
  expect(calls.length).toBe(0);
  // پیام فارسی روشن، نه کد فنی.
  expect(res.alerts.length).toBeGreaterThan(0);
  expect(res.alerts.join(' ')).toMatch(/دسترسی/);
  expect(res.alerts.join(' ')).not.toMatch(/FINORA_CAPABILITY_REQUIRED/);
  // فاکتور دست‌نخورده مانده است.
  expect(res.status.accountingStatus).not.toBe('posted');
  expect(res.status.documentStatus).not.toBe('posted');
});

test('the same member with the create capability finalizes through the server',async({page})=>{
  const {calls}=await openApp(page);
  await seed(page,['read','create']);
  const res=await clickFinalize(page);
  expect(res.precondition).toBeUndefined();
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.join(',')).toMatch(/post_sale|post_source_event/);
  // پیام موفقیت رابط، و نبود پیام «دسترسی».
  expect(res.alerts.join(' ')).toMatch(/قطعی شد/);
  expect(res.alerts.join(' ')).not.toMatch(/دسترسی/);
});
