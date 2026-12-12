// ============================================================================
// F03 (بند ۶، مسیر ویرایش) — «مرجع تصمیم» در ویرایش پیش‌نویس سند منبع.
//
// مسیر ثبت گارد داشت ولی مسیر ویرایش آرتیکل را مستقیم از کلاینت می‌گرفت؛ یعنی
// می‌شد با ویرایش، همان حسابی را در سند نشاند که ثبت اجازه نمی‌داد. این گیت
// ثابت می‌کند گاردها روی مسیر ویرایش هم فعالند و هر رد شدن، هیچ رکوردی را
// تغییر نمی‌دهد (نه آرتیکل، نه سند، نه نسخهٔ منبع).
// ============================================================================
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, installProfilesSchema, setSession} from './pgcompat.mjs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const MIGS = [
  '20260929083130_phase3_hardening_atomic_sync_and_ledger_guards.sql',
  '20261206150000_finora_sync_upsert_guard_compatible.sql',
  '20261206000000_finora_atomic_posting_engine.sql',
  '20260929193348_posted_source_immutability_guard.sql',
  '20260929221754_iran_enterprise_financial_controls.sql',
  '20261206140000_finora_birth_not_posted.sql',
  '20261206160000_finora_posting_helper_privileges.sql',
  '20261206170000_finora_post_source_event.sql',
  '20261206190000_finora_source_event_draft_lifecycle.sql',
  '20261211020000_finora_post_event_posting_contract.sql',
  '20261211030000_finora_update_event_posting_contract.sql',
].map(M);

const U = '11111111-1111-1111-1111-111111111111';
const FY = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

const results = [];
let failures = 0;
function record(id, title, ok, detail = '') {
  results.push({id, title, ok}); if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (detail ? '  [' + String(detail).slice(0, 120) + ']' : ''));
}
const msgOf = (e) => String((e && e.message) || e);
const codeOf = (e) => (msgOf(e).match(/FINORA_[A-Z_]+/) || [''])[0];
async function attempt(fn) {
  try { return {ok: true, value: await fn()}; } catch (e) { return {ok: false, code: codeOf(e), message: msgOf(e)}; }
}

