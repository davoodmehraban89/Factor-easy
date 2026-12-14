#!/usr/bin/env node
// دروازهٔ فاز: وضعیت هر فاز را از docs/PHASES.json می‌خواند و واقعاً می‌سنجد.
// هیچ فازی «تقریباً تمام» نیست: اگر معیار برآورده نشود، exit != 0.
// استفاده:
//   node scripts/phase-gate.mjs            → وضعیت همهٔ فازها
//   node scripts/phase-gate.mjs --phase 3  → فقط فاز ۳ (برای commit همان فاز)
import {readFileSync, existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';

const ROOT = process.cwd();
const plan = JSON.parse(readFileSync(join(ROOT, 'docs/PHASES.json'), 'utf8'));
const onlyArg = process.argv.indexOf('--phase');
const onlyText = onlyArg > -1 ? process.argv[onlyArg + 1] : null;
if (onlyArg > -1 && (!onlyText || !/^[1-9][0-9]*$/.test(onlyText))) {
  console.error('شمارهٔ فاز نامعتبر است');
  process.exit(2);
}
const only = onlyText === null ? null : Number(onlyText);

const results = [];

// سنجش یک گیت. جدا شد چون phase.extraGates وجود دارد و نباید منطقش کپی شود —
// نسخهٔ اول من کلید extraGates را در PHASES.json گذاشت و دروازه آن را نادیده
// گرفت؛ یعنی «گیت اضافه‌شده»ای که هرگز اجرا نمی‌شد. یک گیت که کلیدش خوانده
// نمی‌شود، از نبودِ گیت بدتر است.
function evalGate(gate, reasons) {

  if (gate.kind === 'files-exist') {
    for (const p of gate.paths) {
      if (!existsSync(join(ROOT, p))) reasons.push(`فایل نیست: ${p}`);
    }
  } else if (gate.kind === 'test') {
    const g = gate.cmd.match(/node --test (\S+)/);
    const file = g && g[1];
    if (!file || !existsSync(join(ROOT, file))) {
      reasons.push(`بستهٔ آزمون نیست: ${file || gate.cmd}`);
    } else {
      const r = spawnSync('node', ['--test', file], {cwd: ROOT, encoding: 'utf8', timeout: 300000});
      const out = (r.stdout || '') + (r.stderr || '');
      // دو خانوادهٔ آزمون در این مخزن هست و هر دو باید شمرده شوند:
      //   ۱) آزمون‌هایی که خودشان «PASS  ID» چاپ می‌کنند.
      //   ۲) آزمون‌هایی که با node:test نوشته شده‌اند و در TAP «ok N - ...» می‌دهند.
      // نسخهٔ اول فقط خانوادهٔ اول را می‌شناخت؛ نتیجه این بود که یک آزمون
      // واقعاً سبز، «۰ gate» شمرده می‌شد و دروازه دروغین قرمز می‌شد.
      const gates = (out.match(/^# (PASS|FAIL)\s/gm) || []).length ||
                    (out.match(/^(PASS|FAIL)\s/gm) || []).length ||
                    (out.match(/^ok \d+/gm) || []).length + (out.match(/^not ok \d+/gm) || []).length;

      // تفکیک «محیط ناقص» از «آزمون قرمز».
      // چرا: یک‌بار در همین پروژه، نبودن node_modules باعث شد دروازه ۱/۱۰ بدهد و
      // به‌اشتباه «نقص کد» خوانده شود. یک دروازه که محیط ناقص را با شکست واقعی
      // اشتباه می‌گیرد، خودش منبع نتیجهٔ گمراه‌کننده است.
      const envBroken = /ERR_MODULE_NOT_FOUND|Cannot find (module|package)/.test(out);
      if (envBroken) {
        const dep = (out.match(/Cannot find package '([^']+)'/) || [])[1] || 'یک وابستگی‌';
        reasons.push(`ENV: وابستگی نصب نیست (${dep}) — نقص کد نیست؛ ` +
                     'اجرا کن: npm install --no-save @electric-sql/pglite@0.2.17');
      } else {
        if (r.status !== 0) reasons.push(`آزمون قرمز است (exit=${r.status})`);
        if (gates < (gate.minGates || 0)) reasons.push(`تعداد gate کم است: ${gates} < ${gate.minGates}`);
        if (reasons.length === 0) reasons.push(`OK: ${gates} gate سبز`);
      }
    }
  } else {
    reasons.push(`نوع گیت ناشناخته: ${String(gate.kind)}`);
  }
}

function evaluate(phase) {
  const reasons = [];
  evalGate(phase.gate, reasons);
  for (const g of phase.extraGates || []) evalGate(g, reasons);
  // کلید ناشناخته در طرح = گیت نادیده‌گرفته‌شده؛ صریح قرمز می‌شود
  const known = new Set(['n','title','gate','extraGates','tests']);
  for (const k of Object.keys(phase)) {
    if (!known.has(k)) reasons.push(`کلید ناشناخته در طرح فاز: ${k} (گیت نادیده گرفته می‌شود)`);
  }

  for (const t of phase.tests || []) {
    const parts = t.split(' ');
    const r = spawnSync(parts[0], parts.slice(1), {cwd: ROOT, encoding: 'utf8', timeout: 300000});
    if (r.status !== 0) reasons.push(`دستور شکست خورد: ${t}`);
  }

  const env = reasons.some((x) => x.startsWith('ENV:'));
  const ok = !reasons.some((x) => !x.startsWith('OK:') && !x.startsWith('ENV:'));
  return {n: phase.n, title: phase.title, ok, env, reasons};
}

const list = only !== null ? plan.phases.filter((p) => p.n === only) : plan.phases;
if (list.length === 0) { console.log(`فاز ${only} در طرح نیست`); process.exit(2); }

console.log(`دروازهٔ فاز — ${plan.project}`);
for (const phase of list) {
  const r = evaluate(phase);
  results.push(r);
  // ENV یعنی «نتوانستم بسنجم»، نه «شکست خورد» — هرگز با FAIL یکی گرفته نمی‌شود
  const mark = !r.ok ? 'FAIL' : (r.env ? 'ENV?' : 'PASS');
  console.log(`${mark}  فاز ${String(r.n).padStart(2)}  ${r.title}`);
  for (const reason of r.reasons) console.log(`        · ${reason}`);
}

// فازی که نتوان سنجید، «برآورده‌شده» شمرده نمی‌شود.
// نسخهٔ اول ENV را در شمارش حساب می‌کرد و می‌نوشت «۱/۱ برآورده می‌کند» — همان
// سبزِ دروغی که این پروژه می‌خواست حذف کند (گیت P10-s این را می‌سنجد).
const done = results.filter((r) => r.ok && !r.env).length;
const envCount = results.filter((r) => r.env).length;
console.log(`\n${done}/${results.length} فاز معیار پذیرش را برآورده می‌کند`);
if (envCount) {
  console.log(`⚠️  ${envCount} فاز به‌دلیل نبود وابستگی سنجیده نشد (ENV?) — این «سبز» نیست ` +
              'و «قرمز» هم نیست؛ ابتدا وابستگی را نصب کن.');
}
// خروج ۲ برای «نسنجیده» — از «سبز» (۰) و «شکست» (۱) جدا
// Failure takes precedence over an unmeasured environment; neither can pass CI.
if (results.some((r) => !r.ok)) process.exit(1);
if (envCount) process.exit(2);
process.exit(0);
