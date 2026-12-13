// ============================================================================
// ⛔ غیرفعال — این ابزار روی دادهٔ واقعی کار نمی‌کند.
//
// این ماژول فقط یک آرایهٔ JSON را در حافظه تغییر می‌دهد. روی دادهٔ واقعی:
//   * شمارندهٔ سرور را نمی‌شناسد، پس پس از تبدیل، سند تازه ممکن است شمارهٔ
//     قطعی تکراری بگیرد.
//   * بازگشایی از بالاترین شماره را انجام نمی‌دهد.
//   * پیوند برگشت، سند منبع و ممیزی را نمی‌داند.
//   * هیچ تراکنشی ندارد؛ شکست در میانه، داده را نیمه‌تبدیل رها می‌کند.
//
// جایگزین واقعی سمت سرور:
//   supabase/migrations/20261213120000_finora_reopen_posted_to_draft.sql
//   select public.finora_reopen_plan();                    -- شمارش، بی نوشتن
//   select public.finora_reopen_all_posted(true);          -- dry-run
//   select public.finora_reopen_all_posted(false);         -- اجرا
//   select public.finora_reopen_verify();                  -- صفر سند قطعی؟
//
// توابع convertToDraft/planConversion فقط برای آزمونِ همان ماژول مانده‌اند و
// CLI آن عمداً کار نمی‌کند تا کسی به‌اشتباه روی دادهٔ واقعی اجرا نکند.
//
// ============================================================================
// (تاریخچه) فاز ۵ — حالت آزمون و ابزار آماده‌سازی داده.
//
// دو چیز که یک تیم واقعی قبل از اعتماد به گزارش‌ها لازم دارد:
//
//   ۱) ابزار **convert-to-draft**: سندهای قطعی موجود را به موقت برمی‌گرداند تا
//      بتوان روی دادهٔ واقعی کار کرد. پیش‌فرض **dry-run** است: هیچ نوشتنی
//      نمی‌کند، فقط شمارش هر شرکت را می‌دهد. نوشتن فقط با `--apply` صریح.
//      و باید ثابت شود که پس از اجرا هیچ سند قطعی/برگشتی نمی‌ماند، و
//      سندهای برگشت و برگشت‌خورده هم موقت می‌شوند.
//
//   ۲) حالت آزمون: پرچم روشن، صریح و **خاموش به‌صورت پیش‌فرض**، با بنر قرمز
//      که همیشه دیده شود. اگر حالت آزمون روشن باشد و کاربر آن را نداند،
//      اعداد آزمون با اعداد واقعی قاطی می‌شوند — این خطر اصلی است.
//
// این فایل هم کتابخانه است و هم CLI:
//   node scripts/phase5-test-mode.mjs            → dry-run، شمارش
//   node scripts/phase5-test-mode.mjs --apply    → تبدیل واقعی
// ============================================================================
import {readFileSync} from 'node:fs';

export const TEST_MODE_FLAG = 'FINORA_TEST_MODE';

// ── حالت آزمون: خواندن و نوشتن پرچم ────────────────────────────────────────
// پیش‌فرض **خاموش** است. پرچم در حافظهٔ مرورگر (localStorage) نگه داشته
// می‌شود نه در datastore، چون نباید با دادهٔ کسب‌وکار backup/restore شود.
export function isTestModeEnabled(settings = {}) {
  // عمداً `=== true` و نه truthy: رشتهٔ "true" یا عدد ۱ نباید حالت آزمون را
  // روشن کند. روشن‌شدن ناخواستهٔ حالت آزمون یعنی دادهٔ آزمایشی با دادهٔ واقعی
  // قاطی می‌شود و این بدترین خطای ممکن در این بخش است.
  return Boolean(settings) && settings[TEST_MODE_FLAG] === true;
}

export function setTestMode(settings, enabled, meta = {}) {
  const next = {...settings};
  if (enabled) {
    next[TEST_MODE_FLAG] = true;
    next[TEST_MODE_FLAG + '_ENABLED_AT'] = meta.now || new Date().toISOString();
    next[TEST_MODE_FLAG + '_ENABLED_BY'] = meta.by || '';
  } else {
    delete next[TEST_MODE_FLAG];
    delete next[TEST_MODE_FLAG + '_ENABLED_AT'];
    delete next[TEST_MODE_FLAG + '_ENABLED_BY'];
  }
  return next;
}

// بنر قرمز. عمداً inline style است تا در هر پوسته‌ای که باشد قرمز بماند —
// اگر به کلاس تم وابسته شود، تم روشن می‌تواند آن را بی‌رنگ کند.
export const TEST_MODE_BANNER_HTML =
  '<div id="finora-test-mode-banner" dir="rtl" role="alert" ' +
  'style="position:sticky;top:0;z-index:9999;background:#b91c1c;color:#fff;' +
  'padding:10px 14px;font-weight:700;text-align:center;font-family:Tahoma,sans-serif">' +
  '⚠️ حالت آزمون روشن است — داده‌های این نشست آزمایشی‌اند و برای گزارش رسمی معتبر نیستند.' +
  '</div>';

export function testModeBanner(settings) {
  return isTestModeEnabled(settings) ? TEST_MODE_BANNER_HTML : '';
}

