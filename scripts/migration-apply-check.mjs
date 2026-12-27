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

// Every migration/rollback pair introduced by this finance workflow branch is
// exercised at its exact point in the ordered chain. The snapshot is a full
// pg_dump schema-only image, not a hand-picked list of functions.
const rollbackCandidates = [
  ['20261207000001_finora_stock_contract_privileges.sql', '20261207000001_finora_stock_contract_privileges.rollback.sql'],
  ['20261213090000_finora_cheque_post_effect_phase3.sql', '20261213090000_finora_cheque_post_effect_phase3.rollback.sql'],
  ['20261213100000_finora_cheque_registration_draft.sql', '20261213100000_finora_cheque_registration_draft.rollback.sql'],
  ['20261213160000_finora_cheque_zero_sum.sql', '20261213160000_finora_cheque_zero_sum.rollback.sql'],
  ['20261216210000_finora_voucher_workflow_hardening.sql', '20261216210000_finora_voucher_workflow_hardening.rollback.sql'],
  ['20261218211000_finora_fiscal_year_finalization_guard.sql', '20261218211000_finora_fiscal_year_finalization_guard.rollback.sql'],
  ['20261221100000_finora_voucher_reopen_lifo_guard.sql', '20261221100000_finora_voucher_reopen_lifo_guard.rollback.sql'],
  ['20261221220000_finora_cheque_workflow_integrity.sql', '20261221220000_finora_cheque_workflow_integrity.rollback.sql'],
  ['20261221230000_finora_org_sync_update_before_insert.sql', '20261221230000_finora_org_sync_update_before_insert.rollback.sql'],
  ['20261222000000_finora_posted_source_reopen_timestamp_guard.sql', '20261222000000_finora_posted_source_reopen_timestamp_guard.rollback.sql'],
  ['20261222010000_finora_jalali_calendar_validation.sql', '20261222010000_finora_jalali_calendar_validation.rollback.sql'],
  ['20261222020000_finora_reverse_transition_guard.sql', '20261222020000_finora_reverse_transition_guard.rollback.sql']
].map(([migration, rollback]) => ({
  migration,
  rollbackFile: 'supabase/rollback/' + rollback
}));
const rollbackNames = new Set(readdirSync('supabase/rollback'));
function schemaSnapshot() {
  // The host's postgresql-client package can lag the PostgreSQL 17 service.
  // Run the matching pg_dump from the already-pulled postgres:17-alpine image.
  const result = spawnSync('docker', [
    'run', '--rm', '--network', 'host',
    '-e', 'PGPASSWORD=' + (env.PGPASSWORD || ''),
    'postgres:17-alpine',
    'pg_dump', '--schema-only',
    '-h', target.host, '-p', target.port, '-U', target.user, '-d', target.database
  ], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || 'PostgreSQL 17 container pg_dump schema snapshot failed');
  }
  // PostgreSQL 17 adds a random psql \restrict key to each dump. Remove only
  // those transport guards; retain all DDL, ACL, policy, trigger and comment data.
  return (result.stdout || '')
    .replace(/^\\restrict [^\r\n]*\r?\n/gm, '')
    .replace(/^\\unrestrict(?: [^\r\n]*)?\r?\n/gm, '')
    .trimEnd();
}

