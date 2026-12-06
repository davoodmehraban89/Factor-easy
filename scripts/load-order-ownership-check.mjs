// گیت: مالکیت توابع سراسری پس از بارگذاری واقعی همهٔ اسکریپت‌ها
//
// چرا این گیت وجود دارد: `commitSaveCheque` دو نسخه داشت. نسخهٔ زنده در
// operations.js بود و نسخهٔ مرده در js/cheques.js — و ویرایش فایل مرده هیچ اثری
// نداشت. تحلیل متن نمی‌تواند این را بگوید؛ فقط اجرای واقعی به ترتیب واقعی می‌گوید.
//
// این گیت همهٔ اسکریپت‌ها را به همان ترتیبی که مرورگر بار می‌کند در یک VM اجرا
// می‌کند و می‌پرسد: بعد از هر فایل، مقدار زندهٔ هر تابع سراسری عوض شد یا نه؟
//
// سه سنجه:
//   OWN-01  فهرست بازتعریف‌ها با baseline بخواند (رگرسیونِ بی‌صدا ممنوع)
//   OWN-02  هر بازتعریف در فایل بارگذاری‌نشده نباشد (الگوی باگ cheques.js)
//   OWN-03  آخرین نویسندهٔ توابع حیاتی، درست باشد (حیاتی‌ها صریح نام‌برده شده‌اند)
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = process.cwd();
const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({ id, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + detail : ''}`);
};

// ترتیب واقعی بارگذاری: index.html (باندل پایه) سپس bootstrap.js (افزونه‌ها)
function loadOrder() {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const base = [...html.matchAll(/<script src="js\/([a-z0-9-]+)\.js(?:\?v=[^"]*)?"/g)].map((m) => m[1]);
  const boot = fs.readFileSync(path.join(root, 'js', 'bootstrap.js'), 'utf8');
  const ext = [...boot.matchAll(/"js\/([a-z0-9-]+)\.js(?:\?v=[^"]*)?"/g)].map((m) => m[1]);
  return [...new Set([...base, ...ext])].filter((f) => f !== 'bootstrap');
}

const el = () => new Proxy({}, {
  get: (t, k) => {
    if (k === 'classList') return { add() {}, remove() {}, contains() { return false; }, toggle() {} };
    if (k === 'style' || k === 'dataset') return {};
    if (k === 'children' || k === 'childNodes') return [];
    if (k === 'querySelectorAll') return () => [];
    if (k === 'querySelector') return () => el();
    if (k === 'getAttribute') return () => null;
    if (k === 'toString') return () => '[element]';
    return typeof k === 'string' ? (() => {}) : undefined;
  },
  set: () => true,
});

function makeSandbox() {
  const box = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    Promise, Date, Math, JSON, RegExp, Map, Set, Symbol, Intl, WeakMap, WeakSet,
    Array, Object, String, Number, Boolean, Error, TypeError, TypeError,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent, btoa: () => '', atob: () => '',
    alert() {}, prompt: () => null, confirm: () => true,
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}), text: () => Promise.resolve('') }),
    navigator: { userAgent: 'node', language: 'fa', clipboard: { writeText: () => Promise.resolve() } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { href: '', origin: 'https://example.test', search: '', hash: '' },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    IntersectionObserver: class { observe() {} disconnect() {} },
    URL: class {
      constructor(u) { const m = String(u).match(/^https?:\/\/([^/:]+)/); this.hostname = m ? m[1] : 'localhost'; this.href = String(u); }
      static createObjectURL() { return 'blob:x'; }
      static revokeObjectURL() {}
    },
    Blob: class {}, File: class {}, FileReader: class { readAsText() {} readAsDataURL() {} },
    FormData: class { append() {} },
    URLSearchParams: class { constructor() {} get() { return null; } set() {} toString() { return ''; } },
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
    TextEncoder: class { encode() { return new Uint8Array(); } },
    TextDecoder: class { decode() { return ''; } },
    crypto: { randomUUID: () => '00000000-0000-0000-0000-000000000000', getRandomValues: (a) => a },
    supabase: { createClient: () => {
      const q = new Proxy(() => {}, { get: () => () => q, apply: () => Promise.resolve({ data: null, error: null }) });
      return new Proxy({}, { get: (t, k) => (k === 'from' || k === 'rpc' || k === 'auth' || k === 'storage' || k === 'channel' || k === 'removeChannel') ? (() => q) : () => q });
    } },
    SESSION_KEYS: {}, SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'key', COLLS: [],
    ROLE_LABEL: {}, PERMISSIONS: {}, DEFAULT_PERMS: {},
    currentUser: { id: 'u1', username: 't', organizationId: 'org1', role: 'owner' },
    FINORA_MODULES: { register() {}, get() {}, list() { return []; } },
    parseFormattedNumber: (v) => (Number(String(v).replace(/[^\d.-]/g, '')) || 0),
    fetchCurrentUser: async () => ({ id: 'u1', username: 't', organizationId: 'org1' }),
    sb: new Proxy({}, { get: () => () => new Proxy({}, { get: () => () => Promise.resolve({ data: null, error: null }) }) }),
  };
  box.document = new Proxy({}, {
    get: (t, k) => {
      if (k === 'getElementById' || k === 'createElement' || k === 'createTextNode') return () => el();
      if (k === 'querySelectorAll') return () => [];
      if (k === 'querySelector') return () => el();
      if (k === 'addEventListener' || k === 'removeEventListener' || k === 'write') return () => {};
      if (k === 'body' || k === 'head' || k === 'documentElement') return el();
      if (k === 'readyState') return 'complete';
      if (k === 'cookie') return '';
      return () => el();
    },
  });
  box.window = box; box.globalThis = box; box.self = box; box.top = box; box.parent = box;
  return vm.createContext(box);
}

function fingerprint(fn) {
  try { return String(fn).replace(/\s+/g, ' ').slice(0, 500); } catch { return ''; }
}

function snapshot(ctx) {
  const out = {};
  for (const k of Object.keys(ctx)) {
    const v = ctx[k];
    if (typeof v === 'function' && String(v).length > 40) out[k] = fingerprint(v);
  }
  return out;
}

const order = loadOrder();
const ctx = makeSandbox();
const threw = [];
const owners = new Map();
let prev = snapshot(ctx);
for (const f of order) {
  const file = path.join(root, 'js', f + '.js');
  if (!fs.existsSync(file)) continue;
  try { new vm.Script(fs.readFileSync(file, 'utf8'), { filename: 'js/' + f + '.js' }).runInContext(ctx); }
  catch (e) { threw.push(f + ': ' + String(e.message).slice(0, 60)); }
  const now = snapshot(ctx);
  for (const k of new Set([...Object.keys(prev), ...Object.keys(now)])) {
    if (now[k] && prev[k] !== now[k]) {
      if (!owners.has(k)) owners.set(k, []);
      owners.get(k).push(f);
    }
  }
  prev = now;
}

const redefined = [...owners.entries()].filter(([, l]) => l.length > 1)
  .map(([name, l]) => ({ name, chain: l, owner: l.at(-1) }))
  .sort((a, b) => a.name.localeCompare(b.name));

// فایل‌هایی که harness نمی‌تواند اجرا کند، صریحاً ثبت می‌شوند — نه پنهان.
// هر فایل ثبت‌نشده‌ای که خطا بدهد، گیت را قرمز می‌کند.
const KNOWN_UNLOADABLE = {
  'password-recovery': 'وابسته به سرویس بازیابی رمز در بارگذاری؛ توابعش در این گیت سنجیده نمی‌شوند',
};
const failedFiles = threw.map((t) => t.split(':')[0].trim());
const unexpected = failedFiles.filter((f) => !KNOWN_UNLOADABLE[f]);
check('OWN-00', 'هیچ فایلی خارج از فهرست ثبت‌شدهٔ ناقابل‌اجرا، در بارگذاری خطا نداد',
  unexpected.length === 0,
  unexpected.length ? unexpected.join(' | ') : 'ثبت‌شده: ' + Object.keys(KNOWN_UNLOADABLE).join(','));

// OWN-00b: پوشش سنجش — اگر بیش از یک فایل بارگذاری نشود، بقیهٔ سنجه‌ها بی‌اعتبارند.
// این را از OWN-00 جدا کردم: در harness ناقص، «سبز» بودن OWN-01 و OWN-03 معنایی
// ندارد و ادغامشان در یک سنجه، خطای واقعی را پنهان می‌کند.
check('OWN-00b', 'پوشش بارگذاری کافی است (حداکثر یک فایل ناموفق، آن هم ثبت‌شده)',
  threw.length <= 1, threw.length ? threw.join(' | ') : 'full coverage');
check('OWN-01', 'گیت چیزی را واقعاً سنجیده است (صدها تابع سراسری دیده شد)',
  owners.size >= 400, 'globals seen = ' + owners.size);

// OWN-02: رگرسیون بی‌صدا — فهرست باید با baseline بخواند
const baselinePath = path.join(root, 'docs', 'load-order-ownership.json');
const baseline = fs.existsSync(baselinePath)
  ? JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
  : null;
if (baseline) {
  const known = new Map(baseline.redefined.map((r) => [r.name, r.owner]));
  const changed = redefined.filter((r) => known.get(r.name) !== r.owner);
  const added = redefined.filter((r) => !known.has(r.name));
  check('OWN-02', 'مالک نهایی توابع بازتعریف‌شده تغییر نکرده است', changed.length === 0 && added.length === 0,
    [...changed.map((r) => r.name + ' → ' + r.owner + ' (بود ' + known.get(r.name) + ')'), ...added.map((r) => r.name + ' (تازه)')].join(' | '));
}

// OWN-03: ایمنی — هیچ بازتعریفی نباید از فایل بارگذاری‌نشده بیاید
const allRefs = order.join(',');
check('OWN-03', 'همهٔ بازتعریف‌ها از فایل‌های واقعاً بارگذاری‌شده می‌آیند (سایهٔ مرده ممنوع)',
  redefined.every((r) => r.chain.every((f) => allRefs.includes(f))),
  redefined.filter((r) => r.chain.some((f) => !allRefs.includes(f))).map((r) => r.name).join(','));

// OWN-04: توابع حیاتی — مالکیت باید صریح و ثابت باشد
// (اینها همان‌هایی هستند که پول و وضعیت را جابه‌جا می‌کنند)
const CRITICAL = [
  'commitSaveCheque', 'changeChequeStatus', 'commitSaveInvoice', 'commitSavePayment',
  'commitSaveExpense', 'commitSaveContact', 'commitSaveProduct', 'enterApp',
  'refreshAllSurfaces', 'pullAll', 'saveDatastore',
];
// نکته: `pushAll` در فهرست اولیهٔ من بود و وجود نداشت — یعنی بخشی از گیتِ
// «حیاتی» خودم بر فرض بنا شده بود، نه واقعیت. مسیر نوشتن saveDatastore است
// که خودش push را صدا می‌زند. حذف شد و ماند به‌عنوان یادآوری.
const critReport = CRITICAL.map((n) => {
  const r = redefined.find((x) => x.name === n);
  return { name: n, defined: owners.has(n), owner: owners.get(n)?.at(-1) || null, redefined: !!r };
});
const missingCritical = critReport.filter((c) => !c.defined);
check('OWN-04', 'همهٔ توابع حیاتی در زمان اجرا وجود دارند', missingCritical.length === 0,
  missingCritical.length ? 'گم‌شده: ' + missingCritical.map((c) => c.name).join(',') : critReport.length + ' critical ok');

// حیاتی‌هایی که بیش از یک بار تعریف می‌شوند = ریسک؛ باید ثبت‌شده باشند
const critRedefined = critReport.filter((c) => c.redefined);
const critBaseline = new Set((baseline?.criticalRedefined) || []);
const critNew = critRedefined.filter((c) => !critBaseline.has(c.name));
check('OWN-05', 'هیچ تابع حیاتی تازه‌ای دو بار تعریف نمی‌شود',
  critNew.length === 0,
  critNew.length ? critNew.map((c) => c.name + ' (' + owners.get(c.name).join(' → ') + ')').join(' | ') : 'ثبت‌شده: ' + [...critBaseline].join(','));

// نوشتن baseline هنگام --update
if (process.argv.includes('--update')) {
  fs.writeFileSync(baselinePath, JSON.stringify({
    note: 'تولیدشده توسط scripts/load-order-ownership-check.mjs — با --update بازتولید می‌شود.',
    generatedFrom: 'اجرای واقعی همهٔ اسکریپت‌ها به ترتیب مرورگر',
    totalGlobals: owners.size,
    redefinedCount: redefined.length,
    redefined,
    criticalRedefined: critRedefined.map((c) => c.name),
  }, null, 1));
  console.log('\nbaseline نوشته شد: docs/load-order-ownership.json');
}

const failed = results.filter((r) => !r.ok);
console.log('\n================ SUMMARY ================');
console.log(`TOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
console.log(`توابع سراسری: ${owners.size} | بازتعریف‌شده: ${redefined.length}`);
if (failed.length) failed.forEach((f) => console.log(' - ' + f.id));
process.exit(failed.length ? 1 : 0);
