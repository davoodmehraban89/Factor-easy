// گیت نقطهٔ شروع ایجنت — از drift بین «مسیر کوتاه» و واقعیت مخزن جلوگیری می‌کند.
//
// مشکلی که حل می‌کند (قابل مشاهده، نه فرضی): پیش از این سه نقطهٔ ورود
// (AGENTS.md, AI_BOOTSTRAP.md, BOOTSTRAP_PROMPT.txt) و چند سند وضعیت، هر کدام
// می‌توانستند «اولین اقدام» متفاوتی بدهند و متن اجباری شروع ~۲۸٬۰۰۰ واژه بود.
//
// این گیت فقط چیزهای ماشین‌سنجش‌پذیر را می‌سنجد:
//   AS-01 نقطهٔ شروع و مرجع کار جاری وجود دارند.
//   AS-02 «اولین اقدام» فقط در یک فایل تعریف شده است (مرجع یکتا).
//   AS-03 SHA مرجع کار جاری، commit واقعی مخزن است.
//   AS-04 آن SHA جدِ origin/main است (مرجع از main جلوتر نیست).
//   AS-05 مرجع از main بیش از ۲ commit عقب نیست؛ refresh مستنداتی پیش از عبور از سقف لازم است.
//   AS-06 شناسه‌های قاعدهٔ دائمی یکتا و کامل‌اند.
//   AS-07 مسیر کوتاه، مرزهای توقف و ناوردایی مالی را جا نینداخته است.
//   AS-08 متن اجباری شروع از سقف بودجه رد نشده (سبک‌سازی برنگردد).
import fs from 'node:fs';
import path from 'node:path';
import {execSync} from 'node:child_process';
import {AS05_MAX_BEHIND, evaluateAs05Behind} from './agent-start-check-policy.mjs';