function canonicalizeSchemaDump(snapshot, omittedAclFunctions = []) {
  const starts = [...snapshot.matchAll(/^--\r?\n-- Name: /gm)].map(match => match.index);
  if (!starts.length) return snapshot;
  const prefix = snapshot.slice(0, starts[0]);
  const blocks = starts.map((start, index) =>
    snapshot.slice(start, starts[index + 1] ?? snapshot.length)
  ).filter(block => {
    const header = block.split(/\r?\n/)[1] || '';
    return !(header.includes('Type: ACL') &&
      omittedAclFunctions.some(name => header.includes(name)));
  });
  blocks.sort((left, right) => {
    const a = left.split(/\r?\n/)[1] || '';
    const b = right.split(/\r?\n/)[1] || '';
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return prefix + blocks.join('\n');
}

function rewriteFunctionDump(snapshot, marker, transform) {
  const start = snapshot.indexOf(marker);
  if (start < 0) throw new Error('schema snapshot missing expected function: ' + marker);
  const close = /\n\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$;/m.exec(snapshot.slice(start));
  if (!close) throw new Error('schema snapshot has unterminated function: ' + marker);
  const blockEnd = start + close.index + close[0].length;
  const block = snapshot.slice(start, blockEnd);
  return snapshot.slice(0, start) + transform(block) + snapshot.slice(blockEnd);
}

function normalizeRollbackSnapshot(snapshot, migration) {
  let normalized = snapshot;
  const omittedAclFunctions = [];
  if (migration === '20261216210000_finora_voucher_workflow_hardening.sql') {
    // Rollback intentionally retains these empty search_paths and least-privilege
    // ACLs; each is asserted below or by the rollback's own fail-closed DO block.
    for (const marker of [
      'CREATE FUNCTION public.finora_require_company_access(',
      'CREATE FUNCTION public.finora_company_allowed(',
      'CREATE FUNCTION public.finora_voucher_company_boundary_guard(',
      'CREATE FUNCTION public.finora_require_org_owner(',
      'CREATE FUNCTION public.finora_require_test_mode(',
      'CREATE FUNCTION public.finora_reset_linked_source(',
      'CREATE FUNCTION public.finora_reverse_voucher('
    ]) {
      normalized = rewriteFunctionDump(normalized, marker,
        block => block.replace("SET search_path TO 'public'", "SET search_path TO ''"));
    }
    omittedAclFunctions.push(
      'finora_company_allowed',
      'finora_voucher_company_boundary_guard',
      'finora_assert_numbering_installed',
      'finora_voucher_transition',
      'finora_voucher_delete',
      'finora_voucher_return_to_draft',
      'finora_voucher_direct_delete',
      'finora_post_reversal_event',
      'finora_voucher_has_any',
      'finora_reset_linked_source'
    );
  }
  if (migration === '20261218211000_finora_fiscal_year_finalization_guard.sql') {
    // The trigger-only official-date guard remains non-executable by clients after rollback.
    omittedAclFunctions.push('finora_official_date_guard');
  }
  if (migration === '20261221220000_finora_cheque_workflow_integrity.sql') {
    omittedAclFunctions.push('finora_cheque_transition');
    // Rollback intentionally keeps the active-accounting-license gate in both
    // voucher workflow entry points; assert both gates remain present below.
    const licenseGate = /^[ \t]*if private\.organization_has_module_entitlement\(v_rec\.org,'accounting',true\) is distinct from true then\r?\n[ \t]*raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:active_license';\r?\n[ \t]*end if;\r?\n/gm;
    for (const marker of [
      'CREATE FUNCTION public.finora_voucher_transition(',
      'CREATE FUNCTION public.finora_voucher_return_to_draft('
    ]) {
      normalized = rewriteFunctionDump(normalized, marker, block => block.replace(licenseGate, ''));
    }
  }
  return canonicalizeSchemaDump(normalized, omittedAclFunctions);
}

function assertIntentionalRollbackHardening(migration) {
  let query = null;
  if (migration === '20261216210000_finora_voucher_workflow_hardening.sql') {
    query = "select (coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_require_company_access(uuid,text,text)'::regprocedure),array[]::text[]) @> array['search_path=\"\"']::text[] and coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_company_allowed(uuid,uuid,text)'::regprocedure),array[]::text[]) @> array['search_path=\"\"']::text[] and coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_voucher_company_boundary_guard()'::regprocedure),array[]::text[]) @> array['search_path=\"\"']::text[] and coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_require_org_owner(uuid,text)'::regprocedure),array[]::text[]) @> array['search_path=\"\"']::text[] and coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_require_test_mode(uuid,text,text)'::regprocedure),array[]::text[]) @> array['search_path=\"\"']::text[] and coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_reset_linked_source(text,text,uuid,uuid)'::regprocedure),array[]::text[]) @> array['search_path=\"\"']::text[] and coalesce((select p.proconfig from pg_catalog.pg_proc p where p.oid='public.finora_reverse_voucher(text,text,text)'::regprocedure),array[]::text[]) @> array['search_path=\"\"']::text[] and not has_function_privilege('anon','public.finora_company_allowed(uuid,uuid,text)','EXECUTE') and not has_function_privilege('authenticated','public.finora_company_allowed(uuid,uuid,text)','EXECUTE') and not has_function_privilege('service_role','public.finora_company_allowed(uuid,uuid,text)','EXECUTE') and not has_function_privilege('anon','public.finora_voucher_company_boundary_guard()','EXECUTE') and not has_function_privilege('authenticated','public.finora_voucher_company_boundary_guard()','EXECUTE') and not has_function_privilege('service_role','public.finora_voucher_company_boundary_guard()','EXECUTE') and not has_function_privilege('anon','public.finora_assert_numbering_installed()','EXECUTE') and not has_function_privilege('authenticated','public.finora_assert_numbering_installed()','EXECUTE') and not has_function_privilege('service_role','public.finora_assert_numbering_installed()','EXECUTE') and has_function_privilege('authenticated','public.finora_voucher_transition(text,text,text)','EXECUTE') and not has_function_privilege('anon','public.finora_voucher_transition(text,text,text)','EXECUTE') and has_function_privilege('authenticated','public.finora_voucher_delete(text,text)','EXECUTE') and not has_function_privilege('anon','public.finora_voucher_delete(text,text)','EXECUTE') and has_function_privilege('authenticated','public.finora_voucher_return_to_draft(text,text)','EXECUTE') and not has_function_privilege('anon','public.finora_voucher_return_to_draft(text,text)','EXECUTE') and has_function_privilege('authenticated','public.finora_voucher_direct_delete(text,text)','EXECUTE') and not has_function_privilege('anon','public.finora_voucher_direct_delete(text,text)','EXECUTE') and not has_function_privilege('anon','public.finora_post_reversal_event(text,text)','EXECUTE') and not has_function_privilege('authenticated','public.finora_post_reversal_event(text,text)','EXECUTE') and not has_function_privilege('service_role','public.finora_post_reversal_event(text,text)','EXECUTE') and not has_function_privilege('anon','public.finora_voucher_has_any(uuid,uuid,text,text[])','EXECUTE') and not has_function_privilege('authenticated','public.finora_voucher_has_any(uuid,uuid,text,text[])','EXECUTE') and not has_function_privilege('service_role','public.finora_voucher_has_any(uuid,uuid,text,text[])','EXECUTE') and not has_function_privilege('anon','public.finora_reset_linked_source(text,text,uuid,uuid)','EXECUTE') and not has_function_privilege('authenticated','public.finora_reset_linked_source(text,text,uuid,uuid)','EXECUTE') and not has_function_privilege('service_role','public.finora_reset_linked_source(text,text,uuid,uuid)','EXECUTE'))";
  } else if (migration === '20261218211000_finora_fiscal_year_finalization_guard.sql') {
    query = "select (not has_function_privilege('anon','public.finora_official_date_guard()','EXECUTE') and not has_function_privilege('authenticated','public.finora_official_date_guard()','EXECUTE') and not has_function_privilege('service_role','public.finora_official_date_guard()','EXECUTE'))";
  } else if (migration === '20261221220000_finora_cheque_workflow_integrity.sql') {
    query = "select (position('FINORA_CAPABILITY_REQUIRED: accounting:active_license' in pg_catalog.pg_get_functiondef('public.finora_voucher_transition(text,text,text)'::regprocedure)) > 0 and position('FINORA_CAPABILITY_REQUIRED: accounting:active_license' in pg_catalog.pg_get_functiondef('public.finora_voucher_return_to_draft(text,text)'::regprocedure)) > 0 and has_function_privilege('authenticated','public.finora_voucher_transition(text,text,text)','EXECUTE') and not has_function_privilege('anon','public.finora_voucher_transition(text,text,text)','EXECUTE') and has_function_privilege('authenticated','public.finora_voucher_return_to_draft(text,text)','EXECUTE') and not has_function_privilege('anon','public.finora_voucher_return_to_draft(text,text)','EXECUTE') and has_function_privilege('authenticated','public.finora_cheque_transition(text,text,text)','EXECUTE') and has_function_privilege('service_role','public.finora_cheque_transition(text,text,text)','EXECUTE') and not has_function_privilege('anon','public.finora_cheque_transition(text,text,text)','EXECUTE') and not exists (select 1 from pg_catalog.pg_proc p cross join lateral pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a where p.oid in ('public.finora_voucher_transition(text,text,text)'::regprocedure,'public.finora_voucher_return_to_draft(text,text)'::regprocedure) and a.grantee=0 and a.privilege_type='EXECUTE'))";
  }
  if (!query) return;
  const result = psql(['-tAc', query]);
  if (result.status !== 0 || (result.stdout || '').trim() !== 't') {
    throw new Error('intentional rollback security hardening was not preserved for ' + migration +
      ': ' + (result.stderr || result.stdout || 'assertion returned false'));
  }
}

function schemaDiffSummary(before, after) {
  const beforeLines = String(before ?? '').split('\n');
  const afterLines = String(after ?? '').split('\n');
  let line = 0;
  while (line < beforeLines.length && line < afterLines.length &&
         beforeLines[line] === afterLines[line]) line += 1;
  const start = Math.max(0, line - 2);
  const end = Math.min(Math.max(beforeLines.length, afterLines.length), line + 4);
  return [
    'full PostgreSQL schema snapshot mismatch at line ' + (line + 1),
    'BEFORE:',
    beforeLines.slice(start, end).join('\n'),
    'AFTER:',
    afterLines.slice(start, end).join('\n')
  ].join('\n');
}

for (const candidate of rollbackCandidates) {
  if (!files.includes(candidate.migration)) {
    preflightFailures.push({
      file: 'migration rollback test',
      detail: `candidate migration missing: ${candidate.migration}`
    });
  }
  const rollbackName = candidate.rollbackFile.split('/').pop();
  if (!rollbackNames.has(rollbackName)) {
    preflightFailures.push({
      file: 'migration rollback test',
      detail: `rollback file missing: ${candidate.rollbackFile}`
    });
  }
}

for (const file of files) {
  const rollbackCandidate = rollbackCandidates.find(candidate => candidate.migration === file);
  if (rollbackCandidate) {
    let before;
    try {
      before = schemaSnapshot();
    } catch (error) {
      failures.push({ file: file + ' rollback baseline', detail: String(error.message || error) });
    }

    const applied = psql(['-f', join(dir, file)]);
    if (applied.status !== 0) {
      failures.push({ file, detail: (applied.stderr || applied.stdout || '').split('\\n').filter(Boolean).slice(0, 4).join(' | ') });
      continue;
    }
    ok += 1;

    const rollback = psql(['-f', rollbackCandidate.rollbackFile]);
    if (rollback.status !== 0) {
      failures.push({
        file: rollbackCandidate.rollbackFile,
        detail: (rollback.stderr || rollback.stdout || '').split('\\n').filter(Boolean).slice(0, 8).join(' | ')
      });
      continue;
    }

    try {
      assertIntentionalRollbackHardening(file);
      const after = schemaSnapshot();
      const beforeComparable = before === undefined ? undefined : normalizeRollbackSnapshot(before, file);
      const afterComparable = normalizeRollbackSnapshot(after, file);
      if (beforeComparable === undefined || afterComparable !== beforeComparable) {
        failures.push({
          file: rollbackCandidate.rollbackFile,
          detail: beforeComparable === undefined
            ? 'pre-rollback schema snapshot unavailable'
            : schemaDiffSummary(beforeComparable, afterComparable)
        });
      } else {
        rollbackChecks += 1;
      }
    } catch (error) {
      failures.push({ file: rollbackCandidate.rollbackFile, detail: String(error.message || error) });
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

// Exercise the final post-migration SECURITY DEFINER surface, not only the
// earlier PGlite workflow snapshot. The SQL test runs in this same disposable DB.
const licenseGuard = psql(['-f', 'supabase/tests/voucher_workflow_license_guard_real_pg.sql']);
if (licenseGuard.status !== 0) {
  failures.push({
    file: 'voucher workflow active-license RPC guard',
    detail: (licenseGuard.stderr || licenseGuard.stdout || '').split('\\n').filter(Boolean).slice(0, 8).join(' | ')
  });
} else {
  console.log('PASS: privileged accounting writes remain blocked after license expiry; read-only queue remains available.');
}

// Candidate foreign-key inventory from the fully replayed disposable PostgreSQL schema.
// Reject any NOT VALID FK and assert the fiscal-grace audit tenant FK is present.
const fkAudit = psql(['-tAc', `
  select coalesce(json_agg(json_build_object(
    'schema',n.nspname,
    'table',r.relname,
    'name',c.conname,
    'referenced',fn.nspname || '.' || fr.relname,
    'definition',pg_catalog.pg_get_constraintdef(c.oid),
    'validated',c.convalidated
  ) order by n.nspname,r.relname,c.conname)::text,'[]')
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_class r on r.oid=c.conrelid
    join pg_catalog.pg_namespace n on n.oid=r.relnamespace
    join pg_catalog.pg_class fr on fr.oid=c.confrelid
    join pg_catalog.pg_namespace fn on fn.oid=fr.relnamespace
   where c.contype='f' and n.nspname in ('public','private')
`]);
if (fkAudit.status !== 0) {
  failures.push({file:'candidate foreign-key inventory',detail:fkAudit.stderr || fkAudit.stdout || 'FK inventory query failed'});
} else {
  let fkRows=[];
  try { fkRows=JSON.parse((fkAudit.stdout || '[]').trim() || '[]'); }
  catch (error) { failures.push({file:'candidate foreign-key inventory',detail:'invalid JSON: '+String(error.message || error)}); }
  const unvalidated=fkRows.filter(fk=>fk.validated!==true);
  const graceOrgFk=fkRows.filter(fk=>fk.schema==='private'
    && fk.table==='finora_company_year_grace'
    && fk.name==='finora_company_year_grace_organization_fk'
    && fk.validated===true);
  console.log(`foreign_keys(public+private)=${fkRows.length} unvalidated=${unvalidated.length}`);
  for (const fk of fkRows) console.log(`FK_AUDIT ${fk.schema}.${fk.table}.${fk.name} -> ${fk.referenced} validated=${fk.validated} ${fk.definition}`);
  if (unvalidated.length) failures.push({file:'candidate foreign-key validation',detail:JSON.stringify(unvalidated)});
  if (graceOrgFk.length!==1) failures.push({file:'candidate foreign-key validation',detail:`expected one validated grace-ledger organization FK; found ${graceOrgFk.length}`});
}

// شمارش واقعی اثر مهاجرت‌ها، نه ادعای فایل‌ها.
const count = psql(['-tAc', `select count(*) from information_schema.tables where table_schema='public'`]);
const funcs = psql(['-tAc', `select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private')`]);

console.log(`migrations=${files.length} applied=${ok} failed=${failures.length} rollback_checks=${rollbackChecks}`);
console.log(`public tables=${(count.stdout || '').trim()} functions(public+private)=${(funcs.stdout || '').trim()}`);
for (const f of failures) console.log(`FAIL ${f.file}: ${f.detail}`);
for (const f of preflightFailures) console.log(`BLOCKED ${f.file}: ${f.detail}`);

if (failures.length || preflightFailures.length || rollbackChecks !== rollbackCandidates.length) {
  console.error(`\napply/rollback failures=${failures.length}; tracker preflight blockers=${preflightFailures.length}; rollback checks=${rollbackChecks}/${rollbackCandidates.length}. Raw psql success is not Supabase CLI tracker acceptance.`);
  process.exit(1);
}
console.log(`PASS: همهٔ مهاجرت‌ها اجرا شدند و هر ${rollbackChecks} rollback candidate به snapshot کامل schema/ACL قبلی برگشت.`);