async function fresh() {
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  await installProfilesSchema(db);
  for (const m of MIGS) await db.exec(m);
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,collection,id,data) values
    ($1,'companies','C1','{}'::jsonb),
    ($1,'fiscalYears',$2,'{"status":"open"}'::jsonb),
    ($1,'accounts','A1','{"companyId":"C1","postingAllowed":true}'::jsonb),
    ($1,'accounts','A2','{"companyId":"C1","postingAllowed":true}'::jsonb),
    ($1,'accounts','A9','{"companyId":"C1","postingAllowed":true}'::jsonb),
    ($1,'postingProfiles','PP1','{"companyId":"C1","kind":"sale","debitAccountId":"A1","creditAccountId":"A2","active":true}'::jsonb),
    ($1,'invoices','I1','{"companyId":"C1","grandTotal":100,"accountingStatus":"draft","accountingVersion":1,"journalVoucherId":"JV1"}'::jsonb),
    ($1,'journalVouchers','JV1','{"companyId":"C1","status":"draft","number":"7","sourceType":"sale","sourceId":"I1","totalDebit":100,"totalCredit":100}'::jsonb),
    ($1,'journalLines','L1','{"companyId":"C1","voucherId":"JV1","lineNo":1,"accountId":"A1","debit":100,"credit":0}'::jsonb),
    ($1,'journalLines','L2','{"companyId":"C1","voucherId":"JV1","lineNo":2,"accountId":"A2","debit":0,"credit":100}'::jsonb)`,
    [U, FY]);
  await db.exec('set session_replication_role = origin;');
  await setSession(db, {uid: U, license: 'on'});
  return db;
}

const ev = (over = {}) => ({
  companyId: 'C1', postingKind: 'sale', voucherType: 'sale',
  sourceCollection: 'invoices', sourceId: 'I1', sourceVersion: 1, voucherId: 'JV1',
  date: '1405/01/01', description: 'ویرایش فروش',
  lines: [{accountId: 'A1', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 100}],
  sourceData: {},
  ...over,
});
const update = (db, p) => db.query('select public.finora_update_source_event($1::jsonb) as r', [JSON.stringify(p)]).then((x) => x.rows[0].r);
const linesOf = async (db) => (await db.query(`select id, data->>'accountId' a, (data->>'debit')::numeric d from public.records where collection='journalLines' order by id`)).rows;
const versionOf = async (db) => (await db.query(`select (data->>'accountingVersion')::int v from public.records where id='I1'`)).rows[0].v;

async function main() {
  // ---------------------------------------------------------------- U1 ویرایش سالم
  {
    const db = await fresh();
    const r = await attempt(() => update(db, ev({lines: [{accountId: 'A1', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 100}], description: 'توصیف تازه'})));
    const v = await versionOf(db);
    record('F03-U1', 'ویرایش سازگار با پروفایل انجام و نسخهٔ منبع یک واحد بالا می‌رود',
      r.ok && r.value.ok === true && v === 2, r.code || ('v=' + v));
  }

  // ---------------------------------------------------------------- U2 حساب بیرون از پروفایل
  {
    const db = await fresh();
    const before = await linesOf(db);
    const r = await attempt(() => update(db, ev({lines: [{accountId: 'A9', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 100}]})));
    const after = await linesOf(db);
    record('F03-U2', 'ویرایش با حساب بیرون از پروفایل رد می‌شود و آرتیکل‌ها دست‌نخورده می‌مانند',
      !r.ok && r.code === 'FINORA_ACCOUNT_NOT_IN_PROFILE' && JSON.stringify(before) === JSON.stringify(after)
      && await versionOf(db) === 1, r.code || 'ACCEPTED — شکاف');
  }

  // ---------------------------------------------------------------- U3 مبلغ از منبع جدا
  {
    const db = await fresh();
    const r = await attempt(() => update(db, ev({lines: [{accountId: 'A1', debit: 40, credit: 0}, {accountId: 'A2', debit: 0, credit: 40}]})));
    record('F03-U3', 'جمع سند بی‌ارتباط با مبلغ منبع رد می‌شود (FINORA_AMOUNT_NOT_AUTHORITATIVE)',
      !r.ok && r.code === 'FINORA_AMOUNT_NOT_AUTHORITATIVE' && await versionOf(db) === 1, r.code || 'ACCEPTED — شکاف');
  }

  // ---------------------------------------------------------------- U4 ویرایش مبلغ منبع + سند با هم
  {
    const db = await fresh();
    const r = await attempt(() => update(db, ev({
      sourceData: {grandTotal: 250},
      lines: [{accountId: 'A1', debit: 250, credit: 0}, {accountId: 'A2', debit: 0, credit: 250}],
    })));
    const inv = (await db.query(`select data from public.records where id='I1'`)).rows[0].data;
    record('F03-U4', 'افزایش مبلغ منبع و سند در همان تراکنش پذیرفته می‌شود',
      r.ok && Number(inv.grandTotal) === 250, r.code || ('grandTotal=' + inv.grandTotal));
  }
  {
    const db = await fresh();
    const r = await attempt(() => update(db, ev({
      sourceData: {grandTotal: 250},
      lines: [{accountId: 'A1', debit: 100, credit: 0}, {accountId: 'A2', debit: 0, credit: 100}],
    })));
    const inv = (await db.query(`select data from public.records where id='I1'`)).rows[0].data;
    record('F03-U4b', 'مبلغ منبع تازه با سند قدیم نمی‌نشیند ⇒ رد و منبع دست‌نخورده',
      !r.ok && r.code === 'FINORA_AMOUNT_NOT_AUTHORITATIVE' && Number(inv.grandTotal) === 100,
      r.code || ('grandTotal=' + inv.grandTotal));
  }

  // ---------------------------------------------------------------- U5 بی‌نوع / نبود پروفایل
  {
    const db = await fresh();
    const e = ev(); delete e.postingKind; delete e.voucherType;
    const r = await attempt(() => update(db, e));
    record('F03-U5', 'ویرایش بی‌نوع ⇒ FINORA_POSTING_KIND_REQUIRED',
      !r.ok && r.code === 'FINORA_POSTING_KIND_REQUIRED', r.code || 'ACCEPTED — شکاف');
  }
  {
    const db = await fresh();
    await db.query(`update public.records set data = data || '{"active":false}'::jsonb where id='PP1'`);
    const r = await attempt(() => update(db, ev()));
    record('F03-U5b', 'پروفایل غیرفعال ⇒ ویرایش رد می‌شود (نه حدس)',
      !r.ok && r.code === 'FINORA_POSTING_PROFILE_MISSING' && await versionOf(db) === 1, r.code || 'ACCEPTED — شکاف');
  }

  // ---------------------------------------------------------------- U6 دو پروفایل فعال
  {
    const db = await fresh();
    await db.query(`insert into public.records(owner_id,collection,id,data) values($1,'postingProfiles','PP2','{"companyId":"C1","kind":"sale","debitAccountId":"A2","creditAccountId":"A1","active":true}'::jsonb)`, [U]);
    const r = await attempt(() => update(db, ev()));
    record('F03-U6', 'دو پروفایل فعال ⇒ FINORA_POSTING_PROFILE_AMBIGUOUS و صفر نوشتن',
      !r.ok && r.code === 'FINORA_POSTING_PROFILE_AMBIGUOUS' && await versionOf(db) === 1, r.code || 'ACCEPTED — شکاف');
  }

  // ---------------------------------------------------------------- U7 تعارض نسخه پیش از هر نوشتن
  {
    const db = await fresh();
    const r = await attempt(() => update(db, ev({sourceVersion: 5})));
    record('F03-U7', 'تعارض نسخه همچنان صریح است و چیزی نمی‌نویسد',
      !r.ok && r.code === 'FINORA_VERSION_CONFLICT' && await versionOf(db) === 1, r.code || 'ACCEPTED — شکاف');
  }

  // ---------------------------------------------------------------- U8 سند posted
  {
    const db = await fresh();
    await db.query(`update public.records set data = data || '{"status":"posted"}'::jsonb where id='JV1'`);
    const r = await attempt(() => update(db, ev()));
    record('F03-U8', 'ویرایش سند قطعی‌شده رد می‌شود (تاریخچه دست‌نخورده)',
      !r.ok && r.code === 'FINORA_SOURCE_LINK_NOT_DRAFT', r.code || 'ACCEPTED — شکاف');
  }

  console.log('\n================ SUMMARY ================');
  console.log(`TOTAL ${results.length} | PASS ${results.length - failures} | FAIL ${failures}`);
  console.log('دامنه: PGlite با مهاجرت‌های مخزن؛ مسیر زمان اجرای finora_update_source_event.');
  if (failures) process.exitCode = 1;
}
main().catch((e) => { console.error('FAIL  اجرای گیت شکست خورد: ' + msgOf(e)); process.exitCode = 1; });
