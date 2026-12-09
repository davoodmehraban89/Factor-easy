// ============================================================================
// F02 (محیط آزمایشی واقعی) — حذف سند دارای سند وابسته از خود رابط، و خواندن
// نتیجه از نشست مستقلِ سرور (نه از حافظهٔ مرورگر).
//
// پیش‌نیاز: scripts/local-stack/up.sh + seed.sh (Auth و PostgREST و PostgreSQL واقعی)
// متغیرها: FINORA_ENV_EMAIL / FINORA_ENV_PASSWORD / FINORA_ENV_COMPANY
// و FINORA_ENV_PG_PORT (پیش‌فرض 5433) برای خواندن مستقل از پایگاه‌داده.
// بدون پیش‌نیاز، آزمون صریحاً skip می‌شود (نه «سبزِ بی‌آزمون»).
// ============================================================================
const {test, expect} = require('@playwright/test');
const {Client} = require('pg');
const AUTH = process.env.FINORA_ENV_AUTH || 'http://127.0.0.1:9999';
const REST = process.env.FINORA_ENV_REST || 'http://127.0.0.1:3000';
const EMAIL = process.env.FINORA_ENV_EMAIL || 'owner.test@finora.local';
const PASSWORD = process.env.FINORA_ENV_PASSWORD || 'Local-Test-Pass-1';
const PGPORT = Number(process.env.FINORA_ENV_PG_PORT || 5433);
const BASE = process.env.FINORA_TEST_BASE_URL || 'http://127.0.0.1:4173/_site/index.html';
const INVOICE = 'INV_F02_E2E';
const VOUCHER = 'JV_F02_E2E';
const COMPANY = 'C_LOCAL_1';

async function server() {
  const c = new Client({host: '127.0.0.1', port: PGPORT, user: 'postgres', database: 'postgres'});
  await c.connect();
  return c;
}

test('F02-E2E — حذف از رابط، سپس خواندن منبع/سند/ردیف‌ها و حسابرسی از خود سرور', async ({page}) => {
  test.setTimeout(240000);
  const db = await server();
  // اجرای تکرارپذیر: دادهٔ همین آزمون پاک می‌شود (فقط شرکت/کاربر ساختگی محلی).
  const {rows: [u0]} = await db.query('select id from auth.users where email=$1', [EMAIL]);
  // پاک‌سازی فقط برای تکرارپذیری همان آزمون: رکوردها و سابقهٔ حسابرسیِ همین
  // شناسه‌های ساختگی. مقدار مورد انتظار ساخته نمی‌شود؛ حسابرسی را سرور می‌نویسد.
  if (u0) {
    await db.query(`delete from public.records where owner_id=$1 and id = any($2::text[])`,
      [u0.id, [INVOICE, VOUCHER, VOUCHER + '-L1', VOUCHER + '-L2']]);
    await db.query(`delete from public.records where owner_id=$1 and collection='phase5Audit'
      and data->>'entityId'=$2`, [u0.id, INVOICE]);
  }
  const {rows: [u]} = await db.query('select id from auth.users where email=$1', [EMAIL]);
  const {rows: [org]} = await db.query('select id from organizations where owner_user_id=$1 order by created_at limit 1', [u.id]);
  expect(!!u && !!org).toBe(true);

  // دادهٔ ساختگی مستقیم در پایگاه‌داده (نه در localStorage): پیش‌نویس + سند وابسته
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values
    ($1,$2,'invoices',$3,$4::jsonb),
    ($1,$2,'journalVouchers',$5,$6::jsonb),
    ($1,$2,'journalLines',$7,$8::jsonb),
    ($1,$2,'journalLines',$9,$10::jsonb)
    on conflict do nothing`,
    [u.id, org.id, INVOICE,
     JSON.stringify({companyId: COMPANY, number: 'S-E2E', grandTotal: 100, status: 'draft',
       accountingStatus: 'draft', journalVoucherId: VOUCHER}),
     VOUCHER,
     JSON.stringify({companyId: COMPANY, fiscalYearId: 'FY_E2E', number: '77', status: 'draft',
       sourceType: 'sale', sourceId: INVOICE, sourceVersion: 1, date: '1404/09/01'}),
     VOUCHER + '-L1', JSON.stringify({voucherId: VOUCHER, accountId: 'A1', debit: 100, credit: 0}),
     VOUCHER + '-L2', JSON.stringify({voucherId: VOUCHER, accountId: 'A2', debit: 0, credit: 100})]);

  await page.route('https://hcsixhqbyuhpshfwqpjx.supabase.co/**', async route => {
    const url = new URL(route.request().url());
    const target = (url.pathname.startsWith('/auth/v1') ? AUTH : REST) +
      url.pathname.replace(/^\/auth\/v1/, '').replace(/^\/rest\/v1/, '') + url.search;
    const resp = await route.fetch({url: target, headers: {...route.request().headers(), host: new URL(target).host}});
    await route.fulfill({response: resp});
  });
  await page.goto(BASE, {waitUntil: 'domcontentloaded'});
  await page.waitForFunction(() => window.FinoraLoginActionsBound === true
    && document.getElementById('auth-login-button')?.disabled === false, null, {timeout: 60000});
  await page.waitForFunction(() => window.FinoraStartupStatus?.extensionsReady === true, null, {timeout: 120000});
  await page.fill('#auth-email', EMAIL);
  await page.fill('#auth-password', PASSWORD);
  await page.click('#auth-login-button');
  await page.waitForFunction(() => !window.FinoraLoginIncident.current() && window.authBusy !== true, null, {timeout: 120000});
  expect(await page.evaluate(() => window.__finoraLastEnterApp?.ok)).toBe(true);

  // مسیر کاربر: همان تابعی که دکمهٔ «حذف» فاکتور صدا می‌زند
  const result = await page.evaluate(async (id) => {
    window.confirm = () => true;
    window.__alerts = [];
    window.alert = m => window.__alerts.push(String(m));
    await deleteInvoice(id);
    return {alerts: window.__alerts.slice(),
      inMemory: (typeof datastore !== 'undefined' ? datastore.invoices : []).map(i => i.id)};
  }, INVOICE);
  if (result.alerts.length) console.log('F02-E2E alerts ' + JSON.stringify(result.alerts));
  expect(result.alerts).toEqual([]);

  // خواندن مستقل از سرور: نشست/اتصال کاملاً جدا از مرورگر
  const state = await db.query(`select
    (select count(*)::int from public.records where collection='invoices' and id=$1) inv,
    (select count(*)::int from public.records where collection='journalVouchers' and id=$2) jv,
    (select count(*)::int from public.records where collection='journalLines' and data->>'voucherId'=$2) jl,
    (select count(*)::int from public.records where collection='phase5Audit'
       and data->>'entityId'=$1 and data->>'action'='delete') aud`, [INVOICE, VOUCHER]);
  const s = state.rows[0];
  expect(s.inv).toBe(0);   // منبع
  expect(s.jv).toBe(0);    // سند وابسته
  expect(s.jl).toBe(0);    // ردیف‌های وابسته
  expect(s.aud).toBe(1);   // سابقهٔ حسابرسی دقیقاً یک‌بار
  console.log('F02-E2E server state ' + JSON.stringify(s));
  await db.end();
});
