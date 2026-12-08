// ============================================================================
// حادثهٔ ورود — آزمون بازتولید و پذیرش.
//
// شاهد نقص (روی نسخهٔ منتشرشده، ۲۰۲۶-۱۲-۱۴): با معلق‌نگه‌داشتن
// finoraInitialSessionCheck، پس از ۱۲٫۵ ثانیه درخواست رمز حتی شروع نشده بود
// (signInCalls=0)، authBusy=true مانده بود و کلیک دوم فقط پیام انتظار می‌داد.
//
// این آزمون همان حالت را می‌سازد و می‌خواهد:
//   * هر تلاش پایان مشخص بگیرد (مهلت مرحله‌ای) و دکمه آزاد شود؛
//   * تلاش دوم بدون reload کار کند؛
//   * پاسخ دیررس تلاش قبلی، هویت/پیام/نتیجهٔ تلاش جدید را عوض نکند؛
//   * خطا مرحلهٔ مشخص داشته باشد و روی خود صفحه دیده شود؛
//   * تشخیص قابل کپی باشد و هیچ رمز/ایمیل/توکنی نداشته باشد.
// هیچ رمز واقعی در این آزمون استفاده نمی‌شود؛ درخواست‌های Auth مسدود می‌شوند.
// ============================================================================
const {test, expect} = require('@playwright/test');
const BASE = process.env.FINORA_BASE || 'http://127.0.0.1:4173/_site/index.html';
const AUTH_RE = /supabase\.co\/auth\/v1\//;
const FAKE_PASSWORD = 'qa-not-a-real-password';

async function boot(page) {
  // مهلت‌های کوتاه برای آزمون (بازنویسی صریح؛ مقدار تولیدی دست‌نخورده است).
  await page.addInitScript(() => {
    window.__FINORA_LOGIN_DEADLINES = { previousSession: 800, authRequest: 2500, enterApp: 4000 };
  });
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(
    () => typeof handleLogin === 'function' && !!document.getElementById('auth-login-button')
      && typeof window.FinoraLoginIncident === 'object',
    {timeout: 25000});
  page.on('dialog', d => d.accept().catch(() => {}));
  // فرم در حالت پایه: بررسی نشست قبلی تمام شده و هیچ تلاشی در جریان نیست.
  await page.waitForFunction(() => !window.__finoraRestorePending && !window.authBusy, {timeout: 20000});
}

async function fill(page) {
  await page.fill('#auth-email', 'qa@example.invalid');
  await page.fill('#auth-password', FAKE_PASSWORD);
}

async function state(page) {
  return page.evaluate(() => {
    const btn = document.getElementById('auth-login-button');
    const st = document.getElementById('auth-login-status');
    return {
      busy: typeof authBusy !== 'undefined' ? authBusy : null,
      attempt: window.FinoraLoginIncident.current() ? window.FinoraLoginIncident.current().id : null,
      buttonDisabled: btn ? btn.disabled : null,
      retryVisible: !document.getElementById('auth-retry-login')?.hidden,
      status: st ? String(st.textContent || '').trim() : '',
      diagVisible: !document.getElementById('auth-diagnostic')?.hidden,
    };
  });
}

test('L1 — نشست قبلی معلق، ورود با رمز را قفل نمی‌کند و درخواست رمز واقعاً ارسال می‌شود', async ({page}) => {
  let authCalls = 0;
  await page.route(AUTH_RE, r => { authCalls++; return r.abort('failed'); });
  await boot(page);
  await page.evaluate(() => {
    // همان مکانیزمی که در نسخهٔ منتشرشده باعث قفل می‌شد.
    finoraInitialSessionCheck = new Promise(() => {});   // هرگز حل نمی‌شود
    window.__signInCalls = 0;
    const real = sb.auth.signInWithPassword.bind(sb.auth);
    sb.auth.signInWithPassword = (...a) => { window.__signInCalls++; return real(...a); };
  });
  await fill(page);
  await page.click('#auth-login-button');
  // حداکثر تا مهلت نشست قبلی (۴s) به‌علاوهٔ کمی؛ درخواست رمز باید شروع شود.
  await page.waitForFunction(() => window.__signInCalls >= 1, {timeout: 5000}).catch(() => {});
  const calls = await page.evaluate(() => window.__signInCalls);
  expect(calls, 'درخواست رمز باید مستقل از نشست قبلی ارسال شود').toBeGreaterThanOrEqual(1);
  const s = await state(page);
  expect(s.status).not.toContain('بررسی نشست قبلی و اطلاعات ورود');
});

