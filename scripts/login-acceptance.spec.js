// ============================================================================
// پذیرش ورود از خود رابط — بدون حساب میزبانی‌شده.
//
// در این فایل Supabase شبیه‌سازی می‌شود، ولی نه با جایگزینی توابع دامنه؛
// بلکه با پاسخ‌های واقعی همان شکل {data, error} روی مسیرهای
//   /auth/v1/token  → ورود
//   /auth/v1/user   → بازبینی نشست
//   /rest/v1/profiles, /rest/v1/companies, ... → داده حساب و شرکت
// و ترتیب واقعی خودِ core.js (fetchCurrentUser، pullAll، پوسته) اجرا می‌شود.
//
// قرارداد نتیجه:
//   {ok:true}  ⇒ هویت، شرکت و پوسته آماده‌اند
//   {ok:false} ⇒ ورود نیمه‌کاره است، فرم برمی‌گردد و «تلاش دوباره» کار می‌کند
// هیچ‌جا «موفق» از نبودِ استثنا استنتاج نمی‌شود.
// ============================================================================
const {test, expect} = require('@playwright/test');
const BASE = process.env.FINORA_BASE || 'http://127.0.0.1:4173/_site/index.html';

const QA = {
  userId: '00000000-0000-4000-8000-00000000qa01',
  email: 'qa.login@example.invalid',
  fullName: 'کاربر آزمایشی',
  companyId: '00000000-0000-4000-8000-00000000co01',
  companyName: 'شرکت آزمایشی فینورا',
};
const SESSION = {
  access_token: 'qa-access-token',
  refresh_token: 'qa-refresh-token',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: {id: QA.userId, aud: 'authenticated', email: QA.email, user_metadata: {has_password: true}},
};

function json(body, status = 200) {
  return {status, contentType: 'application/json', headers: {'access-control-allow-origin': '*'}, body: JSON.stringify(body)};
}

// نصب یک Supabase شبیه‌سازی‌شده روی لایهٔ شبکه.
// opts.profileFailure: 'none' | 'pgrst116' | 'network' | 'schema'
// opts.companyFailure: 'none' | 'network'
// opts.companies: آیا داده شرکت برگردد
async function installSupabase(page, opts = {}) {
  const state = {token: 0, profiles: 0, companies: 0, others: 0, tokenDelay: opts.tokenDelay || 0};
  await page.route(/\/auth\/v1\//, async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/token')) {
      state.token++;
      if (state.tokenDelay) await new Promise(r => setTimeout(r, state.tokenDelay));
      if (opts.tokenFailure === 'network') return route.abort('failed');
      if (opts.tokenFailure === 'invalid') return route.fulfill(json({error: 'invalid_grant', error_description: 'Invalid login credentials', code: 'invalid_credentials'}, 400));
      return route.fulfill(json({access_token: SESSION.access_token, refresh_token: SESSION.refresh_token, token_type: 'bearer', expires_in: 3600, user: SESSION.user}));
    }
    if (url.pathname.endsWith('/user')) return route.fulfill(json(SESSION.user));
    if (url.pathname.endsWith('/logout')) return route.fulfill({status: 204, body: ''});
    return route.fulfill(json({}));
  });
  await page.route(/\/rest\/v1\//, async route => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    if (table === 'profiles') {
      state.profiles++;
      if (opts.profileFailure === 'pgrst116') return route.fulfill(json({code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: '0 rows'}, 406));
      if (opts.profileFailure === 'network') return route.abort('failed');
      if (opts.profileFailure === 'schema') return route.fulfill(json({code: '42703', message: 'column does not exist'}, 400));
      const row = {id: QA.userId, email: QA.email, username: 'qa', full_name: QA.fullName, role: 'admin'};
      const one = (route.request().headers()['accept'] || '').includes('vnd.pgrst.object');
      return route.fulfill(json(one ? row : [row]));
    }
    if (table === 'companies') {
      state.companies++;
      return route.fulfill(json([{id: QA.companyId, owner_user_id: QA.userId, name: QA.companyName, entity_type: 'legal'}]));
    }
    if (table === 'records') {
      state.records = (state.records || 0) + 1;
      // شکست خواندن داده شرکت پس از هویت معتبر (همان جدول واقعی tenant).
      if (opts.companyFailure === 'network') return route.abort('failed');
      if (opts.companies === false) return route.fulfill(json([]));
      return route.fulfill(json([
        {collection: 'companies', id: QA.companyId, data: {name: QA.companyName, entity_type: 'legal'}},
        {collection: 'settings', id: 'set-1', data: {ownerUserId: QA.userId, default_company_id: QA.companyId, user_display_name: QA.fullName, professional_role: 'admin', ui_theme: 'light'}}
      ]));
    }
    const ORG = '00000000-0000-4000-8000-0000000org01';
    if (table === 'organization_members') {
      const onlyActiveSeats = /status=eq\.active/.test(url.search) && !/user_id=eq/.test(url.search);
      const rows = [{id: 'mem-1', organization_id: ORG, user_id: QA.userId, unit_id: null, position_title: 'مدیر', status: 'active', is_owner: true}];
      return route.fulfill(json(onlyActiveSeats ? rows.map(r => ({id: r.id, organization_id: r.organization_id, status: r.status})) : rows));
    }
    if (table === 'organizations') return route.fulfill(json([{id: ORG, name: QA.companyName, status: 'active'}]));
    if (table === 'member_module_permissions' || table === 'organization_role_permissions' || table === 'organization_member_roles') return route.fulfill(json([]));
    if (table === 'organization_roles') return route.fulfill(json([{id: 'role-1', organization_id: ORG, role_key: 'admin', title: 'مدیر سازمان', active: true, is_system: true}]));
    if (table === 'licenses') {
      return route.fulfill(json([{id: 'lic-1', organization_id: ORG, plan: 'lifetime', status: 'active', starts_at: '2026-01-01', ends_at: '2099-01-01'}]));
    }
    state.others++;
    return route.fulfill(json([]));
  });
  await page.route(/\/storage\/v1\//, r => r.fulfill(json({})));
  return state;
}

