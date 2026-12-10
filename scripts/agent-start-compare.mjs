#!/usr/bin/env node
// مقایسهٔ قبل/بعد مسیر شروع روی همان SHA (7ef2505).
// هر عدد از فایل واقعی اندازه‌گیری می‌شود؛ هرچه اندازه‌گیری‌شدنی نیست «نامعلوم».
import fs from 'node:fs';
const read = (p) => fs.readFileSync(p, 'utf8');
const words = (s) => s.trim().split(/\s+/).filter(Boolean).length;
const toks = (w) => Math.round(w * 1.35); // تخمین، نه اندازه‌گیری

const BASE_READ = ['AGENTS.md', 'PROJECT_STATE.md', 'docs/EXECUTION_STATUS.md',
  'docs/FINORA_FIVE_PHASE_EXECUTION_PLAYBOOK_FA.md', 'AI_BOOTSTRAP.md', 'BOOTSTRAP_PROMPT.txt'];
const NEW_READ = ['docs/AGENT_START_FA.md', 'docs/CURRENT_WORK.md'];

const baseWords = BASE_READ.reduce((a, f) => a + words(read(f)), 0);
const baseText = BASE_READ.map(read).join('\n');
const newWords = NEW_READ.reduce((a, f) => a + words(read(f)), 0);
const newText = NEW_READ.map(read).join('\n');

// عواملی که هر سناریو برای «اولین اقدام درست» لازم دارد.
const SCENARIOS = [
  {id: 'الف', name: 'ازسرگیری نشست و یافتن اولین اقدام درست', need: [
    ['SHA مبنا', /7ef2505/],
    ['مرز توقف', /مرز توقف|stop bound/],
    ['کار جاری/اولین اقدام', /اولین اقدام/],
    ['وضعیت پذیرش ورود مالک', /پذیرش ورود|AUTH_INVALID_CREDENTIALS/],
  ]},
  {id: 'ب', name: 'پیگیری نقص ورود تا شاهد انتشار', need: [
    ['SHA مبنا', /7ef2505/],
    ['شناسهٔ ساخت منتشرشده', /1c543a42645a/],
    ['دامنهٔ عمومی', /factoreasy\.ir/],
    ['شاهد گیت انتشار', /Deploy gated Pages|Release gate/],
    ['قاعدهٔ «بدون شاهد، ادعا نه»', /بدون شاهد|نامعلوم/],
  ]},
  {id: 'ج', name: 'بررسی تغییر مالی با بازبین مستقل', need: [
    ['ناوردایی مالی', /idempotency/i],
    ['مسیر مهاجرت', /supabase\/migrations/],
    ['تاریخچهٔ posted تغییرناپذیر', /posted/],
    ['مرز مجوز صریح', /مجوز صریح/],
    ['الزام بازبین مستقل', /بازبین مستقل|subagent|زیرایجنت/],
  ]},
];

// «متن تا رسیدن به پاسخ»: شمارش واژه از ابتدای متن تا نخستین جای کلیدواژهٔ اول.
const wordsUntil = (text, re) => {
  const i = text.search(re);
  return i < 0 ? null : words(text.slice(0, i));
};

const rows = SCENARIOS.map((s) => {
  const hitBase = s.need.filter(([, re]) => re.test(baseText)).length;
  const hitNew = s.need.filter(([, re]) => re.test(newText)).length;
  const firstBase = wordsUntil(baseText, s.need[0][1]);
  const firstNew = wordsUntil(newText, s.need[0][1]);
  return {id: s.id, name: s.name, total: s.need.length, hitBase, hitNew,
    firstBase, firstNew,
    latBase: firstBase === null ? '—' : firstBase, latNew: firstNew === null ? '—' : firstNew};
});

console.log('SHA مبنا: 7ef2505 (همان درخت در هر دو حالت)\n');
console.log('## متن خوانده‌شده (اندازه‌گیری‌شده)');
console.log(`| مسیر | فایل‌ها | واژه | توکن (تخمین ۱٫۳۵) |`);
console.log(`|---|---|---|---|`);
console.log(`| قبل (اجباری) | ${BASE_READ.length} | ${baseWords.toLocaleString('fa')} | ~${toks(baseWords).toLocaleString('fa')} |`);
console.log(`| بعد (کوتاه) | ${NEW_READ.length} | ${newWords.toLocaleString('fa')} | ~${toks(newWords).toLocaleString('fa')} |`);
console.log(`| کاهش | — | ${(100 - newWords / baseWords * 100).toFixed(1)}٪ | — |\n`);

console.log('## سه سناریو — پاسخ درست در متن موجود است؟');
console.log('| # | سناریو | قبل | بعد | واژه تا SHA/نخستین کلید |');
console.log('|---|---|---|---|---|');
for (const r of rows) {
  console.log(`| ${r.id} | ${r.name} | ${r.hitBase}/${r.total} | ${r.hitNew}/${r.total} | ${r.latBase} → ${r.latNew} |`);
}
const covBase = rows.reduce((a, r) => a + r.hitBase, 0);
const covNew = rows.reduce((a, r) => a + r.hitNew, 0);
const covTot = rows.reduce((a, r) => a + r.total, 0);
console.log(`\nپوشش کل: قبل ${covBase}/${covTot} · بعد ${covNew}/${covTot}`);

// قواعدی که در نسخهٔ کوتاه نباید گم شوند.
const CRITICAL = [/مرز توقف/, /مجوز صریح/, /idempotency/i, /R16/, /بازبین مستقل|زیرایجنت/,
  /supabase\/migrations/, /posted/, /نامعلوم/];
const lost = CRITICAL.filter((re) => re.test(baseText) && !re.test(newText));
console.log(`قواعد حیاتی جاافتاده: ${lost.length ? lost.map(String).join(', ') : 'هیچ'}`);
console.log(`\n«جابه‌جایی کار» (شمارش دستی از متن دستورها): قبل ۵ مسئولیت پشت‌سرهم + ۳ نقطهٔ ورود · بعد ۱ سرپرست + زیرایجنت فقط برای بازبینی مستقل`);
console.log('زمان واقعی تا اولین اقدام درست و هزینه/توکن: لاگ اجرایی وجود ندارد ⇒ نامعلوم');
