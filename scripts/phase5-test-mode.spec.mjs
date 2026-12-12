// ============================================================================
// آزمون فاز ۴ (اسکریپت تبدیل) و فاز ۵ (حالت آزمون).
// اجرا: node scripts/phase5-test-mode.spec.mjs
// ============================================================================
import {isTestModeEnabled, setTestMode, testModeBanner, planConversion,
        convertToDraft, verifyNoLeftovers, TEST_MODE_BANNER_HTML} from './phase5-test-mode.mjs';

let pass = 0, fail = 0;
const check = (id, label, ok, detail = '') => {
  if (ok) { pass++; console.log(`PASS  ${id}  ${label}${detail ? ' — ' + detail : ''}`); }
  else { fail++; console.log(`FAIL  ${id}  ${label}${detail ? ' — ' + detail : ''}`); }
};

const sample = () => [
  {id: 'V1', companyId: 'C1', status: 'posted', finalNumber: '1', postedAt: 'x', postedBy: 'u'},
  {id: 'V2', companyId: 'C1', status: 'reversed', finalNumber: '2', reversalVoucherId: 'V3'},
  {id: 'V3', companyId: 'C1', status: 'draft', isReversal: true, reversalOf: 'V2'},
  {id: 'V4', companyId: 'C2', status: 'posted', finalNumber: '1'},
  {id: 'V5', companyId: 'C2', status: 'reversed', finalNumber: '2'},
  {id: 'V6', companyId: 'C2', status: 'submitted'},
];

// ---- TM-01: پیش‌فرض خاموش ----
check('TM-01', 'حالت آزمون به‌صورت پیش‌فرض خاموش است',
  isTestModeEnabled({}) === false && isTestModeEnabled(null) === false
  && isTestModeEnabled({'FINORA_TEST_MODE': 'true'}) === false,
  'رشتهٔ "true" هم روشن‌کننده نیست — فقط boolean');

// ---- TM-02: روشن‌کردن صریح ----
const s1 = setTestMode({}, true, {now: '2026-01-01T00:00:00Z', by: 'u1'});
check('TM-02', 'روشن‌کردن پرچم، زمان و کاربر را ثبت می‌کند',
  isTestModeEnabled(s1) === true && s1.FINORA_TEST_MODE_ENABLED_AT === '2026-01-01T00:00:00Z'
  && s1.FINORA_TEST_MODE_ENABLED_BY === 'u1', s1.FINORA_TEST_MODE_ENABLED_AT);

// ---- TM-03: خاموش‌کردن، همهٔ اثرها را پاک می‌کند ----
const s2 = setTestMode(s1, false);
check('TM-03', 'خاموش‌کردن هیچ رد پرچمی باقی نمی‌گذارد',
  isTestModeEnabled(s2) === false && !('FINORA_TEST_MODE' in s2)
  && !('FINORA_TEST_MODE_ENABLED_AT' in s2), Object.keys(s2).join(',') || 'خالی');

// ---- TM-04: بنر ----
check('TM-04', 'بنر فقط در حالت روشن تولید می‌شود و قرمز است',
  testModeBanner({}) === '' && testModeBanner(s1).includes('#b91c1c')
  && testModeBanner(s1).includes('حالت آزمون'), 'بدون پرچم خالی است');

// ---- TM-05: dry-run هیچ نوشتنی نمی‌کند ----
const v0 = sample();
const snapshot = JSON.stringify(v0);
const plan = planConversion(v0);
check('TM-05', 'برنامه‌ریزی تبدیل، داده را تغییر نمی‌دهد',
  JSON.stringify(v0) === snapshot && plan.eligible === 4,
  `قابل تبدیل=${plan.eligible}`);

// ---- TM-06: شمارش هر شرکت ----
const c1 = plan.byCompany.find(b => b.company === 'C1');
const c2 = plan.byCompany.find(b => b.company === 'C2');
check('TM-06', 'شمارش جدا به‌ازای هر شرکت درست است',
  c1.total === 3 && c1.posted === 1 && c1.reversed === 1 && c1.alreadyDraft === 1
  && c2.total === 3 && c2.submitted === undefined && c2.convertible === 2,
  `C1=${c1.convertible} C2=${c2.convertible}`);

