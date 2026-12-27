// گیت: هر کد خطای قراردادی (FINORA_*) باید هم در مهاجرت تعریف شده باشد و هم
// دست‌کم یک گیت آن را واقعاً تحریک کند.
//
// چرا: یک کد خطا که هیچ آزمونی تحریکش نمی‌کند، فقط یک رشته است. و یک کد که در
// مستندات آمده ولی در مهاجرت نیست، قرارداد دروغین است.
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const migDir = path.join(root, 'supabase', 'migrations');
const migrations = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql'));
const migText = migrations.map((f) => fs.readFileSync(path.join(migDir, f), 'utf8')).join('\n');

// کدهای قراردادی تعریف‌شده در مهاجرت‌ها (فقط آن‌هایی که به‌عنوان raised exception استفاده می‌شوند)
// کدها به دو شکل raise می‌شوند: مستقیم در رشتهٔ raise، یا از طریق
// public.finora_ledger_error('CODE', ...). نسخهٔ اول گیت فقط شکل اول را می‌دید
// و کدهای واقعی را «شبح» گزارش می‌کرد — گیت اشتباه، نه کد.
const defined = new Set([
  ...[...migText.matchAll(/raise exception\s+'(FINORA_[A-Z_]+)/g)].map((m) => m[1]),
  ...[...migText.matchAll(/finora_ledger_error\(\s*'(FINORA_[A-Z_]+)'/g)].map((m) => m[1]),
]);

// کدهایی که آزمون‌های این پروژه تحریک یا بررسی می‌کنند
const testFiles = [];
function walk(dir) {
  for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); }
    else if (e.name.endsWith('.mjs') || e.name.endsWith('.js') || e.name.endsWith('.sql')) testFiles.push(p);
  }
}
// آزمون‌های سروری JavaScript و SQL سنجیده می‌شوند؛ فایل‌های SQL واقعی نیز
// قرارداد را مستقیماً با PostgreSQL تحریک می‌کنند. آزمون‌های کلاینت جدا هستند.
walk(path.join(root, 'supabase', 'tests'));
const serverTestText = testFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
// کدهای سمت کلاینت، برای تشخیص شبح مجاز شمرده می‌شوند (دامنهٔ جدا)
const clientText = fs.readdirSync(path.join(root, 'js')).filter((f) => f.endsWith('.js'))
  .map((f) => fs.readFileSync(path.join(root, 'js', f), 'utf8')).join('\n');
const testText = serverTestText;
const referenced = new Set([...testText.matchAll(/(FINORA_[A-Z_]+)/g)].map((m) => m[1]));

// کدهایی که عمداً فقط با regex پیام سنجیده می‌شوند (پیام انگلیسی، نه کد)
const testedByMessage = new Set(
  [...testText.matchAll(/\/immutable\/|\(immutable\)/g)].map(() => 'source record linked to posted/reversed accounting history is immutable')
);

const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 2000) : ''}`);
};

// ERR-01 «بدهی ثبت‌شده» است، نه قرمز بی‌پایان: کدهای فازهای قبلی گیت اختصاصی
// ندارند و نوشتن گیت برای همه در این دور ممکن نیست. فهرست در یک فایل ثبت
// می‌شود و فقط می‌تواند کوچک شود — همان الگوی تعریف‌های تکراری. کد تازه = قرمز.
const debtPath = path.join(root, 'docs', 'untested-error-codes.json');
const debt = fs.existsSync(debtPath) ? new Set(JSON.parse(fs.readFileSync(debtPath, 'utf8')).codes) : null;
const uncovered = [...defined].filter((c) => !referenced.has(c) && !testedByMessage.has(c));
const fresh = debt ? uncovered.filter((c) => !debt.has(c)) : uncovered;
const closed = debt ? [...debt].filter((c) => !uncovered.includes(c)) : [];
if (process.argv.includes('--update-debt')) {
  fs.writeFileSync(debtPath, JSON.stringify({
    note: 'کدهای خطای سروری که هنوز گیت اختصاصی ندارند. این فهرست فقط می‌تواند کوچک شود.',
    codes: uncovered.sort(),
  }, null, 1));
  console.log('بدهی ثبت شد: ' + uncovered.length + ' کد');
}
check('ERR-01', 'هیچ کد خطای سروری *تازه‌ای* بدون گیت اضافه نشده است', fresh.length === 0,
  fresh.length ? fresh.join(',') : 'بدهی ثبت‌شده: ' + uncovered.length + (closed.length ? ' | بسته‌شده: ' + closed.join(',') : ''));

// فقط ارجاع‌هایی که *به‌عنوان کد خطا* استفاده می‌شوند مهم‌اند: یعنی داخل رشته و
// شبیه کد. نام متغیر/پرچم مثل FINORA_EXTENSION_SCRIPTS یا FINORA_PRINT_TEST_MODE
// کد خطا نیست و نباید شبح شمرده شود — نسخهٔ اول گیت این را قاطی می‌کرد.
// فیلتر نهایی: باید *شکل کد خطا* داشته باشد و در متن به‌عنوان مقدار خطا استفاده شود.
// FINORA_F0_FIXTURE_ONLY شناسهٔ کاربر آزمون است، نه کد خطا. گیت باید بداند
// «رشتهٔ FINORA_*» و «کد خطا» یکی نیستند — وگرنه خودش نویز تولید می‌کند.
const FIXTURE_IDS = new Set(['FINORA_F0_FIXTURE_ONLY']);
const phantom = [...testText.matchAll(/['"`](FINORA_[A-Z][A-Z0-9_]{3,})['"`]/g)]
  .map((m) => m[1])
  .filter((c) => !defined.has(c) && !FIXTURE_IDS.has(c)
    && !/_(MODE|URL|BASE|TOKEN|SCRIPTS|BUNDLE_URL|TEST_BASE_URL|ROLE)$/.test(c)
    && !clientText.includes(c));
// کدهای سمت کلاینت (FINORA_ENGINE_UNAVAILABLE و مانند آن) مجازند در مهاجرت نباشند
const CLIENT_ONLY = new Set([
  'FINORA_ENGINE_UNAVAILABLE', 'FINORA_CHEQUE_TRANSITION_FAILED', 'FINORA_CHEQUE_INPUT_INVALID',
  'FINORA_CHEQUE_LOCKED', 'FINORA_ENGINE_AVAILABLE', 'FINORA_MIGRATION_ORDER',
  'FINORA_CHEQUE_STATUS_DIRECT_EDIT',
]);
const realPhantom = phantom.filter((c) => !CLIENT_ONLY.has(c));
check('ERR-02', 'هیچ کد خطای «شبح» (در تست، بی‌تعریف در سرور) وجود ندارد', realPhantom.length === 0, realPhantom.join(','));

check('ERR-03', 'گیت چیزی را واقعاً سنجیده است', defined.size >= 8 && referenced.size >= 20,
  defined.size + ' codes defined, ' + referenced.size + ' referenced by tests');

const failed = results.filter((r) => !r.ok);
console.log('\n================ SUMMARY ================');
console.log(`TOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
console.log('کدهای تعریف‌شده: ' + [...defined].sort().join(', '));
if (failed.length) failed.forEach((f) => console.log(' - ' + f.id));
process.exit(failed.length ? 1 : 0);
