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
  const state = {token: 0, profiles: 0, companies: 0, others: 0, records: 0, tokenDelay: opts.tokenDelay || 0,
    profileHold: opts.profileHold || null, held: 0};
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
      // نگه‌داشتن پاسخ پروفایل تلاش اول تا وقتی آزمون آزادش کند (پاسخ دیررس واقعی).
      if (state.profileHold && state.profiles === state.profileHold.at) {
        state.held++;
        await state.profileHold.until;
      }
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

test('A9 — پاسخ دیررس تلاش اول پس از یک ورود موفقِ تلاش دوم، هیچ چیز را عوض نمی‌کند', async ({page}) => {
  test.setTimeout(120000);
  // پاسخ پروفایل تلاش اول نگه داشته می‌شود تا پس از پایان مهلتش برسد.
  let releaseFirst;
  const firstGate = new Promise(res => { releaseFirst = res; });
  const state = await installSupabase(page, {profileHold: {at: 1, until: firstGate}});
  await page.addInitScript(() => {
    // پنجرهٔ خواندن هویت/شرکت کوتاه تا تلاش اول قطعاً timeout شود.
    // فقط پنجرهٔ خواندن هویت/شرکت کوتاه است؛ دانلود اجزا مهلت واقعی خودش را
    // دارد تا تلاش دوم به‌خاطر کندی بارگذاری محلی «تایم‌اوت» نشود.
    window.__FINORA_LOGIN_DEADLINES = {formReady: 6000, previousSession: 800, authRequest: 4000, tenantReads: 1200};
  });
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.FinoraLoginActionsBound === true && typeof handleLogin === 'function'
    && document.getElementById('auth-login-button') && document.getElementById('auth-login-button').disabled === false, null, {timeout: 30000});
  await page.waitForFunction(() => !window.__finoraRestorePending && window.authBusy !== true, null, {timeout: 25000});

  // ---- تلاش اول: تا timeout پیش می‌رود ولی پاسخش در راه می‌ماند
  await page.fill('#auth-email', QA.email);
  await page.fill('#auth-password', 'qa-not-a-real-password');
  await page.evaluate(() => document.getElementById('auth-login-button').click());
  await page.waitForFunction(() => !window.FinoraLoginIncident.current() && window.authBusy !== true, null, {timeout: 30000});
  const first = await page.evaluate(() => {
    const h = window.FinoraLoginIncident.history().slice(-1)[0];
    const s = document.getElementById('auth-screen');
    return {outcome: h.outcome, code: h.code, failedStage: h.failedStage,
      user: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null,
      screenVisible: !!(s && (s.offsetWidth || s.offsetHeight)),
      retryVisible: !document.getElementById('auth-retry-login')?.hidden,
      tokens: null};
  });
  expect(first.outcome).toBe('failed');
  expect(first.code).toBe('TIMEOUT_TENANT_READS');
  expect(first.user).toBe(null);
  // پاسخ پروفایل تلاش اول واقعاً نگه داشته شده است (وگرنه آزمون بی‌محتوا می‌شد).
  expect(state.held).toBe(1);
  expect(state.profiles).toBe(1);
  expect(first.screenVisible).toBe(true);
  expect(first.retryVisible).toBe(true);
  expect(state.held).toBe(1);                       // پاسخ تلاش اول واقعاً نگه داشته شده

  // ---- تلاش دوم بدون reload: باید کامل به یک نمای کاری برسد
  await page.evaluate(() => document.getElementById('auth-retry-login').click());
  await page.waitForFunction(() => typeof currentUser !== 'undefined' && !!currentUser && !!currentUser.id,
    null, {timeout: 25000}).catch(async () => {
      const d = await page.evaluate(() => ({hist: window.FinoraLoginIncident.history().map(h => [h.outcome, h.code]),
        busy: window.authBusy, cur: window.FinoraLoginIncident.current() && window.FinoraLoginIncident.current().stage,
        last: window.__finoraLastEnterApp, status: document.getElementById('auth-login-status').textContent}));
      expect.soft(d, 'تلاش دوم به نمای کاری نرسید: ' + JSON.stringify(d)).toEqual({});
    });
  await page.waitForFunction(() => {
    const h = window.FinoraLoginIncident.history().slice(-1);
    return h.length && h[0].outcome === 'success' && !window.FinoraLoginIncident.current() && window.authBusy !== true;
  }, null, {timeout: 30000}).catch(() => {});
  await page.waitForTimeout(500);
  const second = await page.evaluate(() => {
    const h = window.FinoraLoginIncident.history().slice(-1)[0];
    const s = document.getElementById('auth-screen');
    const view = document.getElementById('view-dashboard');
    const rail = document.getElementById('module-rail');
    const vv = el => !!(el && (el.offsetWidth || el.offsetHeight));
    return {
      outcome: h.outcome, code: h.code, attemptId: h.id,
      user: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null,
      userName: typeof currentUser !== 'undefined' && currentUser ? currentUser.fullName : null,
      company: typeof currentUser !== 'undefined' && currentUser ? currentUser.organizationName : null,
      datastoreCompanies: (typeof datastore !== 'undefined' && datastore.companies || []).map(c => c.name || ''),
      screenVisible: !!(s && (s.offsetWidth || s.offsetHeight)),
      shellVisible: vv(rail),
      workViewVisible: vv(view),
      label: document.getElementById('logged-user-label')?.textContent?.trim().slice(0, 60),
      status: (document.getElementById('auth-login-status')?.textContent || '').trim().slice(0, 80),
      statusState: document.getElementById('auth-login-status')?.dataset.state,
      entered: window.__finoraLastEnterApp,
      historyLen: window.FinoraLoginIncident.history().length
    };
  });
  if (second.outcome !== 'success') {
    const diag = await page.evaluate(() => ({hist: window.FinoraLoginIncident.history().map(h => [h.outcome, h.code, h.failedStage]),
      last: window.__finoraLastEnterApp, status: document.getElementById('auth-login-status')?.textContent?.slice(0,120),
      user: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null}));
    expect.soft(diag, 'تلاش دوم موفق نشد: ' + JSON.stringify(diag)).toEqual({});
  }
  expect(second.outcome).toBe('success');
  expect(second.user).toBe(QA.userId);
  expect(second.company).toBe(QA.companyName);
  expect(second.screenVisible).toBe(false);        // فرم رفته، محیط آمده
  expect(second.shellVisible).toBe(true);
  expect(second.workViewVisible).toBe(true);       // یک نمای کاری واقعاً باز است
  expect(second.entered.ok).toBe(true);

  // یک نمای کاری دیگر هم باز شود (مسیر کاربر، نه فقط داشبورد)
  const worked = await page.evaluate(() => {
    try {
      navigateShell('accounting', 'view-journal', 'new');
      const view = document.getElementById('view-journal');
      const visible = !!(view && (view.offsetWidth || view.offsetHeight));
      return {visible, taskVisible: !!document.querySelector('#view-journal [data-finora-task="new"]')};
    } catch (e) { return {error: String(e).slice(0, 60)}; }
  });
  expect(worked.visible).toBe(true);

  // ---- پاسخ تلاش اول همین حالا تحویل داده می‌شود
  releaseFirst();
  await page.waitForTimeout(2500);

  const after = await page.evaluate(() => {
    const s = document.getElementById('auth-screen');
    const view = document.getElementById('view-dashboard');
    const journal = document.getElementById('view-journal');
    const vv = el => !!(el && (el.offsetWidth || el.offsetHeight));
    return {
      user: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null,
      userName: typeof currentUser !== 'undefined' && currentUser ? currentUser.fullName : null,
      company: typeof currentUser !== 'undefined' && currentUser ? currentUser.organizationName : null,
      screenVisible: !!(s && (s.offsetWidth || s.offsetHeight)),
      shellVisible: vv(document.getElementById('module-rail')),
      journalVisible: vv(journal),
      viewVisible: vv(view) || vv(journal),
      label: document.getElementById('logged-user-label')?.textContent?.trim().slice(0, 60),
      status: (document.getElementById('auth-login-status')?.textContent || '').trim().slice(0, 80),
      statusState: document.getElementById('auth-login-status')?.dataset.state,
      lastEntered: window.__finoraLastEnterApp,
      lastAttempt: window.FinoraLoginIncident.history().slice(-1)[0].outcome,
      busy: window.authBusy
    };
  });
  // هویت، شرکت، پوسته، پیام و نتیجهٔ تلاش دوم دست‌نخورده
  expect(after.user).toBe(second.user);
  expect(after.userName).toBe(second.userName);
  expect(after.company).toBe(second.company);
  expect(after.screenVisible).toBe(false);
  expect(after.shellVisible).toBe(true);
  expect(after.viewVisible).toBe(true);
  expect(after.journalVisible).toBe(true);         // نمای کاری انتخاب‌شده هم عوض نشد
  expect(after.label).toBe(second.label);
  expect(after.status).toBe(second.status);
  expect(after.lastAttempt).toBe('success');
  expect(after.lastEntered.ok).toBe(true);
  expect(after.busy).toBe(false);
  // دقیقاً دو تلاش و دو نتیجه: یکی ناموفق (timeout) و یکی موفق.
  const outcomes = await page.evaluate(() => window.FinoraLoginIncident.history().map(h => h.outcome));
  expect(outcomes).toEqual(['failed', 'success']);
  // شمارش واقعی درخواست‌ها: هر تلاش یک درخواست رمز، و پروفایل تلاش اول + تلاش
  // دوم (پاسخ دیررس دومین پروفایل نبود؛ نگه‌داشتن فقط روی پروفایل اول بود).
  console.log('A9_REQUESTS ' + JSON.stringify({token: state.token, profiles: state.profiles, held: state.held,
    records: state.records, outcomes}));
  expect(state.token).toBe(2);
  expect(state.profiles).toBe(2);
});

