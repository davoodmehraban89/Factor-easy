const STORAGE_KEY = 'easy_factor_commercial_v4_7';
const AUTH_KEY = 'easy_factor_auth_users_v4_7';

window.pendingElectronicDoc = null;

function toPersianDigits(str){if(str===null||str===undefined)return '';return String(str).replace(/[0-9]/g,d=>'۰۱۲۳۴۵۶۷۸۹'[d]);}
function formatToJalali(dateInput){
  if(!dateInput)return '—';
  let dateObj;
  if(dateInput instanceof Date)dateObj=dateInput;
  else if(typeof dateInput==='string'&&dateInput.includes('/'))return toPersianDigits(dateInput);
  else{const str=String(dateInput).split('T')[0];const parts=str.split('-');if(parts.length===3)dateObj=new Date(parseInt(parts[0]),parseInt(parts[1])-1,parseInt(parts[2]),12,0,0);else dateObj=new Date(dateInput);}
  if(isNaN(dateObj.getTime()))return toPersianDigits(String(dateInput));
  return new Intl.DateTimeFormat('fa-IR-u-ca-persian',{year:'numeric',month:'2-digit',day:'2-digit'}).format(dateObj);
}
function getRemainingDays(endDateStr){
  if(!endDateStr)return 0;
  if(String(endDateStr).startsWith('2099'))return Infinity;
  const str=String(endDateStr).split('T')[0];const parts=str.split('-');
  if(parts.length!==3)return 0;
  const end=new Date(parseInt(parts[0]),parseInt(parts[1])-1,parseInt(parts[2]),23,59,59);
  return Math.ceil((end.getTime()-new Date().getTime())/(1000*60*60*24));
}
function addDaysToDate(baseDateStr,days){
  let d;
  if(baseDateStr){const parts=String(baseDateStr).split('T')[0].split('-');d=new Date(parseInt(parts[0]),parseInt(parts[1])-1,parseInt(parts[2]),12,0,0);}
  else{const tp=todayISO().split('-');d=new Date(parseInt(tp[0]),parseInt(tp[1])-1,parseInt(tp[2]),12,0,0);}
  if(isNaN(d.getTime()))d=new Date();
  d.setDate(d.getDate()+days);
  return d.toISOString().split('T')[0];
}

const SUPABASE_URL='https://hcsixhqbyuhpshfwqpjx.supabase.co';
const SUPABASE_KEY='sb_publishable_2y8IsGdhqeLDPkEp7mBF4w_X4yji16D'; // publishable (public by design); access is enforced by RLS on the server
// Browser fetch otherwise may hang indefinitely on unstable ISPs. Bound only
// Auth transport requests; financial record requests keep their own semantics.
// This abort ends the pending transport read and permits a retryable error.
async function finoraBoundedAuthFetch(input,init={},timeoutMs=12000){
  const url=typeof input==='string'?input:String(input?.url||input||'');
  if(!url.includes('/auth/v1/'))return fetch(input,init);
  const controller=new AbortController();
  const upstream=init?.signal||input?.signal;
  const abortFromUpstream=()=>controller.abort();
  if(upstream?.aborted)controller.abort();
  else if(upstream)upstream.addEventListener('abort',abortFromUpstream,{once:true});
  const timeout=setTimeout(()=>controller.abort(),timeoutMs);
  try{
    const response=await fetch(input,{...init,signal:controller.signal});
    // Fetch resolves at headers; keep the deadline until the Auth body arrives.
    await response.clone().arrayBuffer();
    return response;
  }finally{
    clearTimeout(timeout);
    if(upstream)upstream.removeEventListener('abort',abortFromUpstream);
  }
}
const FINORA_AUTH_STORAGE_KEY='sb-'+new URL(SUPABASE_URL).hostname.split('.')[0]+'-auth-token';
const sb=window.supabase.createClient(SUPABASE_URL,SUPABASE_KEY,{global:{fetch:finoraBoundedAuthFetch},auth:{storageKey:FINORA_AUTH_STORAGE_KEY,persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,flowType:'pkce'}});
const ID_RE=/^[A-Za-z0-9_-]{1,64}$/;
const COLLS=['companies','contacts','products','invoices','purchases','cheques','expenses','payments','settings','fiscalYears','accounts','dimensionTypes','dimensionValues','accountDimensionRules','branches','projects','projectLinks','postingProfiles','journalVouchers','journalLines','journalLineDimensions','contracts','contractAmendments','contractParties','contractDeductions','guarantees','guaranteeEvents','contractStatements','phase4Audit','warehouses','stockMovements','inventoryCounts','fixedAssets','assetDepreciations','currencies','exchangeRates','costCenters','importBatches','integrationConnections','integrationOutbox','phase5Audit','employees','employmentContracts','employeeLeave','cashboxes','pettyCashFunds','complianceRules','payrollRuns','payrollLines','employeeBenefitAccruals','pettyCashTransactions','budgets','costDrivers','costAllocations','intercompanyTransactions','enterpriseAudit'];