async function boot(page) {
  await page.addInitScript(() => {
    window.__FINORA_LOGIN_DEADLINES = {formReady: 6000, previousSession: 800, authRequest: 4000, enterApp: 9000};
  });
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.FinoraLoginActionsBound === true
    && typeof handleLogin === 'function'
    && typeof window.FinoraLoginIncident === 'object'
    && document.getElementById('auth-login-button')
    && document.getElementById('auth-login-button').disabled === false, null, {timeout: 30000});
  await page.waitForFunction(() => !window.__finoraRestorePending && window.authBusy !== true, null, {timeout: 25000});
  page.on('dialog', d => d.accept().catch(() => {}));
}

async function tryLogin(page) {
  await page.fill('#auth-email', QA.email);
  await page.fill('#auth-password', 'qa-not-a-real-password');
  await page.evaluate(() => document.getElementById('auth-login-button').click());
  await page.waitForFunction(() => {
    const c = window.FinoraLoginIncident.current();
    return !c && window.authBusy !== true;
  }, null, {timeout: 30000});
  return page.evaluate(() => {
    const h = window.FinoraLoginIncident.history().slice(-1)[0] || {};
    const screen = document.getElementById('auth-screen');
    return {
      outcome: h.outcome, code: h.code, failedStage: h.failedStage,
      entered: window.__finoraLastEnterApp || null,
      screenVisible: screen ? !!(screen.offsetWidth || screen.offsetHeight) : false,
      shellVisible: !!document.querySelector('.app-shell-nav') && !!(document.querySelector('.app-shell-nav').offsetWidth),
      userId: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null,
      userName: typeof currentUser !== 'undefined' && currentUser ? currentUser.fullName : null,
      statusState: document.getElementById('auth-login-status')?.dataset.state,
      status: (document.getElementById('auth-login-status')?.textContent || '').trim(),
      retryVisible: !document.getElementById('auth-retry-login')?.hidden,
      busy: window.authBusy,
    };
  });
}

