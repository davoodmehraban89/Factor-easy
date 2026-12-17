#!/usr/bin/env node
// ============================================================================
// گیت «مهاجرتی که اجرا نمی‌شود، وجود ندارد» — نسخهٔ اجرای واقعی روی PostgreSQL.
//
// گیت موجود (`migration-sql-parse-check.mjs`) فقط SQL را پارس می‌کند و همین
// باعث شد یک مهاجرت شکسته (خواندن ستونی که هیچ مهاجرتی نمی‌سازد) از CI سبز
// عبور کند. این گیت همهٔ فایل‌های `supabase/migrations/*.sql` را به ترتیب نام
// روی یک پایگاه‌دادهٔ خالی و دورریختنی واقعاً اجرا می‌کند.
//
// ورودی محیط: اتصال محلی مشخص + FINORA_DISPOSABLE_MIGRATION_DB=1 (هرگز Production).
// بدون این متغیرها ابزار با کد خروج ۲ «نسنجیده» می‌دهد، نه سبز کاذب.
// ============================================================================
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const dir = 'supabase/migrations';
const bootstrap = 'supabase/tests/migration_apply_bootstrap.sql';
const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort();

// The script intentionally drops schemas. Never infer disposability merely
// from connection variables; only the named loopback CI database is allowed.
const target = { host: '127.0.0.1', port: '5432', user: 'postgres', database: 'finora_migrations' };
const env = process.env;
if (env.GITHUB_ACTIONS !== 'true' || env.CI !== 'true' ||
    env.FINORA_DISPOSABLE_MIGRATION_DB !== '1' ||
    env.PGHOST !== target.host || env.PGPORT !== target.port ||
    env.PGUSER !== target.user || env.PGDATABASE !== target.database ||
    env.PGHOSTADDR || env.PGSERVICE || env.PGSERVICEFILE || env.PGOPTIONS) {
  console.error('UNMEASURED: unsafe migration reset target; only the explicitly opted-in GitHub Actions local finora_migrations test database is allowed.');
  process.exit(2);
}

function psql(args) {
  return spawnSync('psql', [
    '-X', '-h', target.host, '-p', target.port, '-U', target.user, '-d', target.database,
    '-v', 'ON_ERROR_STOP=1', '-q', ...args
  ], { encoding: 'utf8' });
}

// Check the actual connected database before issuing any destructive SQL.
const identity = psql(['-tAc', 'select current_database()']);
if (identity.status !== 0 || (identity.stdout || '').trim() !== target.database) {
  console.error('UNMEASURED: unsafe migration reset target; connected database identity could not be verified.');
  process.exit(2);
}

// پاک‌سازی کامل: همهٔ اسکیماهایی که هارنس یا مهاجرت‌ها می‌سازند، تا هر اجرا از
// وضعیت صفر شروع کند (یک نصب تازهٔ Supabase هم از صفر شروع می‌کند).
const reset = psql(['-c', `
  drop schema if exists public cascade;
  drop schema if exists auth cascade;
  drop schema if exists storage cascade;
  drop schema if exists private cascade;
  drop schema if exists extensions cascade;
  create schema public;`]);
if (reset.status !== 0) {
  console.error('UNMEASURED: پاک‌سازی اسکیمای public ممکن نشد:\n' + (reset.stderr || reset.stdout));
  process.exit(2);
}

const boot = psql(['-f', bootstrap]);
if (boot.status !== 0) {
  console.error('FAIL: bootstrap هارنس اجرا نشد:\n' + (boot.stderr || boot.stdout));
  process.exit(1);
}

let ok = 0;
let rollbackChecks = 0;
const failures = [];
const preflightFailures = [];

// Supabase's migration tracker requires a unique version prefix. Raw psql can
// apply duplicate timestamps, so detect this separately instead of calling
// that raw apply a successful tracker validation.
const versions = new Map();
for (const file of files) {
  const version = file.split('_')[0];
  const group = versions.get(version) || [];
  group.push(file);
  versions.set(version, group);
}
for (const [version, group] of versions) {
  if (group.length > 1) {
    preflightFailures.push({
      file: 'Supabase migration tracker preflight',
      detail: `duplicate version ${version}: ${group.join(', ')}`
    });
  }
}

