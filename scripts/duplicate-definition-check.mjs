// گیت: تعریف تکراری توابع در ماژول‌های js/
//
// چرا: `commitSaveCheque` دو نسخه داشت — یکی در js/operations.js (زنده) و یکی در
// js/cheques.js (مرده، ولی هنوز در index.html بارگذاری می‌شد). ویرایش فایل مرده
// هیچ اثری نداشت و این دقیقاً چیزی است که «تست سبز، رفتار غلط» می‌سازد.
import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(process.cwd(), 'js');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort();
const defs = new Map(); // name -> [{file, line}]
const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({ id, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + detail : ''}`);
};

// فقط تعریف‌های *سراسری* مهم‌اند: یا تابع در ستون صفر (بالاترین دامنهٔ فایل)،
// یا انتساب صریح به window. تابع تودرتو در IIFE (مثل آداپتر چک) سراسری نیست و
// همنامی‌اش باگ نیست — نسخهٔ اول گیت همین را اشتباه گرفت.
const RE = /^(?:window\.([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?function\b|(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\()/gm;

for (const f of files) {
  const src = fs.readFileSync(path.join(dir, f), 'utf8');
  const lines = src.split('\n');
  lines.forEach((ln, i) => {
    let m;
    RE.lastIndex = 0;
    while ((m = RE.exec(ln)) !== null) {
      const name = m[1] || m[2];
      if (!name) continue;
      if (!defs.has(name)) defs.set(name, []);
      defs.get(name).push({ file: f, line: i + 1 });
    }
  });
}

// بدهی شناخته‌شده: ۲۱ تعریف تکراری از قبل موجود. این عدد فقط می‌تواند کم شود.
const baseline = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'docs', 'known-duplicates.json'), 'utf8'));
const known = new Set(baseline.known.map((x) => x.name));
const dupes = [...defs.entries()].filter(([name, list]) => list.length > 1);

const newOnes = dupes.filter(([n]) => !known.has(n));
const fixed = [...known].filter((n) => !dupes.some(([d]) => d === n));

check('DUP-01', 'هیچ تعریف تکراری *تازه‌ای* اضافه نشده است', newOnes.length === 0,
  newOnes.map(([n, l]) => n + ' @ ' + l.map((x) => x.file + ':' + x.line).join(' , ')).join(' | '));

// چفت: بدهی ثبت‌شده نباید رشد کند و کوچک‌شدنش باید ثبت شود
check('DUP-02', 'بدهی تکراری‌های ثبت‌شده بزرگ‌تر نشده و فهرست به‌روز است',
  baseline.known.length === dupes.length,
  fixed.length ? 'کم شد (' + fixed.join(',') + ') — docs/known-duplicates.json را به‌روز کن' : 'baseline=' + baseline.known.length + ' now=' + dupes.length);

// همان جنس باگی که به ما زد: یک نام در دو فایل که یکی از آن‌ها کد مردهٔ بارگذاری‌نشده باشد
// ممنوع مطلق — این دقیقاً الگوی commitSaveCheque/js/cheques.js بود.
// فایل «مرده» = فایلی که هیچ‌جا بارگذاری نمی‌شود.
// نکته: بارگذاری فقط از index.html نیست؛ js/bootstrap.js هم اسکریپت‌ها را با
// ?v= می‌آورد. نسخهٔ اول گیت فقط index.html را می‌دید و ۱۰ فایل زنده را مرده
// می‌شمرد — خودِ گیت دروغ می‌گفت.
const loaders = ['index.html', 'js/bootstrap.js']
  .map((f) => { try { return fs.readFileSync(path.join(process.cwd(), f), 'utf8'); } catch { return ''; } })
  .join('\n');
const referenced = new Set([...loaders.matchAll(/js\/([\w.-]+\.js)/g)].map((m) => m[1]));
const deadFiles = new Set(files.filter((f) => !referenced.has(f) && f !== 'bootstrap.js'));
const dupOnDead = dupes.filter(([, list]) => list.some((x) => deadFiles.has(x.file)));
check('DUP-03', 'هیچ تابعی هم‌زمان در فایل زنده و فایل بارگذاری‌نشده تعریف نشده است',
  dupOnDead.length === 0,
  dupOnDead.map(([n, l]) => n + ' @ ' + l.map((x) => x.file).join(',')).join(' | '));

// آمار برای اینکه گیت واقعاً چیزی را ببیند (گیتِ همیشه‌سبز، سنجه نیست)
check('DUP-02', 'گیت چیزی را واقعاً سنجیده است (حداقل ۲۰۰ تعریف تابع دیده شد)',
  defs.size >= 200, 'functions seen = ' + defs.size);

const failed = results.filter((r) => !r.ok);
console.log(`\n================ SUMMARY ================`);
console.log(`TOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
if (failed.length) failed.forEach((f) => console.log(' - ' + f.id));
process.exit(failed.length ? 1 : 0);