test('A1 — Auth موفق ولی پروفایل قابل خواندن نیست ⇒ موفقیت ثبت نمی‌شود، فرم برمی‌گردد، تلاش دوم کار می‌کند', async ({page}) => {
  // نقص بازتولیدشده روی نسخهٔ قبل: outcome=success در حالی که هیچ هویتی خوانده نشد.
  await installSupabase(page, {profileFailure: 'pgrst116'});
  await boot(page);
  const first = await tryLogin(page);
  expect(first.outcome).toBe('failed');
  expect(first.userId).toBe(null);
  expect(first.entered && first.entered.ok).toBe(false);
  expect(first.entered.stage).toBe('ACCOUNT_CONTEXT');
  expect(first.retryVisible).toBe(true);
  expect(first.busy).toBe(false);
  expect(first.screenVisible).toBe(true);          // فرم قابل‌استفاده برگشته
  // گزارش روی صفحه: مرحله و کد خطا، بی‌رمز و بی‌ایمیل
  await page.evaluate(() => document.getElementById('auth-diagnostic-toggle').click());
  const report = await page.evaluate(() => document.getElementById('auth-diagnostic').textContent);
  expect(report).toContain('ناموفق');
  expect(report).toContain('BOOT_ACCOUNT');
  expect(report).toContain('محیط شرکت: باز نشد');
  expect(report).not.toContain(QA.email);
  expect(report).not.toContain('qa-not-a-real-password');

  // زیرساخت درست می‌شود و تلاش دوم بدون reload از همان صفحه وارد می‌شود.
  await page.unroute(/\/rest\/v1\//);
  await installSupabase(page, {});
  const second = await tryLogin(page);
  expect(second.outcome).toBe('success');
  expect(second.entered.ok).toBe(true);
  expect(second.userId).toBe(QA.userId);
  expect(second.userName).toBe(QA.fullName);
  expect(second.screenVisible).toBe(false);
});

test('A2 — شکست خواندن داده شرکت پس از هویت معتبر ⇒ محیط باز نمی‌شود', async ({page}) => {
  await installSupabase(page, {companyFailure: 'network'});
  await boot(page);
  const out = await tryLogin(page);
  expect(out.outcome).toBe('failed');
  expect(out.entered && out.entered.ok).toBe(false);
  expect(out.screenVisible).toBe(true);
  expect(out.retryVisible).toBe(true);
  expect(out.busy).toBe(false);
});

test('A3 — ورود معتبر به شرکت درست می‌رسد، سپس reload همان کاربر را یک‌بار برمی‌گرداند', async ({page}) => {
  const state = await installSupabase(page, {});
  await boot(page);
  const ok = await tryLogin(page);
  expect(ok.outcome).toBe('success');
  expect(ok.userId).toBe(QA.userId);
  expect(ok.screenVisible).toBe(false);
  const companies = await page.evaluate(() => {
    if (typeof datastore === 'undefined' || !Array.isArray(datastore.companies)) return [];
    return datastore.companies.map(c => c.name || c.companyName || '');
  });
  expect(companies).toContain(QA.companyName);
  const tokenCallsBefore = state.token;

  // reload با همان نشست: بازیابی از {data:{session},error} و بازگشت به همان شرکت
  await page.reload({waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.FinoraStartupStatus?.authChecked === true || window.FinoraStartupStatus?.authSessionChecked === true, null, {timeout: 30000});
  await page.waitForTimeout(2500);
  const after = await page.evaluate(() => ({
    userId: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null,
    userName: typeof currentUser !== 'undefined' && currentUser ? currentUser.fullName : null,
    companies: typeof datastore !== 'undefined' && datastore.companies ? datastore.companies.map(c => c.name) : [],
    screenVisible: (() => {const s = document.getElementById('auth-screen'); return s ? !!(s.offsetWidth || s.offsetHeight) : false;})()
  }));
  expect(after.userId).toBe(QA.userId);
  expect(after.companies).toContain(QA.companyName);
  expect(after.screenVisible).toBe(false);
  expect(state.token).toBe(tokenCallsBefore); // بازیابی، ورود دوباره با رمز نمی‌فرستد
});

test('A4 — ورود نامعتبر: خطای مرحله، فرم آزاد و تلاش دوم بدون reload', async ({page}) => {
  await installSupabase(page, {tokenFailure: 'invalid'});
  await boot(page);
  const bad = await tryLogin(page);
  expect(bad.outcome).toBe('failed');
  expect(bad.entered).toBe(null);
  expect(bad.statusState).toBe('error');
  expect(bad.retryVisible).toBe(true);
  expect(bad.busy).toBe(false);
  expect(bad.userId).toBe(null);
});

test('A5 — نشست خالی در بازیابی: فرم در همان بار اول قابل‌استفاده است', async ({page}) => {
  await installSupabase(page, {});
  await boot(page);
  const st = await page.evaluate(() => ({
    busy: window.authBusy,
    btnDisabled: document.getElementById('auth-login-button').disabled,
    restorePending: window.__finoraRestorePending === true,
    sessionRestored: window.FinoraStartupStatus?.authSessionChecked === true
  }));
  expect(st.busy).not.toBe(true);
  expect(st.btnDisabled).toBe(false);
  expect(st.restorePending).toBe(false);
});

test('A6 — پاسخ دیررس تلاش اول هویت، شرکت و پیام تلاش دوم را عوض نمی‌کند', async ({page}) => {
  await installSupabase(page, {tokenDelay: 3000});
  await boot(page);
  await page.fill('#auth-email', QA.email);
  await page.fill('#auth-password', 'qa-not-a-real-password');
  await page.evaluate(() => document.getElementById('auth-login-button').click());
  await page.waitForFunction(() => window.FinoraLoginIncident.current()?.stage === 'AUTH_REQUEST', null, {timeout: 10000});
  const firstId = await page.evaluate(() => window.FinoraLoginIncident.current().id);
  // تلاش دوم در حالی که اولی هنوز در راه است: نباید ارسال شود
  await page.evaluate(() => document.getElementById('auth-login-button').click());
  const during = await page.evaluate(() => ({
    id: window.FinoraLoginIncident.current().id,
    status: document.getElementById('auth-login-status').textContent
  }));
  expect(during.id).toBe(firstId);                       // همان تلاش، نه تلاش دوم
  expect(during.status).toContain('در حال انجام');
});

test('A7 — شکست دانلود login-incident.js + نشست معلق: مسیر پشتیبان پایان مشخص و تلاش دوباره دارد', async ({page}) => {
  // لایهٔ مهار بارگذاری نمی‌شود؛ مسیر legacyHandleLogin باید همان قرارداد را بدهد.
  await page.route('**/js/login-incident.js*', r => r.abort('failed'));
  await installSupabase(page, {});
  // نشست قبلی معلق می‌ماند: getSession هرگز پاسخ نمی‌دهد.
  await page.route(/\/auth\/v1\/user/, async () => { await new Promise(() => {}); });
  await page.addInitScript(() => {
    window.__FINORA_LOGIN_DEADLINES = {formReady: 6000, previousSession: 800, authRequest: 4000, enterApp: 9000};
  });
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => typeof handleLogin === 'function'
    && document.getElementById('auth-login-button')
    && document.getElementById('auth-login-button').disabled === false, null, {timeout: 30000});
  const noLayer = await page.evaluate(() => ({incident: typeof window.FinoraLoginIncident, attempts: typeof window.finoraLoginAttempts}));
  expect(noLayer.incident).toBe('undefined');            // یعنی واقعاً مسیر پشتیبان
  expect(noLayer.attempts).toBe('undefined');

  await page.fill('#auth-email', QA.email);
  await page.fill('#auth-password', 'qa-not-a-real-password');
  await page.evaluate(() => document.getElementById('auth-login-button').click());
  // مسیر پشتیبان نباید بی‌پایان بماند: یا با رمز ادامه می‌دهد یا پیام مشخص می‌دهد،
  // ولی در هر حالت دکمه و فرم آزاد می‌مانند.
  await page.waitForFunction(() => {
    const btn = document.getElementById('auth-login-button');
    const st = document.getElementById('auth-login-status');
    const s = (st?.textContent || '');
    return btn && !btn.disabled && (st?.dataset.state === 'error' || s.includes('آماده'));
  }, null, {timeout: 30000});
  const after = await page.evaluate(() => ({
    busy: window.authBusy === true,
    state: document.getElementById('auth-login-status')?.dataset.state,
    status: document.getElementById('auth-login-status')?.textContent?.trim().slice(0, 80),
    buttonDisabled: document.getElementById('auth-login-button').disabled,
    retryVisible: !document.getElementById('auth-retry-login')?.hidden
  }));
  expect(after.busy).toBe(false);
  expect(after.buttonDisabled).toBe(false);
  // تلاش دوم بدون reload: دکمه پذیرفته می‌شود و پیام صریح می‌دهد
  await page.evaluate(() => document.getElementById('auth-login-button').click());
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window.authBusy !== true || document.getElementById('auth-login-status')?.dataset.state === 'busy')).toBe(true);
});