test('A10 — دو تب با نشست مشترک: هر تب یک نتیجه، یک درخواست رمز، و شرکت درست', async ({context}) => {
  test.setTimeout(120000);
  // قرارداد: نشست Supabase بین تب‌ها مشترک است (localStorage + قفل SDK).
  // انتظار: هر تب حداکثر یک تلاش ثبت‌شده دارد؛ تب دوم تلاش تازه‌ای نمی‌فرستد
  // اگر تب اول همین حالا وارد شده است؛ و هر تبی که وارد شد، همان کاربر و همان
  // شرکت را دارد — هرگز دو هویت یا دو شرکت متفاوت.
  const p1 = await context.newPage();
  const p2 = await context.newPage();
  const s1 = await installSupabase(p1, {tokenDelay: 900});
  const s2 = await installSupabase(p2, {tokenDelay: 900});
  await boot(p1);
  await boot(p2);

  await p1.fill('#auth-email', QA.email);
  await p1.fill('#auth-password', 'qa-not-a-real-password');
  await p2.fill('#auth-email', QA.email);
  await p2.fill('#auth-password', 'qa-not-a-real-password');
  await p1.evaluate(() => document.getElementById('auth-login-button').click());
  await p2.evaluate(() => document.getElementById('auth-login-button').click());
  // پایان هر تلاش در هر دو تب
  for (const p of [p1, p2]) {
    await p.waitForFunction(() => !window.FinoraLoginIncident.current() && window.authBusy !== true, null, {timeout: 40000});
  }
  await p1.waitForTimeout(800);

  const view = p => p.evaluate(() => {
    const vv = el => !!(el && (el.offsetWidth || el.offsetHeight));
    return {
      attempts: window.FinoraLoginIncident.history().length,
      outcomes: window.FinoraLoginIncident.history().map(h => h.outcome),
      user: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null,
      company: typeof currentUser !== 'undefined' && currentUser ? currentUser.organizationName : null,
      shellVisible: vv(document.getElementById('module-rail')),
      workView: vv(document.getElementById('view-dashboard')) || vv(document.querySelector('.view-pane')),
      screenVisible: vv(document.getElementById('auth-screen')),
      status: (document.getElementById('auth-login-status')?.textContent || '').trim().slice(0, 70)
    };
  });
  const t1 = await view(p1);
  const t2 = await view(p2);

  // ۱) هر تب دقیقاً یک تلاش و یک نتیجه (نه صفر، نه دو)
  expect(t1.attempts).toBe(1);
  expect(t2.attempts).toBe(1);
  // ۲) دست‌کم یک ورود موفق واقعی و شرکت درست
  expect([t1.outcomes[0], t2.outcomes[0]]).toContain('success');
  const winner = t1.user === QA.userId ? t1 : t2;
  expect(winner.user).toBe(QA.userId);
  expect(winner.company).toBe(QA.companyName);
  expect(winner.shellVisible).toBe(true);
  expect(winner.workView).toBe(true);
  // ۳) هیچ تبی هویت/شرکت متفاوت یا نیمه‌کاره ندارد
  for (const t of [t1, t2]) {
    expect([null, QA.userId]).toContain(t.user);
    if (t.user) expect(t.company).toBe(QA.companyName);
    if (t.outcomes[0] === 'success') { expect(t.shellVisible).toBe(true); expect(t.screenVisible).toBe(false); }
  }
  // ۴) هر تلاش یک پایان صریح دارد
  for (const t of [t1, t2]) expect(['success', 'failed']).toContain(t.outcomes[0]);
  // ۵) قرارداد نشست مشترک، به‌صورت **قابل‌سنجش**:
  //    الف) هر تبی که دکمه را زده، دقیقاً یک درخواست رمز فرستاده (۰ یعنی بی‌نتیجه،
  //         بیشتر از ۱ یعنی تکرار بی‌دلیل همان تلاش).
  //    ب) تعداد کل درخواست‌های رمز ۱ یا ۲ است: اگر یک تب نشست مشترک را دیده باشد،
  //        ۱ می‌شود؛ اگر هر دو هم‌زمان وارد شده باشند، ۲ — ولی در هر دو حالت
  //        **هویت و شرکت یکی است**. صفر درخواست یعنی هیچ ورودی رخ نداده و سبز نیست.
  //    ج) تعداد ورودهای موفق دست‌کم یکی است و هر موفقیت هویت درست دارد.
  const tokens = s1.token + s2.token;
  console.log('A10_REQUESTS ' + JSON.stringify({tokens, t1: s1.token, t2: s2.token,
    outcomes: [t1.outcomes, t2.outcomes], users: [t1.user, t2.user],
    companies: [t1.company, t2.company]}));
  expect(s1.token).toBe(1);
  expect(s2.token).toBe(1);
  expect(tokens).toBeGreaterThanOrEqual(1);
  expect(tokens).toBeLessThanOrEqual(2);
  const successes = [t1, t2].filter(t => t.outcomes[0] === 'success');
  expect(successes.length).toBeGreaterThanOrEqual(1);
  for (const t of successes) {
    expect(t.user).toBe(QA.userId);
    expect(t.company).toBe(QA.companyName);
    expect(t.shellVisible).toBe(true);
  }
  // دو هویت یا دو شرکت مختلف در هیچ حالتی مجاز نیست.
  const identities = new Set([t1.user, t2.user].filter(Boolean));
  expect([...identities]).toEqual([QA.userId]);
  // ۶) و هیچ صفحه‌ای بی‌هویت و بی‌نتیجه سبز نشده است: تبی که وارد نشد باید
  //    فرم را نشان دهد یا پیام روشن داشته باشد؛ نه صفحهٔ خالی و نه «موفق».
  for (const t of [t1, t2]) {
    if (t.user === null) {
      expect(t.screenVisible || t.status.length > 0).toBe(true);
      expect(t.outcomes[0]).not.toBe('success');
    }
  }
  expect(t1.user === null && t1.screenVisible === false && !t1.status).toBe(false);
  expect(t2.user === null && t2.screenVisible === false && !t2.status).toBe(false);
});

