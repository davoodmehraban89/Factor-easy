// ============================================================================
// مرحلهٔ ۴ کتابچه — سنجه‌هایی که تا امروز در هیچ گیتی وجود نداشتند.
//
// دو شکاف واقعی که این فایل می‌بندد:
//   ۱) هدف «کلیک معتبر تا آغاز درخواست ورود ≤ p95 ۳۰۰ms» هیچ گیتی نداشت؛
//      تنها کل زمان ورود سنجیده می‌شد. درخواست دیررس هم دیده نمی‌شد.
//   ۲) کتابچه برای هر پروفایل ≥۳۰ نمونه و p50/p95 می‌خواهد، در حالی که
//      بودجهٔ p95 موجود با ۳ نمونه اندازه‌گیری می‌شد.
//
// قاعدهٔ حریم: هیچ رمز، ایمیل واقعی، توکن یا داده مالی در خروجی نمی‌آید.
// هویت آزمایشی از دامنهٔ .invalid است و رمز، مقدار ساختگی آزمون است.
// ============================================================================
const {test, expect} = require('@playwright/test');
const BASE = process.env.FINORA_BASE || 'http://127.0.0.1:4173/_site/index.html';

const SAMPLES = Number(process.env.FINORA_P95_SAMPLES || 30);
const BUDGET = {clickToRequest: 300, formReady: 3000, envReady: 5000};

const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * p) - 1)];
};

// ثبت زمان کلیک با دقت بالا: listener در فاز capture و پیش از onClick ثبت می‌شود،
// بنابراین تأخیر پردازش خود handler داخل «کلیک تا درخواست» حساب می‌شود.
async function boot(page) {
  await page.addInitScript(() => {
    window.__clickAt = 0;
    window.__reqAt = 0;
    window.__reqCount = 0;
    document.addEventListener('pointerdown', () => {
      if (!window.__clickAt) window.__clickAt = performance.now();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !window.__clickAt) window.__clickAt = performance.now();
    }, true);
  });
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(
    () => typeof handleLogin === 'function' && window.finoraLoginAttempts &&
      document.getElementById('auth-login-button'),
    {timeout: 25000});
}

// شبکهٔ ساختگی: پاسخ ورود معتبر، بدون هیچ تماس واقعی و بدون هیچ اعتبارنامهٔ واقعی.
async function stubAuth(page, {failFirst = false, slowMs = 0} = {}) {
  let attempt = 0;
  await page.route(/supabase\.co\/auth\/v1\/token/, async (route) => {
    attempt++;
    await page.evaluate(() => {
      if (!window.__reqAt) window.__reqAt = performance.now();
      window.__reqCount = (window.__reqCount || 0) + 1;
    });
    if (slowMs) await new Promise((r) => setTimeout(r, slowMs));
    if (failFirst && attempt === 1) {
      return route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({error: 'invalid_grant', error_description: 'Invalid login credentials'}),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer',
        expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: {id: '00000000-0000-4000-8000-00000000qa01', aud: 'authenticated',
          email: 'qa.login@example.invalid', role: 'authenticated'},
      }),
    });
  });
}


// ---------------------------------------------------------------------------
// «نمای کاری» با ابعاد مثبت، اثبات عمل‌کردن نیست: پس از یک ورود ناموفق،
// #view-dashboard ابعاد کامل دارد ولی پوشش ورود روی آن است. سنجهٔ درست، حالت
// تعاملی واقعی است: پوشش ورود باید برود و عنصر مرکز صفحه در پوستهٔ برنامه باشد.
// (این نقص در آزمون‌های موجود هم بود: workView صرفاً از offsetWidth می‌آمد.)
async function operableState(page) {
  return page.evaluate(() => {
    const loginButton = document.getElementById('auth-login-button');
    const loginVisible = !!loginButton && !!loginButton.offsetParent;
    const center = document.elementFromPoint(Math.round(window.innerWidth / 2), Math.round(window.innerHeight / 2));
    const centerId = (center && (center.id || center.className || center.tagName)) || '';
    const inLoginLayer = /auth|login/i.test(String(centerId));
    const rail = document.getElementById('module-rail');
    const pane = document.querySelector('.view-pane') || document.getElementById('view-dashboard');
    return {
      loginVisible,
      centerId: String(centerId).slice(0, 60),
      loginCoversViewport: inLoginLayer,
      shellVisible: !!(rail && rail.offsetWidth),
      paneVisible: !!(pane && pane.offsetWidth),
      user: (typeof currentUser === 'object' && currentUser && currentUser.id) || '',
      operable: !loginVisible && !inLoginLayer && !!pane && !!pane.offsetWidth,
    };
  });
}