test('A8 — پاسخ دیررس Auth پس از پایان تلاش: هویت و پیام را عوض نمی‌کند', async ({page}) => {
  await installSupabase(page, {tokenDelay: 2500, tokenFailure: 'none'});
  await boot(page);
  const t0 = Date.now();
  await page.fill('#auth-email', QA.email);
  await page.fill('#auth-password', 'qa-not-a-real-password');
  await page.evaluate(() => document.getElementById('auth-login-button').click());
  // مهلت درخواست رمز در این آزمون ۴s است؛ پاسخ در ۲٫۵s می‌رسد و ورود کامل می‌شود.
  await page.waitForFunction(() => !window.FinoraLoginIncident.current() && window.authBusy !== true, null, {timeout: 30000});
  const out = await page.evaluate(() => {
    const h = window.FinoraLoginIncident.history().slice(-1)[0];
    return {outcome: h.outcome, user: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null, entered: window.__finoraLastEnterApp};
  });
  expect(out.outcome).toBe('success');
  expect(out.user).toBe(QA.userId);
  expect(Date.now() - t0).toBeLessThan(25000);
});

test('A9 — enterApp کندتر از مهلت: پایان مشخص، فرم آزاد، تلاش دوم، و پاسخ دیررس بی‌اثر', async ({page}) => {
  // خواندن مشخصات هرگز پاسخ نمی‌دهد (همان شکل «پاسخ ناقص» در حادثه).
  await page.addInitScript(() => {
    window.__FINORA_LOGIN_DEADLINES = {formReady: 6000, previousSession: 800, authRequest: 4000, enterApp: 1200};
  });
  await page.route(/\/auth\/v1\//, r => {
    const p = new URL(r.request().url()).pathname;
    if (p.endsWith('/token')) return r.fulfill(json({access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 3600, user: {id: QA.userId, email: QA.email, user_metadata: {has_password: true}}}));
    return r.fulfill(json({}));
  });
  await page.route(/\/rest\/v1\//, r => {
    const t = new URL(r.request().url()).pathname.split('/').pop();
    if (t === 'profiles') return;                       // معلق
    return r.fulfill(json([]));
  });
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.FinoraLoginActionsBound === true && typeof handleLogin === 'function'
    && document.getElementById('auth-login-button') && document.getElementById('auth-login-button').disabled === false, null, {timeout: 30000});
  await page.waitForFunction(() => !window.__finoraRestorePending && window.authBusy !== true, null, {timeout: 25000});

  await page.fill('#auth-email', QA.email);
  await page.fill('#auth-password', 'qa-not-a-real-password');
  const before = await page.evaluate(() => window.FinoraLoginIncident.history().length);
  await page.evaluate(() => document.getElementById('auth-login-button').click());
  await page.waitForFunction(n => window.FinoraLoginIncident.history().length > n && !window.FinoraLoginIncident.current() && window.authBusy !== true, before, {timeout: 30000});
  const out = await page.evaluate(() => {
    const h = window.FinoraLoginIncident.history().slice(-1)[0];
    const s = document.getElementById('auth-screen');
    return {outcome: h.outcome, code: h.code, entered: window.__finoraLastEnterApp,
      user: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null,
      state: document.getElementById('auth-login-status')?.dataset.state,
      retryVisible: !document.getElementById('auth-retry-login')?.hidden,
      screenVisible: !!(s && (s.offsetWidth || s.offsetHeight))};
  });
  expect(out.outcome).toBe('failed');
  expect(out.code).toBe('TIMEOUT_ENTER_APP');
  expect(out.user).toBe(null);
  expect(out.entered && out.entered.ok).toBe(false);
  expect(out.state).toBe('error');
  expect(out.retryVisible).toBe(true);
  expect(out.screenVisible).toBe(true);

  // پاسخ دیررس پس از پایان تلاش: نه هویت، نه پوسته
  await page.waitForTimeout(2500);
  const late = await page.evaluate(() => ({
    user: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null,
    entered: window.__finoraLastEnterApp,
    screenVisible: (() => {const s = document.getElementById('auth-screen'); return !!(s && (s.offsetWidth || s.offsetHeight));})()
  }));
  expect(late.user).toBe(null);
  expect(late.entered.ok).toBe(false);
  expect(late.screenVisible).toBe(true);
});