function esc(v){return String(v==null?'':v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
function todayISO(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}

let currentUser=null;
let authBusy=false;
// Authentication starts independently of the optional ERP modules.
let finoraAppAssetsResolve,finoraAppAssetsReject;
window.FinoraAppAssetsReady=new Promise((resolve,reject)=>{finoraAppAssetsResolve=resolve;finoraAppAssetsReject=reject;});
window.FinoraAppAssetsReady.catch(()=>{});
// Defer DOM-ready module setup until every required app asset has executed.
// This keeps classic-script dependency order intact when Pages loads bundles
// after DOMContentLoaded, and prevents partial UI initialization on asset failure.
window.finoraWhenAppAssetsReady=function(callback){
  if(typeof callback!=='function')return Promise.resolve(false);
  const ready=window.FinoraAppAssetsReady;
  if(!ready||typeof ready.then!=='function'){
    return Promise.resolve().then(callback).catch(error=>{
      console.error('Finora deferred app initializer failed',error);
      return false;
    });
  }
  return ready.then(()=>callback()).catch(error=>{
    if(window.FinoraStartupStatus?.appAssetsReady===true)
      console.error('Finora deferred app initializer failed',error);
    return false;
  });
};
// The account entitlement lookup MUST NOT race the organization module's
// fetchCurrentUser wrapper. Do not stall the separate interactive login form.
window.FinoraStartupStatus={
  authFormReady:false,authSessionChecked:false,authChecked:false,extensionsReady:false,
  pendingStage:null,pendingAsset:null,pendingAssetAttempt:0,assetRetryCount:0,
  lastFailedAsset:null,lastLoadedAsset:null,appAssetsReady:false,organizationContextReady:false
};
let finoraOrganizationContextResolve;
window.FinoraOrganizationContextReady=new Promise(resolve=>{finoraOrganizationContextResolve=resolve;});
window.finoraMarkOrganizationContextReady=()=>{
  const state=window.FinoraStartupStatus;
  state.organizationContextReady=true;
  if(state.appAssetsReady)state.pendingStage=null;
  finoraOrganizationContextResolve();
};
window.finoraMarkAppAssetsReady=()=>{
  const state=window.FinoraStartupStatus;
  state.appAssetsReady=true;
  if(state.organizationContextReady)state.pendingStage=null;
  finoraAppAssetsResolve();
};
window.finoraMarkAppAssetsFailed=()=>{
  window.FinoraStartupStatus.appAssetsReady=false;
  window.FinoraStartupStatus.pendingStage='APP_ASSETS';
  finoraAppAssetsReject(new Error('FINORA_APP_ASSETS_UNAVAILABLE'));
};

// Failed attempts are recorded here, but the asset loader owns the retry policy.
// A first network error must not reject readiness before the retry is attempted.
window.addEventListener('error',event=>{
  const target=event.target;
  if(target?.tagName!=='SCRIPT')return;
  const source=String(target.src||'');
  const match=source.match(/\/finora-pages-(?:foundation|business|accounting)\.js(?:\?|$)/);
  if(!match)return;
  window.FinoraStartupStatus.lastFailedAsset=source.split('/').pop().split('?')[0];
},true);
function setAuthLoginStatus(message,state){
  const el=document.getElementById('auth-login-status');
  if(el){el.textContent=message;el.dataset.state=state||'ready';}
}
// Fixed, credential-free bootstrap steps only. Do not collect URLs, user
// identities, payloads, bearer tokens or third-party response bodies.
const FINORA_LOGIN_STEP_LABELS=Object.freeze({
  ACCOUNT_CONTEXT:'مشخصات و دسترسی حساب',
  PROFILE:'مشخصات کاربر',
  ORG_MEMBERSHIP:'عضویت سازمانی',
  ORG_ACCESS:'مجوزها و اشتراک سازمان',
  APP_ASSETS:'اجزای نرم‌افزار',
  TENANT_RECORDS:'اطلاعات شرکت'
});
const finoraPendingLoginReads=new Map();
function finoraPendingLoginStages(){
  return [...finoraPendingLoginReads.keys()].sort();
}
function finoraTrackLoginRead(stage,promise){
  if(!Object.prototype.hasOwnProperty.call(FINORA_LOGIN_STEP_LABELS,stage))
    return Promise.resolve(promise);
  const started=Date.now();
  finoraPendingLoginReads.set(stage,(finoraPendingLoginReads.get(stage)||0)+1);
  return Promise.resolve(promise).finally(()=>{
    const count=finoraPendingLoginReads.get(stage)||0;
    if(count<=1)finoraPendingLoginReads.delete(stage);
    else finoraPendingLoginReads.set(stage,count-1);
    // سنجش تفکیکی مسیر ورود: هر مرحله جدا اندازه‌گیری می‌شود تا «کندی ورود»
    // به یک عدد کلی تبدیل نشود که نتوان از آن تصمیم گرفت.
    if(typeof window.finoraRecordLoginStage==='function')window.finoraRecordLoginStage(stage,Date.now()-started);
  });
}
function finoraLoginStageDescription(codes){
  const valid=codes.filter(code=>Object.prototype.hasOwnProperty.call(FINORA_LOGIN_STEP_LABELS,code));
  return valid.length?valid.map(code=>FINORA_LOGIN_STEP_LABELS[code]).join('، '):'پاسخ درخواست نامشخص';
}

// Abort a stuck read or optional startup barrier without claiming a half-loaded
// financial workspace is usable. Only the login hydration path uses this.
function finoraAbortableRead(promise,signal){
  if(!signal)return Promise.resolve(promise);
  if(signal.aborted)return Promise.reject(new Error('FINORA_LOGIN_READ_TIMEOUT'));
  return new Promise((resolve,reject)=>{
    const abort=()=>{signal.removeEventListener('abort',abort);reject(new Error('FINORA_LOGIN_READ_TIMEOUT'));};
    signal.addEventListener('abort',abort,{once:true});
    Promise.resolve(promise).then(
      value=>{signal.removeEventListener('abort',abort);if(signal.aborted)reject(new Error('FINORA_LOGIN_READ_TIMEOUT'));else resolve(value);},
      err=>{signal.removeEventListener('abort',abort);reject(err);}
    );
  });
}


const EMAIL_RE=/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const OTP_RE=/^[0-9]{6,10}$/;
let otpEmail='',otpCooldownUntil=0,otpCreateUser=false,pendingAuthUser=null;

function normalizeEmail(raw){return String(raw||'').trim().toLowerCase();}
function isStrongPassword(v){const s=String(v||'');return s.length>=8&&/[A-Za-z]/.test(s)&&/[0-9]/.test(s);}
function toEnDigits(s){
  return String(s||'').replace(/[۰-۹]/g,d=>'۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g,d=>'٠١٢٣٤٥٦٧٨٩'.indexOf(d));
}
const PROFESSIONAL_ROLE_LABELS={business_owner:'مالک / مدیر کسب‌وکار',financial_manager:'مدیر مالی',chief_accountant:'رئیس حسابداری',accountant:'حسابدار',treasury:'خزانه‌دار',sales:'فروش / بازرگانی',warehouse:'انباردار',auditor:'حسابرس / ناظر',other:'سایر'};
function buildUserFromRows(profile,lic){
  const hasLicense=!!lic;
  const sub=hasLicense?{type:lic.plan,startDate:lic.starts_at,endDate:lic.ends_at,status:lic.status}:{type:'none',startDate:null,endDate:null,status:'unavailable'};
  return {id:profile.id,email:profile.email||'',fullName:profile.full_name||'',username:profile.username||profile.email||'',role:profile.role,maxCompanies:hasLicense?Math.max(1,Number(lic.max_companies||1)):1,licenseCapacityServerReady:hasLicense&&Object.prototype.hasOwnProperty.call(lic,'max_companies'),subscription:sub,subscriptionType:sub.type,subscriptionStart:sub.startDate,subscriptionEnd:sub.endDate,licenseStatus:sub.status};
}
async function fetchCurrentUser(authUser,{signal}={}){
  let query=sb.from('profiles').select('id,email,username,full_name,role').eq('id',authUser.id);
  if(signal&&typeof query.abortSignal==='function')query=query.abortSignal(signal);
  const p=await finoraTrackLoginRead('PROFILE',finoraAbortableRead(query.single(),signal));
  if(p.error)throw p.error;
  return buildUserFromRows(p.data,null);
}
function canWrite(){
  if(!currentUser)return false;
  const s=currentUser.subscription||{};
  if(s.status!=='active'&&s.status!=='trial')return false;
  if(s.type==='lifetime')return true;
  return String(s.endDate||'')>=todayISO();
}
function requireWrite(){
  if(canWrite())return true;
  alert('اشتراک شما منقضی یا لغو شده است؛ امکان ثبت یا ویرایش اطلاعات وجود ندارد. اطلاعات قبلی شما همچنان قابل مشاهده و پشتیبان‌گیری است. برای تمدید با پشتیبانی تماس بگیرید.');
  return false;
}
function authMsg(err){
  const m=(err&&err.message)||'';
  const c=(err&&(err.code||err.error_code))||'';
  if(c==='invalid_credentials'||/Invalid login credentials/i.test(m))return 'ایمیل یا رمز عبور اشتباه است. اگر رمز ندارید یا فراموش کرده‌اید، «ادامه با کد ایمیل» را بزنید.';
  if(c==='otp_expired'||/expired|invalid.*token|token.*invalid/i.test(m))return 'کد اشتباه است یا منقضی شده. دوباره کد بگیرید.';
  if(c==='over_email_send_rate_limit'||c==='over_request_rate_limit'||/rate limit|too many|security purposes/i.test(m))return 'تعداد درخواست‌ها زیاد است؛ چند دقیقه بعد دوباره تلاش کنید.';
  if(c==='email_address_invalid'||/email address.*invalid|unable to validate email/i.test(m))return 'آدرس ایمیل معتبر نیست.';
  if(c==='email_not_confirmed'||/Email not confirmed/i.test(m))return 'ایمیل هنوز تأیید نشده است. از «ادامه با کد ایمیل» استفاده کنید.';
  if(c==='validation_failed'&&/provider/i.test(m)||/provider is not enabled|unsupported provider/i.test(m))return 'ورود با Google هنوز در سرور فعال نشده است.';
  if(c==='weak_password'||/password.*(weak|short|at least)/i.test(m))return 'رمز عبور ضعیف است؛ حداقل ۸ کاراکتر و ترکیب حروف و عدد استفاده کنید.';
  if(c==='same_password'||/different from the old password/i.test(m))return 'رمز جدید باید با رمز قبلی فرق داشته باشد.';
  if(/fetch|network|load failed|timeout|abort/i.test(m))return 'مرورگر به سرویس ورود دسترسی پیدا نکرد. از دکمه «بررسی اتصال به سرور ورود» استفاده کنید؛ برای این خطا نیازی به تغییر رمز عبور نیست.';
  return 'خطا: '+m;
}
function showAuthPanel(name){
  const ids={main:'auth-form-container',otp:'auth-otp-container',setpass:'auth-setpass-container',recovery:'auth-recovery-container'};
  Object.keys(ids).forEach(k=>{const el=document.getElementById(ids[k]);if(el)el.style.display=(k===name)?'block':'none';});
}
function backToAuthMain(){pendingAuthUser=null;otpCreateUser=false;showAuthPanel('main');}
function reportOAuthReturnError(){
  if(window.FinoraPasswordRecovery?.active)return;
  try{
    const q=new URLSearchParams(window.location.search);
    const h=new URLSearchParams((window.location.hash||'').replace(/^#/,''));
    const desc=q.get('error_description')||h.get('error_description');
    if(desc){
      alert('ورود با Google انجام نشد: '+desc.replace(/\+/g,' '));
      window.history.replaceState({},document.title,window.location.pathname);
    }
  }catch(e){}
}
let finoraAuthInitStarted=false;
let finoraInitialSessionCheck=Promise.resolve();
// مهلت‌های مسیر ورود — جدا از مهلت تلاش‌های کاربر.
const LOGIN_STAGE_DEADLINES=Object.freeze({restore:8000,recoveryModule:8000});
// هر انتظار در مسیر ورود باید پایان داشته باشد؛ این تابع همان تضمین است.
// آیا این بازدید، بازگشت از پیوند بازیابی رمز است؟
function finoraRecoveryRequested(){
  try{
    const u=new URL(window.location.href);
    return u.searchParams.get('finora_recovery')==='1'||/(^|&)type=recovery(&|$)/.test(u.hash.replace(/^#/,''));
  }catch(_){return false;}
}
// انتظار محدود برای ماژول بازیابی (حداکثر تا مهلت، هرگز بی‌پایان).
function finoraWaitForRecovery(ms){
  return new Promise(resolve=>{
    const started=Date.now();
    const budget=ms||8000;
    const tick=()=>{
      if(window.FinoraPasswordRecovery)return resolve(true);
      if(Date.now()-started>budget)return resolve(false);
      setTimeout(tick,50);
    };
    tick();
  });
}
function boundedLoginStage(promise,ms,label){
  let timer=null;
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{const e=new Error('FINORA_LOGIN_STAGE_TIMEOUT');e.finoraStageTimeout=label||'STAGE';reject(e);},ms);});
  return Promise.race([Promise.resolve(promise),timeout]).finally(()=>clearTimeout(timer));
}
async function initAuthSystem(){
  if(finoraAuthInitStarted)return;
  finoraAuthInitStarted=true;
  const screen=document.getElementById('auth-screen');
  if(screen)screen.style.display='flex';
  showAuthPanel(window.FinoraPasswordRecovery?.active?'recovery':'main');
  // Production externalizes onclick attributes under strict CSP. Do not mark
  // the controls ready until those actual click listeners are registered.
  const builtHandlers=!!screen?.querySelector('[data-finora-handler-0]');
  const canUseActions=typeof checkAuthConnectivity==='function'&&(!builtHandlers||window.FinoraLoginActionsBound===true);
  if(canUseActions&&screen)screen.querySelectorAll('button').forEach(button=>{button.disabled=false;});
  window.FinoraPasswordRecovery?.render();
  window.FinoraStartupStatus.authFormReady=canUseActions;
  if(canUseActions)window.finoraMarkLoginBootstrapReady?.();
  // وضعیت «در حال انجام» باید از لحظهٔ بارگذاری دیده شود، نه فقط پس از کلیک؛
  // وگرنه کاربر فکر می‌کند فرم آماده است و منتظر نمی‌ماند.
  if(window.__finoraRestorePending&&!window.finoraLoginAttempts?.current())
    setAuthLoginStatus('در حال بررسی نشست قبلی...','loading');
  const reload=document.getElementById('auth-reload-page');
  if(reload){
    reload.hidden=canUseActions;
    if(!reload.dataset.finoraReloadBound){
      reload.addEventListener('click',()=>window.location.reload());
      reload.dataset.finoraReloadBound='true';
    }
  }
  // پیام «آماده است» نباید وضعیت یک ورودِ در جریان را پاک کند.
  const busyNow=!!window.finoraLoginAttempts?.current()||window.__finoraRestorePending===true;
  if(!busyNow)setAuthLoginStatus(canUseActions?'فرم ورود و دکمه‌ها آماده هستند.':'عملکرد دکمه‌های ورود بارگذاری نشده است؛ صفحه را دوباره بارگذاری کنید.',canUseActions?'ready':'error');
  if(!canUseActions)window.finoraReportLoginBootstrapFailure?.();
  // Remove the legacy plaintext user database that older versions kept in this browser.
  try{localStorage.removeItem(AUTH_KEY);}catch(e){}
  try{sessionStorage.removeItem('easy_factor_session_v4_7');}catch(e){}
  reportOAuthReturnError();
  sb.auth.onAuthStateChange((ev,session)=>{window.FinoraPasswordRecovery?.handleEvent(ev,session);if(ev==='SIGNED_OUT'&&currentUser){window.location.reload();}});
  try{
    // بازگشت از پیوند بازیابی رمز: خواندن نشستِ عمومی با مسیر بازیابی بر سر قفل
    // SDK رقابت می‌کند و پیوند سالم را «منقضی» نشان می‌داد. در این حالت خواندن
    // عمومی انجام نمی‌شود و مسیر بازیابی خودش نشست را می‌سازد.
    if(finoraRecoveryRequested()){
      // ترتیب مهم است: اول ماژول بازیابی، بعد خواندن نشست، بعد واگذاری به آن.
      // خواندنِ نشست پیش از آماده‌شدن ماژول، با مسیر بازیابی بر سر قفل SDK
      // رقابت می‌کرد و پیوند سالم را «منقضی» نشان می‌داد.
      await boundedLoginStage(finoraWaitForRecovery(),LOGIN_STAGE_DEADLINES.recoveryModule,'RECOVERY_MODULE').catch(()=>{});
      const restored=await boundedLoginStage(sb.auth.getSession(),LOGIN_STAGE_DEADLINES.restore,'RESTORE_SESSION').catch(()=>null);
      finoraInitialSessionCheck=Promise.resolve(restored);
      window.FinoraStartupStatus.recoveryOrderedSessionRead=true;
      if(window.FinoraPasswordRecovery?.active){await window.FinoraPasswordRecovery.resume(sb,restored?.data?.session);}
      return;
    }
    finoraInitialSessionCheck=sb.auth.getSession();
    // پنجرهٔ «نشست قبلی مالک ورود است»: کوتاه و محدود به همان مهلت. پس از آن،
    // کلیک کاربر به تلاش واقعی تبدیل می‌شود (نقص حادثه: این پنجره بی‌پایان بود).
    window.__finoraRestorePending=true;window.__finoraRestoreStartedAt=Date.now();
    const finishRestore=()=>{window.__finoraRestorePending=false;};
    // پنجره تا پایان استقرار خودکار باز می‌ماند (نه فقط تا حل‌شدن وعده)؛ و در
    // هر حالت با مهلت بسته می‌شود.
    window.__finoraFinishRestoreWindow=finishRestore;
    // اگر استقرار خودکار شروع شود، پنجره بسته می‌شود (چون authBusy مالک می‌شود).
    window.__finoraRestoreOwned=()=>{window.__finoraRestorePending=false;};
    // پنجره فقط تا مهلت معتبر است؛ حتی اگر هرگز تسویه نشود، دست‌کم کران‌دار است.
    setTimeout(()=>{window.__finoraRestorePending=false;
      },
      LOGIN_STAGE_DEADLINES.restore);
    // نشست قبلی با مهلت: اگر SDK پاسخ ندهد، فرم ورود قفل نمی‌شود و کاربر
    // می‌تواند با رمز وارد شود (نقص حادثه: انتظار بی‌پایان همین‌جا).
    // مقدار حل‌شده همان {data,error} خودِ SDK است؛ بازبسته‌بندی نمی‌شود.
    const restore=await boundedLoginStage(finoraInitialSessionCheck,LOGIN_STAGE_DEADLINES.restore,'RESTORE_SESSION')
      .then(value=>({value})).catch(()=>({timeout:true}));
    if(restore.timeout){
      console.warn('Finora session restore did not settle in time; the login form stays usable.');
      window.FinoraStartupStatus.sessionRestoreTimedOut=true;
    }
    const data=restore.value;
    const restoredSession=finoraSessionFrom(data);
    if(!restoredSession){window.__finoraFinishRestoreWindow&&window.__finoraFinishRestoreWindow();}
    if(window.FinoraPasswordRecovery?.active){await window.FinoraPasswordRecovery.resume(sb,restoredSession);return;}
    // تلاش صف‌شدهٔ کاربر بر استقرار خودکار مقدم است: کاربر خواسته با رمز وارد شود.
    if(window.__finoraQueuedLogin&&!authBusy){
      // پنجرهٔ بازیابی همین‌جا بسته می‌شود؛ وگرنه تلاش صف‌شده دوباره «صف» و
      // برای همیشه معلق می‌شد (کلیک کاربر هیچ‌وقت اجرا نمی‌شد).
      window.__finoraQueuedLogin=false;
      window.__finoraFinishRestoreWindow&&window.__finoraFinishRestoreWindow();
      await window.handleLogin();
      return;
    }
    if(restoredSession&&!authBusy&&!window.finoraLoginAttempts?.current()){
      window.__finoraRestoreOwned&&window.__finoraRestoreOwned();
      setAuthLoginStatus('نشست قبلی تأیید شد؛ در حال آماده‌سازی محیط...','loading');
      authBusy=true;
      try{
        const restoredEntry=await enterApp(restoredSession.user,{autoRestore:true});
        if(!restoredEntry||restoredEntry.ok!==true){
          // نشست معتبر بود ولی محیط ساخته نشد: فرم قابل‌استفاده برمی‌گردد.
          window.FinoraStartupStatus.sessionRestoreIncomplete=true;
          if(restoredEntry?.code==='BOOT_APP_ASSETS_FAILED')window.finoraLoginAttempts?.markFailed();
          setAuthLoginStatus('نشست قبلی پیدا شد ولی محیط شرکت آماده نشد؛ با رمز دوباره وارد شوید. ('+((restoredEntry&&restoredEntry.code)||'BOOT_ENTER_APP_FAILED')+')','error');
        }
      }finally{authBusy=false;window.__finoraFinishRestoreWindow&&window.__finoraFinishRestoreWindow();}
      return;
    }
  }catch(e){console.error(e);}
  finally{
    window.FinoraStartupStatus.authSessionChecked=true;
    if(window.FinoraStartupStatus.extensionsReady)window.FinoraStartupStatus.authChecked=true;
  }
}
window.handleLogin=async function handleLogin(){
  if(window.FinoraPasswordRecovery?.active)return;
  const L=window.finoraLoginAttempts;
  // کلیک کاربر در پنجرهٔ بازیابی نشست: «صف» می‌شود، نه نادیده. اگر نشست قبلی
  // تا مهلت پاسخ نداد، همین تلاش صف‌شده با رمز ادامه می‌یابد (نقص حادثه: این
  // انتظار بی‌پایان بود).
  if(!window.__finoraRestorePending)window.__finoraQueuedLogin=false;   // نشانهٔ کهنه پاک شود
  if(window.__finoraRestorePending&&(Date.now()-(window.__finoraRestoreStartedAt||0))<LOGIN_STAGE_DEADLINES.restore){
    if(window.__finoraQueuedLogin){
      // کلیک دوم در همان بازه: تکرار درخواست ممنوع، ولی وضعیت صادق است.
      setAuthLoginStatus('درخواست ورود قبلی هنوز در حال انجام است؛ نتیجه تا چند لحظه اعلام می‌شود.','busy');
      return;
    }
    window.__finoraQueuedLogin=true;
    setAuthLoginStatus('در حال بررسی نشست قبلی و اطلاعات ورود...','loading');
    return;
  }
  // تلاش در جریان: پیام انتظار، ولی هرگز تا ابد. تلاش قبلی مهلت خودش را دارد
  // و با پایان آن، دکمه آزاد می‌شود.
  // دوبار کلیک: درخواست دوم هرگز ارسال نمی‌شود؛ همان یک درخواست ادامه می‌یابد
  // و وضعیت کاربر صادقانه «در حال انجام» می‌ماند.
  if(!L)return legacyHandleLogin();
  if(L.current()||window.authBusy===true){
    setAuthLoginStatus('درخواست ورود قبلی هنوز در حال انجام است؛ لطفاً منتظر نتیجه بمانید.','busy');
    return;
  }
  const email=normalizeEmail(document.getElementById('auth-email').value);
  const pass=document.getElementById('auth-password').value;
  if(!EMAIL_RE.test(email)){alert('آدرس ایمیل معتبر وارد کنید.');return;}
  if(!pass){alert('رمز عبور را وارد کنید؛ یا «Continue with email code» را بزنید.');return;}
  authBusy=true;
  window.authBusy=true;   // همان متغیر، در دسترس لایهٔ مهار برای نمایش دکمه
  const tool=L.begin('password');
  L.refreshButtons();
  setAuthLoginStatus('در حال بررسی نشست قبلی و اطلاعات ورود...','loading');
  let slowNotice;
  try{
    // نشست قبلی: فقط برای نظم داخلی SDK. ورود با رمز هرگز منتظر آن نمی‌ماند؛
    // اگر معلق بماند، همین‌جا رها می‌شود (نقص حادثه).
    setAuthLoginStatus('در حال بررسی نشست قبلی...','loading');
    L.enterStage(tool,'PREVIOUS_SESSION');
    const previous=await L.bounded(finoraInitialSessionCheck||Promise.resolve(),L.deadline('previousSession'),'PREVIOUS_SESSION')
      .then(()=>'settled').catch(()=>'abandoned');
    if(!L.isCurrent(tool))return;
    if(previous==='abandoned')setAuthLoginStatus('نشست قبلی پاسخ نداد؛ ورود با رمز ادامه می‌یابد.','loading');
    setAuthLoginStatus('در حال ارسال اطلاعات ورود...','loading');
    L.enterStage(tool,'AUTH_REQUEST',L.deadline('authRequest'));
    slowNotice=setTimeout(()=>L.isCurrent(tool)&&setAuthLoginStatus('پاسخ سرور ورود طولانی شده است؛ اگر ادامه یافت از «بررسی اتصال به سرور ورود» استفاده کنید.','slow'),9000);
    const authResult=await L.bounded(sb.auth.signInWithPassword({email,password:pass}),L.deadline('authRequest'),'AUTH_REQUEST');
    // پاسخ دیررس تلاش قبلی: نه هویت، نه شرکت، نه پیام خطا را عوض نمی‌کند.
    if(!L.isCurrent(tool))return;
    clearTimeout(slowNotice);
    if(authResult?.error){
      // خطای اعتبارنامه: هویت قبلیِ همین صفحه نباید به تلاش ناموفق نسبت داده شود.
      if(String(authResult.error.status||'')==='400'||authResult.error.code==='invalid_credentials'){
        currentUser=null;
        try{if(typeof finoraRollbackPartialBoot==='function')finoraRollbackPartialBoot();}catch(_){}
      }
      throw authResult.error;
    }
    if(!authResult?.data?.user)throw new Error('No authenticated user was returned');
    L.enterStage(tool,'AUTH_RESPONSE');
    setAuthLoginStatus('ورود تأیید شد؛ در حال آماده‌سازی محیط و اطلاعات شرکت...','loading');
    // مهلت هر مرحله همان مهلت خودش است (نه مهلت مرحلهٔ بعد). دانلود اجزا
    // مهلت بلند خودش را دارد؛ پنجرهٔ خواندن هویت/شرکت داخل enterApp و فقط
    // پس از آماده‌شدن اجزا باز می‌شود.
    L.enterStage(tool,'AUTH_RESPONSE',L.deadline('authRequest'));
    L.enterStage(tool,'ENTER_APP',L.deadline('enterApp'));
    const entered=await L.bounded(enterApp(authResult.data.user,{timeoutMs:L.deadline('enterApp'),assetTimeoutMs:L.deadline('appAssets')}),L.deadline('enterApp'),'ENTER_APP');
    if(!L.isCurrent(tool))return;
    if(typeof L.recordEntered==='function')L.recordEntered(tool,entered);
    // «موفق» فقط وقتی که هویت، شرکت و پوسته واقعاً آماده باشند (نقص موفقیت کاذب).
    if(!entered||entered.ok!==true){
      const bootCode=(entered&&entered.code)||'BOOT_ENTER_APP_FAILED';
      if(entered&&entered.code==='BOOT_APP_ASSETS_FAILED')setAuthLoginStatus('برخی اجزای نرم‌افزار از این شبکه دریافت نشدند (BOOT_APP_ASSETS_FAILED). برای جلوگیری از نمایش اطلاعات ناقص، محیط کار باز نشد. برای دریافت دوبارهٔ اجزا، «تلاش دوباره برای ورود» را بزنید.','error');
      else setAuthLoginStatus('ورود به محیط شرکت کامل نشد؛ اطلاعات حساب یا شرکت خوانده نشد. با همین صفحه دوباره تلاش کنید؛ جزئیات در «گزارش ورود». ('+bootCode+')','error');
      L.fail(tool,bootCode,entered&&entered.stage?entered.stage:'ENTER_APP');
      L.markFailed();
      return;
    }
    L.finish(tool,'success');
  }catch(err){
    clearTimeout(slowNotice);
    if(!L.isCurrent(tool))return;              // پاسخ دیررس: هیچ اثری
    // کد باید گویا باشد، نه شمارهٔ خام HTTP: شاهد کاربر «400» دیده بود.
    const rawStatus=String((err&&err.status)||'');
    const rawCode=String((err&&err.code||err&&err.error_code)||'');
    const code=err?.finoraStageTimeout?'TIMEOUT_'+err.finoraStageTimeout:
      (String((err&&err.name)||'')==='AuthRetryableFetchError'?'AUTH_NETWORK':
      (/invalid_credentials|Invalid login credentials/i.test(rawCode+String((err&&err.message)||''))?'AUTH_INVALID_CREDENTIALS':
      (rawCode&&!/^\d+$/.test(rawCode)?rawCode:
      (rawStatus==='400'?'AUTH_INVALID_CREDENTIALS':
      (rawStatus==='429'?'AUTH_RATE_LIMITED':
      (rawStatus?'AUTH_HTTP_'+rawStatus:'AUTH_FAILED'))))));
    L.fail(tool,String(code),'');
    // اگر مهلت مرحلهٔ ورود پیش از پاسخ enterApp برسد، نتیجهٔ محیط هم باید صریح
    // «ناموفق» ثبت شود و پوستهٔ نیمه‌کاره (اگر ساخته شده) برگردد.
    if(String(code).indexOf('TIMEOUT_')===0){
      try{if(typeof finoraEnterAppResult==='function')finoraEnterAppResult(false,{stage:'ENTER_APP',code:String(code)});}catch(_){}
      try{if(typeof finoraRollbackPartialBoot==='function')finoraRollbackPartialBoot();}catch(_){}
    }
    setAuthLoginStatus('ورود انجام نشد؛ می‌توانید همین‌جا دوباره تلاش کنید. جزئیات در «گزارش ورود».','error');
    L.markFailed();
    alert(authMsg(err));
    if(typeof isAuthNetworkError==='function'&&isAuthNetworkError(err)&&typeof checkAuthConnectivity==='function')void checkAuthConnectivity();
  }finally{
    clearTimeout(slowNotice);
    // پایان هر تلاش همان‌جا busy را آزاد می‌کند؛ این خط برای مسیرهایی است که
    // پیش از begin خطا می‌دهند.
    if(!L.current()){authBusy=false;window.authBusy=false;}
  }
}
// مسیر پشتیبان (تنها وقتی لایهٔ مهار بارگذاری نشده باشد).
async function legacyHandleLogin(){
  if(authBusy){
    setAuthLoginStatus('درخواست ورود قبلی هنوز در حال انجام است؛ لطفاً منتظر نتیجه بمانید.','busy');
    return;
  }
  const email=normalizeEmail(document.getElementById('auth-email').value);
  const pass=document.getElementById('auth-password').value;
  if(!EMAIL_RE.test(email)){alert('آدرس ایمیل معتبر وارد کنید.');return;}
  if(!pass){alert('رمز عبور را وارد کنید؛ یا «ادامه با کد ایمیل» را بزنید.');return;}
  authBusy=true;
  try{
    setAuthLoginStatus('در حال ارسال درخواست ورود...','loading');
    const {data,error}=await boundedLoginStage(sb.auth.signInWithPassword({email,password:pass}),AUTH_CALL_DEADLINE,'AUTH_REQUEST');
    if(error)throw error;
    if(!data?.user)throw new Error('No authenticated user was returned');
    const legacyEntry=await enterApp(data.user);
    if(!legacyEntry||legacyEntry.ok!==true){
      setAuthLoginStatus('ورود به محیط شرکت کامل نشد؛ دوباره تلاش کنید. ('+((legacyEntry&&legacyEntry.code)||'BOOT_ENTER_APP_FAILED')+')','error');
      return;
    }
  }catch(err){
    setAuthLoginStatus('ورود انجام نشد؛ پیام خطا را بررسی و دوباره تلاش کنید.','error');
    alert(authMsg(err));
  }finally{authBusy=false;}
}
// هر تلاش ورود (رمز، Google، OTP) باید پایان مشخص داشته باشد؛ وگرنه یک پاسخ
// معلق، دکمه‌ها را تا reload مرده نگه می‌دارد. این پوشش هم سقف زمانی دارد و هم
// authBusy را در همهٔ مسیرها آزاد می‌کند.
function finoraBoundedAuthCall(promise,ms,label){
  let timer=null;
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{const e=new Error('AUTH_CALL_TIMEOUT '+label);e.code='AUTH_CALL_TIMEOUT';e.stage=label;reject(e);},ms);});
  return Promise.race([promise,timeout]).finally(()=>{if(timer)clearTimeout(timer);});
}
const AUTH_CALL_DEADLINE=20000;
function finoraAuthCallDeadline(){const v=Number(window.__FINORA_AUTH_CALL_DEADLINE);return Number.isFinite(v)&&v>0?v:AUTH_CALL_DEADLINE;}
async function signInWithGoogle(){
  if(window.FinoraPasswordRecovery?.active)return;
  if(authBusy)return;
  authBusy=true;window.authBusy=true;
  try{
    const {error}=await finoraBoundedAuthCall(sb.auth.signInWithOAuth({provider:'google',options:{redirectTo:window.location.origin+window.location.pathname,queryParams:{prompt:'select_account'}}}),finoraAuthCallDeadline(),'GOOGLE_OAUTH');
    if(error)throw error;
  }catch(err){alert(authMsg(err));}
  finally{authBusy=false;window.authBusy=false;}
}
async function startEmailOtp(isResend,createUser){
  if(window.FinoraPasswordRecovery?.active)return;
  if(authBusy)return;
  const email=normalizeEmail(isResend===true?otpEmail:document.getElementById('auth-email').value);
  if(!EMAIL_RE.test(email)){alert('آدرس ایمیل معتبر وارد کنید.');return;}
  if(Date.now()<otpCooldownUntil){alert('لطفاً حدود یک دقیقه بین درخواست‌ها صبر کنید.');return;}
  const allowCreate=isResend===true?otpCreateUser:createUser===true;
  authBusy=true;window.authBusy=true;
  try{
    const {error}=await finoraBoundedAuthCall(sb.auth.signInWithOtp({email,options:{shouldCreateUser:allowCreate}}),finoraAuthCallDeadline(),'EMAIL_OTP');
    if(error)throw error;
    otpEmail=email;otpCreateUser=allowCreate;otpCooldownUntil=Date.now()+60000;
    document.getElementById('auth-otp-email-label').innerText=email;
    document.getElementById('auth-otp').value='';
    showAuthPanel('otp');
  }catch(err){alert(authMsg(err));}
  finally{authBusy=false;window.authBusy=false;}
}
async function verifyEmailOtp(){
  if(window.FinoraPasswordRecovery?.active)return;
  if(authBusy)return;
  const token=toEnDigits(document.getElementById('auth-otp').value).replace(/\s/g,'');
  if(!OTP_RE.test(token)){alert('کد را فقط با عدد و کامل وارد کنید.');return;}
  authBusy=true;window.authBusy=true;
  try{
    const {data,error}=await finoraBoundedAuthCall(sb.auth.verifyOtp({email:otpEmail,token,type:'email'}),finoraAuthCallDeadline(),'VERIFY_OTP');
    if(error)throw error;
    const u=data.user;
    const hasPassword=!!(u&&u.user_metadata&&u.user_metadata.has_password===true);
    if(!hasPassword){
      pendingAuthUser=u;
      document.getElementById('auth-newpass').value='';
      document.getElementById('auth-newpass2').value='';
      showAuthPanel('setpass');
      return;
    }
    await enterApp(u);
  }catch(err){alert(authMsg(err));}
  finally{authBusy=false;window.authBusy=false;}
}
async function saveNewPassword(){
  if(window.FinoraPasswordRecovery?.active)return;
  if(authBusy)return;
  const p1=document.getElementById('auth-newpass').value;
  const p2=document.getElementById('auth-newpass2').value;
  if(!isStrongPassword(p1)){alert('رمز عبور باید حداقل ۸ کاراکتر و شامل حداقل یک حرف و یک عدد باشد.');return;}
  if(p1!==p2){alert('تکرار رمز عبور با رمز اصلی یکی نیست.');return;}
  authBusy=true;
  try{
    const {data,error}=await sb.auth.updateUser({password:p1,data:{has_password:true}});
    if(error)throw error;
    const u=(data&&data.user)||pendingAuthUser;
    pendingAuthUser=null;
    alert('رمز عبور ذخیره شد. دفعات بعد می‌توانید با ایمیل و رمز وارد شوید.');
    await enterApp(u);
  }catch(err){alert(authMsg(err));}
  finally{authBusy=false;}
}
async function skipSetPassword(){
  if(window.FinoraPasswordRecovery?.active)return;
  if(authBusy||!pendingAuthUser)return;
  const u=pendingAuthUser;pendingAuthUser=null;
  authBusy=true;
  try{await enterApp(u);}finally{authBusy=false;}
}
function finoraAccountReadFailure(err){
  const code=String(err?.code||''),message=String(err?.message||'');
  if(message==='FINORA_ORGANIZATION_CONTEXT_UNAVAILABLE')return ['BOOT_ORGANIZATION_UNAVAILABLE','عضویت، سازمان یا لایسنس قابل دسترس برای این حساب پیدا نشد. مدیر سازمان باید عضویت و اشتراک را بررسی کند.'];
  if(code==='42501'||code==='PGRST301'||code==='PGRST302')return ['BOOT_ACCOUNT_ACCESS_DENIED','دسترسی به اطلاعات حساب تأیید نشد. دوباره وارد شوید؛ اگر تکرار شد مدیر سازمان باید مجوز حساب را بررسی کند.'];
  if(['42703','42P01','42883','PGRST200','PGRST202','PGRST204','PGRST205'].includes(code))return ['BOOT_ACCOUNT_SCHEMA','ساختار سرویس با این نسخه هماهنگ نیست. کد خطا را به پشتیبانی بدهید؛ تغییر رمز لازم نیست.'];
  if(code==='PGRST116')return ['BOOT_ACCOUNT_UNAVAILABLE','اطلاعات حساب پیدا نشد. مدیر سازمان باید وضعیت حساب را بررسی کند.'];
  if(/fetch|network|load failed|timeout|abort/i.test(message))return ['BOOT_ACCOUNT_NETWORK','ارتباط هنگام دریافت اطلاعات حساب قطع شد. اتصال را بررسی و دوباره تلاش کنید؛ تغییر رمز لازم نیست.'];
  return ['BOOT_ACCOUNT_READ_FAILED','دریافت اطلاعات حساب انجام نشد. دوباره تلاش کنید و در صورت تکرار، کد خطا را به پشتیبانی بدهید.'];
}
// قرارداد نتیجهٔ enterApp: همیشه یک شیء صریح برمی‌گرداند:
//   {ok:true, user}                       ⇒ هویت، داده شرکت و پوسته آماده‌اند
//   {ok:false, stage, code, message}      ⇒ ورود نیمه‌کاره است و رابط به فرم برگشت
// هیچ فراخوانی‌ای نباید «موفق» را از نبودِ استثنا استنتاج کند؛ وضعیت واقعی
// محیط در window.FinoraStartupStatus.lastEnterApp هم ثبت می‌شود.
// پاسخ واقعی Supabase چنین است: {data:{session},error}. برخی مسیرها/نسخه‌ها
// {session} یا null می‌دهند. خواندن یک‌شکل نشده باعث می‌شد نشست معتبر پس از
// reload هرگز بازیابی نشود (data.session همیشه undefined بود).
function finoraSessionFrom(result){
  if(!result)return null;
  if(result.session)return result.session;
  if(result.data&&result.data.session)return result.data.session;
  return null;
}
// حداقلِ «نمای کاری قابل‌استفاده»: پوسته + یک نمای کاری اصلی قابل مشاهده.
// خطای ویجت‌های فرعی (نمودار، پیشنهاد، شمارنده) هرگز ورود را خراب نمی‌کند.
function finoraEssentialSurfaceState(){
  try{
    const visible=el=>!!(el&&(el.offsetWidth||el.offsetHeight||el.getClientRects().length));
    // در موبایل نوار کناری عمداً مخفی است؛ سطح اصلی خواهر آن همچنان پوستهٔ معتبر است.
    // querySelector فقط اولین نامزد را می‌سنجد و در این چیدمان به‌اشتباه همان aside مخفی را برمی‌گرداند.
    const shellCandidates=Array.from(document.querySelectorAll('.app-shell-nav,.sidebar,#module-rail,.main-surface'));
    if(!shellCandidates.some(visible))return {ok:false,code:'BOOT_SHELL_MISSING'};
    // نمای کاری = هم نمای فعال پوسته و هم یک نمای باز. «داشبورد» فقط یکی از
    // نماهاست؛ بعد از ورود دوباره کاربر ممکن است نمای کاری دیگری باز باشد.
    const panes=Array.from(document.querySelectorAll('.view-pane'));
    const openPane=panes.some(visible);
    const dashboard=document.getElementById('view-dashboard');
    const mainSurface=document.querySelector('.main-surface');
    if(!openPane&&!visible(dashboard)&&!visible(mainSurface))return {ok:false,code:'BOOT_WORK_VIEW_HIDDEN'};
    if(!openPane&&!visible(dashboard))return {ok:false,code:'BOOT_WORK_VIEW_MISSING'};
    return {ok:true};
  }catch(_){return {ok:false,code:'BOOT_SHELL_CHECK_FAILED'};}
}
function finoraEnterAppResult(ok,extra){
  const result=Object.assign({ok:!!ok},extra||{});
  try{window.FinoraStartupStatus=window.FinoraStartupStatus||{};window.FinoraStartupStatus.lastEnterApp=Object.assign({at:new Date().toISOString()},result);}catch(_){}
  window.__finoraLastEnterApp=result;
  return result;
}
// بازگشت صریح رابط به حالت «ورود نشده»: پوستهٔ نیمه‌ساخته پنهان و فرم آشکار
// می‌شود تا کاربر هرگز محیطِ بی‌هویت/بی‌شرکت نبیند.
function finoraRollbackPartialBoot(){
  // محیط نیمه‌کاره نباید هویتی جا بگذارد: هر خواندن بعدی از currentUser باید
  // بداند ورود کامل نشده است.
  try{currentUser=null;}catch(_){}
  try{
    if(typeof datastore!=='undefined'&&datastore&&typeof datastore==='object'){/* داده‌های خوانده‌شده حفظ می‌شوند، ولی هویت نه */}
  }catch(_){}
  try{
    document.body.classList.remove('is-admin');
    document.body.classList.remove('finora-booted');
  }catch(_){}
  try{
    const authScreen=document.getElementById('auth-screen');
    if(authScreen){authScreen.style.display='flex';authScreen.hidden=false;}
    document.querySelectorAll('.modal.active,.modal-backdrop.active').forEach(m=>m.classList.remove('active'));
  }catch(_){}
  try{showAuthPanel('main');}catch(_){}
}
// فقط یک استقرار در هر لحظه: بازیابی خودکار و کلیک کاربر نباید هم‌زمان
// currentUser را بنویسند (هویت دوم برنده می‌شد و تلاش کاربر «بی‌هویت» می‌ماند).
let finoraEntryChain=Promise.resolve();
function finoraEnterAppSerially(fn){
  const run=finoraEntryChain.then(fn,fn);
  finoraEntryChain=run.then(()=>{},()=>{});
  return run;
}
function enterApp(authUser,options){
  return finoraEnterAppSerially(()=>enterAppInner(authUser,options));
}
function finoraEntryStale(attempt){
  try{
    if(!attempt)return false;
    const L=window.finoraLoginAttempts;
    return !!(L&&typeof L.isCurrent==='function'&&!L.isCurrent(attempt));
  }catch(_){return false;}
}
async function enterAppInner(authUser,{timeoutMs=25000,assetTimeoutMs=35000,autoRestore=false}={}){
  // استقرار خودکار در برابر تلاش کاربر عقب می‌نشیند: اگر کاربر خودش خواسته
  // وارد شود، بازیابی پس‌زمینه هویت را نمی‌سازد (نه دو هویت، نه دو بار خواندن).
  const userAttemptWaiting=()=>{
    try{
      const L=window.finoraLoginAttempts;
      return !!(L&&L.current&&L.current())||window.__finoraQueuedLogin===true;
    }catch(_){return false;}
  };
  if(autoRestore&&userAttemptWaiting())return finoraEnterAppResult(false,{stage:'RESTORE',code:'BOOT_RESTORE_SUPERSEDED'});
  if(window.FinoraPasswordRecovery?.active)return finoraEnterAppResult(false,{stage:'RECOVERY',code:'RECOVERY_ACTIVE'});
  // اگر تلاش ورودی که این estقرار را خواسته دیگر جاری نباشد (پاسخ دیررس یا
  // مهلت گذشته)، محیط ساخته نمی‌شود: هویت بعد از پایان تلاش عوض نمی‌شود.
  const ownerAttempt=window.finoraLoginAttempts?.current?.()||null;
  const controller=new AbortController();
  let timeoutStageCodes=[];
  let timeoutAsset='';
  let timeoutPendingStage='APP_ASSETS';
  const abortLogin=()=>{
    timeoutStageCodes=finoraPendingLoginStages(); // capture before aborted promises clear
    const startup=window.FinoraStartupStatus||{};
    timeoutAsset=startup.pendingAsset||startup.lastFailedAsset||'';
    timeoutPendingStage=startup.pendingStage||(timeoutStageCodes.includes('APP_ASSETS')?'APP_ASSETS':'TENANT_READS');
    controller.abort();
  };
  // Asset readiness has its own shorter deadline. The outer handleLogin guard
  // remains 45s, so this stage-specific result always wins the timeout race.
  let timer=setTimeout(abortLogin,assetTimeoutMs);
  // مهلت مرحله باید کار را واقعاً متوقف کند، نه فقط «ناموفق» بنویسد؛ وگرنه
  // محیط بعد از پایان تلاش ساخته می‌شود و گزارش با واقعیت می‌جنگد.
  try{window.__finoraAbortActiveEntry=abortLogin;}catch(_){}
  try{
    const startup=window.FinoraStartupStatus=window.FinoraStartupStatus||{};
    startup.pendingStage='APP_ASSETS';
    setAuthLoginStatus('در حال دریافت اجزای نرم‌افزار؛ درخواست ورود شما در حال انجام است...','loading');
    if(startup.pendingAsset){
      setAuthLoginStatus('در حال دریافت اجزای نرم‌افزار: '+startup.pendingAsset+' · تلاش '+(startup.pendingAssetAttempt||1)+' از 2','loading');
    }
    // Slow workspace downloads must not consume the server-read deadline or
    // hydrate a profile before the organization entitlement adapter exists.
    await finoraTrackLoginRead('APP_ASSETS',finoraAbortableRead(Promise.all([
      window.FinoraAppAssetsReady,window.FinoraOrganizationContextReady
    ]),controller.signal));
    clearTimeout(timer);
    if(controller.signal.aborted)throw new Error('FINORA_LOGIN_READ_TIMEOUT');
    if(window.FinoraPasswordRecovery?.active)return;
    if(autoRestore&&userAttemptWaiting())return finoraEnterAppResult(false,{stage:'RESTORE',code:'BOOT_RESTORE_SUPERSEDED'});
    startup.pendingStage='TENANT_READS';
    startup.pendingAsset=null;
    startup.pendingAssetAttempt=0;
    timeoutPendingStage='TENANT_READS';
    timer=setTimeout(abortLogin,timeoutMs);
    // پنجرهٔ خواندن هویت/شرکت همین‌جا و پس از اجزا شروع می‌شود (نه هم‌زمان با
    // دانلود اجزا)، وگرنه یک دانلود کند، خواندن‌های سالم را «تایم‌اوت» می‌کرد.
    try{
      const L=window.finoraLoginAttempts;
      const attempt=L&&L.current&&L.current();
      if(attempt&&L.enterStage)L.enterStage(attempt,'TENANT_READS',L.deadline?L.deadline('tenantReads'):0);
    }catch(_){}
    setAuthLoginStatus('در حال دریافت مشخصات و دسترسی حساب...','loading');
    const organizationAccount=fetchCurrentUser(authUser,{signal:controller.signal});
    const profile=await finoraTrackLoginRead('ACCOUNT_CONTEXT',finoraAbortableRead(organizationAccount,controller.signal));
    if(controller.signal.aborted)throw new Error('FINORA_LOGIN_READ_TIMEOUT');
    currentUser=profile;
    // هویت فقط داخل همین تلاش معتبر است؛ پاسخ دیررس نباید هویت جا بگذارد.
    if(ownerAttempt&&typeof window.finoraLoginAttempts?.isCurrent==='function'&&!window.finoraLoginAttempts.isCurrent(ownerAttempt)){
      currentUser=null;finoraRollbackPartialBoot();
      return finoraEnterAppResult(false,{stage:'LATE_RESPONSE',code:'BOOT_STALE_ATTEMPT'});
    }
    setAuthLoginStatus('در حال دریافت اطلاعات شرکت...','loading');
    await finoraTrackLoginRead('TENANT_RECORDS',finoraAbortableRead(pullAll({signal:controller.signal}),controller.signal));
    if(controller.signal.aborted)throw new Error('FINORA_LOGIN_READ_TIMEOUT');
    // پاسخ دیررس: تلاشی که این استقرار را خواسته دیگر جاری نیست ⇒ هیچ نوشتنی
    // (هویت، پوسته، ویجت) و هیچ نتیجه‌ای نباید ثبت شود.
    if(finoraEntryStale(ownerAttempt)){
      currentUser=null;
      return finoraEnterAppResult(false,{stage:'LATE_RESPONSE',code:'BOOT_STALE_ATTEMPT'});
    }
    const prefs=typeof getMySettings==='function'?getMySettings():null;if(prefs?.user_display_name&&!currentUser.fullName)currentUser.fullName=prefs.user_display_name;if(prefs?.professional_role)currentUser.professionalRole=prefs.professional_role;
    if(window.FinoraStartupStatus)window.FinoraStartupStatus.pendingStage=null;
  }catch(err){
    currentUser=null;
    // خطای پاسخ دیررس: پیام باید همان‌جایی که کاربر می‌بیند نوشته شود، ولی
    // نتیجهٔ ثبت‌شده متعلق به تلاشی است که دیگر جاری نیست.
    const lateResponse=finoraEntryStale(ownerAttempt);
    const timedOut=controller.signal.aborted||err?.message==='FINORA_LOGIN_READ_TIMEOUT';
    // مرحلهٔ شکست از همان نشانگرهای مسیر خواندن استخراج می‌شود تا در گزارش
    // ورود بماند و «موفق» هرگز برای محیط نیمه‌کاره ثبت نشود.
    const failedAt=timeoutStageCodes.length?timeoutStageCodes:finoraPendingLoginStages();
    const failedStage=failedAt.includes('APP_ASSETS')?'APP_ASSETS':(failedAt.includes('TENANT_RECORDS')?'TENANT_RECORDS':'ACCOUNT_CONTEXT');
    let code='BOOT_ENTER_APP_FAILED';
    if(timedOut)code='BOOT_'+failedStage+'_TIMEOUT';
    else if(err?.message==='FINORA_APP_ASSETS_UNAVAILABLE')code='BOOT_APP_ASSETS_FAILED';
    else {const [accountCode]=finoraAccountReadFailure(err);code=accountCode;}
    if(timedOut){
      console.warn('Finora login read timed out (no identity or private data logged).');
      const stages=timeoutStageCodes.length?timeoutStageCodes:finoraPendingLoginStages();
      const safeCodes=stages.length?stages.join(','):'UNKNOWN';
      const subject=stages.includes('APP_ASSETS')?'دریافت اجزای نرم‌افزار':'دریافت اطلاعات حساب';
      const stalledAsset=timeoutAsset||window.FinoraStartupStatus?.pendingAsset||window.FinoraStartupStatus?.lastFailedAsset||'';
      setAuthLoginStatus(subject+' بیش از حد طول کشید. مرحله معطل: '+finoraLoginStageDescription(stages)+(stalledAsset?' · فایل معطل: '+stalledAsset:'')+' (BOOT_'+safeCodes+'). اتصال را بررسی کنید و دوباره تلاش کنید.','error');
    }else if(err?.message==='FINORA_APP_ASSETS_UNAVAILABLE'){
      setAuthLoginStatus('برخی اجزای نرم‌افزار از این شبکه دریافت نشدند (BOOT_APP_ASSETS_FAILED). برای جلوگیری از نمایش اطلاعات ناقص، محیط کار باز نشد. اتصال را تغییر دهید و صفحه را دوباره بارگذاری کنید.','error');
    }else{
      const [code,message]=finoraAccountReadFailure(err);
      console.warn('Finora account hydration failed: '+code);
      setAuthLoginStatus(message+' ('+code+')','error');
    }
    finoraRollbackPartialBoot();
    if(typeof window.finoraRecordLoginStage==='function')window.finoraRecordLoginStage(failedStage+'_FAILED');
    if(lateResponse)return finoraEnterAppResult(false,{stage:'LATE_RESPONSE',code:'BOOT_STALE_ATTEMPT'});
    return finoraEnterAppResult(false,{stage:failedStage,code,message:code,pendingAsset:timeoutAsset||window.FinoraStartupStatus?.pendingAsset||window.FinoraStartupStatus?.lastFailedAsset||'',pendingStage:timeoutPendingStage||failedStage});
  }finally{
    clearTimeout(timer);
    try{if(window.__finoraAbortActiveEntry===abortLogin)window.__finoraAbortActiveEntry=null;}catch(_){}
  }
  if(ownerAttempt&&typeof window.finoraLoginAttempts?.isCurrent==='function'&&!window.finoraLoginAttempts.isCurrent(ownerAttempt)){
    currentUser=null;finoraRollbackPartialBoot();
    return finoraEnterAppResult(false,{stage:'LATE_RESPONSE',code:'BOOT_STALE_ATTEMPT'});
  }
  if(window.FinoraPasswordRecovery?.active){currentUser=null;finoraRollbackPartialBoot();return finoraEnterAppResult(false,{stage:'RECOVERY',code:'RECOVERY_ACTIVE'});}
  // هویت و شرکت باید واقعاً آماده باشند؛ در غیر این صورت «موفق» دروغ است.
  if(!currentUser||!currentUser.id){
    finoraRollbackPartialBoot();
    setAuthLoginStatus('ورود نیمه‌کاره ماند: هویت حساب تأیید نشد. دوباره تلاش کنید. (BOOT_IDENTITY_MISSING)','error');
    return finoraEnterAppResult(false,{stage:'ACCOUNT_CONTEXT',code:'BOOT_IDENTITY_MISSING'});
  }
  // Post-login UI. Every step is null-safe / isolated so that one missing element or one failing
  // render can never abort the rest and leave the app empty (previous bug: #menu-admin-panel).
  const authScreen=document.getElementById('auth-screen');
  if(authScreen)authScreen.style.display='none';
  const userLabel=document.getElementById('logged-user-label');
  if(userLabel)userLabel.innerText='کاربر: '+(currentUser.fullName||currentUser.email||currentUser.username)+(currentUser.role==='admin'?' (مدیر سیستم)':'');
  // Admin visibility is derived from the verified role (see canShowShellCommand in ui.js), not from a DOM element.
  document.body.classList.toggle('is-admin',currentUser.role==='admin');
  const shellStarted=Date.now();
  try{refreshAllSurfaces();}catch(e){console.error('refreshAllSurfaces failed',e);}
  // پایان مسیر ورود: پوسته ساخته شد. ولی «موفق» فقط وقتی که یک نمای کاری
  // اصلی واقعاً قابل استفاده باشد؛ خطای یک ویجت فرعی نباید این را بشکند.
  if(typeof window.finoraRecordLoginStage==='function')window.finoraRecordLoginStage('SHELL_READY',Date.now()-shellStarted);
  // پیام «در حال دریافت…» نباید بعد از ورود موفق باقی بماند (شاهد کاربر: پیام
  // کهنه روی محیط باز). با ورود واقعی، وضعیت پاک می‌شود.
  setAuthLoginStatus('','ready');
  const essential=finoraEssentialSurfaceState();
  if(!essential.ok){
    finoraRollbackPartialBoot();
    setAuthLoginStatus('هویت و شرکت خوانده شد، ولی نمای اصلی قابل استفاده نشد. با همین صفحه دوباره تلاش کنید؛ جزئیات در «گزارش ورود». ('+essential.code+')','error');
    return finoraEnterAppResult(false,{stage:'WORK_SURFACE',code:essential.code});
  }
  if(typeof finoraLoadWorkspaceExtras==='function')finoraLoadWorkspaceExtras();
  if(typeof window.finoraMarkLoginComplete==='function')try{window.finoraMarkLoginComplete();}catch(_){}
  try{maybeMigrateLegacyData();}catch(e){console.error('maybeMigrateLegacyData failed',e);}
  try{maybeShowUserOnboarding(authUser);}catch(e){console.error('user onboarding failed',e);}
  return finoraEnterAppResult(true,{user:currentUser.id,stage:'SHELL_READY'});
}
function maybeShowUserOnboarding(authUser){if(!currentUser||typeof getMySettings!=='function')return;const s=getMySettings(),name=String(s.user_display_name||currentUser.fullName||authUser?.user_metadata?.full_name||authUser?.user_metadata?.name||'').trim();if(name&&s.professional_role){currentUser.fullName=name;currentUser.professionalRole=s.professional_role;return;}const modal=document.getElementById('modal-user-onboarding');if(!modal)return;const n=document.getElementById('onboarding-full-name'),r=document.getElementById('onboarding-professional-role');if(n)n.value=name;if(r&&s.professional_role)r.value=s.professional_role;modal.classList.add('active');}
function saveUserOnboarding(){if(!currentUser||typeof getMySettings!=='function')return;const name=String(document.getElementById('onboarding-full-name')?.value||'').trim().replace(/\s+/g,' '),role=String(document.getElementById('onboarding-professional-role')?.value||'accountant');if(name.length<2)return alert('نام و نام خانوادگی را وارد کنید.');if(!Object.prototype.hasOwnProperty.call(PROFESSIONAL_ROLE_LABELS,role))return alert('نقش حرفه‌ای معتبر نیست.');const s=getMySettings();s.user_display_name=name;s.professional_role=role;s.onboarding_completed_at=new Date().toISOString();currentUser.fullName=name;currentUser.professionalRole=role;saveDatastore();const label=document.getElementById('logged-user-label');if(label)label.innerText='کاربر: '+name+(currentUser.role==='admin'?' (مدیر سیستم)':'');document.getElementById('modal-user-onboarding')?.classList.remove('active');}
async function handleLogout(){
  if(syncPending&&!confirm('تغییرات ذخیره‌نشده وجود دارد. با خروج ممکن است از بین برود. خارج شوم؟'))return;
  try{await sb.auth.signOut();}catch(e){}
  window.location.reload();
}

// This classic core script sits AFTER the auth DOM, but BEFORE the heavy
// ERP scripts. Enable sign-in now while the parser continues fetching modules.
if(document.getElementById('auth-screen')){
  void initAuthSystem();
}else if(document.readyState==='loading'){
  document.addEventListener('DOMContentLoaded',()=>{void initAuthSystem();},{once:true});
}else{
  void initAuthSystem();
}

function updateLicenseDisplay(user){
  if(!user)return;
  const badge=document.getElementById('user-license-status-badge');
  const detailsBox=document.getElementById('dashboard-license-details');
  if(detailsBox){detailsBox.style.display='none';detailsBox.innerHTML='';}
  const sub=user.subscription||{type:user.subscriptionType||'trial',startDate:user.subscriptionStart||user.createdAt,endDate:user.subscriptionEnd,status:user.licenseStatus||'trial'};
  const remDays=getRemainingDays(sub.endDate);
  const isExpired=remDays<=0&&sub.type!=='lifetime';
  const hasActiveLicense=(sub.status==='active')&&(sub.type==='lifetime'||!isExpired)&&(sub.type!=='trial');
  if(!badge)return;
  if(hasActiveLicense){
    badge.className='badge badge-success';
    badge.innerText=(sub.type==='lifetime')?'وضعیت اشتراک : نامحدود':`وضعیت اشتراک : تا تاریخ ${formatToJalali(sub.endDate)}`;
  }else if(sub.status==='cancelled'||sub.status==='expired'||(sub.status==='active'&&isExpired)){
    badge.className='badge badge-danger';badge.innerText='وضعیت اشتراک : منقضی شده';
  }else if(sub.status==='trial'||sub.type==='trial'){
    badge.className='badge badge-warning';badge.innerText=`وضعیت اشتراک : آزمایشی تا تاریخ ${formatToJalali(sub.endDate)}`;
  }else{
    // A failed/unfinished organization lookup is NOT evidence of expiry.
    // Fail closed for writes via canWrite(), but label the cause truthfully.
    badge.className='badge badge-warning';badge.innerText='وضعیت اشتراک : قابل بررسی نیست';
  }
}