// ── ابزار تبدیل: سند قطعی/برگشتی ← موقت ────────────────────────────────────
// قواعد:
//   * همهٔ وضعیت‌ها (posted، reversed) به draft می‌روند. سند برگشت‌خورده و
//     سند برگشت هر دو، چون هدفِ دادهٔ آزمایشی «شروع تازه» است.
//   * شمارهٔ قطعی پاک می‌شود: سندی که موقت است نباید شمارهٔ قطعی داشته باشد.
//     عطف و موقت می‌مانند تا پیوند سند حفظ شود.
//   * سند برگشت، نشانهٔ isReversal و reversalOf خود را نگه می‌دارد؛ اگر
//     پاک شوند، دیگر معلوم نیست سند برگشت است.
export function planConversion(vouchers, options = {}) {
  const byCompany = new Map();
  const targetStatuses = options.includeReversed === false ? ['posted'] : ['posted', 'reversed'];
  let eligible = 0;
  for (const v of vouchers) {
    const company = v.companyId || '(بدون شرکت)';
    if (!byCompany.has(company)) byCompany.set(company, {company, total: 0, convertible: 0, posted: 0, reversed: 0, alreadyDraft: 0});
    const bucket = byCompany.get(company);
    bucket.total++;
    if (v.status === 'draft') { bucket.alreadyDraft++; continue; }
    if (v.status === 'posted') bucket.posted++;
    if (v.status === 'reversed') bucket.reversed++;
    if (targetStatuses.includes(v.status)) { bucket.convertible++; eligible++; }
  }
  return {byCompany: [...byCompany.values()].sort((a, b) => a.company.localeCompare(b.company)), eligible};
}

export function convertToDraft(vouchers, options = {}) {
  const targetStatuses = options.includeReversed === false ? ['posted'] : ['posted', 'reversed'];
  const changed = [];
  const next = vouchers.map((v) => {
    if (!targetStatuses.includes(v.status)) return v;
    const updated = {...v, status: 'draft', convertedToDraftAt: options.now || new Date().toISOString()};
    // شمارهٔ قطعی و اثر قطعی‌سازی پاک می‌شوند
    delete updated.finalNumber;
    delete updated.postedAt;
    delete updated.postedBy;
    delete updated.reviewedBy;
    delete updated.finalizedBy;
    updated.auditTrail = [...(v.auditTrail || []), {
      action: 'converted_to_draft',
      from: v.status,
      at: options.now || new Date().toISOString(),
      by: options.by || '',
    }];
    changed.push(updated.id);
    return updated;
  });
  return {vouchers: next, changed};
}

// ── اعتبارسنجی نتیجه ────────────────────────────────────────────────────────
// پس از تبدیل، هیچ سند قطعی یا برگشتی نباید بماند. این تابع همان چیزی است که
// CLI با آن موفقیت را اعلام می‌کند — نه شمارش دلخواه.
export function verifyNoLeftovers(vouchers) {
  const leftovers = vouchers.filter((v) => ['posted', 'reversed'].includes(v.status));
  return {ok: leftovers.length === 0, leftovers: leftovers.map((v) => ({id: v.id, status: v.status}))};
}

// ── CLI ────────────────────────────────────────────────────────────────────
function loadVouchersFromFile(path) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw.journalVouchers)) return raw.journalVouchers;
  throw new Error('ورودی باید آرایهٔ اسناد یا {journalVouchers: []} باشد');
}

export function runCli(argv = process.argv.slice(2)) {
  // عمداً قبل از هر کاری متوقف می‌شود. اجرای این ابزار روی دادهٔ واقعی خطرناک
  // است و «غیرفعال بودن» باید در خود کد باشد، نه فقط در یک کامنت.
  console.error('⛔ این ابزار غیرفعال است و روی دادهٔ واقعی کار نمی‌کند.');
  console.error('   جایگزین سمت سرور:');
  console.error('     select public.finora_reopen_plan();');
  console.error('     select public.finora_reopen_all_posted(true);   -- dry-run');
  console.error('     select public.finora_reopen_all_posted(false);  -- اجرا');
  console.error('     select public.finora_reopen_verify();');
  console.error('   مهاجرت: 20261213120000_finora_reopen_posted_to_draft.sql');
  return 2;
}

function runCliLegacy(argv = process.argv.slice(2)) {
  const apply = argv.includes('--apply');
  const dryRun = !apply;                       // پیش‌فرض: خشک
  const fileArg = argv.find((a) => a.startsWith('--file='));
  if (!fileArg) {
    console.log('استفاده: node scripts/phase5-test-mode.mjs --file=<path.json> [--apply]');
    console.log('پیش‌فرض dry-run است: هیچ نوشتنی انجام نمی‌شود.');
    return 0;
  }
  const vouchers = loadVouchersFromFile(fileArg.slice('--file='.length));
  const plan = planConversion(vouchers);
  console.log('=== شمارش بر اساس شرکت ===');
  for (const b of plan.byCompany) {
    console.log(`  ${b.company}: کل ${b.total} | قطعی ${b.posted} | برگشتی ${b.reversed}` +
      ` | موقت ${b.alreadyDraft} | قابل تبدیل ${b.convertible}`);
  }
  console.log(`جمع قابل تبدیل: ${plan.eligible}`);
  if (dryRun) {
    console.log('dry-run: هیچ تغییری نوشته نشد. برای اجرا --apply بدهید.');
    return 0;
  }
  const {vouchers: next, changed} = convertToDraft(vouchers);
  const check = verifyNoLeftovers(next);
  console.log(`تبدیل شد: ${changed.length} سند`);
  console.log(check.ok
    ? 'بررسی: هیچ سند قطعی/برگشتی باقی نمانده ✓'
    : `بررسی: ${check.leftovers.length} سند باقی مانده ✗ ${JSON.stringify(check.leftovers.slice(0, 5))}`);
  return check.ok ? 0 : 1;
}

if (process.argv[1] && process.argv[1].endsWith('phase5-test-mode.mjs')) {
  process.exit(runCli());
}