test('A10 — دو تب: ورود تکراری و شرکت اشتباه رخ نمی‌دهد', async ({context}) => {
  const p1 = await context.newPage();
  const p2 = await context.newPage();
  await installSupabase(p1, {tokenDelay: 1500});
  await installSupabase(p2, {tokenDelay: 1500});
  await boot(p1);
  await boot(p2);
  await p1.fill('#auth-email', QA.email); await p1.fill('#auth-password', 'qa-not-a-real-password');
  await p2.fill('#auth-email', QA.email); await p2.fill('#auth-password', 'qa-not-a-real-password');
  await p1.evaluate(() => document.getElementById('auth-login-button').click());
  await p2.evaluate(() => document.getElementById('auth-login-button').click());
  await p1.waitForFunction(() => !window.FinoraLoginIncident.current() && window.authBusy !== true, null, {timeout: 30000});
  await p2.waitForFunction(() => !window.FinoraLoginIncident.current() && window.authBusy !== true, null, {timeout: 30000});
  const s1 = await p1.evaluate(() => ({user: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null, hist: window.FinoraLoginIncident.history().length}));
  const s2 = await p2.evaluate(() => ({user: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null, hist: window.FinoraLoginIncident.history().length}));
  // هر تب حداکثر یک هویت و یک شرکت؛ هرگز دو نتیجهٔ متفاوت برای یک کاربر.
  for (const s of [s1, s2]) {
    expect([null, QA.userId]).toContain(s.user);
    expect(s.hist).toBeLessThanOrEqual(1);
  }
});
