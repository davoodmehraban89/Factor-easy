/* Finora — مهار حادثهٔ ورود.
   ------------------------------------------------------------------------
   نقصی که این فایل می‌بندد: handleLogin پیش از ارسال رمز منتظر
   finoraInitialSessionCheck می‌ماند. اگر آن وعده هرگز حل نشود (قفل نشست
   Supabase، پاسخ ناقص، تب دیگر، شبکهٔ کند)، کاربر تا ابد در «در حال بررسی
   نشست قبلی...» می‌ماند: نشانهٔ busy تا پایان بازدید می‌ماند، دکمه پیام انتظار
   می‌دهد و بارگذاری مجدد هم همان وضعیت را تکرار می‌کند.

   قواعد این لایه:
   * هر تلاش ورود یک «ابزار تلاش» دارد: شناسهٔ یکتا، مهلت مرحله‌ای، و
     همیشه یک پایان (موفق/ناموفق/لغو‌شده).
   * پاسخ دیررس تلاش قبلی هیچ اثری ندارد: نه هویت، نه شرکت، نه پیام خطا،
     نه وضعیت دکمه.
   * authBusy فقط با پایان همان تلاش آزاد می‌شود؛ نه با تایمر مستقل.
   * وضعیت روی خود صفحه ورود دیده می‌شود؛ با دکمهٔ تلاش دوباره و گزارش
     تشخیصی قابل کپی، بی‌نیاز از کنسول.
   هیچ رمز، ایمیل، توکن، کوکی یا داده مالی در تشخیص ثبت نمی‌شود. */