const fillAndClick = async (page) => {
  await page.fill('#auth-email', 'qa.login@example.invalid');
  await page.fill('#auth-password', 'qa-not-a-real-password');
  await page.click('#auth-login-button');
};

test(`L4-1 — کلیک معتبر تا آغاز درخواست ورود: p95 ≤ ${BUDGET.clickToRequest}ms در ${SAMPLES} نمونه`, async ({page}) => {
  test.setTimeout(180000);
  const samples = [];
  const requestCounts = [];
  let negative = 0;
  for (let i = 0; i < SAMPLES; i++) {
    await boot(page);
    await stubAuth(page);
    await fillAndClick(page);
    // پایانِ قابل‌مشاهدهٔ هر تکرار: یا درخواست رفت، یا تلاش با کد پایان یافت.
    await page.waitForFunction(() => window.__reqAt > 0 || window.finoraLoginAttempts.history().length > 0,
      {timeout: 10000}).catch(() => {});
    const m = await page.evaluate(() => ({
      click: window.__clickAt, req: window.__reqAt,
      reqs: window.__reqCount || 0,
      outcome: (window.finoraLoginAttempts.history().slice(-1)[0] || {}).outcome || '',
    }));
    if (!m.click || !m.req) { negative++; continue; }
    if (m.outcome === 'failed') negative++;          // تلاش شکست‌خورده نمونهٔ معتبر نیست
    if (m.reqs !== undefined) requestCounts.push(m.reqs);
    samples.push(Math.round(m.req - m.click));
  }
  const p50 = pct(samples, 0.50);
  const p95 = pct(samples, 0.95);
  console.log('L4_CLICK_TO_REQUEST', JSON.stringify({
    samples: samples.length, rejected: negative, p50, p95,
    max: Math.max(...samples), budget: BUDGET.clickToRequest, oneRequestPerClick: requestCounts.every((n) => n === 1),
  }));
  expect(samples.length, 'نمونهٔ معتبر کافی نبود').toBeGreaterThanOrEqual(SAMPLES - 1);
  expect(p95).toBeLessThanOrEqual(BUDGET.clickToRequest);
  // هر کلیک دقیقاً یک درخواست: کلیک دوباره نباید درخواست دوم بسازد.
  expect(requestCounts.every((n) => n === 1), 'دو کلیک/دوبار ارسال').toBeTruthy();
});

