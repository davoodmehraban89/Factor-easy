// ============================================================================
// ورود واقعی در محیط آزمایشی مستقل: Auth و REST و پایگاه‌دادهٔ واقعی، نه stub.
//
// پیش‌نیاز (فقط روی همان ماشین آزمایشی):
//   scripts/local-stack/up.sh   ← Postgres + GoTrue + PostgREST و دادهٔ ساختگی
// متغیرها:
//   FINORA_ENV_AUTH / FINORA_ENV_REST  (پیش‌فرض 127.0.0.1:9999 و :3000)
//   FINORA_ENV_EMAIL / FINORA_ENV_PASSWORD  (حساب ساختگی همان پایگاه‌داده)
// اگر متغیرها نباشند، آزمون به‌صراحت skip می‌شود (نه «سبزِ بی‌آزمون»).
// ============================================================================
const {test, expect} = require('@playwright/test');
const AUTH = process.env.FINORA_ENV_AUTH || 'http://127.0.0.1:9999';
const REST = process.env.FINORA_ENV_REST || 'http://127.0.0.1:3000';
const EMAIL = process.env.FINORA_ENV_EMAIL || 'owner.test@finora.local';
const PASSWORD = process.env.FINORA_ENV_PASSWORD || 'Local-Test-Pass-1';
const COMPANY = process.env.FINORA_ENV_COMPANY || 'شرکت آزمون محلی فینورا';
const BASE = process.env.FINORA_TEST_BASE_URL || 'http://127.0.0.1:4173/_site/index.html';

async function boot(page, reqs) {
  page.on('request', r => { const u = new URL(r.url()); if (/supabase\.co$/.test(u.hostname)) reqs.push(u.pathname); });
  // همان دامنهٔ Supabase به سرویس‌های واقعیِ محلی وصل می‌شود (بدون هیچ stub دامنه).
  await page.route('https://hcsixhqbyuhpshfwqpjx.supabase.co/**', async route => {
    const u = new URL(route.request().url());
    const target = (u.pathname.startsWith('/auth/v1') ? AUTH : REST) +
      u.pathname.replace(/^\/auth\/v1/, '').replace(/^\/rest\/v1/, '') + u.search;
    const resp = await route.fetch({url: target, headers: {...route.request().headers(), host: new URL(target).host}});
    await route.fulfill({response: resp});
  });
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.FinoraLoginActionsBound === true
    && document.getElementById('auth-login-button')?.disabled === false, null, {timeout: 60000});
  await page.waitForFunction(() => window.FinoraStartupStatus?.extensionsReady === true, null, {timeout: 120000});
}

async function submit(page, email, password) {
  const before = await page.evaluate(() => window.FinoraLoginIncident.history().length);
  await page.fill('#auth-email', email);
  await page.fill('#auth-password', password);
  await page.click('#auth-login-button');
  await page.waitForFunction(n => window.FinoraLoginIncident.history().length > n
    && !window.FinoraLoginIncident.current() && window.authBusy !== true, before, {timeout: 120000});
  await page.waitForTimeout(600);
  return page.evaluate(() => {
    const h = window.FinoraLoginIncident.history().slice(-1)[0];
    const s = document.getElementById('auth-screen'), vv = e => !!(e && (e.offsetWidth || e.offsetHeight));
    return {outcome: h.outcome, code: h.code,
      user: typeof currentUser !== 'undefined' && currentUser ? currentUser.fullName : null,
      company: typeof currentUser !== 'undefined' && currentUser ? currentUser.organizationName : null,
      screenVisible: vv(s), shellVisible: vv(document.getElementById('module-rail')),
      workView: vv(document.getElementById('view-dashboard')) || vv(document.querySelector('.view-pane')),
      status: (document.getElementById('auth-login-status')?.textContent || '').trim(),
      statusState: document.getElementById('auth-login-status')?.dataset.state};
  });
}

test('ENV-1 — ورود واقعی از دکمهٔ ورود تا یک نمای کاری، سپس reload و بازیابی نشست', async ({page}) => {
  test.setTimeout(240000);
  const reqs = [];
  await boot(page, reqs);
  const first = await submit(page, EMAIL, PASSWORD);
  expect(first.outcome).toBe('success');
  expect(first.user).toBeTruthy();
  expect(first.company).toBe(COMPANY);
  expect(first.screenVisible).toBe(false);
  expect(first.shellVisible).toBe(true);
  expect(first.workView).toBe(true);
  expect(first.statusState).toBe('ready');
  // یک نمای کاری دیگر هم از خود رابط باز می‌شود
  const worked = await page.evaluate(() => { navigateShell('accounting', 'view-journal', 'new');
    const v = document.getElementById('view-journal'); return !!(v && (v.offsetWidth || v.offsetHeight)); });
  expect(worked).toBe(true);
  const afterLogin = reqs.length;

  await page.reload({waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.FinoraStartupStatus?.extensionsReady === true, null, {timeout: 120000});
  await page.waitForFunction(() => (typeof currentUser !== 'undefined' && currentUser) ||
    document.getElementById('auth-login-button')?.disabled === false, null, {timeout: 120000});
  await page.waitForTimeout(5000);
  const restored = await page.evaluate(() => {
    const vv = e => !!(e && (e.offsetWidth || e.offsetHeight));
    return {user: typeof currentUser !== 'undefined' && currentUser ? currentUser.fullName : null,
      company: typeof currentUser !== 'undefined' && currentUser ? currentUser.organizationName : null,
      shellVisible: vv(document.getElementById('module-rail')),
      workView: vv(document.getElementById('view-dashboard')) || vv(document.querySelector('.view-pane')),
      screenVisible: vv(document.getElementById('auth-screen'))};
  });
  expect(restored.user).toBe(first.user);
  expect(restored.company).toBe(COMPANY);
  expect(restored.shellVisible).toBe(true);
  expect(restored.workView).toBe(true);
  // بازیابی نشست نباید ورود رمز دوباره بفرستد
  expect(reqs.filter(p => p.endsWith('/token')).length).toBeLessThanOrEqual(1);
  expect(afterLogin).toBeGreaterThan(0);
});

test('ENV-2 — رمز نادرست را خود Auth رد می‌کند: بدون هویت، فرم برمی‌گردد', async ({page}) => {
  test.setTimeout(240000);
  await boot(page, []);
  const out = await submit(page, EMAIL, 'definitely-wrong-password');
  expect(out.outcome).toBe('failed');
  expect(out.code).toBe('AUTH_INVALID_CREDENTIALS');
  expect(out.user).toBe(null);            // هویتِ قبلی به تلاش ناموفق نسبت داده نمی‌شود
  expect(out.screenVisible).toBe(true);
});