test('L2 — هر تلاش پایان مشخص دارد: timeout مرحله‌ای، آزادشدن دکمه، تلاش دوم بدون reload', async ({page}) => {
  await page.route(AUTH_RE, () => { /* هرگز پاسخ نمی‌دهد */ });
  await boot(page);
  await page.evaluate(() => { finoraInitialSessionCheck = Promise.resolve({data: {session: null}}); });
  await fill(page);
  const t0 = Date.now();
  await page.click('#auth-login-button');
  // مهلت درخواست Auth در لایهٔ مهار ۲۰s است؛ تا پایان آن دکمه باید برگردد.
  await page.waitForFunction(
    () => window.FinoraLoginIncident.history().length > 0,
    {timeout: 15000});
  const elapsed = Date.now() - t0;
  const h = await page.evaluate(() => window.FinoraLoginIncident.history().slice(-1)[0]);
  expect(h.outcome).toBe('failed');
  expect(h.code).toMatch(/TIMEOUT_AUTH_REQUEST/);
  const firstId = h.id;
  expect(elapsed).toBeLessThan(15000);
  const after = await state(page);
  expect(after.busy).toBe(false);
  expect(after.buttonDisabled).toBe(false);
  expect(after.retryVisible, 'دکمهٔ تلاش دوباره باید نمایان شود').toBe(true);

  // تلاش دوم از همان صفحه، بدون reload.
  await page.click('#auth-retry-login');
  await page.waitForFunction((prev) => {
    const cur = window.FinoraLoginIncident.current();
    return !!cur && cur.id > prev;
  }, firstId, {timeout: 8000});
  const second = await page.evaluate(() => window.FinoraLoginIncident.current());
  expect(second, 'تلاش دوم باید واقعاً شروع شود').not.toBeNull();
  expect(second.stage, 'و باید از همان صفحه و بی‌reload پیش برود').toBeTruthy();
});

test('L3 — پاسخ دیررس تلاش قبلی، نتیجهٔ تلاش جاری را عوض نمی‌کند', async ({page}) => {
  await page.route(AUTH_RE, () => { /* هیچ پاسخی */ });
  await boot(page);
  const out = await page.evaluate(async () => {
    finoraInitialSessionCheck = Promise.resolve({data: {session: null}});
    const L = window.FinoraLoginIncident;
    document.getElementById('auth-email').value = 'qa@example.invalid';
    document.getElementById('auth-password').value = 'qa-not-a-real-password';
    // تلاش اول: همان مسیر واقعی، ولی پیش از پایان لغو می‌شود (مثل timeout).
    handleLogin();
    await new Promise(r => setTimeout(r, 120));
    const toolA = L.current();
    const idA = toolA && toolA.id;
    L.cancel(toolA, 'simulated-timeout');
    await new Promise(r => setTimeout(r, 80));
    // تلاش دوم از همان صفحه.
    handleLogin();
    await new Promise(r => setTimeout(r, 200));
    const toolB = L.current();
    const idB = toolB && toolB.id;
    const statusBefore = String(document.getElementById('auth-login-status').textContent || '').trim();
    const busyBefore = window.authBusy;
    // پاسخ دیررس تلاش اول: «موفقیت» دیرهنگام.
    L.finish(toolA, 'success');
    await new Promise(r => setTimeout(r, 200));
    return {
      idA, idB,
      currentAfter: L.current() ? L.current().id : null,
      statusBefore,
      statusAfter: String(document.getElementById('auth-login-status').textContent || '').trim(),
      busyBefore, busyAfter: window.authBusy,
    };
  });
  expect(out.idB, 'تلاش دوم باید شروع شده باشد').toBeTruthy();
  expect(out.idB).toBeGreaterThan(out.idA);
  expect(out.currentAfter, 'پاسخ دیررس نباید تلاش جاری را ببندد').toBe(out.idB);
  expect(out.statusAfter).toBe(out.statusBefore);
  expect(out.busyAfter, 'پاسخ دیررس نباید busy تلاش جاری را آزاد کند').toBe(true);
});

