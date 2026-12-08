// Credential-free diagnostics. GoTrue health does not check PostgREST.
// A missing manifest is NOT proof that core JS or data reads are unavailable.
async function checkAuthConnectivity(){
  const out=document.getElementById('auth-connectivity-result');
  const button=document.getElementById('auth-connectivity-check');
  if(!out||button?.disabled)return;
  window.FinoraLoginConnectivityReport=null;
  if(button)button.disabled=true;
  out.textContent='در حال بررسی مستقل فایل برنامه و سرور ورود...';
  out.dataset.status='checking';
  try{
    // Public configuration is available even if core.js never loaded.
    const SUPABASE_URL=document.querySelector('meta[name="finora-auth-url"]')?.content||'';
    const SUPABASE_KEY=document.querySelector('meta[name="finora-auth-publishable-key"]')?.content||'';
    if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(SUPABASE_URL)||!/^sb_publishable_[A-Za-z0-9_-]+$/.test(SUPABASE_KEY))throw new Error('DIAGNOSTIC_CONFIGURATION_UNAVAILABLE');
    if(navigator.onLine===false){
      out.textContent='اتصال اینترنت دستگاه قطع است (OFFLINE). اتصال را برقرار کنید و دوباره بررسی کنید.';
      out.dataset.status='offline';
      return;
    }
    const started=performance.now();
    const checkedAt=new Date().toISOString();
    const id=window.crypto?.randomUUID?.()||Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,12);
    const identified=input=>{
      const url=new URL(input,document.baseURI);
      url.searchParams.set('finora_diag',id);
      return url.href;
    };
    // The REST root only returns
    // gateway/OpenAPI status: never call a table, use a user JWT or read records.
    const finoraConnectivityProbe=async(input,init={})=>{
      const probeStarted=performance.now();
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(),12000);
      try{
        const value=await fetch(input,{...init,cache:'no-store',signal:controller.signal});
        // Only headers prove gateway reachability; do not download the body.
        if(value.body)void value.body.cancel().catch(()=>{});
        return {status:'fulfilled',value,durationMs:Math.round(performance.now()-probeStarted)};
      }catch{
        return {status:'rejected',timedOut:controller.signal.aborted,durationMs:Math.round(performance.now()-probeStarted)};
      }finally{clearTimeout(timer);}
    };
    let simpleRequest=Promise.resolve({status:'skipped',durationMs:0});
    // Only an explicitly public key may enter this diagnostic-only URL.
    if(/^sb_publishable_[A-Za-z0-9_-]+$/.test(String(SUPABASE_KEY))){
      const simpleUrl=new URL(SUPABASE_URL+'/auth/v1/health');
      simpleUrl.searchParams.set('apikey',SUPABASE_KEY);
      simpleRequest=finoraConnectivityProbe(identified(simpleUrl.href),{method:'GET',credentials:'omit'});
    }
    const requests=[
      finoraConnectivityProbe(identified(document.querySelector('script[src*="js/core.js"]')?.src||document.querySelector('link[rel="preload"][href*="js/core.js"]')?.href||new URL('js/core.js',document.baseURI).href)),
      finoraConnectivityProbe(identified(new URL('manifest.json',document.baseURI).href)),
      finoraConnectivityProbe(identified(SUPABASE_URL+'/auth/v1/health'),{method:'GET',headers:{apikey:SUPABASE_KEY}}),
      finoraConnectivityProbe(identified(SUPABASE_URL+'/rest/v1/'),{method:'GET',headers:{apikey:SUPABASE_KEY}}),
      simpleRequest
    ];
    const [script,manifest,auth,rest,simple]=await Promise.all(requests);
    const describe=(r,name)=>{
      if(r.status==='rejected')return name+(r.timedOut?'_TIMEOUT':'_NETWORK_ERROR');
      return name+(r.value.ok?'_OK':'_HTTP_'+r.value.status);
    };
    const scriptOk=script.status==='fulfilled'&&script.value.ok;
    const manifestOk=manifest.status==='fulfilled'&&manifest.value.ok;
    const authOk=auth.status==='fulfilled'&&auth.value.status===200;
    const siteCode=describe(script,'SITE_JS');
    const manifestCode=describe(manifest,'MANIFEST');
    const authCode=auth.status==='rejected'?(auth.timedOut?'AUTH_TIMEOUT':'AUTH_UNREACHABLE'):
      (auth.value.status===200?'AUTH_OK':'AUTH_HTTP_'+auth.value.status);
    // A 401/403/404 from REST still proves the gateway responded; 5xx does not.
    // It does NOT prove authenticated tenant reads or RLS authorization.
    const restCode=rest.status==='rejected'?(rest.timedOut?'REST_TIMEOUT':'REST_UNREACHABLE'):'REST_HTTP_'+rest.value.status;
    const restHealthy=rest.status==='fulfilled'&&rest.value.status<500;
    const simpleCode=simple.status==='skipped'?'SIMPLE_SKIPPED':simple.status==='rejected'?(simple.timedOut?'SIMPLE_TIMEOUT':'SIMPLE_UNREACHABLE'):'SIMPLE_HTTP_'+simple.value.status;
    const probes={
      SITE_JS:{code:siteCode,durationMs:script.durationMs},
      MANIFEST:{code:manifestCode,durationMs:manifest.durationMs},
      AUTH:{code:authCode,durationMs:auth.durationMs},
      REST:{code:restCode,durationMs:rest.durationMs},
      SIMPLE:{code:simpleCode,durationMs:simple.durationMs}
    };
    window.FinoraLoginConnectivityReport={id,version:'20261110-login-bootstrap-v6',checkedAt,origin:window.location.origin,durationMs:Math.round(performance.now()-started),probes};
    const codes=[siteCode,manifestCode,authCode,restCode,simpleCode].join(' | ');
    if(!scriptOk&&!manifestOk){
      out.dataset.status='site-error';
      out.textContent='دو فایل بررسی‌شده از این شبکه دریافت نشدند ('+codes+'). با اینترنت دیگری امتحان کنید؛ این آزمون علت قطعی مشکل ورود را مشخص نمی‌کند.';
    }else if(!scriptOk){
      out.dataset.status='site-error';
      out.textContent='فایل اصلی اجرای ورود در این شبکه قابل دریافت نیست، هرچند فایل تنظیمات سایت پاسخ داده است ('+codes+').';
    }else if(!authOk){
      out.dataset.status=auth.status==='rejected'?'auth-unreachable':'auth-http';
      out.textContent='فایل اصلی سایت دریافت می‌شود، اما بررسی سرور ورود موفق نبود ('+codes+'). نتیجه را بدون اطلاعات حساب برای پشتیبانی بفرستید.';
    }else if(!restHealthy){
      out.dataset.status='rest-unreachable';
      out.textContent='فایل ورود و سرور Auth پاسخ می‌دهند، اما مسیر دریافت اطلاعات شرکت (REST) پاسخ سالم نداده است ('+codes+'). این مورد می‌تواند باعث توقف ورود شود.';
    }else if(!manifestOk){
      out.dataset.status='site-warning';
      out.textContent='فایل اجرایی و سرور ورود در دسترس‌اند، اما فایل تنظیمات سایت دریافت نشد ('+codes+'). این مورد به‌تنهایی مانع ورود را ثابت نمی‌کند.';
    }else{
      out.dataset.status='ok';
      out.textContent='فایل‌های سایت و درگاه‌های Auth و REST پاسخ داده‌اند ('+codes+'). این نتیجه ورود موفق یا صحت مجوزها و دریافت اطلاعات شرکت را تأیید نمی‌کند.';
    }
    if(simple.status==='fulfilled'&&simple.value.status===200&&(!authOk||!restHealthy)){
      out.textContent+=' درخواست سادهٔ همان سرور پاسخ داده، اما مسیر استاندارد برنامه موفق نبوده است؛ علت این تفاوت هنوز مشخص نیست.';
    }
    out.textContent+=' [UTC '+checkedAt+' | DIAG '+id+' | '+Object.entries(probes).map(([name,result])=>name+'='+result.durationMs+'ms').join(' | ')+']';
  }catch{
    out.textContent='بررسی مستقل اتصال کامل نشد (DIAGNOSTIC_FAILED). بدون ارسال رمز یا اطلاعات حساب دوباره امتحان کنید.';
    out.dataset.status='error';
  }finally{
    if(button)button.disabled=false;
  }
}
function isAuthNetworkError(error){
  if(error?.code==='invalid_credentials'||error?.status===400||error?.status===401)return false;
  return /fetch|network|load failed|timeout|abort/i.test(String(error?.message||''));
}


