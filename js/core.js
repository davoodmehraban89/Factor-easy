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
// The account entitlement lookup MUST NOT race the organization module's
// fetchCurrentUser wrapper. Do not stall the separate interactive login form.
let finoraOrganizationContextResolve;
window.FinoraOrganizationContextReady=new Promise(resolve=>{finoraOrganizationContextResolve=resolve;});
window.finoraMarkOrganizationContextReady=()=>finoraOrganizationContextResolve();
window.finoraMarkAppAssetsReady=()=>finoraAppAssetsResolve();
window.finoraMarkAppAssetsFailed=()=>finoraAppAssetsReject(new Error('FINORA_APP_ASSETS_UNAVAILABLE'));

window.addEventListener('error',event=>{
  const target=event.target;
  if(target?.tagName!=='SCRIPT')return;
  const source=String(target.src||'');
  if(!/\/finora-pages-(?:foundation|business|accounting)\.js(?:\?|$)/.test(source))return;
  window.FinoraStartupStatus.blockingPagesAssetFailed=true;
  window.finoraMarkAppAssetsFailed();
},true);

window.FinoraStartupStatus={authFormReady:false,authSessionChecked:false,authChecked:false,extensionsReady:false};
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
  const reload=document.getElementById('auth-reload-page');
  if(reload){
    reload.hidden=canUseActions;
    if(!reload.dataset.finoraReloadBound){
      reload.addEventListener('click',()=>window.location.reload());
      reload.dataset.finoraReloadBound='true';
    }
  }
  setAuthLoginStatus(canUseActions?'فرم ورود و دکمه‌ها آماده هستند.':'عملکرد دکمه‌های ورود بارگذاری نشده است؛ صفحه را دوباره بارگذاری کنید.',canUseActions?'ready':'error');
  if(!canUseActions)window.finoraReportLoginBootstrapFailure?.();
  // Remove the legacy plaintext user database that older versions kept in this browser.
  try{localStorage.removeItem(AUTH_KEY);}catch(e){}
  try{sessionStorage.removeItem('easy_factor_session_v4_7');}catch(e){}
  reportOAuthReturnError();
  sb.auth.onAuthStateChange((ev,session)=>{window.FinoraPasswordRecovery?.handleEvent(ev,session);if(ev==='SIGNED_OUT'&&currentUser){window.location.reload();}});
  try{
    finoraInitialSessionCheck=sb.auth.getSession();
    const {data}=await finoraInitialSessionCheck;
    if(window.FinoraPasswordRecovery?.active){await window.FinoraPasswordRecovery.resume(sb,data?.session);return;}
    if(data&&data.session&&!authBusy){
      authBusy=true;
      try{await enterApp(data.session.user);}finally{authBusy=false;}
      return;
    }
  }catch(e){console.error(e);}
  finally{
    window.FinoraStartupStatus.authSessionChecked=true;
    if(window.FinoraStartupStatus.extensionsReady)window.FinoraStartupStatus.authChecked=true;
  }
}
async function handleLogin(){
  if(window.FinoraPasswordRecovery?.active)return;
  if(authBusy){
    setAuthLoginStatus('درخواست ورود قبلی هنوز در حال انجام است؛ لطفاً منتظر نتیجه بمانید.','busy');
    return;
  }
  const email=normalizeEmail(document.getElementById('auth-email').value);
  const pass=document.getElementById('auth-password').value;
  if(!EMAIL_RE.test(email)){alert('آدرس ایمیل معتبر وارد کنید.');return;}
  if(!pass){alert('رمز عبور را وارد کنید؛ یا «ادامه با کد ایمیل» را بزنید.');return;}
  authBusy=true;
  setAuthLoginStatus('در حال بررسی نشست قبلی و اطلاعات ورود...','loading');
  let slowNotice;
  try{
    // A restored SDK refresh can still hold up later authenticated reads.
    // Queue this click once, before starting the separate password request.
    await finoraInitialSessionCheck.catch(()=>{});
    setAuthLoginStatus('در حال بررسی اطلاعات ورود...','loading');
    slowNotice=setTimeout(()=>setAuthLoginStatus('پاسخ سرور ورود طولانی شده است. اگر ادامه یافت از «بررسی اتصال به سرور ورود» استفاده کنید.','slow'),9000);
    const {data,error}=await sb.auth.signInWithPassword({email,password:pass});
    if(error)throw error;
    if(!data?.user)throw new Error('No authenticated user was returned');
    clearTimeout(slowNotice);
    setAuthLoginStatus('ورود تأیید شد؛ در حال آماده‌سازی محیط و اطلاعات شرکت...','loading');
    await enterApp(data.user);
  }catch(err){
    setAuthLoginStatus('ورود انجام نشد؛ پیام خطا را بررسی و دوباره تلاش کنید.','error');
    alert(authMsg(err));
    if(typeof isAuthNetworkError==='function'&&isAuthNetworkError(err)&&typeof checkAuthConnectivity==='function')void checkAuthConnectivity();
  }finally{
    clearTimeout(slowNotice);
    authBusy=false;
  }
}
async function signInWithGoogle(){
  if(window.FinoraPasswordRecovery?.active)return;
  if(authBusy)return;
  authBusy=true;
  try{
    const {error}=await sb.auth.signInWithOAuth({provider:'google',options:{redirectTo:window.location.origin+window.location.pathname,queryParams:{prompt:'select_account'}}});
    if(error)throw error;
  }catch(err){authBusy=false;alert(authMsg(err));}
}
async function startEmailOtp(isResend,createUser){
  if(window.FinoraPasswordRecovery?.active)return;
  if(authBusy)return;
  const email=normalizeEmail(isResend===true?otpEmail:document.getElementById('auth-email').value);
  if(!EMAIL_RE.test(email)){alert('آدرس ایمیل معتبر وارد کنید.');return;}
  if(Date.now()<otpCooldownUntil){alert('لطفاً حدود یک دقیقه بین درخواست‌ها صبر کنید.');return;}
  const allowCreate=isResend===true?otpCreateUser:createUser===true;
  authBusy=true;
  try{
    const {error}=await sb.auth.signInWithOtp({email,options:{shouldCreateUser:allowCreate}});
    if(error)throw error;
    otpEmail=email;otpCreateUser=allowCreate;otpCooldownUntil=Date.now()+60000;
    document.getElementById('auth-otp-email-label').innerText=email;
    document.getElementById('auth-otp').value='';
    showAuthPanel('otp');
  }catch(err){alert(authMsg(err));}
  finally{authBusy=false;}
}
async function verifyEmailOtp(){
  if(window.FinoraPasswordRecovery?.active)return;
  if(authBusy)return;
  const token=toEnDigits(document.getElementById('auth-otp').value).replace(/\s/g,'');
  if(!OTP_RE.test(token)){alert('کد را فقط با عدد و کامل وارد کنید.');return;}
  authBusy=true;
  try{
    const {data,error}=await sb.auth.verifyOtp({email:otpEmail,token,type:'email'});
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
  finally{authBusy=false;}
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
async function enterApp(authUser,{timeoutMs=25000}={}){
  if(window.FinoraPasswordRecovery?.active)return;
  const controller=new AbortController();
  let timeoutStageCodes=[];
  const abortLogin=()=>{
    timeoutStageCodes=finoraPendingLoginStages(); // capture before aborted promises clear
    controller.abort();
  };
  let timer=setTimeout(abortLogin,45000);
  try{
    setAuthLoginStatus('در حال دریافت اجزای نرم‌افزار؛ درخواست ورود شما در حال انجام است...','loading');
    // Slow workspace downloads must not consume the server-read deadline or
    // hydrate a profile before the organization entitlement adapter exists.
    await finoraTrackLoginRead('APP_ASSETS',finoraAbortableRead(Promise.all([
      window.FinoraAppAssetsReady,window.FinoraOrganizationContextReady
    ]),controller.signal));
    clearTimeout(timer);
    if(controller.signal.aborted)throw new Error('FINORA_LOGIN_READ_TIMEOUT');
    if(window.FinoraPasswordRecovery?.active)return;
    timer=setTimeout(abortLogin,timeoutMs);
    setAuthLoginStatus('در حال دریافت مشخصات و دسترسی حساب...','loading');
    const organizationAccount=fetchCurrentUser(authUser,{signal:controller.signal});
    const profile=await finoraTrackLoginRead('ACCOUNT_CONTEXT',finoraAbortableRead(organizationAccount,controller.signal));
    if(controller.signal.aborted)throw new Error('FINORA_LOGIN_READ_TIMEOUT');
    currentUser=profile;
    setAuthLoginStatus('در حال دریافت اطلاعات شرکت...','loading');
    await finoraTrackLoginRead('TENANT_RECORDS',finoraAbortableRead(pullAll({signal:controller.signal}),controller.signal));
    if(controller.signal.aborted)throw new Error('FINORA_LOGIN_READ_TIMEOUT');
    const prefs=typeof getMySettings==='function'?getMySettings():null;if(prefs?.user_display_name&&!currentUser.fullName)currentUser.fullName=prefs.user_display_name;if(prefs?.professional_role)currentUser.professionalRole=prefs.professional_role;
  }catch(err){
    currentUser=null;
    const timedOut=controller.signal.aborted||err?.message==='FINORA_LOGIN_READ_TIMEOUT';
    if(timedOut){
      console.warn('Finora login read timed out (no identity or private data logged).');
      const stages=timeoutStageCodes.length?timeoutStageCodes:finoraPendingLoginStages();
      const safeCodes=stages.length?stages.join(','):'UNKNOWN';
      const subject=stages.includes('APP_ASSETS')?'دریافت اجزای نرم‌افزار':'دریافت اطلاعات حساب';
      setAuthLoginStatus(subject+' بیش از حد طول کشید. مرحله معطل: '+finoraLoginStageDescription(stages)+' (BOOT_'+safeCodes+'). اتصال را بررسی کنید و دوباره تلاش کنید.','error');
    }else if(err?.message==='FINORA_APP_ASSETS_UNAVAILABLE'){
      setAuthLoginStatus('برخی اجزای نرم‌افزار از این شبکه دریافت نشدند (BOOT_APP_ASSETS_FAILED). برای جلوگیری از نمایش اطلاعات ناقص، محیط کار باز نشد. اتصال را تغییر دهید و صفحه را دوباره بارگذاری کنید.','error');
    }else{
      const [code,message]=finoraAccountReadFailure(err);
      console.warn('Finora account hydration failed: '+code);
      setAuthLoginStatus(message+' ('+code+')','error');
    }
    document.getElementById('auth-screen').style.display='flex';
    showAuthPanel('main');
    return;
  }finally{
    clearTimeout(timer);
  }
  if(window.FinoraPasswordRecovery?.active){currentUser=null;return;}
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
  // پایان مسیر ورود: پوسته ساخته شد و کاربر می‌تواند کار کند.
  if(typeof window.finoraRecordLoginStage==='function')window.finoraRecordLoginStage('SHELL_READY',Date.now()-shellStarted);
  if(typeof window.finoraMarkLoginComplete==='function')try{window.finoraMarkLoginComplete();}catch(_){}
  try{maybeMigrateLegacyData();}catch(e){console.error('maybeMigrateLegacyData failed',e);}
  try{maybeShowUserOnboarding(authUser);}catch(e){console.error('user onboarding failed',e);}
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