test('L4 — خطای شبکه مرحلهٔ مشخص دارد و گزارش قابل کپی روی صفحه است، بی‌رمز و بی‌ایمیل', async ({page}) => {
  await page.route(AUTH_RE, r => r.abort('failed'));
  await boot(page);
  await page.evaluate(() => { finoraInitialSessionCheck = Promise.resolve({data: {session: null}}); });
  await fill(page);
  await page.click('#auth-login-button');
  await page.waitForFunction(() => window.FinoraLoginIncident.history().length > 0, {timeout: 15000});
  const h = await page.evaluate(() => window.FinoraLoginIncident.history().slice(-1)[0]);
  expect(h.outcome).toBe('failed');
  expect(String(h.code).length).toBeGreaterThan(0);
  // گزارش روی خود صفحه، با کلیک — نه کنسول.
  await page.click('#auth-diagnostic-toggle');
  const diag = await page.evaluate(() => {
    const el = document.getElementById('auth-diagnostic');
    return {hidden: el.hidden, text: el.textContent || ''};
  });
  expect(diag.hidden).toBe(false);
  expect(diag.text).toContain('گزارش ورود فینورا');
  expect(diag.text).toMatch(/درخواست ورود به سرور|بررسی نشست قبلی/);
  // هیچ دادهٔ حساسی در گزارش نباشد.
  expect(diag.text).not.toContain(FAKE_PASSWORD);
  expect(diag.text).not.toContain('qa@example.invalid');
  expect(diag.text.toLowerCase()).not.toContain('bearer');
});

test('L5 — ورود معتبر (سرور ساختگی) تا محیط قابل‌استفاده می‌رسد و موفقیت ثبت می‌شود', async ({page}) => {
  await page.route(AUTH_RE, r => r.abort());   // هیچ تماس واقعی Auth
  await boot(page);
  const out = await page.evaluate(async () => {
    finoraInitialSessionCheck = Promise.resolve({data: {session: null}});
    // ورود موفق ساختگی: بدون تماس شبکه، هویت جعلی.
    sb.auth.signInWithPassword = async () => ({data: {user: {id: 'FINORA_QA', email: 'qa@example.invalid'}}, error: null});
    const realEnter = enterApp;
    // قرارداد جدید: enterApp فقط با نتیجهٔ صریح «محیط آماده است» موفق می‌شود.
    window.enterApp = async () => ({ok: true, user: 'FINORA_QA', stage: 'SHELL_READY'});
    document.getElementById('auth-email').value = 'qa@example.invalid';
    document.getElementById('auth-password').value = 'qa-not-a-real-password';
    await handleLogin();
    await new Promise(r => setTimeout(r, 200));
    window.enterApp = realEnter;
    const h = window.FinoraLoginIncident.history().slice(-1)[0];
    return {outcome: h && h.outcome, busy: authBusy, stages: h && Object.keys(h.stageTimings || {})};
  });
  expect(out.outcome).toBe('success');
  expect(out.busy).toBe(false);
  expect(out.stages).toContain('AUTH_REQUEST');
  expect(out.stages).toContain('ENTER_APP');
});

test('L6 — Google و OTP هم پایان مشخص می‌گیرند و authBusy را آزاد می‌کنند', async ({page}) => {
  await page.route(AUTH_RE, r => r.abort());
  await boot(page);
  // Google: پاسخ معلق ⇒ مهلت باید تلاش را ببندد و دکمه‌ها را آزاد کند.
  const google = await page.evaluate(async () => {
    window.__FINORA_AUTH_CALL_DEADLINE = 800;
    sb.auth.signInWithOAuth = () => new Promise(() => {});
    const p = signInWithGoogle();
    const started = window.authBusy === true;
    await p;
    return {started, busyAfter: window.authBusy === true, localBusy: authBusy};
  });
  expect(google.started).toBe(true);
  expect(google.busyAfter).toBe(false);
  expect(google.localBusy).toBe(false);

  // OTP: همان قرارداد برای درخواست کد.
  const otp = await page.evaluate(async () => {
    sb.auth.signInWithOtp = () => new Promise(() => {});
    document.getElementById('auth-email').value = 'qa@example.invalid';
    const p = startEmailOtp(false, false);
    const started = window.authBusy === true;
    await p;
    return {started, busyAfter: window.authBusy === true, localBusy: authBusy};
  });
  expect(otp.started).toBe(true);
  expect(otp.busyAfter).toBe(false);
  expect(otp.localBusy).toBe(false);

  // و مسیر موفق هم نباید پرچم را جا بگذارد.
  const verified = await page.evaluate(async () => {
    sb.auth.verifyOtp = async () => ({data: {user: {id: 'QA_OTP', user_metadata: {has_password: true}}}, error: null});
    const realEnter = window.enterApp;
    window.enterApp = async () => {};
    document.getElementById('auth-otp').value = '123456';
    await verifyEmailOtp();
    window.enterApp = realEnter;
    return {busyAfter: window.authBusy === true, localBusy: authBusy};
  });
  expect(verified.busyAfter).toBe(false);
  expect(verified.localBusy).toBe(false);
});