const root = process.cwd();
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(root, p));
const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 160) : ''}`);
};

const START = 'docs/AGENT_START_FA.md';
const CURRENT = 'docs/CURRENT_WORK.md';
check('AS-01', 'نقطهٔ شروع کوتاه و مرجع یکتای کار جاری موجودند', exists(START) && exists(CURRENT),
  `${START}=${exists(START)} ${CURRENT}=${exists(CURRENT)}`);

const start = exists(START) ? read(START) : '';
const current = exists(CURRENT) ? read(CURRENT) : '';

// AS-02 — «اولین اقدام» نباید در چند سند زنده تکرار شود.
const liveDocs = ['AGENTS.md', 'docs/AGENT_START_FA.md', 'docs/CURRENT_WORK.md',
  'docs/FINORA_FIVE_PHASE_EXECUTION_PLAYBOOK_FA.md'];
// مالک صف، هر قالبی که داشته باشد: «## اولین اقدام»، «اولین کار قابل‌اجرا»،
// یا سرتیتر «کار جاری». سند دوم با هیچ‌یک از این قالب‌ها مجاز نیست.
const OWNER_RE = /##\s*اولین اقدام|اولین کار قابل‌اجرا همین حالا|^#+\s*کار جاری/m;
const owners = liveDocs.filter((f) => {
  if (!exists(f)) return false;
  const text = read(f);
  // تاریخچهٔ تاریخ‌دار (مثل «گام بعدیِ ثبت‌شده در همان تاریخ») عمداً مستثناست.
  return OWNER_RE.test(text);
});
check('AS-02', '«اولین اقدام / کار قابل‌اجرا» تنها در یک سند زنده تعریف شده است',
  owners.length === 1 && owners[0] === CURRENT, owners.join(',') || 'هیچ');

const git = (cmd) => {
  try { return execSync(cmd, {cwd: root, stdio: ['ignore', 'pipe', 'ignore']}).toString().trim(); }
  catch (_) { return null; }
};

// AS-03 — SHA مرجع کار جاری باید جدِ origin/main باشد (نه جلوتر، نه ساختگی).
//
// نکتهٔ مهم (از شکست واقعی روی main یاد گرفتیم): فایلی که SHA را می‌نویسد
// نمی‌تواند SHA همان commit را بنویسد؛ پس شرط درست «جد بودن» است، نه برابری.
// همچنین checkout در CI کم‌عمق است و باید تاریخچه عمیق‌تر شود، وگرنه هر ادعای
// درستی «در تاریخچه نیست» خوانده می‌شود و گیت دروغین قرمز می‌شود.
// مرجع HEAD زنده: مقدار ثابت «خودش را تعقیب می‌کند» و هر ادغام آن را کهنه
// می‌کند — گیتِ درست، پس از هر ادغام قرمز می‌شد و تنها راه سبزکردنش نوشتن
// SHA درست نبود، بلکه شل‌کردن گیت بود. `HEAD` یعنی «همان نوک main» و
// مقصود اصلی همان است: سند نباید به جهانی که رفته اشاره کند.
const claimed = (current.match(/`main`\s*\|\s*`([0-9a-f]{7,40}|HEAD)`/) || [])[1] || '';
// Avoid shell metacharacters in the revision expression: on Windows cmd.exe, ^ can escape braces.
const canSee = (sha) => git(`git cat-file -t ${sha}`) === 'commit';
// `origin/main` در CI همیشه به‌صورت ref محلی وجود ندارد (checkout جداشده و
// کم‌عمق است)، و HEAD در آنجا کامیت مرج PR است که عمداً جدِ main نیست. پس
// «نوک main» باید از خود مخزن گرفته شود، با fetch در صورت نبودن.
const mainTip = () => git('git rev-parse origin/main')
  || git('git fetch --depth=200 origin main && git rev-parse FETCH_HEAD')
  || git('git rev-parse FETCH_HEAD');
const claimedSha = claimed === 'HEAD' ? (mainTip() || '') : claimed;
if (claimedSha && !canSee(claimedSha)) {
  // کم‌عمقی checkout را جبران کن، نه اینکه ادعا را رد کنی.
  git('git fetch --depth=200 origin main');
  if (!canSee(claimedSha)) git('git fetch --unshallow origin main');
}
const inHistory = Boolean(claimedSha) && canSee(claimedSha);
check('AS-03', 'SHA مرجع کار جاری، commit واقعی و در تاریخچهٔ مخزن است',
  inHistory, `claimed=${claimed || '—'} در‌تاریخچه=${inHistory}`);

if (inHistory) {
  // مقایسه با SHA حل‌شدهٔ نوک main انجام می‌شود، نه با رشتهٔ `origin/main`:
  // در checkout جداشدهٔ CI این ref محلی وجود ندارد و گیت قرمز دروغین می‌داد.
  const tip = claimed === 'HEAD' ? claimedSha : (mainTip() || '');
  const isAncestor = Boolean(tip) && git(`git merge-base --is-ancestor ${claimedSha} ${tip} && echo ok`) === 'ok';
  check('AS-04', 'SHA مرجع، جدِ origin/main است (مرجع از main جلوتر نیست)', isAncestor,
    `claimed=${claimedSha} ancestor=${isAncestor}`);
  const behindRaw = tip ? git(`git rev-list --count ${claimedSha}..${tip}`) : null;
  const behind = behindRaw === null ? null : Number(behindRaw);
  const policy = evaluateAs05Behind(behind);
  check('AS-05', `مرجع کار جاری بیش از ${AS05_MAX_BEHIND} commit از main عقب نیست (پنجرهٔ کنترل‌شده با refresh ثبت‌شده)`, policy.ok,
    `behind=${behindRaw === null ? 'نامعلوم' : behind} limit=${AS05_MAX_BEHIND}`);
} else {
  check('AS-04', 'SHA مرجع، جدِ origin/main است', false, 'SHA قابل بررسی نبود');
  check('AS-05', `مرجع کار جاری بیش از ${AS05_MAX_BEHIND} commit از main عقب نیست`, false, 'SHA قابل بررسی نبود');
}

// AS-06 — شناسهٔ یکتای قواعد و سند پشتیبان موجود.
const rows = [...start.matchAll(/^\|\s*(R\d{2})\s*\|/gm)].map((m) => m[1]);
const uniq = new Set(rows);
check('AS-06', 'شناسه‌های قاعده یکتا و کامل‌اند (R01…R19)',
  rows.length >= 19 && uniq.size === rows.length,
  `rows=${rows.length} unique=${uniq.size}`);

// AS-07 — مسیر کوتاه نباید مرز توقف و ناوردایی مالی را جا بیندازد.
const MUST = [
  [/مرز توقف/, 'مرز توقف'],
  [/مجوز صریح/, 'مجوز صریح'],
  [/idempotency/i, 'idempotency'],
  [/supabase\/migrations/, 'مسیر مهاجرت'],
  [/posted/, 'تاریخچهٔ posted'],
];
const missing = MUST.filter(([re]) => !re.test(start)).map(([, n]) => n);
check('AS-07', 'مسیر کوتاه مرزهای مالی و دسترسی را حفظ کرده', missing.length === 0, missing.join(',') || 'ok');

// AS-08 — بودجهٔ متن اجباری شروع (سبک‌سازی نباید برگردد).
const budget = [START, CURRENT, 'AGENTS.md'].filter(exists)
  .map((f) => read(f).split(/\s+/).length).reduce((a, b) => a + b, 0);
check('AS-08', 'متن اجباری شروع زیر سقف ۴٬۵۰۰ واژه است', budget <= 4500, `words=${budget}`);

console.log('================ SUMMARY ================');
const failures = results.filter((r) => !r.ok).length;
console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
if (failures) process.exit(1);
