// مرحلهٔ ۵ — بودجه‌های p95 که کتابچه تعیین کرده، باید اندازه‌گیری شوند، نه فرض.
//   الف) آماده‌شدن فرم ورود ≤ ۳۰۰۰ms
//   ب) زمان تا «محیط آماده» پس از ورود ≤ ۵۰۰۰ms
//   ج) باز شدن فرم فاکتور ≤ ۳۰۰۰ms
// اندازه‌گیری از داخل مرورگر و روی خروجی build انجام می‌شود؛ سه اجرا و p95.
const {test,expect}=require('@playwright/test');
const BASE=process.env.FINORA_BASE||'http://127.0.0.1:4173/_site/index.html';
const BUDGET={formReady:3000,environmentReady:5000,formOpen:3000};

function p95(xs){const s=[...xs].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.ceil(s.length*0.95)-1)];}

test('login form becomes ready within the 3s budget',async({page})=>{
  const samples=[];
  for(let i=0;i<3;i++){
    await page.goto(BASE,{waitUntil:'domcontentloaded'});
    // مبدأ = navigationStart؛ performance.now() از همان لحظه شمارش می‌شود.
    // اندازه‌گیری «از پایان بارگذاری» عدد بی‌معنی صفر می‌داد.
    const ms=await page.evaluate(async()=>{
      const deadline=performance.now()+15000;
      while(performance.now()<deadline){
        if(window.FinoraStartupStatus?.extensionsReady===true&&document.querySelector('#auth-login-button'))break;
        await new Promise(r=>setTimeout(r,20));
      }
      return Math.round(performance.now());
    });
    samples.push(ms);
  }
  const v=p95(samples);
  console.log('P95_FORM_READY_MS',JSON.stringify({samples,p95:v,budget:BUDGET.formReady}));
  expect(v).toBeLessThanOrEqual(BUDGET.formReady);
});

