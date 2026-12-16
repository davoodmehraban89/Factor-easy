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
const failures = [];
for (const file of files) {
  const r = psql(['-f', join(dir, file)]);
  if (r.status === 0) { ok += 1; continue; }
  failures.push({ file, detail: (r.stderr || r.stdout || '').split('\n').filter(Boolean).slice(0, 4).join(' | ') });
}

// شمارش واقعی اثر مهاجرت‌ها، نه ادعای فایل‌ها.
const count = psql(['-tAc', `select count(*) from information_schema.tables where table_schema='public'`]);
const funcs = psql(['-tAc', `select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private')`]);

console.log(`migrations=${files.length} applied=${ok} failed=${failures.length}`);
console.log(`public tables=${(count.stdout || '').trim()} functions(public+private)=${(funcs.stdout || '').trim()}`);
for (const f of failures) console.log(`FAIL ${f.file}: ${f.detail}`);

if (failures.length) {
  console.error(`\n${failures.length} مهاجرت روی پایگاه‌دادهٔ خالی اجرا نمی‌شود: یک نصب تازهٔ Supabase با همین ترتیب شکست می‌خورد.`);
  process.exit(1);
}
console.log('PASS: همهٔ مهاجرت‌ها به ترتیب روی پایگاه‌دادهٔ خالی و دورریختنی اجرا شدند.');
