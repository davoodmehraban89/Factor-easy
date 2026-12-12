// ============================================================================
// F02 روی PostgreSQL واقعی: دو نشست مستقل از خود سرور.
//
// چرا این پراب جدا از آزمون PGlite است: «حذف، سپس خواندن از نشست مستقلِ خود
// سرور» فقط با دو اتصال واقعی اثبات می‌شود. این پراب هیچ ارتباطی با محیط
// عملیاتی ندارد؛ روی پایگاه‌دادهٔ آزمایشی محلی (پورت ۵۴۳۳) کار می‌کند.
//
// استفاده:
//   FINORA_LOCAL_PG_PORT=5433 node scripts/f02-real-postgres-probe.mjs ownerKey
// خروجی: هر سنجه با PASS/FAIL، و در پایان SUMMARY.
// ============================================================================
import pg from 'pg';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, setSession} from '../supabase/tests/posting/pgcompat.mjs';

const PORT = Number(process.env.FINORA_LOCAL_PG_PORT || 5433);
const DB = process.env.FINORA_PROBE_DB || 'finora_f02_probe';
const OWNER = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
const ORG = '33333333-3333-3333-3333-333333333333';
const FY = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
const M = (f) => readFileSync(new URL('../supabase/migrations/' + f, import.meta.url), 'utf8');

const results = [];
let failures = 0;
const rec = (id, title, ok, detail = '') => {
  results.push({id, ok}); if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (detail ? '  [' + detail + ']' : ''));
};
const codeOf = (e) => (String(e && e.message || e).match(/FINORA_[A-Z_]+/) || [''])[0];

// سازگاری آزمون همان است که مخزن برای PGlite دارد؛ روی PG واقعی هم اجرا می‌شود.
const compatDb = (client) => ({
  exec: (sql) => client.query(sql),
  query: (sql, params) => client.query(sql, params),
});

async function connect() {
  const c = new pg.Client({host: '127.0.0.1', port: PORT, user: 'postgres', database: DB});
  await c.connect();
  return c;
}