test(`L4-2 — آماده‌شدن فرم ورود با ${SAMPLES} نمونه: p50/p95 ≤ ${BUDGET.formReady}ms`, async ({page}) => {
  test.setTimeout(180000);
  const samples = [];
  for (let i = 0; i < SAMPLES; i++) {
    await page.goto(BASE, {waitUntil: 'domcontentloaded'});
    samples.push(await page.evaluate(async () => {
      const deadline = performance.now() + 15000;
      while (performance.now() < deadline) {
        if (document.querySelector('#auth-login-button') && window.FinoraStartupStatus?.authFormReady) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      return Math.round(performance.now());
    }));
  }
  const p50 = pct(samples, 0.5), p95 = pct(samples, 0.95);
  console.log('L4_FORM_READY', JSON.stringify({samples: samples.length, p50, p95,
    max: Math.max(...samples), budget: BUDGET.formReady}));
  expect(p95).toBeLessThanOrEqual(BUDGET.formReady);
});

test(`L4-3 — بارگذاری کند، کلیک زودهنگام، timeout و تلاش دوباره بدون reload`, async ({page}) => {
  test.setTimeout(150000);
  await page.addInitScript(() => {
    // مهلت‌های کوتاه‌شده فقط در آزمون؛ مقدار تولیدی دست‌نخورده است.
    window.__FINORA_LOGIN_DEADLINES = {previousSession: 400, authRequest: 1500, enterApp: 8000};
    window.__t = {clickAt: 0, reqAt: 0, reqs: 0, mode: 'hold'};
    document.addEventListener('pointerdown', () => {
      if (!window.__t.clickAt) window.__t.clickAt = performance.now();
    }, true);
  });
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(
    () => typeof handleLogin === 'function' && document.getElementById('auth-login-button'),
    {timeout: 25000});

  // شکاف واقعی که این نسخه می‌بندد: پیش از این فقط `/token` شبیه‌سازی می‌شد و
  // مسیرهای REST (پروفایل/شرکت/records) به شبکهٔ واقعی می‌رفتند؛ بنابراین تلاش
  // دوم همیشه به BOOT_ACCOUNT_ACCESS_DENIED می‌رسید و آزمون معیار **ضعیف**
  // («فرم قابل‌تکرار») را می‌گذراند، نه معیار کتابچه («کاربر می‌تواند عمل کند»).
  // اکنون کل بک‌اند ساختگی نصب می‌شود و تلاش دوم باید به نمای کاری برسد.
  await installSyntheticSupabase(page);

  // مسیر ورود با سه حالت، ثبت‌شده **بعد از** بک‌اند ساختگی تا اولویت بگیرد:
  // hold (در flight) / abort (timeout شبکه) / pass (به بک‌اند ساختگی واگذار).
  await page.route(/supabase\.co\/auth\/v1\/token/, async (route) => {
    await page.evaluate(() => {
      if (!window.__t.reqAt) window.__t.reqAt = performance.now();
      window.__t.reqs++;
    }).catch(() => {});
    const mode = await page.evaluate(() => window.__t.mode).catch(() => 'abort');
    if (mode === 'hold') {
      // درخواست در flight می‌ماند (پنجرهٔ کلیک زودهنگام) و سپس مهلت مرحله‌ای آن را می‌بندد.
      await new Promise((resolve) => setTimeout(resolve, 8000));
      return route.abort('timedout').catch(() => {});
    }
    if (mode === 'abort') return route.abort('timedout');
    // pass: درخواست را رها کن تا بک‌اند ساختگی پاسخ دهد (پاسخ کامل + REST واقعی)
    return route.fallback();
  });

  // (۱) بارگذاری کند: درخواست اول در flight می‌ماند و پاسخ نمی‌رسد.
  await fillAndClick(page);
  await page.waitForFunction(() => window.__t.reqs === 1, {timeout: 10000});

  // (۲) کلیک زودهنگام در همان پنجره: نباید درخواست دوم بسازد و نباید صفحه قفل شود.
  await page.click('#auth-login-button', {force: true}).catch(() => {});
  const duringFlight = await page.evaluate(() => ({
    reqs: window.__t.reqs,
    busy: window.authBusy === true,
    status: (document.getElementById('auth-login-status')?.textContent || '').slice(0, 90),
    buttonText: (document.getElementById('auth-login-button')?.textContent || '').trim().slice(0, 40),
  }));

  // (۳) timeout مرحله‌ای: هر تلاش پایان مشخص می‌گیرد.
  const first = await page.waitForFunction(
    () => window.finoraLoginAttempts.history().slice(-1)[0] || null, {timeout: 25000})
    .then((h) => h.jsonValue());
  const clickToRequestMs = await page.evaluate(() => Math.round(window.__t.reqAt - window.__t.clickAt));

  await expect(page.locator('#auth-login-status')).toHaveAttribute('data-state','error');
  await expect(page.locator('#auth-login-status')).toContainText(first.code);
  const formUsable = await page.evaluate(() => {
    const b = document.getElementById('auth-login-button');
    return !b.disabled && b.offsetParent !== null &&
      document.getElementById('auth-email').offsetParent !== null &&
      document.getElementById('auth-password').offsetParent !== null;
  });

  // (۴) تلاش دوباره بدون reload، با پاسخ معتبر
  await page.evaluate(() => {
    window.__t.mode = 'pass';
    window.__t.clickAt = 0; window.__t.reqAt = 0; window.__t.reqs = 0;
  });
  await page.locator('#auth-retry-login').click();
  const second = await page.waitForFunction(() => {
    const h = window.finoraLoginAttempts.history();
    return h.length >= 2 ? h[h.length - 1] : null;
  }, {timeout: 45000}).then((h) => h.jsonValue());

  const state = await operableState(page);

  console.log('L4_EARLY_TIMEOUT_RETRY', JSON.stringify({
    clickToRequestMs, duringFlight, firstOutcome: first.outcome, firstCode: first.code || '',
    formUsableAfterFailure: formUsable, secondOutcome: second.outcome,
    secondCode: second.code || '', state}));

  // معیار کتابچه
  // «موفق» فقط با سه شاهد هم‌زمان: نتیجهٔ ثبت‌شده، هویت، و محیط واقعاً قابل‌استفاده.
  const operable = second.outcome === 'success' && state.operable && !!state.user;
  const repeatable = formUsable && second.outcome !== 'success';

  // معیار اصلی این سناریو معیار قوی است: پس از کندی، کلیک زودهنگام و timeout،
  // همان نشست بدون reload باید به نمای کاری قابل‌استفاده برسد.
  expect(operable,
    'پس از timeout و تلاش دوباره، کاربر باید در نمای کاری عمل کند (نه فقط فرم باز): ' +
    JSON.stringify({first: first.outcome, firstCode: first.code || '', second: second.outcome,
      secondCode: second.code || '', formUsable, state})).toBeTruthy();
  // معیار جایگزین کتابچه هم باید در همان اجرا صادق باشد: فرم پس از خطا فعال ماند.
  expect(formUsable, 'فرم پس از خطا باید فعال و قابل‌تکرار بماند').toBeTruthy();
  expect(repeatable || operable, 'یکی از دو معیار کتابچه باید برقرار باشد').toBeTruthy();

  // قاعدهٔ دوبار کلیک: در حین flight هیچ درخواست دومی ساخته نمی‌شود.
  expect(duringFlight.reqs, 'کلیک زودهنگام درخواست دوم ساخت').toBe(1);
  expect(duringFlight.status.length).toBeGreaterThan(0);
  expect(first.outcome, 'تلاش اول باید پایان مشخص بگیرد').toBe('failed');
});

test(`L4-4 — محیط آماده پس از ورود با ${SAMPLES} نمونه: p50/p95 ≤ ${BUDGET.envReady}ms`, async ({page}) => {
  test.setTimeout(240000);
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(
    () => typeof enterApp === 'function' && window.FinoraStartupStatus?.extensionsReady === true,
    {timeout: 20000});
  const samples = [];
  for (let i = 0; i < SAMPLES; i++) {
    const ms = await page.evaluate(async () => {
      // هویت آزمایشی؛ هیچ داده یا اعتبارنامهٔ واقعی نه خوانده نه نوشته می‌شود.
      fetchCurrentUser = async () => ({id: 'FINORA_UX_FIXTURE', username: 'qa',
        email: 'qa@example.invalid', fullName: 'QA', role: 'admin', maxCompanies: 2,
        subscription: {type: 'lifetime', status: 'active', endDate: '2099-12-31'}});
      maybeMigrateLegacyData = () => {};
      sb.from = () => ({select: () => ({order() { return this; },
        async range() { return {data: [], error: null}; }})});
      sb.rpc = async () => ({data: null, error: null});
      const t0 = performance.now();
      await enterApp();
      const deadline = t0 + 20000;
      while (performance.now() < deadline) {
        const b = document.getElementById('auth-login-button');
        const pane = document.querySelector('.view-pane') || document.getElementById('view-dashboard');
        const c = document.elementFromPoint(Math.round(innerWidth / 2), Math.round(innerHeight / 2));
        const inLogin = /auth|login/i.test(String((c && (c.id || c.className)) || ''));
        if (pane && pane.offsetWidth && !inLogin && !(b && b.offsetParent)) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      return Math.round(performance.now() - t0);
    });
    samples.push(ms);
    await page.reload({waitUntil: 'domcontentloaded'});
    await page.waitForFunction(
      () => typeof enterApp === 'function' && window.FinoraStartupStatus?.extensionsReady === true,
      {timeout: 20000});
  }
  const p50 = pct(samples, 0.5), p95 = pct(samples, 0.95);
  console.log('L4_ENV_READY', JSON.stringify({samples: samples.length, p50, p95,
    max: Math.max(...samples), budget: BUDGET.envReady}));
  expect(p95).toBeLessThanOrEqual(BUDGET.envReady);
});

// ---------------------------------------------------------------------------
// L4-5 — مسیر کامل «ورود موفق → محیط واقعاً قابل‌استفاده → اولین عمل».
// بدون این آزمون، هیچ‌کدام از اعداد بالا ثابت نمی‌کرد کاربر می‌تواند کار کند:
// در L4-3 دیدیم #view-dashboard ابعاد دارد ولی پوشش ورود روی آن است.
// مشخصات ساختگی همان الگوی scripts/login-acceptance.spec.js است: هیچ هویت یا
// دادهٔ واقعی نه خوانده نه ذخیره می‌شود.
// ---------------------------------------------------------------------------
const QA = {
  userId: '00000000-0000-4000-8000-00000000qa01',
  email: 'qa.login@example.invalid',
  fullName: 'کاربر آزمایشی',
  companyId: '00000000-0000-4000-8000-00000000co01',
  companyName: 'شرکت آزمایشی فینورا',
  orgId: '00000000-0000-4000-8000-0000000org01',
};

async function installSyntheticSupabase(page) {
  const json = (body, status = 200) => ({status, contentType: 'application/json',
    headers: {'access-control-allow-origin': '*'}, body: JSON.stringify(body)});
  await page.route(/\/auth\/v1\//, async (route) => {
    const url = new URL(route.request().url());
    const user = {id: QA.userId, aud: 'authenticated', email: QA.email, user_metadata: {has_password: true}};
    if (url.pathname.endsWith('/token')) return route.fulfill(json({
      access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer',
      expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user}));
    if (url.pathname.endsWith('/user')) return route.fulfill(json(user));
    if (url.pathname.endsWith('/logout')) return route.fulfill({status: 204, body: ''});
    return route.fulfill(json({}));
  });
  await page.route(/\/rest\/v1\//, async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    if (table === 'profiles') {
      const row = {id: QA.userId, email: QA.email, username: 'qa', full_name: QA.fullName, role: 'admin'};
      const one = (route.request().headers()['accept'] || '').includes('vnd.pgrst.object');
      return route.fulfill(json(one ? row : [row]));
    }
    if (table === 'companies') return route.fulfill(json([
      {id: QA.companyId, owner_user_id: QA.userId, name: QA.companyName, entity_type: 'legal'}]));
    if (table === 'records') return route.fulfill(json([
      {collection: 'companies', id: QA.companyId, data: {name: QA.companyName, entity_type: 'legal'}},
      {collection: 'settings', id: 'set-1', data: {ownerUserId: QA.userId,
        default_company_id: QA.companyId, user_display_name: QA.fullName, professional_role: 'admin', ui_theme: 'light'}}]));
    if (table === 'organization_members') {
      const onlyActiveSeats = /status=eq\.active/.test(url.search) && !/user_id=eq/.test(url.search);
      const rows = [{id: 'mem-1', organization_id: QA.orgId, user_id: QA.userId, unit_id: null,
        position_title: 'مدیر', status: 'active', is_owner: true}];
      return route.fulfill(json(onlyActiveSeats ? rows.map((r) => ({id: r.id, organization_id: r.organization_id, status: r.status})) : rows));
    }
    if (table === 'organizations') return route.fulfill(json([{id: QA.orgId, name: QA.companyName, status: 'active'}]));
    if (table === 'organization_roles') return route.fulfill(json([{id: 'role-1', organization_id: QA.orgId,
      role_key: 'admin', title: 'مدیر سازمان', active: true, is_system: true}]));
    if (table === 'licenses') return route.fulfill(json([{id: 'lic-1', organization_id: QA.orgId,
      plan: 'lifetime', status: 'active', starts_at: '2026-01-01', ends_at: '2099-01-01'}]));
    return route.fulfill(json([]));
  });
  await page.route(/\/storage\/v1\//, (r) => r.fulfill(json({})));
}

