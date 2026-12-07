// گیت حسابرسی یکپارچگی منبع/سند/آرتیکل (مهاجرت پیشنهادی 20261206180000).
//
// هدف: پیش از هر قطعی‌سازی سرورمحور یا مهاجرت، ناسازگاری موجود داده *قابل
// اندازه‌گیری* باشد — بدون نوشتن، بدون اصلاح تاریخچه.
//
// دامنه: PGlite با مهاجرت‌های مخزن. این آزمون نه Supabase است و نه شاهد RLS واقعی؛
// وضعیت امنیتی تابع (SECURITY INVOKER) از کاتالوگ همان پایگاه سنجیده می‌شود.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, setSession} from './pgcompat.mjs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const SYNC = M('20260929083130_phase3_hardening_atomic_sync_and_ledger_guards.sql');
const ENGINE = M('20261206000000_finora_atomic_posting_engine.sql');
const GUARD_V1 = M('20260929193348_posted_source_immutability_guard.sql');
const GUARD_V2 = M('20260929221754_iran_enterprise_financial_controls.sql');
const GUARD_V3 = M('20261206140000_finora_birth_not_posted.sql');
const AUDIT = M('20261206180000_finora_ledger_integrity_audit.sql');

const U = '11111111-1111-1111-1111-111111111111';
const FY = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

const results = [];
let failures = 0;
function record(id, title, ok, detail = '') {
  results.push({id, title, ok});
  if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (detail ? '  [' + String(detail).slice(0, 110) + ']' : ''));
}

let SHARED = null;
async function boot() {
  if (SHARED) return SHARED;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  for (const migration of [SYNC, ENGINE, GUARD_V1, GUARD_V2, GUARD_V3, AUDIT]) await db.exec(migration);
  SHARED = db;
  return db;
}

async function freshDb() {
  const db = await boot();
  await db.exec('set session_replication_role = replica;');
  await db.exec('delete from public.records;');
  await db.exec('set session_replication_role = origin;');
  await setSession(db, {uid: U, license: 'on'});
  return db;
}

const findings = async (db) => (await db.query('select code, record_id from public.finora_ledger_integrity_findings() order by 1')).rows
  .map((r) => r.code + '|' + r.record_id);
const count = async (db) => (await db.query('select count(*)::int c from public.records')).rows[0].c;

// دادهٔ سالم: سند قطعی متوازن، منبع posted و پیوندخورده با ممیزی
async function seedConsistent(db) {
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,collection,id,data) values
    ($1,'invoices','S1','{"companyId":"C1","grandTotal":100,"accountingStatus":"posted","journalVoucherId":"JV-OK"}'::jsonb),
    ($1,'journalVouchers','JV-OK','{"companyId":"C1","fiscalYearId":"${FY}","number":"5","status":"posted","sourceType":"sale","sourceId":"S1","totalDebit":100,"totalCredit":100,"postingEngine":"finora_post_event/v1"}'::jsonb),
    ($1,'journalLines','L1','{"companyId":"C1","voucherId":"JV-OK","lineNo":1,"accountId":"A1","debit":100,"credit":0}'::jsonb),
    ($1,'journalLines','L2','{"companyId":"C1","voucherId":"JV-OK","lineNo":2,"accountId":"A2","debit":0,"credit":100}'::jsonb),
    ($1,'enterpriseAudit','E1','{"entity":"journalVoucher","entityId":"JV-OK","action":"post"}'::jsonb)`, [U]);
  await db.exec('set session_replication_role = origin;');
}

async function seedLegacy(db) {
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,collection,id,data) values
    ($1,'invoices','B1','{"companyId":"C1","grandTotal":10,"accountingStatus":"posted"}'::jsonb),
    ($1,'invoices','B2','{"companyId":"C1","grandTotal":10,"accountingStatus":"draft","journalVoucherId":"JV-ORPHAN"}'::jsonb),
    ($1,'invoices','B3','{"companyId":"C1","grandTotal":10,"accountingStatus":"draft","journalVoucherId":"JV-D1"}'::jsonb),
    ($1,'journalVouchers','JV-D1','{"companyId":"C1","fiscalYearId":"${FY}","number":"77","status":"posted","sourceType":"sale","sourceId":"B3","totalDebit":10,"totalCredit":10,"postingEngine":"legacy"}'::jsonb),
    ($1,'journalLines','D1','{"companyId":"C1","voucherId":"JV-D1","lineNo":1,"accountId":"A1","debit":10,"credit":0}'::jsonb),
    ($1,'journalLines','D2','{"companyId":"C2","voucherId":"JV-D1","lineNo":2,"accountId":"A2","debit":0,"credit":10}'::jsonb)`, [U]);
  await db.exec('set session_replication_role = origin;');
}