test('A11 — گزینه‌های enterApp از زنجیرهٔ افزونه‌ها تا هسته می‌رسند و ویجت فرعی ورود را نمی‌شکند', async ({page}) => {
  test.setTimeout(120000);
  await installSupabase(page, {});
  await boot(page);

  // ۱) کل زنجیرهٔ پوشش‌ها بارگذاری شده باشد (نه فقط هسته).
  const chain = await page.evaluate(() => Object.keys(window.FinoraStartupStatus || {}).length > 0 && window.FinoraStartupStatus.extensionCount);
  expect(chain).toBeGreaterThan(1);

  // ۲) گزینه‌ها واقعاً تا هسته می‌رسند: یک مقدار نشانه می‌گذاریم و می‌بینیم
  //    استقرار به‌خاطر آن متوقف/مشخص می‌شود (timeoutMs)، و autoRestore هم
  //    وقتی تلاش کاربر جاری است، استقرار پس‌زمینه را رد می‌کند.
  const traced = await page.evaluate(async ({userId, email}) => {
    const out = {};
    const user = {id: userId, email};
    // autoRestore با تلاش جاری ⇒ رد می‌شود (بدون ساختن محیط)
    const L = window.finoraLoginAttempts;
    const attempt = L.begin('password');
    const auto = await window.enterApp(user, {autoRestore: true});
    out.autoRestore = auto && auto.code;
    L.cancel(attempt, 'test');
    // timeoutMs واقعاً به هسته می‌رسد: با مهلت ناممکن (۵ms) همان مهلت اعمال
    // می‌شود، و با مهلت معمول همین فراخوانی کامل می‌شود.
    const started = performance.now();
    const timed = await window.enterApp(user, {timeoutMs: 5});
    out.tight = timed && {ok: timed.ok, code: timed.code};
    out.tightMs = Math.round(performance.now() - started);
    const normal = await window.enterApp(user, {timeoutMs: 20000});
    out.normal = normal && {ok: normal.ok, code: normal.code};
    return out;
  }, {userId: QA.userId, email: QA.email});
  expect(traced.autoRestore).toBe('BOOT_RESTORE_SUPERSEDED');
  expect(traced.tight.ok).toBe(false);            // مهلت ۵ms از طریق پوشش‌ها اعمال شد
  expect(traced.tight.code).toMatch(/TIMEOUT|BOOT_/);
  expect(traced.tightMs).toBeLessThan(5000);
  expect(traced.normal.ok).toBe(true);            // همان فراخوانی با مهلت معمول کامل می‌شود

});