test('L4-5 — ورود موفق: هویت، شرکت درست و اولین عمل واقعی در نمای کاری', async ({page}) => {
  test.setTimeout(120000);
  await page.setViewportSize({width: 1280, height: 720});
  await page.addInitScript(() => {
    window.__FINORA_LOGIN_DEADLINES = {formReady: 6000, previousSession: 800, authRequest: 4000, enterApp: 9000};
  });
  await installSyntheticSupabase(page);
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.FinoraLoginActionsBound === true &&
    typeof handleLogin === 'function' && document.getElementById('auth-login-button')?.disabled === false,
    {timeout: 30000});
  page.on('dialog', (d) => d.accept().catch(() => {}));

  const t0 = Date.now();
  await fillAndClick(page);
  const history = await page.waitForFunction(() => {
    const h = window.finoraLoginAttempts.history();
    const last = h[h.length - 1];
    return last && last.outcome ? last : null;
  }, {timeout: 45000}).then((h) => h.jsonValue());
  const loginMs = Date.now() - t0;

  // محیط واقعاً قابل‌استفاده: پوشش ورود رفته و مرکز صفحه در پوستهٔ برنامه است.
  await page.waitForFunction(() => {
    const b = document.getElementById('auth-login-button');
    const pane = document.querySelector('.view-pane') || document.getElementById('view-dashboard');
    const c = document.elementFromPoint(Math.round(innerWidth / 2), Math.round(innerHeight / 2));
    const inLogin = /auth|login/i.test(String((c && (c.id || c.className)) || ''));
    return pane && pane.offsetWidth && !inLogin && !(b && b.offsetParent);
  }, {timeout: 20000});

  const state = await operableState(page);
  const identity = await page.evaluate(() => ({
    userId: (currentUser && currentUser.id) || '',
    companyId: (currentUser && (currentUser.companyId || currentUser.organizationId)) || '',
    datastoreCompanies: (typeof datastore !== 'undefined' && datastore.companies)
      ? datastore.companies.map((c) => c.name || c.companyName) : [],
  }));

  // اولین عمل واقعی: رفتن به فرم فاکتور و باز شدن جدول اقلام (نشانهٔ کارکردن، نه صرفاً DOM).
  const openMs = await page.evaluate(async () => {
    const t = performance.now();
    switchView('view-invoices');
    const deadline = t + 15000;
    while (performance.now() < deadline) {
      if (document.getElementById('invoice-items-table-body') && document.getElementById('btn-save-invoice')) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    return Math.round(performance.now() - t);
  });

  console.log('L4_SUCCESS_PATH', JSON.stringify({
    outcome: history.outcome, stage: history.entered && history.entered.stage,
    loginMs, stageTimings: history.stageTimings, state, identity, invoiceFormOpenMs: openMs}));

  expect(history.outcome, 'ورود باید موفق ثبت شود').toBe('success');
  expect(state.operable, 'محیط باید واقعاً قابل‌استفاده باشد').toBeTruthy();
  expect(identity.userId, 'هویت باید ست شده باشد').toBe(QA.userId);
  expect(identity.datastoreCompanies, 'شرکت درست باید بارگذاری شود').toContain(QA.companyName);
  expect(openMs, 'اولین عمل باید در بودجهٔ p95 ۵ ثانیه انجام شود').toBeLessThanOrEqual(BUDGET.envReady);
});


