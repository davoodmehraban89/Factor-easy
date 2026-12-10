// گیت رگرسیون: مصرف حافظهٔ PGlite در آزمون‌های posting.
//
// چرا این فایل وجود دارد (عیب واقعی، ۲۰۲۶-۱۲-۱۱):
// `subsystem-error-codes.test.mjs` برای هر سناریو یک نمونهٔ PGlite می‌ساخت و
// هیچ‌کدام را نمی‌بست. هر نمونه ~۲۲۰MB RSS می‌گیرد و `close()` حافظهٔ WASM را
// آزاد نمی‌کند؛ روی میزبان ۲GB، OOM killer فرایند را با SIGKILL وسط فایل می‌کشت.
// نتیجه: فایل «قرمز» می‌شد و فقط ۴ سناریو از ۱۲ اجرا می‌شد — و چون
// `phase-gate` همین را می‌دید، فاز ۱۰ هم FAIL می‌شد. هیچ‌کدام از این‌ها نقص
// حسابداری نبود، ولی پذیرش V1 را می‌بست.
//
// این گیت دو چیز را می‌سنجد:
//   ۱) ساختار: هر فایل posting که چندین نمونه می‌سازد باید یک نمونهٔ مشترک
//      (یا بستن صریح) داشته باشد — با شمارش `new PGlite`.
//   ۲) رفتار: یک فایل نمونه که ۶ بار «بازنشانی اسکیما» می‌کند نباید RSS را
//      رشد خطی بدهد (سقف واقعی، نه ادعا).
import {PGlite} from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';

const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 180) : ''}`);
};

// ---- PG-01: فایل‌هایی که بیش از یک نمونه می‌سازند باید بازنشانی مشترک داشته باشند.
const dir = 'supabase/tests/posting';
const offenders = [];
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.test.mjs'))) {
  const src = fs.readFileSync(path.join(dir, f), 'utf8');
  const instances = (src.match(/new PGlite\s*\(/g) || []).length;
  if (instances < 2) continue;
  const hasShared = /let sharedDb\s*=\s*null/.test(src) && /sharedDb\s*=\s*new PGlite/.test(src);
  const closes = /\.close\(\)/.test(src);
  if (!hasShared && !closes) offenders.push(`${f}(${instances})`);
}
check('PG-01', 'هیچ فایل posting چند نمونهٔ PGlite بدون بازنشانی/بستن نمی‌سازد',
  offenders.length === 0, offenders.join(',') || 'ok');

// ---- PG-02: رفتار واقعی — ۶ دور بازنشانی روی یک نمونه نباید RSS را خطی بالا ببرد.
const rss = () => Math.round(process.memoryUsage().rss / 1e6);
const db = new PGlite();
await db.exec('create table public.t(id int)');
const start = rss();
const readings = [];
for (let round = 1; round <= 6; round++) {
  await db.exec('drop schema if exists public cascade; create schema public;');
  await db.exec('create table public.t(id int)');
  await db.query('insert into public.t values (1)');
  const r = await db.query('select count(*)::int c from public.t');
  if (r.rows[0].c !== 1) throw new Error('بازنشانی اسکیما درست کار نکرد');
  readings.push(rss());
}
const growth = readings[readings.length - 1] - start;
check('PG-02', '۶ دور بازنشانی اسکیما RSS را رشد خطی نمی‌دهد',
  growth <= 150, `start=${start}MB end=${readings[readings.length - 1]}MB growth=${growth}MB`);
await db.close();

// ---- PG-03: همان الگوی نامناسب (نمونهٔ تازه در هر دور) واقعاً گران است — این
// بند ثابت می‌کند PG-01/PG-02 یک قاعدهٔ واقعی را می‌سنجند، نه یک سلیقه.
// فقط تا ۲ نمونه سنجیده می‌شود تا خودِ گیت باعث OOM نشود.
const dbA = new PGlite();
await dbA.query('select 1');
const after1 = rss();
const dbB = new PGlite();
await dbB.query('select 1');
const after2 = rss();
const perInstance = after2 - after1;
check('PG-03', 'هر نمونهٔ PGlite هزینهٔ واقعی و بزرگ دارد (پس نمونهٔ مشترک لازم است)',
  perInstance >= 80, `perInstanceMB=${perInstance}`);
await dbA.close(); await dbB.close();

console.log('================ SUMMARY ================');
const failed = results.filter((r) => !r.ok).length;
console.log(`TOTAL ${results.length} | PASS ${results.length - failed} | FAIL ${failed}`);
if (failed) process.exit(1);