const rollbackCandidate = '20261216210000_finora_voucher_workflow_hardening.sql';
const rollbackFile = 'supabase/rollback/20261216210000_finora_voucher_workflow_hardening.rollback.sql';
const snapshotSql = `
with target(sig) as (values
 ('public.finora_voucher_transition(text,text,text)'),
 ('public.finora_voucher_queue(uuid,text,text)'),
 ('public.finora_voucher_delete(text,text)'),
 ('public.finora_voucher_return_to_draft(text,text)'),
 ('public.finora_voucher_direct_delete(text,text)'),
 ('public.finora_reopen_all_posted(uuid,boolean,text,text)'),
 ('public.finora_post_reversal_event(text,text)'),
 ('public.finora_voucher_assign_final_number_for(text)'),
 ('public.finora_voucher_has_any(uuid,uuid,text,text[])'),
 ('public.finora_require_org_owner(uuid,text)'),
 ('public.finora_reopen_plan(uuid)'),
 ('public.finora_reopen_verify(uuid)'),
 ('public.finora_test_mode_enabled(uuid,text)'),
 ('public.finora_require_test_mode(uuid,text,text)'),
 ('public.finora_test_mode_set(uuid,text,boolean,text)'),
 ('public.finora_reset_linked_source(text,text,uuid,uuid)'),
 ('public.finora_assert_numbering_installed()')
)
select string_agg(
  sig || E'\\n' ||
  coalesce(pg_get_functiondef(to_regprocedure(sig)::oid),'MISSING'),
  E'\\n---\\n' order by sig
) from target
`;

function functionSnapshot() {
  const result = psql(['-tAc', snapshotSql]);
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || 'function snapshot failed');
  }
  return (result.stdout || '').trim();
}

if (!files.includes(rollbackCandidate)) {
  preflightFailures.push({
    file: 'migration rollback test',
    detail: `candidate migration missing: ${rollbackCandidate}`
  });
}

for (const file of files) {
  if (file === rollbackCandidate) {
    let before;
    try {
      before = functionSnapshot();
    } catch (error) {
      failures.push({ file: file + ' rollback baseline', detail: String(error.message || error) });
    }

    const applied = psql(['-f', join(dir, file)]);
    if (applied.status !== 0) {
      failures.push({ file, detail: (applied.stderr || applied.stdout || '').split('\\n').filter(Boolean).slice(0, 4).join(' | ') });
      continue;
    }
    ok += 1;

    const rollback = psql(['-f', rollbackFile]);
    if (rollback.status !== 0) {
      failures.push({
        file: rollbackFile,
        detail: (rollback.stderr || rollback.stdout || '').split('\\n').filter(Boolean).slice(0, 8).join(' | ')
      });
      continue;
    }

    try {
      const after = functionSnapshot();
      if (before === undefined || after !== before) {
        const beforeParts = new Map((before || '').split('\\n---\\n').filter(Boolean)
          .map(part => [part.split('\\n')[0], part]));
        const afterParts = new Map((after || '').split('\\n---\\n').filter(Boolean)
          .map(part => [part.split('\\n')[0], part]));
        const changed = [...new Set([...beforeParts.keys(), ...afterParts.keys()])]
          .filter(sig => beforeParts.get(sig) !== afterParts.get(sig));
        failures.push({
          file: rollbackFile,
          detail: 'rollback function-definition mismatch: ' + changed.slice(0, 12).join(', ')
        });
      } else {
        rollbackChecks += 1;
      }
    } catch (error) {
      failures.push({ file: rollbackFile, detail: String(error.message || error) });
    }

    // Re-apply the candidate so the disposable database remains at the full
    // migration head for any later migrations/checks in this same job.
    const reapplied = psql(['-f', join(dir, file)]);
    if (reapplied.status !== 0) {
      failures.push({
        file: file + ' reapply after rollback',
        detail: (reapplied.stderr || reapplied.stdout || '').split('\\n').filter(Boolean).slice(0, 6).join(' | ')
      });
    }
    continue;
  }

  const result = psql(['-f', join(dir, file)]);
  if (result.status === 0) { ok += 1; continue; }
  failures.push({ file, detail: (result.stderr || result.stdout || '').split('\\n').filter(Boolean).slice(0, 4).join(' | ') });
}

// شمارش واقعی اثر مهاجرت‌ها، نه ادعای فایل‌ها.
const count = psql(['-tAc', `select count(*) from information_schema.tables where table_schema='public'`]);
const funcs = psql(['-tAc', `select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private')`]);

console.log(`migrations=${files.length} applied=${ok} failed=${failures.length} rollback_checks=${rollbackChecks}`);
console.log(`public tables=${(count.stdout || '').trim()} functions(public+private)=${(funcs.stdout || '').trim()}`);
for (const f of failures) console.log(`FAIL ${f.file}: ${f.detail}`);
for (const f of preflightFailures) console.log(`BLOCKED ${f.file}: ${f.detail}`);

if (failures.length || preflightFailures.length || rollbackChecks !== 1) {
  console.error(`\napply/rollback failures=${failures.length}; tracker preflight blockers=${preflightFailures.length}; rollback checks=${rollbackChecks}. Raw psql success is not Supabase CLI tracker acceptance.`);
  process.exit(1);
}
console.log('PASS: همهٔ مهاجرت‌ها اجرا شدند و rollback کاندیدا روی پایگاه‌دادهٔ دورریختنی دقیقاً به snapshot قبلی برگشت.');
