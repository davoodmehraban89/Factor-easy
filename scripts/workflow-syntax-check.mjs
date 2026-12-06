// گیت: هر فایل workflow باید YAML معتبر و نام‌های گام بدون «:» اضافی باشند.
// دلیل وجود: یک `name:` شامل دو نقطه، کل ورکفلو را نامعتبر کرد و GitHub صفر job
// ساخت — در حالی که همهٔ تست‌ها لوکال سبز بودند. سکوت، بدترین حالت شکست است.
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

const dir = join(process.cwd(), '.github', 'workflows');
const files = readdirSync(dir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
const problems = [];

for (const f of files) {
  const text = readFileSync(join(dir, f), 'utf8');
  // ۱) نام‌های گام/کار که مقدارشان شامل ': ' است و quote نشده‌اند
  for (const [i, raw] of text.split('\n').entries()) {
    const m = raw.match(/^(\s*-?\s*name:\s*)(.+)$/);
    if (!m) continue;
    const value = m[2].trim();
    const quoted = /^(['"]).*\1$/.test(value);
    if (!quoted && /:(\s|$)/.test(value)) {
      problems.push(`${f}:${i + 1} نام بدون quote شامل «:» است → YAML می‌شکند: ${value.slice(0, 70)}`);
    }
  }
  // ۲) تورفتگی ناسازگار در بلوک steps
  const lines = text.split('\n');
  for (const [i, raw] of lines.entries()) {
    if (/^\s*run:\s*\|/.test(raw)) continue;
    if (/^\s+run:.*\n/.test(raw) && raw.includes('\t')) problems.push(`${f}:${i + 1} tab در YAML`);
  }
  // ۳) کلیدهای ضروری
  if (!/^on:/m.test(text)) problems.push(`${f}: کلید on: ندارد`);
  if (!/^jobs:/m.test(text)) problems.push(`${f}: کلید jobs: ندارد`);
}

console.log(`بررسی ${files.length} فایل workflow`);
problems.forEach((p) => console.log('  ✗ ' + p));
if (problems.length) {
  console.log(`\nFAIL: ${problems.length} مشکل`);
  process.exit(1);
}
console.log('PASS: همهٔ workflow ها از نظر ساختاری سالم‌اند');
