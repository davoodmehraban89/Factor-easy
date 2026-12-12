// ============================================================================
// بند ۴ — ورود واقعی از دکمه تا یک نمای مجاز، سپس reload و بازیابی نشست،
// روی **Auth و دیتابیس واقعیِ محیط آزمایشی محلی** (GoTrue 9999 / PostgREST 3000
// / PostgreSQL 5433). هیچ رمز یا توکن مالک درخواست نمی‌شود؛ هویت آزمون از خود
// همان استک محلی می‌آید.
//
// ادعای پذیرش (هر مورد از خودِ رابط، نه از نبود استثنا):
//   ۱) ورود با دکمه انجام می‌شود و به یک **نمای کاری** می‌رسد.
//   ۲) شرکتِ فعال همان شرکتِ واقعیِ همان کاربر است (خوانده‌شده از پایگاه‌داده).
//   ۳) پس از reload، نشست بازیابی می‌شود: همان هویت، همان شرکت، نمای کاری باز،
//      و **هیچ درخواست رمز تازه‌ای** نمی‌رود.
//   ۴) شمارش واقعی درخواست‌های /auth/v1/token: یک در ورود، صفر در بازیابی.
//
// بدون پیش‌نیاز استک، آزمون صریحاً skip می‌شود — نه «سبزِ بی‌آزمون».
// ============================================================================
const {test, expect} = require('@playwright/test');
// `pg` فقط در محیطی لازم است که استک محلی بالا باشد؛ بارگذاری تنبل تا نبودِ آن
// در CI به «شکست» تبدیل نشود، بلکه آزمون صریحاً skip شود.
function pgClient() {
  try { return require('pg'); } catch (_) { return null; }
}
const AUTH = process.env.FINORA_ENV_AUTH || 'http://127.0.0.1:9999';
const REST = process.env.FINORA_ENV_REST || 'http://127.0.0.1:3000';
const EMAIL = process.env.FINORA_ENV_EMAIL || 'owner.test@finora.local';
const PASSWORD = process.env.FINORA_ENV_PASSWORD || 'Local-Test-Pass-1';
const PGPORT = Number(process.env.FINORA_ENV_PG_PORT || 5433);
const BASE = process.env.FINORA_TEST_BASE_URL || 'http://127.0.0.1:4173/_site/index.html';

async function db() {
  const pg = pgClient();
  if (!pg) throw new Error('pg-not-installed');
  const c = new pg.Client({host: '127.0.0.1', port: PGPORT, user: 'postgres', database: 'postgres'});
  await c.connect();
  return c;
}

async function stackUp() {
  if (!pgClient()) return false;
  for (const u of [`${AUTH}/health`, `${REST}/`]) {
    try {
      const r = await fetch(u);
      if (!r.ok && r.status >= 500) return false;
    } catch (_) { return false; }
  }
  try { const c = await db(); await c.end(); } catch (_) { return false; }
  return true;
}