test('environment is ready after login within the 5s budget',async({page})=>{
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof enterApp==='function'&&window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  const samples=[];
  for(let i=0;i<3;i++){
    const ms=await page.evaluate(async()=>{
      fetchCurrentUser=async()=>({id:'FINORA_UX_FIXTURE',username:'qa',email:'qa@example.invalid',
        fullName:'QA',role:'admin',maxCompanies:2,subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
      maybeMigrateLegacyData=()=>{};
      sb.from=()=>({select:()=>({order(){return this;},async range(){return {data:[],error:null};}})});
      sb.rpc=async()=>({data:null,error:null});
      const t0=performance.now();
      await enterApp();
      const deadline=t0+20000;
      while(performance.now()<deadline){
        if(document.querySelector('#view-dashboard')||document.querySelector('.app-shell'))break;
        await new Promise(r=>setTimeout(r,20));
      }
      // زمان «پس از ورود» = کل زمان از navigationStart منهای لحظهٔ شروع ورود.
      return Math.round(performance.now()-t0);
    });
    samples.push(ms);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>typeof enterApp==='function'&&window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  }
  const v=p95(samples);
  console.log('P95_ENV_READY_MS',JSON.stringify({samples,p95:v,budget:BUDGET.environmentReady}));
  expect(v).toBeLessThanOrEqual(BUDGET.environmentReady);
});

test('the invoice form opens within the 3s budget once the workspace is ready',async({page})=>{
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof enterApp==='function'&&window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  const samples=[];
  for(let i=0;i<3;i++){
    const ms=await page.evaluate(async()=>{
      fetchCurrentUser=async()=>({id:'FINORA_UX_FIXTURE',username:'qa',email:'qa@example.invalid',
        fullName:'QA',role:'admin',maxCompanies:2,subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
      maybeMigrateLegacyData=()=>{};
      sb.from=()=>({select:()=>({order(){return this;},async range(){return {data:[],error:null};}})});
      sb.rpc=async()=>({data:null,error:null});
      if(!window.__entered){await enterApp();window.__entered=true;}
      const t0=performance.now();
      switchView('view-invoices');
      const deadline=t0+15000;
      while(performance.now()<deadline){
        if(document.querySelector('#invoice-items-table-body')&&document.querySelector('#btn-save-invoice'))break;
        await new Promise(r=>setTimeout(r,20));
      }
      return Math.round(performance.now()-t0);
    });
    samples.push(ms);
  }
  const v=p95(samples);
  console.log('P95_FORM_OPEN_MS',JSON.stringify({samples,p95:v,budget:BUDGET.formOpen}));
  expect(v).toBeLessThanOrEqual(BUDGET.formOpen);
});

// اندازه‌گیری تفکیکی مسیر ورود: کتابچه یک عدد کلی نمی‌پذیرد. هر مرحله جدا
// سنجیده می‌شود تا معلوم شود زمان کجا می‌رود (اجزا، مشخصات، اطلاعات شرکت، پوسته).
test('the entry path is measured stage by stage, not as one opaque number',async({page})=>{
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof enterApp==='function'&&window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  const samples=[];
  for(let i=0;i<3;i++){
    const sample=await page.evaluate(async()=>{
      if(typeof window.finoraResetLoginPerf==='function')window.finoraResetLoginPerf();
      fetchCurrentUser=async()=>({id:'FINORA_UX_FIXTURE',username:'qa',email:'qa@example.invalid',
        fullName:'QA',role:'admin',maxCompanies:2,subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
      maybeMigrateLegacyData=()=>{};
      sb.from=()=>({select:()=>({order(){return this;},async range(){return {data:[],error:null};}})});
      sb.rpc=async()=>({data:null,error:null});
      await enterApp();
      return {sample:window.FinoraStartupStatus.lastLogin||null,
        report:typeof window.finoraLoginPerfReport==='function'?window.finoraLoginPerfReport():''};
    });
    samples.push(sample);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>typeof enterApp==='function'&&window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  }
  const valid=samples.filter(s=>s&&s.sample&&s.sample.stages).map(s=>s.sample);
  expect(valid.length).toBeGreaterThan(0);
  const last=valid[valid.length-1];
  // هر چهار مرحله باید اندازه‌گیری شده باشند — نه پرشِ بی‌صدا.
  ['APP_ASSETS','ACCOUNT_CONTEXT','TENANT_RECORDS','SHELL_READY'].forEach(stage=>{
    expect(typeof last.stages[stage],'stage '+stage+' measured').toBe('number');
  });
  // و گزارش متنی پشتیبانی باید همان نمونه‌ها را نشان دهد.
  // گزارش از همان نشستی خوانده می‌شود که اندازه‌گیری در آن انجام شد (پس از
  // reload گزارش صفر است، چون نمونه‌ها در حافظهٔ همان صفحه‌اند).
  const report=(samples.filter(s=>s&&s.report).pop()||{report:''}).report;
  expect(report).toContain('مسیر ورود');
  expect(report).toContain('TENANT_RECORDS');
  console.log('LOGIN_STAGE_SPLIT',JSON.stringify({stages:last.stages,total:last.total}));
});

// اگر سنجش تفکیکی واقعاً کار نکند، همهٔ اعداد صفر می‌مانند و «کندی ورود»
// قابل تشخیص نیست. این سنجه یک تأخیر عمدی در یک مرحله می‌گذارد و می‌خواهد
// همان مرحله بزرگ شود — نه مرحله‌های دیگر.
test('a deliberately slow stage shows up in that stage only',async({page})=>{
  await page.goto(BASE,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof enterApp==='function'&&window.FinoraStartupStatus?.extensionsReady===true,{timeout:20000});
  const out=await page.evaluate(async()=>{
    if(typeof window.finoraResetLoginPerf==='function')window.finoraResetLoginPerf();
    fetchCurrentUser=async()=>({id:'FINORA_UX_FIXTURE',username:'qa',email:'qa@example.invalid',
      fullName:'QA',role:'admin',maxCompanies:2,subscription:{type:'lifetime',status:'active',endDate:'2099-12-31'}});
    maybeMigrateLegacyData=()=>{};
    sb.from=()=>({select:()=>({order(){return this;},async range(){return {data:[],error:null};}})});
    sb.rpc=async()=>({data:null,error:null});
    // تنها مرحلهٔ «اطلاعات شرکت» کند می‌شود.
    const realPull=pullAll;
    pullAll=async(o)=>{await new Promise(r=>setTimeout(r,160));return realPull?realPull(o):undefined;};
    await enterApp();
    return window.FinoraStartupStatus.lastLogin||null;
  });
  expect(out).not.toBeNull();
  expect(out.stages.TENANT_RECORDS).toBeGreaterThanOrEqual(140);   // تأخیر به همان مرحله نسبت داده شد
  expect(out.stages.ACCOUNT_CONTEXT).toBeLessThan(140);            // و به مرحله‌های دیگر نشت نکرد
  expect(out.total).toBeGreaterThanOrEqual(140);
  console.log('LOGIN_STAGE_ATTRIBUTION',JSON.stringify({stages:out.stages,total:out.total}));
});