// This file runs before core and the generated handlers. Diagnostics must stay
// usable when either critical script fails; never read or store form values.
(function(){
 const button=document.getElementById('auth-connectivity-check');
 if(button&&!button.dataset.finoraDiagnosticBound){
  button.addEventListener('click',checkAuthConnectivity);
  button.dataset.finoraDiagnosticBound='true';button.disabled=false;
 }
 const ready=()=>window.FinoraStartupStatus?.authFormReady===true;
 const reload=document.getElementById('auth-reload-page');
 if(reload&&!reload.dataset.finoraReloadBound){
  reload.addEventListener('click',()=>window.location.reload());
  reload.dataset.finoraReloadBound='true';
 }
 let failureCode=null;
 function unavailable(code){
  failureCode=code;
  if(ready())return;
  const status=document.getElementById('auth-login-status');
  if(status){
    status.dataset.state='error';
    // پیام قبلی فقط «رفرش» می‌گفت؛ اما رفرش همان درخواست شکست‌خورده را تکرار می‌کند.
    // اکنون گزینهٔ درست، تلاش دوبارهٔ همان بارگذاری با URL تازه است.
    status.textContent=code==='LOGIN_CORE_LOAD_FAILED'
      ? 'بارگذاری فایل اصلی فرم ورود از شبکه انجام نشد ('+code+'). با دکمهٔ «تلاش دوباره برای بارگذاری فرم ورود» یک بار دیگر (با نسخهٔ تازهٔ فایل) امتحان کنید؛ اگر تکرار شد، اتصال/فیلترشکن را عوض کنید و صفحه را دوباره بارگذاری کنید.'
      : 'آماده‌سازی دکمه‌های ورود کامل نشد ('+code+'). اتصال را بررسی کنید و سپس صفحه را دوباره بارگذاری کنید.';
  }
  if(reload)reload.hidden=false;
  const retry=document.getElementById('auth-core-retry');
  if(retry)retry.hidden=code!=='LOGIN_CORE_LOAD_FAILED';
 }
 const deadline=setTimeout(()=>unavailable(failureCode||'LOGIN_BOOTSTRAP_TIMEOUT'),6000);
 window.finoraReportLoginBootstrapFailure=()=>unavailable(failureCode||'LOGIN_ACTIONS_LOAD_FAILED');
 window.finoraMarkLoginBootstrapReady=()=>{clearTimeout(deadline);if(reload)reload.hidden=true;};

 // ---------------------------------------------------------------------------
 // بازیابی بارگذاری core.js — گزارش واقعی کاربر: اگر یک بار بارگذاری core شکست
 // بخورد (شبکهٔ ناپایدار/فیلترینگ/پاسخ نیمه‌کاره/کش خراب) دکمه‌های ورود برای همیشه
 // غیرفعال می‌ماندند و تنها راه، رفرش دستی بود که همان درخواست شکست‌خورده و همان
 // URL کش‌شده را تکرار می‌کرد.
 //
 // قرارداد این بخش:
 //   * حداکثر دو تلاش خودکار، هر بار با URL تازه (کش‌شکن) تا پاسخ خراب کش تکرار نشود.
 //   * بارگذاری کند «شکست» نیست: تا وقتی خودِ اسکریپت خطای بارگذاری نداده، تلاش
 //     خودکار انجام نمی‌شود؛ پس core دو بار اجرا نمی‌شود.
 //   * اگر تلاش‌ها تمام شد، دکمهٔ صریح «تلاش دوباره» نمایش داده می‌شود؛ فرم ورود
 //     هرگز به‌صورت مرده رها نمی‌شود.
 //   * هیچ مقدار فرم خوانده یا ارسال نمی‌شود؛ فقط مسیر فایل دوباره درخواست می‌شود.
 // ---------------------------------------------------------------------------
 const MAX_AUTO_CORE_RETRIES=2;
 let coreAttempts=0;
 let coreHandled=false;
 const coreScript=()=>document.querySelector('script[src*="js/core.js"]');
 const coreRetryButton=document.getElementById('auth-core-retry');
 const coreState=()=>{window.FinoraStartupStatus=window.FinoraStartupStatus||{};window.FinoraStartupStatus.coreRetryCount=coreAttempts;};
 coreState();
 function currentCoreUrl(){return coreScript()?.src||'';}
 function freshCoreUrl(){
  const url=new URL(currentCoreUrl()||new URL('js/core.js',document.baseURI).href,document.baseURI);
  url.searchParams.set('v',String(url.searchParams.get('v')||'0')+'-r'+coreAttempts+'-'+Date.now().toString(36));
  return url.href;
 }
 function loadCore(force){
  if(coreHandled)return;
  if(force!==true&&coreAttempts>=MAX_AUTO_CORE_RETRIES)return;
  coreAttempts+=1;coreState();
  if(coreRetryButton)coreRetryButton.hidden=true;
  const script=document.createElement('script');
  script.src=freshCoreUrl();
  script.async=false;
  script.onload=()=>{coreHandled=true;coreState();};
  script.onerror=()=>{
   if(coreAttempts<MAX_AUTO_CORE_RETRIES)loadCore();
   else unavailable('LOGIN_CORE_LOAD_FAILED');
  };
  document.head.appendChild(script);
 }
 if(coreRetryButton){
  coreRetryButton.addEventListener('click',()=>{
   if(ready())return;
   coreHandled=false;coreAttempts=MAX_AUTO_CORE_RETRIES-1; // یک تلاش دیگر، با URL تازه
   loadCore(true);
  });
 }
 const showRetry=()=>{if(coreRetryButton)coreRetryButton.hidden=!ready();};
 window.addEventListener('error',event=>{
  if(ready())return;
  const script=event.target?.tagName==='SCRIPT';
  const source=String(script?event.target.src:event.filename||'');
  let name='';try{name=new URL(source,document.baseURI).pathname.split('/').pop();}catch{return;}
  if(name==='core.js'){
   if(script){loadCore();showRetry();}          // تلاش خودکار با URL تازه
   else unavailable('LOGIN_CORE_EXECUTION_FAILED');
  }
  else if(name==='generated-event-handlers.js')unavailable('LOGIN_ACTIONS_LOAD_FAILED');
 },true);
})();