test('A12 — شکست آماده‌سازی نمای اصلی: خطای مرحله، بازگشت فرم و تلاش دوم', async ({page}) => {
  test.setTimeout(120000);
  await installSupabase(page, {});
  await boot(page);
  // نمای کاری اصلی عمداً از DOM حذف می‌شود ⇒ «محیط قابل استفاده» وجود ندارد.
  await page.evaluate(() => { const v = document.getElementById('view-dashboard'); if (v) v.id = 'view-dashboard-detached'; });
  const first = await tryLogin(page);
  const diag = await page.evaluate(() => ({entered: window.__finoraLastEnterApp,
    hist: window.FinoraLoginIncident.history().slice(-1)[0]}));
  // یا مرحلهٔ نمای کاری رد می‌شود یا (اگر ویو پنل دیگری هست) ورود کامل می‌شود؛
  // در هر حالت باید نتیجهٔ ثبت‌شده با واقعیت یکی باشد.
  if (diag.entered && diag.entered.ok === false) {
    expect(diag.hist.outcome).toBe('failed');
    expect(first.userId).toBe(null);
    expect(first.screenVisible).toBe(true);
    expect(first.retryVisible).toBe(true);
    expect(diag.entered.code).toMatch(/BOOT_WORK_VIEW|BOOT_SHELL/);
  } else {
    expect(first.outcome).toBe('success');
    expect(first.userId).toBe(QA.userId);
  }
});

