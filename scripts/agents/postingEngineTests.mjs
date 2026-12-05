// ایجنت QA مالی: آزمون واقعی موتور ثبت را اجرا می‌کند. اگر قرمز بود، «سبز» ادعا نمی‌شود.
import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const RUN = (root) => spawnSync('node', ['--test', 'supabase/tests/posting/posting-engine.test.mjs'], {cwd: root, encoding: 'utf8', timeout: 240000});

export const postingEngineTests = {
  async run({root, artifacts}) {
    const r = RUN(root);
    const out = (r.stdout || '') + (r.stderr || '');
    const summary = (out.match(/TOTAL (\d+) \| PASS (\d+) \| FAIL (\d+)/) || []).slice(1).map(Number);
    // node --test خطوط خروجی آزمون را با «# » پیشوند می‌دهد؛ هر دو حالت پذیرفته می‌شود.
    const lines = out.split('\n').map((l) => l.replace(/^#\s*/, '')).filter((l) => /^(PASS|FAIL)\s/.test(l));
    writeFileSync(join(artifacts, 'posting-engine-test-output.txt'), out);
    writeFileSync(join(artifacts, 'posting-engine-gates.json'), JSON.stringify({
      total: summary[0] || 0, pass: summary[1] || 0, fail: summary[2] ?? -1,
      gates: lines.map((l) => ({id: (l.split(/\s+/)[1] || '').trim(), ok: l.startsWith('PASS'), text: l.slice(0, 220)})).filter((g) => g.id),
    }, null, 2));
    return {
      summary: `${summary[1] || 0}/${summary[0] || 0} gate سبز (exit=${r.status})`,
      artifact: 'artifacts/posting-engine-gates.json',
      raw: out.slice(-2000),
    };
  },
  async verify({artifacts}) {
    const g = JSON.parse(readFileSync(join(artifacts, 'posting-engine-gates.json'), 'utf8'));
    const byId = Object.fromEntries(g.gates.map((x) => [x.id, x.ok]));
    const required = ['G01-a', 'G01-b', 'G02-a', 'G03-c', 'G04-a', 'G05-a', 'G06-a',
      'G07-a', 'G07-b', 'G08-b', 'G09-f', 'G10-c', 'G11-a', 'G12-a'];
    const checks = required.map((id) => ({name: `gate ${id}`, ok: byId[id] === true, detail: byId[id] ? 'pass' : 'fail/missing'}));
    checks.unshift({name: 'همهٔ آزمون‌ها اجرا و سبز شدند', ok: g.total >= 40 && g.fail === 0, detail: `${g.pass}/${g.total}, fail=${g.fail}`});
    return checks;
  },
};