async function main() {
  // LIA-01: دادهٔ سالم هیچ یافته‌ای تولید نمی‌کند (بدون مثبت کاذب)
  {
    const db = await freshDb();
    await seedConsistent(db);
    const list = await findings(db);
    record('LIA-01', 'سند متوازن با منبع پیوندخورده و ممیزی هیچ یافته‌ای ندارد', list.length === 0, list.join(','));
  }

  // LIA-02: ناسازگاری‌های واقعی F01/F02 با کد و شناسهٔ رکورد گزارش می‌شوند
  {
    const db = await freshDb();
    await seedConsistent(db);
    await seedLegacy(db);
    const list = await findings(db);
    const expected = ['SOURCE_POSTED_WITHOUT_LINK|B1', 'SOURCE_LINK_INVALID|B2', 'SOURCE_LINKED_BUT_DRAFT|B3',
      'VOUCHER_LINE_COMPANY_MISMATCH|JV-D1', 'VOUCHER_AUDIT_MISSING|JV-D1'];
    const missing = expected.filter((e) => !list.includes(e));
    record('LIA-02', 'منبع posted بی‌پیوند، پیوند نامعتبر، پیوند به سند draft، اختلاف شرکت و نبود ممیزی گزارش می‌شوند',
      missing.length === 0, missing.join(',') || list.length + ' findings');
    const allowed = new Set(['SOURCE_POSTED_WITHOUT_LINK', 'SOURCE_LINK_INVALID', 'SOURCE_LINKED_BUT_DRAFT',
      'VOUCHER_LINE_COMPANY_MISMATCH', 'VOUCHER_AUDIT_MISSING', 'VOUCHER_WITHOUT_LINES',
      'VOUCHER_LINES_UNBALANCED', 'VOUCHER_LINE_SUM_MISMATCH', 'VOUCHER_NUMBER_DUPLICATE']);
    const unknown = [...new Set(list.map((l) => l.split('|')[0]))].filter((c) => !allowed.has(c));
    record('LIA-03', 'هیچ کد خارج از قرارداد مستند گزارش نمی‌شود', unknown.length === 0, unknown.join(','));
  }

  // LIA-04: سند بی‌آرتیکل/ناتوازن/جمع ناسازگار
  {
    const db = await freshDb();
    await db.exec('set session_replication_role = replica;');
    await db.query(`insert into public.records(owner_id,collection,id,data) values
      ($1,'journalVouchers','JV-EMPTY','{"companyId":"C1","fiscalYearId":"${FY}","number":"8","status":"posted","totalDebit":0,"totalCredit":0}'::jsonb),
      ($1,'journalVouchers','JV-ONE','{"companyId":"C1","fiscalYearId":"${FY}","number":"9","status":"posted","totalDebit":10,"totalCredit":10}'::jsonb),
      ($1,'journalLines','O1','{"companyId":"C1","voucherId":"JV-ONE","lineNo":1,"accountId":"A1","debit":10,"credit":0}'::jsonb)`, [U]);
    await db.exec('set session_replication_role = origin;');
    const list = await findings(db);
    record('LIA-04', 'سند بدون آرتیکل و سند تک‌آرتیکل گزارش می‌شوند',
      list.includes('VOUCHER_WITHOUT_LINES|JV-EMPTY') && list.includes('VOUCHER_WITHOUT_LINES|JV-ONE'),
      list.join(','));
  }

  // LIA-05: ممیزی هیچ چیزی نمی‌نویسد
  {
    const db = await freshDb();
    await seedConsistent(db);
    const before = await count(db);
    const stampsBefore = (await db.query('select sum(extract(epoch from updated_at)) s from public.records')).rows[0].s;
    await findings(db);
    const after = await count(db);
    const stampsAfter = (await db.query('select sum(extract(epoch from updated_at)) s from public.records')).rows[0].s;
    record('LIA-05', 'حسابرسی هیچ رکوردی نمی‌نویسد و updated_at را تغییر نمی‌دهد',
      before === after && String(stampsBefore) === String(stampsAfter), `${before}->${after}`);
  }

  // LIA-06: تابع SECURITY INVOKER است (RLS و مالکیت دور زده نمی‌شود)
  {
    const db = await freshDb();
    const row = (await db.query("select prosecdef, proconfig from pg_proc where proname='finora_ledger_integrity_findings'")).rows[0];
    record('LIA-06', 'حسابرسی SECURITY INVOKER است، نه DEFINER',
      row && row.prosecdef === false, row ? 'prosecdef=' + row.prosecdef : 'missing');
  }

  // LIA-07: دسترسی anon سلب شده و authenticated مجاز است
  {
    const db = await freshDb();
    const acl = (await db.query("select coalesce(array_to_string(proacl,' '),'<default>') a from pg_proc where proname='finora_ledger_integrity_findings'")).rows[0].a;
    record('LIA-07', 'اجرا فقط برای authenticated است و anon/public سلب شده',
      /authenticated=X/.test(acl) && !/(^| )anon=X/.test(acl) && !/(^| )=X\//.test(acl), acl);
  }

  // LIA-08: وجود حسابرسی، گاردهای عدم‌تغییرپذیری را تضعیف نمی‌کند
  {
    const db = await freshDb();
    await seedConsistent(db);
    let blocked = false;
    try { await db.query("update public.records set data=data||'{\"grandTotal\":999}'::jsonb where collection='invoices' and id='S1'"); }
    catch (e) { blocked = /immutable/.test(String(e.message || e)); }
    record('LIA-08', 'ویرایش منبع قطعی همچنان رد می‌شود', blocked);
  }

  console.log('\n================ SUMMARY ================');
  console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
  console.log('دامنه: PGlite با مهاجرت‌های مخزن؛ شاهد هم‌زمانی/RLS واقعی نیست.');
  if (failures) process.exitCode = 1;
}

main().catch((e) => {
  console.error('FAIL  اجرای گیت شکست خورد: ' + String((e && e.message) || e));
  process.exitCode = 1;
});
