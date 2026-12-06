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
const only = onlyArg > -1 ? Number(process.argv[onlyArg + 1]) : null;

const results = [];
function evaluate(phase) {
  const reasons = [];
  const gate = phase.gate;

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
      const gates = (out.match(/^# (PASS|FAIL)\s/gm) || []).length ||
                    (out.match(/^(PASS|FAIL)\s/gm) || []).length;
      if (r.status !== 0) reasons.push(`آزمون قرمز است (exit=${r.status})`);
      if (gates < (gate.minGates || 0)) reasons.push(`تعداد gate کم است: ${gates} < ${gate.minGates}`);
      if (reasons.length === 0) reasons.push(`OK: ${gates} gate سبز`);
    }
  }

  for (const t of phase.tests || []) {
    const parts = t.split(' ');
    const r = spawnSync(parts[0], parts.slice(1), {cwd: ROOT, encoding: 'utf8', timeout: 300000});
    if (r.status !== 0) reasons.push(`دستور شکست خورد: ${t}`);
  }

  const ok = !reasons.some((x) => !x.startsWith('OK:'));
  return {n: phase.n, title: phase.title, ok, reasons};
}

const list = only ? plan.phases.filter((p) => p.n === only) : plan.phases;
if (list.length === 0) { console.log(`فاز ${only} در طرح نیست`); process.exit(2); }

console.log(`دروازهٔ فاز — ${plan.project}`);
for (const phase of list) {
  const r = evaluate(phase);
  results.push(r);
  const mark = r.ok ? 'PASS' : (r.reasons.some((x) => /نیست|قرمز|کم است|شکست/.test(x)) ? 'FAIL' : 'PENDING');
  console.log(`${mark}  فاز ${String(r.n).padStart(2)}  ${r.title}`);
  for (const reason of r.reasons) console.log(`        · ${reason}`);
}

const done = results.filter((r) => r.ok).length;
console.log(`\n${done}/${results.length} فاز معیار پذیرش را برآورده می‌کند`);
if (only) process.exit(results[0].ok ? 0 : 1);
process.exit(done === results.length ? 0 : (results.some((r) => r.ok) ? 0 : 1));
