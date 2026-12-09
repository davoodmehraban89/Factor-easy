// «گزارش ورود» روی خروجی واقعی Pages باید نسخهٔ صفحه را نشان دهد — بی‌آنکه
// رمز، ایمیل یا توکنی در آن باشد. این همان متنی است که مالک از صفحهٔ ورود
// می‌فرستد؛ اگر نسخه «نامشخص» باشد، پیگیری حادثه روی نسخهٔ منتشرشده ناممکن است.
const {test, expect} = require('@playwright/test');
const BASE = process.env.FINORA_BASE || 'http://127.0.0.1:4173/_site/index.html';

test('the login report names the exact page build and leaks no credential', async ({page}) => {
  test.setTimeout(120000);
  const tokens = [];
  page.on('request', r => { if (r.url().includes('/auth/v1/token')) tokens.push(r.url()); });
  // Auth شبیه‌سازی نمی‌شود؛ فقط درخواست بی‌اعتبار به دامنهٔ واقعی هم پاسخ نمی‌دهد.
  await page.route(/https:\/\/[^/]*supabase\.co\//, r => r.fulfill({
    status: 400, contentType: 'application/json',
    headers: {'access-control-allow-origin': '*'},
    body: JSON.stringify({error: 'invalid_grant', error_description: 'Invalid login credentials', code: 'invalid_credentials'})
  }));
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.FinoraLoginActionsBound === true
    && document.getElementById('auth-login-button')?.disabled === false, null, {timeout: 40000});
  await page.waitForFunction(() => !window.__finoraRestorePending && window.authBusy !== true, null, {timeout: 40000});

  const EMAIL = 'probe.user@example.invalid';
  const PASSWORD = 'qa-probe-password-not-real';
  await page.fill('#auth-email', EMAIL);
  await page.fill('#auth-password', PASSWORD);
  await page.evaluate(() => document.getElementById('auth-login-button').click());
  await page.waitForFunction(() => !window.FinoraLoginIncident.current() && window.authBusy !== true, null, {timeout: 60000});

  await page.click('#auth-diagnostic-toggle');
  const report = await page.evaluate(() => {
    const el = document.getElementById('auth-diagnostic');
    return {hidden: !!el?.hidden, text: String(el?.textContent || '')};
  });
  console.log('LOGIN_REPORT ' + JSON.stringify({text: report.text.slice(0, 260)}));

  expect(report.hidden).toBe(false);
  expect(report.text).toContain('گزارش ورود فینورا');
  // نسخهٔ صفحه: شناسهٔ ۱۲ رقمی از خود خروجی، نه «نامشخص».
  const stamp = await page.evaluate(() => window.FinoraBuildStamp || '');
  expect(stamp).toMatch(/^[0-9a-f]{12}$/);
  expect(report.text).toContain('نسخهٔ صفحه: ' + stamp);
  expect(report.text).not.toContain('نامشخص');
  // مرحلهٔ خطا روی همان صفحه، به فارسی و با کد پایدار.
  expect(report.text).toMatch(/AUTH_INVALID_CREDENTIALS/);
  expect(report.text).toMatch(/مرحله/);
  // بی‌حساسیت: نه رمز، نه ایمیل، نه توکن.
  expect(report.text).not.toContain(PASSWORD);
  expect(report.text).not.toContain(EMAIL);
  expect(report.text).not.toMatch(/access_token|refresh_token|eyJ/);
  expect(report.text).not.toMatch(/bearer/i);
  // و فرم همچنان قابل‌استفاده است (تلاش دوباره ممکن).
  const usable = await page.evaluate(() => !document.getElementById('auth-login-button')?.disabled);
  expect(usable).toBe(true);
  // فقط یک درخواست ورود رفت.
  expect(tokens.length).toBe(1);
});
