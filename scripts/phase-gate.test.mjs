// Regression tests for phase-gate's process exit semantics. All fixtures are
// temporary and run without a database or a project dependency.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const runner = fileURLToPath(new URL('./phase-gate.mjs', import.meta.url));
const ok = {n: 1, title: 'ok', gate: {kind: 'files-exist', paths: ['exists']}};
const fail = {n: 2, title: 'fail', gate: {kind: 'files-exist', paths: ['missing']}};
const env = {n: 3, title: 'environment', gate: {kind: 'test', cmd: 'node --test missing-dependency.test.mjs', minGates: 1}};

function run(phases, args = []) {
  const dir = mkdtempSync(join(tmpdir(), 'finora-phase-gate-'));
  try {
    mkdirSync(join(dir, 'docs'));
    writeFileSync(join(dir, 'docs/PHASES.json'), JSON.stringify({project: 'fixture', phases}));
    writeFileSync(join(dir, 'exists'), '');
    writeFileSync(join(dir, 'passing.test.mjs'), "console.log('PASS  X  fixture');\n");
    writeFileSync(join(dir, 'failing.test.mjs'), "console.log('FAIL  X  fixture'); process.exit(1);\n");
    writeFileSync(join(dir, 'missing-dependency.test.mjs'),
      "import 'fixture-dependency-does-not-exist';\n");
    const childEnv = {...process.env};
    delete childEnv.NODE_TEST_CONTEXT; // phase-gate runs as an independent CLI, not a nested test subprocess
    const result = spawnSync(process.execPath, [runner, ...args], {cwd: dir, env: childEnv, encoding: 'utf8', timeout: 30000});
    assert.equal(result.error, undefined);
    return result;
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

test('all green phases return 0', () => {
  const r = run([ok]); assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /1\/1/);
});
test('a failed phase makes the aggregate exit 1 even when another passes', () => {
  const r = run([ok, fail]); assert.equal(r.status, 1, r.stdout + r.stderr); assert.match(r.stdout, /1\/2/);
});
test('an unmeasured phase makes the aggregate exit 2, not 0', () => {
  const r = run([ok, env]); assert.equal(r.status, 2, r.stdout + r.stderr); assert.match(r.stdout, /ENV\?/);
});
test('a real failure takes precedence over an environment failure', () => {
  const r = run([ok, env, fail]); assert.equal(r.status, 1, r.stdout + r.stderr);
});
test('a single phase containing both a failure and an environment failure exits 1', () => {
  const r = run([{...fail, extraGates: [env.gate]}], ['--phase', '2']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
});
test('unknown gate kind is not accepted silently', () => {
  const r = run([{n: 1, title: 'bad kind', gate: {kind: 'typo'}}]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
});
test('malformed or missing --phase does not silently run all phases', () => {
  for (const args of [['--phase', 'banana'], ['--phase'], ['--phase', '0'], ['--phase', '1junk']]) {
    const r = run([ok], args); assert.notEqual(r.status, 0, args.join(' ') + '\n' + r.stdout);
  }
});
test('an empty phase plan is not successful', () => {
  const r = run([]); assert.notEqual(r.status, 0, r.stdout + r.stderr);
});

test('a failing extra gate cannot be ignored after a passing gate', () => {
  const phase = {...ok, extraGates: [{kind: 'test', cmd: 'node --test failing.test.mjs', minGates: 1}]};
  const r = run([phase]); assert.equal(r.status, 1, r.stdout + r.stderr); assert.match(r.stdout, /FAIL/);
});
test('a missing minimum gate count is a failure even if the subprocess exits 0', () => {
  const phase = {...ok, extraGates: [{kind: 'test', cmd: 'node --test passing.test.mjs', minGates: 2}]};
  const r = run([phase]); assert.equal(r.status, 1, r.stdout + r.stderr);
});
test('a real test gate with enough checks succeeds', () => {
  const phase = {...ok, extraGates: [{kind: 'test', cmd: 'node --test passing.test.mjs', minGates: 1}]};
  const r = run([phase]); assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('quality CI runs the phase gate and phase 10 registers both error suites', () => {
  const workflow = readFileSync(new URL('../.github/workflows/quality.yml', import.meta.url), 'utf8');
  assert.match(workflow, /^      - name: Execute all phase acceptance gates\n        run: node scripts\/phase-gate\.mjs\s*$/m);
  const plan = JSON.parse(readFileSync(new URL('../docs/PHASES.json', import.meta.url), 'utf8'));
  const commands = plan.phases.find((p) => p.n === 10).extraGates.map((g) => g.cmd);
  assert.ok(commands.includes('node --test supabase/tests/posting/posting-engine-error-codes.test.mjs'));
  assert.ok(commands.includes('node --test supabase/tests/posting/subsystem-error-codes.test.mjs'));
});