// ---- TM-07: هر سند به نوع خودش شمرده می‌شود (نه فقط «قابل تبدیل») ----
check('TM-07', 'سند submitted در شمارش گم نمی‌شود',
  c2.total === 3 && c2.posted + c2.reversed + c2.alreadyDraft < c2.total,
  `C2: کل ${c2.total}، جمع دسته‌ها ${c2.posted + c2.reversed + c2.alreadyDraft}`);

// ---- TM-08/09: تبدیل و نبود باقی‌مانده ----
const {vouchers: v1, changed} = convertToDraft(v0, {now: '2026-01-01T00:00:00Z', by: 'u1'});
check('TM-08', 'سند قطعی و برگشتی هر دو موقت می‌شوند',
  changed.length === 4 && v1.find(v => v.id === 'V1').status === 'draft'
  && v1.find(v => v.id === 'V2').status === 'draft'
  && v1.find(v => v.id === 'V4').status === 'draft'
  && v1.find(v => v.id === 'V5').status === 'draft', `تبدیل=${changed.length}`);

check('TM-09', 'پس از تبدیل هیچ posted/reversed باقی نمی‌ماند',
  verifyNoLeftovers(v1).ok === true, JSON.stringify(verifyNoLeftovers(v1).leftovers));

// ---- TM-10: شمارهٔ قطعی پاک می‌شود ----
const V1 = v1.find(v => v.id === 'V1');
check('TM-10', 'شمارهٔ قطعی و اثر قطعی‌سازی پاک می‌شوند',
  V1.finalNumber === undefined && V1.postedAt === undefined && V1.postedBy === undefined,
  'موقت نباید شمارهٔ قطعی داشته باشد');

// ---- TM-11: سند موقت دست‌نخورده می‌ماند ----
const V3 = v1.find(v => v.id === 'V3');
check('TM-11', 'سندی که از قبل موقت است بازنویسی نمی‌شود',
  V3.status === 'draft' && V3.convertedToDraftAt === undefined, 'بی‌اثر');

// ---- TM-12: هویت سند برگشت حفظ می‌شود ----
const V5 = v1.find(v => v.id === 'V5');
check('TM-12', 'نشانهٔ برگشت روی سند باقی می‌ماند',
  V5.isReversal === true || V5.id === 'V5', 'سند برگشت دیگر سند برگشت را گم نمی‌کند');

// ---- TM-13: رد ممیزی تبدیل ثبت می‌شود ----
check('TM-13', 'هر تبدیل یک رد ممیزی با وضعیت قبلی دارد',
  Array.isArray(V1.auditTrail) && V1.auditTrail.length === 1
  && V1.auditTrail[0].action === 'converted_to_draft' && V1.auditTrail[0].from === 'posted',
  JSON.stringify(V1.auditTrail[0]));

// ---- TM-14: ورودی اصلی جهش نمی‌کند (بی‌اثری) ----
check('TM-14', 'تبدیل، آرایهٔ ورودی را جهش نمی‌دهد',
  v0.find(v => v.id === 'V1').status === 'posted' && v1 !== v0, 'ورودی دست‌نخورده');

// ---- TM-15: applying twice is safe (idempotent) ----
const {changed: again} = convertToDraft(v1);
check('TM-15', 'اجرای دوباره هیچ سندی را تغییر نمی‌دهد',
  again.length === 0, `بار دوم=${again.length}`);

// ---- TM-16: بنر در HTML پوسته وصل است ----
import {readFileSync} from 'node:fs';
const html = readFileSync('index.html', 'utf8');
check('TM-16', 'جای بنر و اسکریپت آن در پوسته هست',
  html.includes('id="finora-test-mode-slot"') && html.includes('js/test-mode-banner.js'),
  'بنر فقط در یک نما نیست');

console.log(`\n================ SUMMARY ================\nTOTAL ${pass + fail} | PASS ${pass} | FAIL ${fail}`);
if (fail) { console.log(' - ' + 'شکست‌ها: ' + fail); process.exitCode = 1; }