test('login on the real local stack reaches a working view, and reload restores the same identity without a new password request', async ({page}) => {
  test.setTimeout(240000);
  if (!(await stackUp())) test.skip(true, 'محیط آزمایشی محلی بالا نیست (Auth/PostgREST/PostgreSQL).');

  const audit = await db();
  const owner = (await audit.query(
    `select u.id, u.email from auth.users u where u.email = $1`, [EMAIL])).rows[0];
  expect(owner, 'کاربر آزمون در Auth محلی موجود است').toBeTruthy();
  const companies = (await audit.query(
    `select id, coalesce(data->>'name','') name from public.records
      where collection='companies' and owner_id=$1 order by id`, [owner.id])).rows;
  expect(companies.length).toBeGreaterThan(0);
  const expectedCompanyIds = companies.map(c => c.id);

  // شمارش واقعی درخواست‌های Auth از لایهٔ شبکه (بدون شبیه‌سازی پاسخ).
  const tokens = [];
  page.on('request', req => {
    const u = req.url();
    if (u.includes('/auth/v1/token')) tokens.push(u);
  });

  // پخشِ مسیر: همان درخواست‌های دامنهٔ Supabase (که برنامه واقعاً می‌فرستد) روی
  // استک آزمایشی محلی بازپخش می‌شوند. چیزی شبیه‌سازی نمی‌شود؛ Auth و PostgREST و
  // PostgreSQL واقعی پاسخ می‌دهند.
  await page.route('https://hcsixhqbyuhpshfwqpjx.supabase.co/**', async route => {
    const url = new URL(route.request().url());
    const target = (url.pathname.startsWith('/auth/v1') ? AUTH : REST) +
      url.pathname.replace(/^\/auth\/v1/, '').replace(/^\/rest\/v1/, '') + url.search;
    const resp = await route.fetch({url: target, headers: {...route.request().headers(), host: new URL(target).host}});
    await route.fulfill({response: resp});
  });
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.FinoraLoginActionsBound === true && typeof handleLogin === 'function'
    && document.getElementById('auth-login-button')?.disabled === false, null, {timeout: 40000});
  await page.waitForFunction(() => !window.__finoraRestorePending && window.authBusy !== true, null, {timeout: 40000});

  // ---- ورود از خود دکمه
  await page.fill('#auth-email', EMAIL);
  await page.fill('#auth-password', PASSWORD);
  await page.evaluate(() => document.getElementById('auth-login-button').click());
  await page.waitForFunction(() => !window.FinoraLoginIncident.current() && window.authBusy !== true, null, {timeout: 60000});

  const afterLogin = await page.evaluate(() => {
    const vv = el => !!(el && (el.offsetWidth || el.offsetHeight));
    const h = window.FinoraLoginIncident.history().slice(-1)[0] || {};
    return {
      outcome: h.outcome, code: h.code, failedStage: h.failedStage,
      userId: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null,
      companies: typeof datastore !== 'undefined' ? (datastore.companies || []).map(c => c.id) : [],
      activeCompany: typeof afCompanyId === 'function' ? afCompanyId() : null,
      shellVisible: vv(document.getElementById('module-rail')),
      dashboardVisible: vv(document.getElementById('view-dashboard')),
      screenVisible: vv(document.getElementById('auth-screen')),
      entered: window.__finoraLastEnterApp,
      status: (document.getElementById('auth-login-status')?.textContent || '').trim()
    };
  });

  expect(afterLogin.outcome, 'پیام/کد مرحله: ' + afterLogin.code + ' ' + afterLogin.status).toBe('success');
  expect(afterLogin.userId).toBe(owner.id);
  expect(afterLogin.screenVisible).toBe(false);
  expect(afterLogin.shellVisible).toBe(true);
  expect(afterLogin.dashboardVisible).toBe(true);
  expect(afterLogin.entered?.ok).toBe(true);
  // شرکت درست: شرکت فعال همان شرکتی است که در سرور به این کاربر تعلق دارد.
  expect(expectedCompanyIds).toContain(afterLogin.activeCompany);
  for (const id of afterLogin.companies) expect(expectedCompanyIds).toContain(id);
  const tokensAfterLogin = tokens.length;
  expect(tokensAfterLogin).toBe(1);

  // یک نمای کاری واقعی دیگر، از مسیر کاربر
  const worked = await page.evaluate(() => {
    try {
      navigateShell('accounting', 'view-journal', 'new');
      return !!document.querySelector('#view-journal')?.offsetWidth;
    } catch (e) { return false; }
  });
  expect(worked).toBe(true);

  // ---- reload و بازیابی نشست
  await page.reload({waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => {
    const st = document.getElementById('auth-login-status')?.dataset.state || '';
    const hasUser = typeof currentUser !== 'undefined' && currentUser;
    return window.authBusy !== true && !window.__finoraRestorePending
      && (hasUser ? st !== 'loading' : st === 'ready' || st === 'error');
  }, null, {timeout: 60000, polling: 100});

  const afterReload = await page.evaluate(() => {
    const vv = el => !!(el && (el.offsetWidth || el.offsetHeight));
    return {
      userId: typeof currentUser !== 'undefined' && currentUser ? currentUser.id : null,
      activeCompany: typeof afCompanyId === 'function' ? afCompanyId() : null,
      shellVisible: vv(document.getElementById('module-rail')),
      dashboardVisible: vv(document.getElementById('view-dashboard')),
      screenVisible: vv(document.getElementById('auth-screen')),
      status: (document.getElementById('auth-login-status')?.textContent || '').trim(),
      restoreIncomplete: !!window.FinoraStartupStatus?.sessionRestoreIncomplete
    };
  });
  console.log('ENV_LOGIN ' + JSON.stringify({afterLogin, afterReload, tokens: tokens.length}));

  expect(afterReload.userId, 'نشست پس از reload بازیابی شد: ' + afterReload.status).toBe(owner.id);
  expect(afterReload.activeCompany).toBe(afterLogin.activeCompany);
  expect(afterReload.screenVisible).toBe(false);
  expect(afterReload.shellVisible).toBe(true);
  expect(afterReload.dashboardVisible).toBe(true);
  expect(afterReload.restoreIncomplete).toBe(false);
  // بازیابی نشست نباید رمز بفرستد: همان یک درخواست ورود، نه بیشتر.
  expect(tokens.length, 'درخواست‌های token: ' + JSON.stringify(tokens)).toBe(1);

  // و دادهٔ واقعی شرکت از سرور آمده است (نه از حافظهٔ خالی)
  const rows = await page.evaluate(() => (typeof datastore !== 'undefined' ? {
    companies: (datastore.companies || []).length,
    accounts: (datastore.accounts || []).length,
    fiscalYears: (datastore.fiscalYears || []).length
  } : null));
  expect(rows.companies).toBeGreaterThan(0);
  await audit.end();
});
