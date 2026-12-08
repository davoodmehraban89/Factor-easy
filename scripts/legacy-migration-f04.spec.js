// ============================================================================
// F04 — انتقال دادهٔ قدیمی (localStorage) به حساب ابری.
//
// معیار پذیرش کتابچه:
//   * انتقال فقط با تأیید طرف سرور «انجام‌شده» اعلام شود.
//   * اگر همگام‌سازی شکست بخورد یا کاربر خارج شود، انتقال نیمه‌کاره نماند و
//     در ورود بعدی دوباره و کامل انجام شود.
//   * تکرارپذیری: اجرای دوباره رکورد اضافی نمی‌سازد.
//
// نقص اثبات‌شده در مسیر فعلی: پرچم «انجام شد» بلافاصله پس از
// saveDatastore() (که فقط یک همگام‌سازی زمان‌بندی‌شده است) روی localStorage
// نوشته می‌شد. اگر همگام‌سازی شکست می‌خورد، داده هرگز دوباره فرستاده نمی‌شد.
// ============================================================================
const {test,expect}=require('@playwright/test');
const BASE=process.env.FINORA_BASE||'http://127.0.0.1:4173/_site/index.html';
const COPY=v=>JSON.parse(JSON.stringify(v));

// یک دادهٔ «نسخهٔ قبلی» با شناسه‌های قدیمی (بدون ownerUserId) تا مسیر واقعی
// انتقال (absorbRecords) همان چیزی را بسازد که کاربر روی مرورگر داشت.
const LEGACY={
  companies:[{id:'OLD-CO',name:'شرکت قدیمی',entityType:'legal'}],
  contacts:[{id:'OLD-C1',name:'خریدار قدیمی',role:'customer'}],
  products:[{id:'OLD-P1',name:'کالای قدیمی',code:'LP-1',unit:'عدد',sale_price:1000}],
  invoices:[],
};

