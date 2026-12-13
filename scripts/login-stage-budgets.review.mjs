// بازبین مستقل گیت مرحلهٔ ۴ — وظیفه‌اش رد کردن ادعاهاست، نه تأیید آن‌ها.
//
// چرا جدا از spec: اگر همان فایلی که اندازه می‌گیرد، درستی سنجه را هم تأیید کند،
// خطای سنجه با موفقیت آزمون پنهان می‌شود. همین اتفاق یک بار رخ داد: معیار
// «نمای کاری» با offsetWidth سنجیده می‌شد و پس از ورود ناموفق هم سبز می‌شد،
// در حالی که elementFromPoint نشان داد پوشش ورود روی صفحه است.
//
// این فایل به شبکه یا مرورگر نیاز ندارد؛ فقط متن spec و قراردادها را می‌خواند
// و اگر ادعایی پشتوانه نداشته باشد، با کد خروج ۱ شکست می‌دهد.
import fs from 'node:fs';

const spec = fs.readFileSync('scripts/login-stage-budgets.spec.js', 'utf8');
const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 180) : ''}`);
};

// RV-01 — هر سه هدف عددی کتابچه در spec حاضرند (نه فقط دو تا).
const budgets = [[300, /clickToRequest: 300/], [3000, /formReady: 3000/], [5000, /envReady: 5000/]];
const missingBudget = budgets.filter(([, re]) => !re.test(spec)).map(([n]) => n);
check('RV-01', 'هر سه بودجهٔ کتابچه (۳۰۰ms / ۳s / ۵s) در گیت تعریف شده‌اند',
  missingBudget.length === 0, missingBudget.length ? `غایب: ${missingBudget.join(',')}` : 'ok');

// RV-02 — تعداد نمونه از ۳۰ کمتر نشود (شرط صریح کتابچه).
const samplesMatch = spec.match(/FINORA_P95_SAMPLES \|\| (\d+)/);
const samples = samplesMatch ? Number(samplesMatch[1]) : 0;
check('RV-02', 'تعداد نمونهٔ پیش‌فرض ≥۳۰ است', samples >= 30, `samples=${samples}`);
const usesThree = /for\s*\(\s*let\s+i\s*=\s*0;\s*i\s*<\s*3\s*;/.test(spec);
check('RV-03', 'هیچ حلقهٔ نمونه‌گیری سه‌تایی باقی نمانده است', !usesThree,
  usesThree ? 'حلقهٔ سخت‌کدشدهٔ ۳ نمونه پیدا شد' : 'ok');

// RV-04 — معیار «قابل‌عمل‌بودن» نباید فقط ابعاد باشد.
const hasElementFromPoint = /elementFromPoint/.test(spec);
const usesOffsetWidthOnly = /workView:\s*!!\(document\.getElementById\('view-dashboard'\)\?\.offsetWidth\)/.test(spec);
check('RV-04', 'سنجهٔ نمای کاری از پوشش واقعی صفحه استفاده می‌کند، نه فقط ابعاد',
  hasElementFromPoint && !usesOffsetWidthOnly,
  `elementFromPoint=${hasElementFromPoint} offsetWidthOnly=${usesOffsetWidthOnly}`);

// RV-05 — مسیر موفقیت باید هویت و شرکت درست را تأیید کند.
const assertsIdentity = /expect\(identity\.userId/.test(spec) && /toContain\(QA\.companyName\)/.test(spec);
check('RV-05', 'مسیر موفق: هویت و شرکت درست به‌صورت جداگانه assert می‌شوند', assertsIdentity);

// RV-06 — حریم: هیچ ایمیل یا رمز واقعی‌نما در فایل نباشد.
const realEmail = /[a-z0-9._%+-]+@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}/i.test(spec);
const hardcodedPassword = /password['"]?\s*[:=]\s*['"][^'"]{8,}['"]/i.test(spec);
// در گزارش فقط «یافت شد/یافت نشد» می‌آید؛ خودِ مقدار هرگز چاپ نمی‌شود.
check('RV-06', 'هیچ ایمیل واقعی‌نما یا رمز ثابت در فایل نیست',
  !realEmail && !hardcodedPassword,
  `email=${realEmail ? 'یافت شد' : 'یافت نشد'} secret=${hardcodedPassword ? 'یافت شد' : 'یافت نشد'}`);

// RV-07 — قاعدهٔ دوبار کلیک باید assert شده باشد، نه فقط چاپ شود.
const assertNoDouble = /expect\(duringFlight\.reqs[^)]*\)\.toBe\(1\)/.test(spec);
check('RV-07', 'قاعدهٔ «کلیک دوباره درخواست دوم نمی‌سازد» assert شده است', assertNoDouble);

// RV-08 — timeout باید پایان مشخص داشته باشد، نه انتظار بی‌پایان.
const assertsTimeout = /TIMEOUT|first\.outcome[^)]*toBe\('failed'\)/.test(spec);
check('RV-08', 'تلاش اول باید پایان مشخص (failed/timeout) بگیرد', assertsTimeout);

// RV-09 — گام CI واقعاً ثبت شده باشد (وگرنه گیت فقط محلی است).
const ci = fs.readFileSync('.github/workflows/quality.yml', 'utf8');
check('RV-09', 'گیت مرحلهٔ ۴ در CI ثبت شده است', /login-stage-budgets\.spec\.js/.test(ci),
  /login-stage-budgets\.spec\.js/.test(ci) ? 'ok' : 'در quality.yml نیست');

// RV-10 — ادعای «کارایی تولید» فقط با دادهٔ سایت عمومی، جدا از دادهٔ آزمایشگاه.
check('RV-10', 'مسیر تولید با FINORA_BASE جدا نگه داشته شده و در spec سخت‌کد نشده',
  /process\.env\.FINORA_BASE/.test(spec) && !/factoreasy\.ir/.test(spec),
  /factoreasy\.ir/.test(spec) ? 'نام دامنهٔ تولید در spec سخت‌کد شده' : 'ok');

// RV-12 — سناریوی «کندی/کلیک زودهنگام/timeout/تلاش دوباره» باید معیار **قوی**
// کتابچه را assert کند: رسیدن به نمای کاری قابل‌استفاده بدون reload. پیش از این
// معیار ضعیف (فرم قابل‌تکرار) هم قبول می‌شد و در عمل تلاش دوم هرگز موفق نمی‌شد.
const l43 = spec.slice(spec.indexOf("L4-3"), spec.indexOf("L4-4"));
const assertsOperable = /expect\(operable,\s*\n?\s*'پس از timeout/.test(l43) || /expect\(operable,/.test(l43);
const weakOnly = !assertsOperable && /repeatable\s*&&/.test(l43);
check('RV-12', 'سناریوی timeout معیار قوی (نمای کاری قابل‌استفاده) را assert می‌کند، نه فقط فرم قابل‌تکرار',
  assertsOperable && !weakOnly, `assertOperable=${assertsOperable} weakOnly=${weakOnly}`);

// RV-13 — تلاش دوباره باید واقعاً به بک‌اند برسد (مسیرهای REST هم پوشش داده شوند)،
// وگرنه موفق‌شدن آن هرگز آزمون‌پذیر نیست.
check('RV-13', 'مسیرهای REST در سناریوی تلاش دوباره شبیه‌سازی می‌شوند (نه فقط /token)',
  /installSyntheticSupabase\(page\)/.test(l43) && /rest\\?\/v1/.test(spec),
  `install=${/installSyntheticSupabase\(page\)/.test(l43)}`);

// RV-14 — تعداد assertهای سناریوی موفقیت نباید کم شده باشد (رگرسیون بی‌صدا).
const successAsserts = (spec.slice(spec.indexOf('L4-5')).match(/expect\(/g) || []).length;
check('RV-14', 'مسیر موفق دست‌کم ۵ assert مستقل دارد', successAsserts >= 5, `asserts=${successAsserts}`);

// RV-11 — خود بازبین هم نباید مقدار حساسی را لاگ کند (این باگ در نسخهٔ اول
// همین فایل بود و CodeQL درست گرفت: «Clear-text logging of sensitive information»).
const selfLogsSecret = /console\.log\([^)]*\$\{\s*(hardcodedPassword|realEmail\s*&&)/.test(
  fs.readFileSync('scripts/login-stage-budgets.review.mjs', 'utf8'));
check('RV-11', 'خود بازبین هیچ مقدار حساسی را در خروجی چاپ نمی‌کند', !selfLogsSecret);


// RV-15 — responsive shell validation must inspect every candidate, and the
// exact mobile layout must have a successful full-login browser regression.
const core = fs.readFileSync('js/core.js', 'utf8');
const checksAllShellCandidates =
  /const shellCandidates\s*=\s*Array\.from\(document\.querySelectorAll\(/.test(core) &&
  /shellCandidates\.some\(visible\)/.test(core);
const hasMobileLoginRegression =
  /L4-6[\s\S]*?setViewportSize\(\{\s*width:\s*390,\s*height:\s*844\s*\}\)/.test(spec) &&
  /expect\(history\.outcome[^)]*\)\.toBe\('success'\)/.test(spec);
check('RV-15', 'تشخیص پوسته همهٔ نامزدها را می‌سنجد و ورود کامل موبایل تست می‌شود',
  checksAllShellCandidates && hasMobileLoginRegression,
  `allCandidates=${checksAllShellCandidates} mobileRegression=${hasMobileLoginRegression}`);

console.log('================ SUMMARY ================');
const failed = results.filter((r) => !r.ok).length;
console.log(`TOTAL ${results.length} | PASS ${results.length - failed} | FAIL ${failed}`);
if (failed) process.exit(1);