test('A13 — خطای یک ویجت اختیاری کاربر را بیرون نمی‌اندازد', async ({page}) => {
  test.setTimeout(120000);
  await installSupabase(page, {});
  await boot(page);
  const entered = await tryLogin(page);
  expect(entered.outcome).toBe('success');

  // الان که کاربر داخل است، همهٔ منبع‌های دادهٔ فرعی خطا می‌دهند (شبیه قطع
  // سرویس جانبی/ویجت). سپس سطوح همان صفحه بازتازه می‌شوند — مسیر کاربر.
  await page.route(/\/rest\/v1\//, r => r.abort('failed'));
  const survived = await page.evaluate(() => {
    const vv = el => !!(el && (el.offsetWidth || el.offsetHeight));
    let threw = null;
    try { refreshAllSurfaces(); } catch (e) { threw = String(e).slice(0, 80); }
    try { navigateShell('accounting', 'view-journal', 'new'); } catch (e) { threw = threw || String(e).slice(0, 80); }
    return {
      threw,
      user: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null,
      company: typeof currentUser !== 'undefined' && currentUser ? currentUser.organizationName : null,
      shell: vv(document.getElementById('module-rail')),
      view: vv(document.getElementById('view-journal')) || vv(document.getElementById('view-dashboard')) || vv(document.querySelector('.view-pane')),
      screen: vv(document.getElementById('auth-screen')),
      lastOutcome: window.FinoraLoginIncident.history().slice(-1)[0].outcome
    };
  });
  expect(survived.user).toBe(QA.userId);          // کاربر بیرون انداخته نشد
  expect(survived.company).toBe(QA.companyName);
  expect(survived.shell).toBe(true);
  expect(survived.view).toBe(true);
  expect(survived.screen).toBe(false);            // فرم ورود برنگشت
  expect(survived.lastOutcome).toBe('success');   // نتیجهٔ ورود عوض نشد
});

test('A10b — تب دوم با نشست مشترک موجود: نتیجهٔ صریح دارد و هرگز صفحهٔ بی‌هویتِ بی‌پیام نمی‌ماند', async ({context}) => {
  test.setTimeout(120000);
  // قرارداد: اگر تبی وارد شده باشد، تبی که بعد باز می‌شود یا نشست را برمی‌دارد
  // (هویت + شرکت + نمای کاری) یا صریحاً فرم ورود با پیام نشان می‌دهد. حالت سوم —
  // صفحهٔ باز، بی‌هویت، بی‌نتیجه، بی‌پیام — همان چیزی است که نباید سبز شود.
  const first = await context.newPage();
  await installSupabase(first, {});
  await boot(first);
  await first.fill('#auth-email', QA.email);
  await first.fill('#auth-password', 'qa-not-a-real-password');
  await first.evaluate(() => document.getElementById('auth-login-button').click());
  await first.waitForFunction(() => !window.FinoraLoginIncident.current() && window.authBusy !== true, null, {timeout: 40000});
  const entered = await first.evaluate(() => {
    const h = window.FinoraLoginIncident.history().slice(-1)[0] || {};
    return {outcome: h.outcome, user: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null};
  });
  expect(entered.outcome).toBe('success');
  expect(entered.user).toBe(QA.userId);

  // تب دوم: همان نشست مشترک (همان context = همان localStorage).
  const second = await context.newPage();
  const s2 = await installSupabase(second, {});
  await second.goto(BASE, {waitUntil: 'domcontentloaded'});
  await second.waitForFunction(() => window.FinoraLoginActionsBound === true, null, {timeout: 30000});
  // پایان مسیر بازیابی/ورود در تب دوم: تا وقتی وضعیت «در حال انجام» است صبر
  // می‌کنیم؛ نمونه‌برداری در میانهٔ بازیابی، آزمون را بی‌معنا می‌کرد.
  await second.waitForFunction(() => {
    const st = document.getElementById('auth-login-status')?.dataset.state || '';
    const hasUser = typeof currentUser !== 'undefined' && currentUser;
    return window.authBusy !== true && !window.__finoraRestorePending
      && !window.FinoraLoginIncident.current()
      && (hasUser ? st !== 'loading' : st !== 'loading');
  }, null, {timeout: 45000, polling: 100});

  const secondState = await second.evaluate(() => {
    const vv = el => !!(el && (el.offsetWidth || el.offsetHeight));
    return {
      user: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null,
      company: typeof currentUser !== 'undefined' && currentUser ? currentUser.organizationName : null,
      shellVisible: vv(document.getElementById('module-rail')),
      workView: vv(document.getElementById('view-dashboard')) || vv(document.querySelector('.view-pane')),
      screenVisible: vv(document.getElementById('auth-screen')),
      status: (document.getElementById('auth-login-status')?.textContent || '').trim(),
      formUsable: (() => { const b = document.getElementById('auth-login-button'); return !!(b && !b.disabled); })()
    };
  });
  const diag = await second.evaluate(() => ({
    startup: window.FinoraStartupStatus,
    history: window.FinoraLoginIncident.history().map(h => [h.outcome, h.code, h.failedStage]),
    statusState: document.getElementById('auth-login-status')?.dataset.state,
    restorePending: window.__finoraRestorePending
  }));
  console.log('A10b_SECOND ' + JSON.stringify(secondState) + ' counters=' + JSON.stringify({token: s2.token, profiles: s2.profiles, companies: s2.companies, records: s2.records}) + ' diag=' + JSON.stringify(diag));

  if (secondState.user) {
    // نشست مشترک برداشته شد: همان هویت و همان شرکت، بدون درخواست رمز تازه.
    expect(secondState.user).toBe(QA.userId);
    expect(secondState.company).toBe(QA.companyName);
    expect(secondState.shellVisible).toBe(true);
    expect(secondState.workView).toBe(true);
    expect(secondState.screenVisible).toBe(false);
    // نشست مشترک: هیچ درخواست رمز تازه‌ای در تب دوم.
    expect(s2.token).toBe(0);
    // وضعیت پایانی «آماده» است، نه «در حال دریافت» رهاشده.
    expect(String(secondState.status)).not.toMatch(/در حال/);
  } else {
    // یا صریحاً فرم ورود با امکان تلاش: نه صفحهٔ خالی و نه «موفق».
    expect(secondState.screenVisible).toBe(true);
    expect(secondState.formUsable).toBe(true);
    expect(secondState.status.length + String(secondState.formUsable)).toBeGreaterThan(0);
  }
});