async function main() {
  // پایگاه‌دادهٔ مخصوص پراب (تازه، تا سنجه‌ها تکرارپذیر باشند)
  const admin = new pg.Client({host: '127.0.0.1', port: PORT, user: 'postgres', database: 'postgres'});
  await admin.connect();
  await admin.query(`drop database if exists ${DB} with (force)`);
  await admin.query(`create database ${DB}`);
  await admin.end();

  const setup = await connect();
  // ترتیب مهم است: اول اسکیمای تازه، بعد سازگاری (که has_active_license می‌سازد).
  await setup.query('drop schema if exists public cascade; create schema public;');
  await installSupabaseCompat(compatDb(setup));            // نقش‌ها + auth.uid + license
  await installRecordsSchema(compatDb(setup));
  await installExistingRepoGuards(compatDb(setup));
  for (const f of ['20260929083130_phase3_hardening_atomic_sync_and_ledger_guards.sql',
                   '20261206000000_finora_atomic_posting_engine.sql',
                   '20261206140000_finora_birth_not_posted.sql',
                   '20261206160000_finora_posting_helper_privileges.sql',
                   '20261211000000_finora_server_audited_source_delete.sql']) {
    await setup.query(M(f));
  }
  await setup.query(`insert into public.records(owner_id,organization_id,collection,id,data) values
    ($1::uuid,$2::uuid,'companies','C1','{"name":"شرکت آزمون"}'::jsonb),
    ($1::uuid,$2::uuid,'fiscalYears','${FY}','{"status":"open"}'::jsonb),
    ($1::uuid,$2::uuid,'accounts','A1','{"companyId":"C1","postingAllowed":true,"active":true}'::jsonb),
    ($1::uuid,$2::uuid,'accounts','A2','{"companyId":"C1","postingAllowed":true,"active":true}'::jsonb)`, [OWNER, ORG]);
  await setup.query(`insert into public.records(owner_id,organization_id,collection,id,data) values
    ($1::uuid,$2::uuid,'invoices','I1','{"companyId":"C1","number":"S-1","grandTotal":100,"status":"draft","accountingStatus":"draft","journalVoucherId":"JV1"}'::jsonb),
    ($1::uuid,$2::uuid,'journalVouchers','JV1','{"companyId":"C1","fiscalYearId":"${FY}","number":"41","status":"draft","sourceType":"sale","sourceId":"I1","sourceVersion":1}'::jsonb),
    ($1::uuid,$2::uuid,'journalLines','JV1-L1','{"voucherId":"JV1","accountId":"A1","debit":100,"credit":0}'::jsonb),
    ($1::uuid,$2::uuid,'journalLines','JV1-L2','{"voucherId":"JV1","accountId":"A2","debit":0,"credit":100}'::jsonb)`,
    [OWNER, ORG]);

  // ------------------------------------------------------------------ نشست ۱: مجاز
  const s1 = await connect();
  await setSession(compatDb(s1), {uid: OWNER});
  const del = await s1.query(`select public.finora_delete_source_with_dependents('invoices','I1','C1') as out`);
  const out = del.rows[0].out;
  rec('F02-PG1', 'حذف در نشست مجاز انجام شد', out.ok === true && out.audit.action === 'delete', JSON.stringify(out.removed));

  // ------------------------------------------------------------------ نشست ۲: غیرمجاز (قبل از حذف بررسی می‌شود)
  const s0 = await connect();
  await setSession(compatDb(s0), {uid: OTHER});
  // رکورد را برمی‌گردانیم تا ردِ مجوز را روی یک رکورد موجود بسنجیم
  await s1.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values ($1::uuid,$2::uuid,'invoices','I2','{"companyId":"C1","number":"S-2","status":"draft","accountingStatus":"draft"}'::jsonb)`, [OWNER, ORG]);
  let deniedCode = '';
  try { await s0.query(`select public.finora_delete_source_with_dependents('invoices','I2','C1')`); }
  catch (e) { deniedCode = codeOf(e); }
  const stillI2 = await s1.query(`select count(*)::int n from public.records where collection='invoices' and id='I2'`);
  rec('F02-PG2', 'نشست غیرمجاز رد شد و رکورد سرِ جایش است',
    deniedCode === 'FINORA_SOURCE_NOT_FOUND' && stillI2.rows[0].n === 1, 'code=' + deniedCode);

  // ------------------------------------------------------------------ خواندن از خود سرور
  const verify = await connect();
  const state = await verify.query(`select
    (select count(*)::int from public.records where collection='invoices' and id='I1') inv,
    (select count(*)::int from public.records where collection='journalVouchers' and id='JV1') jv,
    (select count(*)::int from public.records where collection='journalLines' and data->>'voucherId'='JV1') jl,
    (select count(*)::int from public.records where collection='phase5Audit' and data->>'entityId'='I1' and data->>'action'='delete') aud`);
  const v = state.rows[0];
  rec('F02-PG3', 'منبع، سند و ردیف‌های وابسته طبق قرارداد حذف شده‌اند',
    v.inv === 0 && v.jv === 0 && v.jl === 0, JSON.stringify(v));
  rec('F02-PG4', 'سابقهٔ حسابرسی دقیقاً یک‌بار مانده است', v.aud === 1, 'aud=' + v.aud);

  // تکراری در نشست سوم: همان نتیجه، بدون رکورد دوم
  const s3 = await connect();
  await setSession(compatDb(s3), {uid: OWNER});
  const again = await s3.query(`select public.finora_delete_source_with_dependents('invoices','I1','C1') as out`);
  const aud2 = await verify.query(`select count(*)::int n from public.records where collection='phase5Audit'`);
  rec('F02-PG5', 'تکرار در نشست دیگر: idempotent و بدون رکورد حسابرسی دوم',
    again.rows[0].out.idempotent === true && aud2.rows[0].n === 1, 'audit=' + aud2.rows[0].n);

  for (const c of [s0, s1, s3, setup, verify]) await c.end();
  console.log('\n================ SUMMARY ================');
  console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
  console.log('دامنه: PostgreSQL 16 واقعی، سه نشست مستقل، خواندن نتیجه از خود سرور.');
  if (failures) process.exitCode = 1;
}

main().catch((e) => { console.error('FAIL  ' + (e && e.message || e)); process.exitCode = 1; });