async function openLoggedOut(page){
  // (نوع پیام‌ها از هم جدا می‌شود: confirm پرسش، alert اعلام نتیجه.)
  // confirm/alert مرورگر: تأیید می‌کنیم و متن را نگه می‌داریم (پیام موفقیت
  // انتقال باید فقط بعد از تأیید سرور بیاید).
  page.__dialogs=[];
  page.on('dialog',async d=>{page.__dialogs.push(d.type()+':'+String(d.message()));await d.accept();});
  await page.route(/https:\/\/[^/]*supabase\.co\//,r=>r.abort());
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof enterApp==='function'&&typeof pullAll==='function'&&
    window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
}

// سرور ساختگی: finora_sync_records رکوردها را واقعاً نگه می‌دارد تا بتوان
// «تأیید طرف سرور» را از «فقط فرستاده شد» تفکیک کرد.
async function installFakeServer(page,{failFirstSync=false,keepLocal=false}={}){
  await page.evaluate(({failFirstSync,LEGACY,keepLocal})=>{
    window.__server=new Map();
    window.__syncCalls=[];
    window.__syncFail=!!failFirstSync;
    window.__alerts=[];
    window.alert=m=>window.__alerts.push(String(m));
    window.confirm=()=>true;
    if(!keepLocal){
      localStorage.clear();
      localStorage.setItem('easy_factor_commercial_v4_7',JSON.stringify(LEGACY));
    }
    // کشتن ورود خودکار برنامه: این آزمون دربارهٔ bootstrap نیست و pullAll خودکار
    // می‌تواند دستهٔ انتقال را وسط کار بازنویسی کند.
    sb.auth={getSession:async()=>({data:{session:null},error:null}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})};
    fetchCurrentUser=async()=>({id:'FINORA_F04',username:'qa',email:'qa@example.invalid',fullName:'QA F04',
      role:'admin',maxCompanies:2,subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
    maybeShowUserOnboarding=()=>{};
    sb.from=()=>({select:()=>({order(){return this;},async range(){return {
      data:[...window.__server.values()].map(v=>JSON.parse(JSON.stringify(v))),error:null};}})});
    sb.rpc=async(name,args)=>{
      if(name!=='finora_sync_records')return {data:null,error:{message:'Unexpected RPC '+name}};
      window.__syncCalls.push((args.p_upserts||[]).length);
      if(window.__syncFail){
        // یک شکست واقعی شبکه: هیچ چیزی روی سرور نوشته نمی‌شود.
        window.__syncFail=false;
        return {data:null,error:{message:'Network unavailable',code:'QA_NETWORK'}};
      }
      for(const row of args.p_upserts||[])window.__server.set(row.collection+'|'+row.id,
        {collection:row.collection,id:row.id,data:JSON.parse(JSON.stringify(row.data))});
      return {data:null,error:null};
    };
  },{failFirstSync,LEGACY,keepLocal});
}

const serverCounts=page=>page.evaluate(()=>{
  const out={};
  for(const v of window.__server.values())out[v.collection]=(out[v.collection]||0)+1;
  return out;
});

test('legacy data is only declared migrated after the server confirms it',async({page})=>{
  await openLoggedOut(page);
  await installFakeServer(page);
  await page.evaluate(async()=>{await enterApp({id:'FINORA_F04'});});
  // تأیید طرف سرور: همان لحظه‌ای که پرچم «انجام شد» نوشته می‌شود.
  await page.waitForFunction(()=>!!localStorage.getItem('finora_legacy_done_FINORA_F04'),{timeout:15000});
  await page.waitForFunction(()=>!syncRunning&&!syncPending,{timeout:15000});

  const counts=await serverCounts(page);
  expect(counts.companies).toBe(1);
  expect(counts.contacts).toBe(1);
  expect(counts.products).toBe(1);
  // پیام موفقیت فقط یک بار و فقط پس از تأیید سرور.
  // (برای تشخیص پیام از confirm، نوع و متن هر دو نگه داشته می‌شوند.)
  // صفحه alert/confirm را با stub جایگزین می‌کند؛ همان‌جا هم درست سنجیده می‌شود:
  // تنها یک پیام موفقیت، و آن هم بعد از نوشته‌شدن پرچم (یعنی بعد از تأیید سرور).
  const alerts=await page.evaluate(()=>window.__alerts.slice());
  expect(alerts.filter(m=>m.includes('منتقل شد')).length).toBe(1);
  // انتقال، شناسه‌ها را بازنویسی نمی‌کند: همان شناسه‌های قدیمی روی سرور می‌نشینند
  // (مالکیت را سرور از JWT می‌گیرد، پس در payload نمی‌آید).
  expect(await page.evaluate(()=>[...window.__server.keys()].filter(k=>k.startsWith('companies|')))).toEqual(['companies|OLD-CO']);
  // و نسخهٔ محلی دست‌نخورده می‌ماند (انتقال، حذف نیست).
  expect(await page.evaluate(()=>!!localStorage.getItem('easy_factor_commercial_v4_7'))).toBe(true);
});

test('a refused first sync keeps the migration open and the next login completes it',async({page})=>{
  await openLoggedOut(page);
  await installFakeServer(page,{failFirstSync:true});
  await page.evaluate(async()=>{await enterApp({id:'FINORA_F04'});});
  await page.waitForFunction(()=>!syncRunning,{timeout:15000});

  // سرور چیزی نگرفته است و پرچم «انجام شد» نباید نوشته شده باشد.
  expect(await serverCounts(page)).toEqual({});
  const flagged=await page.evaluate(()=>localStorage.getItem('finora_legacy_done_FINORA_F04'));
  expect(flagged).toBeFalsy();

  // شبکه سالم می‌شود؛ همگام‌سازی بعدی باید انتقال را کامل کند، بدون دخالت کاربر.
  await page.evaluate(async()=>{window.__syncFail=false;await runSync();});
  await page.waitForFunction(()=>!syncRunning&&!syncPending,{timeout:15000});
  const counts=await serverCounts(page);
  expect(counts.companies).toBe(1);
  expect(counts.products).toBe(1);
  // پس از تأیید سرور، پرچم انتقال نوشته می‌شود — نه پیش از آن.
  await page.waitForFunction(()=>!!localStorage.getItem('finora_legacy_done_FINORA_F04'),{timeout:15000});
});

test('logging out before confirmation does not lose the batch: next login retries it',async({page})=>{
  await openLoggedOut(page);
  await installFakeServer(page);
  // شبکه کاملاً قطع است: هیچ همگام‌سازی‌ای تأیید نمی‌شود.
  await page.evaluate(()=>{window.__offline=true;
    const real=sb.rpc;sb.rpc=async(n,a)=>(window.__offline?{data:null,error:{message:'offline',code:'QA_OFFLINE'}}:real(n,a));});
  await page.evaluate(async()=>{await enterApp({id:'FINORA_F04'});});
  await page.waitForFunction(()=>!syncRunning,{timeout:15000});
  // چیزی روی سرور نیست و انتقال «انجام‌شده» اعلام نشده است.
  expect(await serverCounts(page)).toEqual({});
  expect(await page.evaluate(()=>localStorage.getItem('finora_legacy_done_FINORA_F04'))).toBeFalsy();

  // خروج، و سپس ورود بعدی با شبکهٔ سالم: همان مسیر واقعی maybeMigrateLegacyData
  // که enterApp در هر ورود صدا می‌زند. نباید داده گم شود.
  await page.evaluate(async()=>{await handleLogout();});
  // خروج، پوستهٔ برنامه را از نو بار می‌کند؛ نشست تازه با همان دادهٔ محلی.
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(()=>typeof enterApp==='function'&&typeof pullAll==='function'&&
    window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  await installFakeServer(page,{keepLocal:true});
  await page.evaluate(async()=>{await enterApp({id:'FINORA_F04'});});
  await page.waitForFunction(()=>!!localStorage.getItem('finora_legacy_done_FINORA_F04'),{timeout:15000});
  const counts=await serverCounts(page);
  expect(counts.companies).toBe(1);
  expect(counts.contacts).toBe(1);
  expect(counts.products).toBe(1);
});

test('running the migration twice never creates duplicate records',async({page})=>{
  await openLoggedOut(page);
  await installFakeServer(page);
  await page.evaluate(async()=>{await enterApp({id:'FINORA_F04'});});
  await page.waitForFunction(()=>!syncRunning&&!syncPending,{timeout:15000});
  const before=await serverCounts(page);
  // اجرای دوبارهٔ خودِ انتقال (مثلاً ورود دوباره با پرچم پاک‌شده)
  await page.evaluate(()=>{localStorage.removeItem('finora_legacy_done_FINORA_F04');maybeMigrateLegacyData();});
  await page.waitForFunction(()=>!syncRunning&&!syncPending,{timeout:15000});
  expect(await serverCounts(page)).toEqual(before);
  expect(before.companies).toBe(1);
});