(function(){
  'use strict';
  const DEADLINES = Object.freeze({
    formReady: 10000,        // حداکثر انتظار برای آماده‌شدن فرم
    previousSession: 4000,   // انتظار برای نشست قبلی (فقط برای نظم SDK، نه شرط ورود)
    authRequest: 20000,      // درخواست رمز به سرور
    enterApp: 45000,         // دانلود اجزای نرم‌افزار (مسیر واقعی، بدون شبکهٔ آزمایشی)
    tenantReads: 25000,      // مشخصات + شرکت + داده نشست (مستقل از دانلود اجزا)
  });
  const STAGE_LABEL = Object.freeze({
    FORM_READY: 'آماده‌شدن فرم ورود',
    PREVIOUS_SESSION: 'بررسی نشست قبلی',
    AUTH_REQUEST: 'درخواست ورود به سرور',
    AUTH_RESPONSE: 'دریافت پاسخ سرور',
    ENTER_APP: 'آماده‌سازی محیط شرکت',
    TENANT_READS: 'خواندن هویت و اطلاعات شرکت',
    DONE: 'پایان',
  });

  let attemptSeq = 0;
  let current = null;
  try { window.authBusy = false; } catch (_) {}                 // تلاش جاری
  const trail = [];                   // حداکثر ۴۰ رخداد آخر
  const HISTORY = 30;                 // تاریخچهٔ تلاش‌ها برای گزارش p95
  const history = [];

  // مهلت‌ها: ثابت‌های بالا، با امکان بازنویسی صریح برای آزمون (پنجرهٔ
  // __FINORA_LOGIN_DEADLINES فقط در آزمون تنظیم می‌شود).
  function deadline(key){
    const override = window.__FINORA_LOGIN_DEADLINES;
    const v = override && Number(override[key]);
    return v && v > 0 ? v : DEADLINES[key];
  }
  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

  function push(stage, detail){
    const ev = {at: new Date().toISOString(), stage, ms: current ? Math.round(now() - current.t0) : null,
      detail: detail ? String(detail).slice(0, 160) : ''};
    trail.push(ev);
    while (trail.length > 40) trail.shift();
    return ev;
  }

  // مسیر تشخیص روی صفحه — مستقل از کنسول.
  function panel(){
    return document.getElementById('auth-diagnostic');
  }
  function setPanel(open, text){
    const el = panel();
    if (!el) return;
    if (typeof text === 'string') el.textContent = text;
    if (open === true) el.hidden = false;
    if (open === false) el.hidden = true;
  }
  function report(){
    const metaStamp = document.querySelector('meta[name="finora-build"]')?.getAttribute('content') || '';
    const lines = ['گزارش ورود فینورا', 'نسخهٔ صفحه: ' + (window.FinoraBuildStamp || metaStamp || 'نامشخص')];
    if (history.length) {
      const last = history[history.length - 1];
      const STAGE_LABEL2 = Object.assign({}, STAGE_LABEL);
      const stageText = last.failedStage ? (STAGE_LABEL2[last.failedStage] || last.failedStage) : '';
      lines.push('آخرین تلاش: ' + (last.outcome === 'success' ? 'موفق' : 'ناموفق') +
        (last.code ? ' · ' + last.code : '') +
        (stageText ? ' · مرحله: ' + stageText : '') + ' · ' + last.totalMs + 'ms');
      if (last.entered && last.entered.ok === false) {
        lines.push('محیط شرکت: باز نشد · ' + (last.entered.stage || '') + ' · ' + (last.entered.code || ''));
      } else if (last.entered && last.entered.ok === true) {
        lines.push('محیط شرکت: باز شد (هویت و شرکت خوانده شد)');
      }
      const per = {};
      history.forEach(h => { if (h.stageTimings) Object.keys(h.stageTimings).forEach(k => {
        (per[k] = per[k] || []).push(h.stageTimings[k]); }); });
      Object.keys(per).forEach(k => {
        const xs = per[k].slice().sort((a, b) => a - b);
        const p95 = xs[Math.min(xs.length - 1, Math.ceil(xs.length * 0.95) - 1)];
        lines.push(STAGE_LABEL[k] || k + ': ' + p95 + 'ms (p95، ' + xs.length + ' نمونه)');
      });
    }
    // Only fixed local asset basenames are exposed; never include full URLs,
    // cache-busting parameters, user identifiers, tokens or response bodies.
    const startup=window.FinoraStartupStatus||{};
    const safeAssets=(Array.isArray(startup.failedAssets)?startup.failedAssets:[])
      .map(value=>String(value||'').split('/').pop().split('?')[0])
      .filter(name=>/^(?:finora-pages-(?:foundation|business|accounting)|finora-extension-bundle)\.js$/.test(name));
    if(safeAssets.length)lines.push('منابع ناموفق: '+[...new Set(safeAssets)].join('، '));
    const pending=String(startup.pendingAsset||'').split('/').pop().split('?')[0];
    if(/^[a-z0-9-]+\.js$/i.test(pending))
      lines.push('منبع در انتظار: '+pending+(startup.pendingAssetAttempt?' · تلاش '+Number(startup.pendingAssetAttempt):''));
    if(Number(startup.failedExtensionCount)>0)
      lines.push('ماژول‌های ضروری ناموفق: '+Number(startup.failedExtensionCount)+' از '+Number(startup.extensionCount||0));
    lines.push('', 'رخدادها:');
    trail.slice(-12).forEach(e => {
      lines.push((e.ms == null ? '—' : e.ms + 'ms') + ' · ' + (STAGE_LABEL[e.stage] || e.stage) + (e.detail ? ' · ' + e.detail : ''));
    });
    return lines.join('\n');
  }
  function showReport(){
    setPanel(true, report());
    const el = panel();
    if (el) { el.hidden = false; try { el.focus(); } catch (_) {} }
  }

  // ------------------------------------------------------------------
  // ابزار تلاش: هر ورود یک شناسهٔ یکتا و یک پایان تضمین‌شده.
  // ------------------------------------------------------------------
  function begin(kind){
    const tool = {
      id: ++attemptSeq,
      kind: kind || 'password',
      t0: now(),
      stage: 'FORM_READY',
      stageTimings: {},
      stageStartedAt: now(),
      finished: false,
      cancelled: false,
      code: '',
    };
    current = tool;
    const retry = document.getElementById('auth-retry-login');
    if (retry) retry.hidden = true;
    push('FORM_READY', 'تلاش #' + tool.id + ' (' + tool.kind + ')');
    arm(tool, 'formReady');
    refreshButtons();
    return tool;
  }
  function enterStage(tool, stage, ms){
    if (!tool || tool.finished || tool === null) return;
    const spent = now() - tool.stageStartedAt;
    if (tool.stage) tool.stageTimings[tool.stage] = Math.round(spent);
    tool.stage = stage;
    tool.stageStartedAt = now();
    // مهلت مرحلهٔ قبلی باید پاک شود؛ وگرنه تلاشِ در حال پیشرفت با تایمر مرحلهٔ
    // اول (۱۰s) کشته می‌شود — همان باگی که یک ورود سالم را «ناموفق» می‌کرد.
    if (tool.timer) { clearTimeout(tool.timer); tool.timer = null; }
    if (ms) arm(tool, ms);
    push(stage);
  }
  // کلید مهلت (مثل 'authRequest') یا مقدار میلی‌ثانیه؛ هر دو پذیرفته می‌شوند.
  // پیش‌تر enterStage مقدار میلی‌ثانیه را به‌جای کلید می‌فرستاد و مهلت مرحله بی‌صدا
  // به ۱۵ ثانیه برمی‌گشت (کد هم TIMEOUT_45000 می‌شد).
  function arm(tool, keyOrMs){
    if (!tool) return;
    if (tool.timer) clearTimeout(tool.timer);
    const isKey = typeof keyOrMs === 'string' && DEADLINES[keyOrMs] !== undefined;
    const ms = isKey ? (deadline(keyOrMs) || 15000) : (Number(keyOrMs) || 15000);
    const label = isKey ? String(keyOrMs).toUpperCase() : String(tool.stage || 'STAGE');
    tool.timer = setTimeout(() => {
      if (tool.finished) return;
      const code = 'TIMEOUT_' + label;
      fail(tool, code, 'مهلت ' + ms + 'ms گذشت');
      if (typeof setAuthLoginStatus === 'function') {
        setAuthLoginStatus('مهلت ' + (STAGE_LABEL[tool.stage] || 'ورود') +
          ' پایان یافت. می‌توانید دوباره تلاش کنید. (' + code + ')', 'error');
      }
    }, ms);
  }
  function finish(tool, outcome, code, stageDetail){
    if (!tool || tool === null) return;
    if (tool.finished) return;
    tool.finished = true;
    if (tool.timer) { clearTimeout(tool.timer); tool.timer = null; }
    if (tool.stage) tool.stageTimings[tool.stage] = Math.round(now() - tool.stageStartedAt);
    const totalMs = Math.round(now() - tool.t0);
    history.push({at: new Date().toISOString(), id: tool.id, kind: tool.kind, outcome, code: code || '',
      failedStage: tool.failedStage || null, entered: tool.entered || null,
      totalMs, stageTimings: tool.stageTimings});
    H.lastOutcome = outcome;
    H.lastCode = code || '';
    if (outcome === 'failed') markFailed();
    // خطا در هر مرحله‌ای رخ دهد، کاربر باید روی همان صفحه دوباره تلاش کند و
    // محیط نیمه‌ساخته دیده نشود.
    if (outcome !== 'success') revealFormAfterFailure();
    while (history.length > HISTORY) history.shift();
    push(outcome === 'success' ? 'DONE' : tool.stage, outcome + (code ? ' · ' + code : '') +
      (stageDetail ? ' · ' + stageDetail : ''));
    if (tool === current) {
      current = null;
      // authBusy فقط با پایان همین تلاش آزاد می‌شود.
      if (typeof window.authBusy !== 'undefined') window.authBusy = false;
      refreshButtons();
    }
  }
  function fail(tool, code, detail){
    if (!tool || tool.finished) return;
    const stageName = tool.stage;
    tool.failedStage = stageName;
    finish(tool, 'failed', code, stageName + (detail ? ' · ' + detail : ''));
    // پایان تلاش با مهلت: اول گزارش/پیام خطا ثبت می‌شود، بعد کار در حال اجرا
    // واقعاً متوقف می‌شود؛ ترتیب برعکس باعث می‌شد کارِ متوقف‌شده آخرین وضعیت
    // («در حال دریافت…») را روی پیام خطا بنویسد.
    if (typeof window.finoraLoginFailure === 'function') window.finoraLoginFailure(code, stageName, tool.id);
    try { if (typeof window.__finoraAbortActiveEntry === 'function') window.__finoraAbortActiveEntry(); } catch (_) {}
  }
  function cancel(tool, reason){
    if (!tool || tool.finished) return;
    finish(tool, 'cancelled', 'CANCELLED', reason || '');
  }

  // آیا پاسخ مربوط به همین تلاش است؟ (پاسخ دیررس = نادیده)
  function isCurrent(tool){
    return !!tool && !tool.finished && tool === current;
  }

  // ------------------------------------------------------------------
  // وضعیت مشترک برای گزارش و فرم.
  // ------------------------------------------------------------------
  const H = {lastOutcome: '', lastCode: ''};
  function revealFormAfterFailure(){
    try {
      const screen = document.getElementById('auth-screen');
      if (screen) { screen.style.display = 'flex'; screen.hidden = false; }
      document.querySelectorAll('.modal.active,.modal-backdrop.active').forEach(m => m.classList.remove('active'));
      const retry = document.getElementById('auth-retry-login');
      if (retry) retry.hidden = false;
    } catch (_) {}
  }

  // ------------------------------------------------------------------
  // وضعیت دکمه‌ها: فقط یک دکمهٔ ورود نمایان/فعال؛ و دکمهٔ تلاش دوباره همیشه
  // پس از خطا در دسترس است (تلاش دوم بدون reload).
  // ------------------------------------------------------------------
  function refreshButtons(){
    const login = document.getElementById('auth-login-button');
    const retry = document.getElementById('auth-retry-login');
    if (login) {
      // دکمه هرگز «مرده» نمی‌شود: کلیک دوم پیام صادق می‌گیرد و درخواست دوم
      // ارسال نمی‌شود. غیرفعال‌کردن دکمه هم بازخورد را حذف می‌کرد و هم کاربر را
      // بی‌دلیل منتظر می‌گذاشت.
      login.disabled = false;
      login.textContent = current ? 'در حال ورود…' : 'ورود با رمز';
      login.dataset.busy = current ? '1' : '0';
    }
    // دکمهٔ «تلاش دوباره» فقط پس از یک خطا (در markFailed) نمایان می‌شود.
  }
  function markFailed(){
    const retry = document.getElementById('auth-retry-login');
    if (retry) retry.hidden = false;
  }

  // ------------------------------------------------------------------
  // انتظار محدود برای یک وعده: هرگز بی‌پایان.
  // ------------------------------------------------------------------
  function bounded(promise, ms, label){
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const e = new Error('FINORA_LOGIN_STAGE_TIMEOUT');
        e.finoraStageTimeout = label || 'STAGE';
        reject(e);
      }, ms);
    });
    return Promise.race([Promise.resolve(promise).catch(e => { throw e; }), timeout])
      .finally(() => clearTimeout(timer));
  }

  // ------------------------------------------------------------------
  // سیم‌کشی به خود صفحه: تلاش دوباره و گزارش، بدون کنسول.
  // ------------------------------------------------------------------
  function wire(){
    const retry = document.getElementById('auth-retry-login');
    if (retry && !retry.dataset.wired) {
      retry.dataset.wired = '1';
      retry.addEventListener('click', () => {
        // A failed required script cannot be replayed safely into a partially
        // initialized document. Start a fresh document and restore the SDK session.
        const startup = window.FinoraStartupStatus;
        if (startup?.blockingPagesAssetFailed || startup?.failedExtensionCount > 0) {
          window.location.reload();
          return;
        }
        if (typeof window.handleLogin === 'function') window.handleLogin();
      });
    }
    const toggle = document.getElementById('auth-diagnostic-toggle');
    if (toggle && !toggle.dataset.wired) {
      toggle.dataset.wired = '1';
      toggle.addEventListener('click', () => {
        const el = panel();
        if (!el) return;
        if (el.hidden) { showReport(); toggle.textContent = 'بستن گزارش'; }
        else { el.hidden = true; toggle.textContent = 'گزارش ورود'; }
      });
    }
  }
  wire(); // The auth form precedes this script, including while ERP downloads stall.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire, {once:true});

  // ------------------------------------------------------------------
  // نگهبان همگام: اگر خروجی handleLogin اصلاً شروع نشود (مثلاً نسخهٔ قدیمی یا
  // خطای همگام پیش از begin)، دکمه نباید قفل بماند.
  // ------------------------------------------------------------------
  let guardTimer = null;
  function guard(){
    if (guardTimer) return;
    const tool = current;
    if (!tool) return;
    guardTimer = setTimeout(() => {
      guardTimer = null;
      if (current && !current.finished && current.stage === 'FORM_READY') {
        fail(current, 'LOGIN_DID_NOT_START', 'مسیر ورود پیش از ارسال درخواست متوقف شد');
        try { setAuthLoginStatus('ورود آغاز نشد؛ می‌توانید دوباره تلاش کنید. جزئیات در «گزارش ورود».', 'error'); } catch (_) {}
        markFailed();
        refreshButtons();
      }
    }, 1200);
  }
  // handleLogin نمایشی: پس از پایان نسخهٔ اصلی، نگهبان را مسلح می‌کند تا اگر
  // هیچ مرحله‌ای پیش نرفت، دکمه آزاد شود.
  function wrapHandleLogin(){
    const original = window.handleLogin;
    if (typeof original !== 'function' || original.__finoraWrapped) return;
    const wrapped = function(){
      const out = original.apply(this, arguments);
      guard();
      return out;
    };
    wrapped.__finoraWrapped = true;
    window.handleLogin = wrapped;
  }
  wrapHandleLogin();
  const wrapPoll = setInterval(() => { if (typeof window.handleLogin === 'function') { wrapHandleLogin(); } }, 400);
  setTimeout(() => clearInterval(wrapPoll), 20000);

  window.FinoraLoginIncident = {
    DEADLINES, STAGE_LABEL, deadline,
    begin, enterStage, arm, finish, fail, cancel, isCurrent, bounded,
    refreshButtons, markFailed, report, showReport, revealFormAfterFailure,
    recordEntered: (tool, res) => { if (tool) tool.entered = res || null; },
    current: () => current,
    history: () => history.slice(),
    trail: () => trail.slice(),
    panel,
  };
  // نام‌های کوتاه برای استفاده در core.js
  window.finoraLoginAttempts = { begin, enterStage, arm, finish, fail, cancel, isCurrent, bounded, refreshButtons, markFailed, deadline,
    current: () => current, history: () => history.slice(), report, showReport,
    recordEntered: (tool, res) => { if (tool) tool.entered = res || null; },
    revealFormAfterFailure };
})();
