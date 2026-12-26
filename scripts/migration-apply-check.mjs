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

const rollbackCandidates = [
  {
    migration: '20261216210000_finora_voucher_workflow_hardening.sql',
    rollbackFile: 'supabase/rollback/20261216210000_finora_voucher_workflow_hardening.rollback.sql'
  },
  {
    migration: '20261222020000_finora_reverse_transition_guard.sql',
    rollbackFile: 'supabase/rollback/20261222020000_finora_reverse_transition_guard.rollback.sql'
  }
];
const rollbackNames = new Set(readdirSync('supabase/rollback'));
const snapshotSql = `
with target(sig,compare_acl) as (values
 ('public.finora_voucher_transition(text,text,text)',false),
 ('public.finora_guard_posted_journal()',true),
 ('public.finora_voucher_queue(uuid,text,text)',true),
 ('public.finora_voucher_queue(uuid,uuid,text,text)',true),
 ('public.finora_voucher_delete(text,text)',false),
 ('public.finora_voucher_return_to_draft(text,text)',false),
 ('public.finora_voucher_direct_delete(text,text)',false),
 ('public.finora_reset_linked_source(text,text,uuid,uuid)',true),
 ('public.finora_post_event(jsonb)',true),
 ('public.finora_voucher_write_guard()',true),
 ('public.finora_cheque_transition(text,text,text)',false),
 ('public.finora_official_date_guard()',false),
 ('public.finora_reopen_all_posted(uuid,boolean,text,text)',true),
 ('public.finora_test_mode_set(uuid,text,boolean,text)',true),
 ('public.finora_post_reversal_event(text,uuid,uuid,text)',true),
 ('public.finora_voucher_assign_final_number_for(text,uuid,uuid)',true),
 ('public.finora_assert_numbering_installed()',false),
 ('public.finora_require_org_owner(uuid,text)',true),
 ('public.finora_reopen_plan(uuid)',true),
 ('public.finora_reopen_verify(uuid)',true),
 ('public.finora_test_mode_enabled(uuid,text)',true),
 ('public.finora_require_test_mode(uuid,text,text)',true),
 ('private.finora_post_event_finalize(text,uuid,text,numeric,numeric)',true),
 ('public.finora_stock_move(jsonb)',true)
),
resolved as (
  select t.sig,t.compare_acl,p.oid,p.proowner,p.proacl
    from target t
    left join pg_catalog.pg_proc p
      on p.oid=pg_catalog.to_regprocedure(t.sig)::oid
)
select string_agg(
  sig || chr(31) ||
  coalesce(pg_catalog.pg_get_functiondef(oid),'MISSING') || chr(31) ||
  case when oid is null then 'MISSING'
       when not compare_acl then 'INTENTIONALLY_TIGHTENED'
       else coalesce((
         select string_agg(
           a.grantee::text || ':' || a.grantor::text || ':' ||
           a.privilege_type || ':' || a.is_grantable::text,
           ',' order by a.grantee,a.grantor,a.privilege_type,a.is_grantable
         )
         from pg_catalog.aclexplode(
           coalesce(proacl,pg_catalog.acldefault('f',proowner))
         ) a
       ),'')
  end,
  chr(30) order by sig
) from resolved
`;

function functionSnapshot() {
  const result = psql(['-tAc', snapshotSql]);
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || 'function snapshot failed');
  }
  return (result.stdout || '').trim();
}

function parseFunctionSnapshot(snapshot) {
  return new Map((snapshot || '').split('\x1e').filter(Boolean).map((part) => {
    const separator = part.indexOf('\x1f');
    if (separator < 0) return [part, '<missing snapshot separator>'];
    return [part.slice(0, separator), part.slice(separator + 1)];
  }));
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

    const rollback = psql(['-f', rollbackCandidate.rollbackFile]);
    if (rollback.status !== 0) {
      failures.push({
        file: rollbackCandidate.rollbackFile,
        detail: (rollback.stderr || rollback.stdout || '').split('\\n').filter(Boolean).slice(0, 8).join(' | ')
      });
      continue;
    }

    try {
      const after = functionSnapshot();
      if (before === undefined || after !== before) {
        const beforeParts = parseFunctionSnapshot(before);
        const afterParts = parseFunctionSnapshot(after);
        const changed = [...new Set([...beforeParts.keys(), ...afterParts.keys()])]
          .filter(sig => beforeParts.get(sig) !== afterParts.get(sig))
          .map(sig => {
            const beforeValue = beforeParts.get(sig) || '';
            const afterValue = afterParts.get(sig) || '';
            const [beforeDef, beforeAcl] = beforeValue.split('\x1f');
            const [afterDef, afterAcl] = afterValue.split('\x1f');
            const parts = [];
            if (beforeDef !== afterDef) parts.push('definition');
            if (beforeAcl !== afterAcl) parts.push('ACL');
            return sig + ' (' + (parts.join('+') || 'unknown') + ')';
          });
        failures.push({
          file: rollbackCandidate.rollbackFile,
          detail: 'rollback function-definition/ACL mismatch: ' + changed.slice(0, 12).join(', ')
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
console.log('PASS: همهٔ مهاجرت‌ها اجرا شدند و هر دو rollback candidate روی پایگاه‌دادهٔ دورریختنی دقیقاً به snapshot قبلی برگشتند.');