// ---------------------------------------------------------------------------
// L4-6 — رگرسیون موبایل: نوار کناری مخفی است، اما پوستهٔ اصلی قابل مشاهده است.
// ورود کامل و اولین عمل واقعی باید در viewport موبایل هم موفق باشند.
// ---------------------------------------------------------------------------
test('L4-6 — ورود موفق در موبایل: پوستهٔ اصلی و اولین عمل واقعی', async ({page}) => {
  test.setTimeout(120000);
  await page.setViewportSize({width: 390, height: 844});
  await page.addInitScript(() => {
    window.__FINORA_LOGIN_DEADLINES = {formReady: 6000, previousSession: 800, authRequest: 4000, enterApp: 9000};
  });
  await installSyntheticSupabase(page);
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.FinoraLoginActionsBound === true &&
    typeof handleLogin === 'function' && document.getElementById('auth-login-button')?.disabled === false,
    {timeout: 30000});
  page.on('dialog', (d) => d.accept().catch(() => {}));

  await fillAndClick(page);
  const history = await page.waitForFunction(() => {
    const h = window.finoraLoginAttempts.history();
    const last = h[h.length - 1];
    return last && last.outcome ? last : null;
  }, {timeout: 45000}).then((h) => h.jsonValue());

  const diagnostic = await page.evaluate(() => {
    const visible = el => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
    const candidates = Array.from(document.querySelectorAll(
      '.app-shell-nav,.sidebar,#module-rail,.main-surface'
    ));
    return {
      result: window.FinoraStartupStatus?.lastEnterApp || null,
      hiddenNavigation: !visible(document.querySelector('.app-shell-nav')),
      mainSurfaceVisible: visible(document.querySelector('.main-surface')),
      visibleShellCandidateCount: candidates.filter(visible).length,
      loginScreenDisplay: getComputedStyle(document.getElementById('auth-screen')).display
    };
  });
  const state = await operableState(page);
  const identity = await page.evaluate(() => ({
    userId: (currentUser && currentUser.id) || '',
    datastoreCompanies: (typeof datastore !== 'undefined' && datastore.companies)
      ? datastore.companies.map((c) => c.name || c.companyName) : []
  }));

  console.log('L4_MOBILE_SUCCESS_PATH', JSON.stringify({
    outcome: history.outcome,
    entered: history.entered && {ok: history.entered.ok, stage: history.entered.stage, code: history.entered.code || ''},
    diagnostic, state, identity
  }));

  expect(diagnostic.hiddenNavigation, 'در موبایل نوار کناری باید طبق طراحی مخفی باشد').toBe(true);
  expect(diagnostic.mainSurfaceVisible, 'ناحیهٔ اصلی خواهر نوار کناری باید قابل مشاهده باشد').toBe(true);
  expect(diagnostic.visibleShellCandidateCount, 'حداقل یک نامزد پوسته باید قابل مشاهده باشد').toBeGreaterThan(0);
  expect(history.outcome, 'ورود موبایل باید موفق ثبت شود').toBe('success');
  expect(diagnostic.result?.ok, 'بررسی پوسته نباید ورود موبایل را رد کند').toBe(true);
  expect(state.operable, 'نمای کاری موبایل باید واقعاً قابل استفاده باشد').toBeTruthy();
  expect(identity.userId, 'هویت آزمایشی باید حفظ شود').toBe(QA.userId);
  expect(identity.datastoreCompanies, 'شرکت آزمایشی درست باید بارگذاری شود').toContain(QA.companyName);

  const invoiceReady = await page.evaluate(async () => {
    switchView('view-invoices');
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (document.getElementById('invoice-items-table-body') &&
          document.getElementById('btn-save-invoice')) return true;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return false;
  });
  expect(invoiceReady, 'اولین عمل واقعی (باز کردن فرم فاکتور) در موبایل باید ممکن باشد').toBe(true);
});
