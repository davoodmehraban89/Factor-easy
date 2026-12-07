// گیت: آیا گاردهای مالی از مسیر *واقعی نوشتن کلاینت* اجرا می‌شوند؟
//
// چرا این فایل: تمام آزمون‌های قبلی مستقیم روی public.records می‌نوشتند. ولی
// کلاینت هرگز این کار را نمی‌کند — js/sync.js همیشه `finora_sync_records` را
// صدا می‌زند و آن RPC همیشه `insert ... on conflict do update` انجام می‌دهد.
// یعنی هر نوشتنِ کلاینت، حتی ویرایش یک رکورد موجود، از مسیر INSERT می‌گذرد.
// گاردی که فقط در UPDATE درست باشد، در تولید رفتار غلط دارد.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, installProfilesSchema, setSession} from './pgcompat.mjs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const SYNC = M('20260929083130_phase3_hardening_atomic_sync_and_ledger_guards.sql');
const SYNC_V2 = M('20261206150000_finora_sync_upsert_guard_compatible.sql');
const ENGINE = M('20261206000000_finora_atomic_posting_engine.sql');
const GUARD_V1 = M('20260929193348_posted_source_immutability_guard.sql');
const GUARD_V2 = M('20260929221754_iran_enterprise_financial_controls.sql');
const GUARD_V3 = M('20261206140000_finora_birth_not_posted.sql');
const CHEQUE = M('20261206030000_finora_cheque_lifecycle.sql');
const CHEQUE_GUARD = M('20261206120000_finora_cheque_status_guard.sql');

const U = '11111111-1111-1111-1111-111111111111';
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CO = 'CO-1';

const results = [];
let failures = 0;
let pendingErr = '';
process.on('uncaughtException', (e) => { pendingErr = String((e && e.message) || e); });
process.on('unhandledRejection', (e) => { pendingErr = String((e && e.message) || e); });

function record(id, title, ok, detail = '') {
  results.push({id, title, ok, detail});
  if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (detail ? '  [' + String(detail).slice(0, 90) + ']' : ''));
}
const msgOf = (e) => String((e && e.message) || e);
const codeOf = (e) => (msgOf(e).match(/FINORA_[A-Z_]+/) || msgOf(e).match(/authentication required|active license required/) || [''])[0];

let SHARED = null;
async function boot() {
  if (SHARED) return SHARED;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  await installProfilesSchema(db);
  await db.exec(SYNC);
  await db.exec(SYNC_V2);
  await db.exec(ENGINE);
  await db.exec(GUARD_V1);
  await db.exec(GUARD_V2);
  await db.exec(GUARD_V3);
  await db.exec(CHEQUE);
  await db.exec(CHEQUE_GUARD);
  SHARED = db;
  return db;
}
async function freshDb() {
  const db = await boot();
  await db.exec('truncate table public.records;');
  await db.exec('truncate table public.finora_cheque_events;');
  await db.query("insert into public.profiles(id,username,role,organization_id) values($1,'a','user',$2) on conflict (id) do nothing", [U, ORG]);
  await setSession(db, {uid: U, license: 'on'});
  return db;
}

// دقیقاً همان چیزی که js/sync.js می‌فرستد
const sync = (db, upserts, deletes = []) => db.query(
  'select public.finora_sync_records($1::jsonb, $2::jsonb)',
  [JSON.stringify(upserts), JSON.stringify(deletes)]);
const one = (collection, id, data) => ({collection, id, data: Object.assign({id}, data)});

async function attempt(fn) {
  pendingErr = '';
  try { await fn(); return {ok: true, code: ''}; }
  catch (e) { await new Promise((r) => setTimeout(r, 0)); return {ok: false, code: codeOf(e) || msgOf(e)}; }
}

async function main() {
  // SYNC-01: مسیر پایه — نوشتن پیش‌نویس از مسیر واقعی کلاینت
  {
    const db = await freshDb();
    const r = await attempt(() => sync(db, [one('invoices', 'I-1', {grandTotal: 100, accountingStatus: 'draft'})]));
    const n = await db.query("select count(*)::int c from public.records where id='I-1'");
    record('SYNC-01', 'نوشتن پیش‌نویس از مسیر واقعی کلاینت (finora_sync_records) کار می‌کند',
      r.ok && n.rows[0].c === 1, r.ok ? 'ok' : r.code);
  }

  // SYNC-02: گارد تولد از مسیر واقعی هم می‌گیرد
  {
    const db = await freshDb();
    const r = await attempt(() => sync(db, [one('invoices', 'I-2', {grandTotal: 100, accountingStatus: 'posted'})]));
    const n = await db.query("select count(*)::int c from public.records where id='I-2'");
    record('SYNC-02', 'رکورد مالی «قطعی» از مسیر کلاینت هم نمی‌تواند متولد شود',
      !r.ok && r.code.includes('FINORA_SOURCE_BORN_POSTED') && n.rows[0].c === 0, r.ok ? 'ACCEPTED — شکاف' : r.code);
  }

  // SYNC-03: ویرایش رکورد قطعی‌شده از مسیر کلاینت رد می‌شود
  {
    const db = await freshDb();
    await db.query(
      "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'invoices','I-3',$3::jsonb)",
      [U, ORG, JSON.stringify({id: 'I-3', grandTotal: 100, accountingStatus: 'posted', journalVoucherId: ''})]).catch(() => {});
    await db.exec('set session_replication_role = replica;');
    await db.query(
      "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'invoices','I-3b',$3::jsonb)",
      [U, ORG, JSON.stringify({id: 'I-3b', grandTotal: 100, accountingStatus: 'posted'})]);
    await db.exec('set session_replication_role = origin;');
    const r = await attempt(() => sync(db, [one('invoices', 'I-3b', {grandTotal: 9999, accountingStatus: 'posted'})]));
    const v = await db.query("select data->>'grandTotal' g from public.records where id='I-3b'");
    record('SYNC-03', 'ویرایش مبلغ رکورد قطعی از مسیر کلاینت رد می‌شود',
      !r.ok && v.rows[0].g === '100', r.ok ? 'ACCEPTED — شکاف' : r.code);
  }

  // SYNC-04 🔴 ارسال مجدد بی‌اثر (idempotent re-sync)
  // کلاینت همان داده را دوباره می‌فرستد (pullAll + diff). این باید مجاز باشد،
  // وگرنه هر همگام‌سازی بعد از قطعی‌شدن، خطا می‌دهد و کاربر فکر می‌کند برنامه خراب است.
  {
    const db = await freshDb();
    await db.exec('set session_replication_role = replica;');
    await db.query(
      "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'invoices','I-4',$3::jsonb)",
      [U, ORG, JSON.stringify({id: 'I-4', grandTotal: 100, accountingStatus: 'posted'})]);
    await db.exec('set session_replication_role = origin;');
    const r = await attempt(() => sync(db, [one('invoices', 'I-4', {grandTotal: 100, accountingStatus: 'posted'})]));
    record('SYNC-04', 'ارسال مجدد همان دادهٔ رکورد قطعی خطا نمی‌دهد (همگام‌سازی نمی‌شکند)',
      r.ok, r.ok ? 'ok' : r.code);
  }

  // SYNC-05: ویرایش پیش‌نویس از مسیر کلاینت آزاد است
  {
    const db = await freshDb();
    await sync(db, [one('invoices', 'I-5', {grandTotal: 100, accountingStatus: 'draft'})]);
    const r = await attempt(() => sync(db, [one('invoices', 'I-5', {grandTotal: 250, accountingStatus: 'draft'})]));
    const v = await db.query("select data->>'grandTotal' g from public.records where id='I-5'");
    record('SYNC-05', 'ویرایش پیش‌نویس از مسیر کلاینت آزاد است', r.ok && v.rows[0].g === '250', r.ok ? 'ok' : r.code);
  }

  // SYNC-06: حذف رکورد قطعی از مسیر کلاینت رد می‌شود
  {
    const db = await freshDb();
    await db.exec('set session_replication_role = replica;');
    await db.query(
      "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'invoices','I-6',$3::jsonb)",
      [U, ORG, JSON.stringify({id: 'I-6', grandTotal: 100, accountingStatus: 'posted'})]);
    await db.exec('set session_replication_role = origin;');
    const r = await attempt(() => sync(db, [], [{collection: 'invoices', id: 'I-6'}]));
    const n = await db.query("select count(*)::int c from public.records where id='I-6'");
    record('SYNC-06', 'حذف رکورد قطعی از مسیر کلاینت رد می‌شود', !r.ok && n.rows[0].c === 1, r.ok ? 'ACCEPTED — شکاف' : r.code);
  }

  // SYNC-07: گارد چرخهٔ چک از مسیر کلاینت هم می‌گیرد
  {
    const db = await freshDb();
    await sync(db, [one('cheques', 'CHQ-1', {direction: 'received', status: 'registered', amount: 500, sayad_id: '1'})]);
    const r = await attempt(() => sync(db, [one('cheques', 'CHQ-1', {direction: 'received', status: 'cleared', amount: 500, sayad_id: '1'})]));
    record('SYNC-07', 'تغییر وضعیت چک از مسیر کلاینت بدون رویداد رد می‌شود',
      !r.ok, r.ok ? 'ACCEPTED — شکاف' : r.code);
  }

  // SYNC-08: هیچ دسته‌ای نیمه‌کاره اعمال نمی‌شود (اتمی بودن)
  // اگر یک رکورد بد در دسته باشد، هیچ‌کدام نباید بنشیند — وگرنه پایگاه داده و
  // کلاینت از هم جدا می‌شوند و کاربر دادهٔ نیمه‌ثبت می‌بیند.
  {
    const db = await freshDb();
    const r = await attempt(() => sync(db, [
      one('invoices', 'I-8a', {grandTotal: 100, accountingStatus: 'draft'}),
      one('invoices', 'I-8b', {grandTotal: 200, accountingStatus: 'posted'}), // بد
      one('invoices', 'I-8c', {grandTotal: 300, accountingStatus: 'draft'}),
    ]));
    const n = await db.query("select count(*)::int c from public.records where id in ('I-8a','I-8b','I-8c')");
    record('SYNC-08', 'دستهٔ حاوی یک رکورد نامجاز، هیچ‌کدام را اعمال نمی‌کند (اتمی)',
      !r.ok && n.rows[0].c === 0, 'rows=' + n.rows[0].c);
  }

  // SYNC-09: کد خطا گمراه‌کننده نباشد — ارسال مجددِ رکورد قطعی نباید «تولد»
  // گزارش شود، چون رکورد از قبل وجود داشته است. کد اشتباه، عیب‌یابی کاربر را
  // به مسیر غلط می‌فرستد.
  {
    const db = await freshDb();
    await db.exec('set session_replication_role = replica;');
    await db.query(
      "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'invoices','I-9',$3::jsonb)",
      [U, ORG, JSON.stringify({id: 'I-9', grandTotal: 100, accountingStatus: 'posted'})]);
    await db.exec('set session_replication_role = origin;');
    const r = await attempt(() => sync(db, [one('invoices', 'I-9', {grandTotal: 555, accountingStatus: 'posted'})]));
    record('SYNC-09', 'ویرایش رکورد قطعیِ موجود، «تولد قطعی» گزارش نمی‌شود (کد خطای درست)',
      !r.ok && !/FINORA_SOURCE_BORN_POSTED/.test(r.code) && /FINORA_POST_WITH_EDITS|immutable/i.test(r.code), r.code);
  }

  // SYNC-10: بدون مجوز، هیچ نوشتنی انجام نمی‌شود (لایهٔ دسترسی از مسیر واقعی)
  {
    const db = await freshDb();
    await setSession(db, {uid: U, license: 'off'});
    const r = await attempt(() => sync(db, [one('invoices', 'I-10', {grandTotal: 100, accountingStatus: 'draft'})]));
    const n = await db.query("select count(*)::int c from public.records where id='I-10'");
    await setSession(db, {uid: U, license: 'on'});
    record('SYNC-10', 'بدون مجوز فعال، نوشتن از مسیر کلاینت ممکن نیست',
      !r.ok && n.rows[0].c === 0, r.ok ? 'ACCEPTED — شکاف' : r.code);
  }

  // The current sales client batches the existing source update with a new
  // posted voucher and its lines. On these repository migrations UPDATE runs
  // before INSERT, so the source cannot yet see the voucher; the RPC rolls back.
  // This is evidence of an integration dependency, not a test that production
  // has applied these migrations or a proposal to weaken the guards.
  {
    const db = await freshDb();
    const draft = {companyId: CO, grandTotal: 100, accountingStatus: 'draft', documentStatus: 'draft'};
    await sync(db, [one('invoices', 'I-11', draft)]);
    const result = await attempt(() => sync(db, [
      one('invoices', 'I-11', {...draft, accountingStatus: 'posted', documentStatus: 'posted', journalVoucherId: 'V-11'}),
      one('journalVouchers', 'V-11', {companyId: CO, sourceType: 'sale', sourceId: 'I-11', status: 'posted'}),
      one('journalLines', 'L-11', {companyId: CO, voucherId: 'V-11', debit: 100, credit: 0}),
      one('journalLines', 'L-12', {companyId: CO, voucherId: 'V-11', debit: 0, credit: 100}),
    ]));
    const rows = await db.query("select collection,id,data from public.records where id in ('I-11','V-11','L-11','L-12')");
    record('SYNC-11', 'فروش مرورگریِ دسته‌ای با گارد فعلی قبل از درج سند رد و تراکنش rollback می‌شود',
      !result.ok && result.code === 'FINORA_POSTED_WITHOUT_VOUCHER' && rows.rows.length === 1
        && rows.rows[0].data.accountingStatus === 'draft', result.code);
  }
  // Even with an existing posted voucher, documentPostedBy is outside the
  // immutable guard's allowed posting fields, whereas the invoice client adds it.
  {
    const db = await freshDb();
    const draft = {companyId: CO, grandTotal: 100, accountingStatus: 'draft', documentStatus: 'draft'};
    await sync(db, [one('invoices', 'I-12', draft)]);
    await sync(db, [one('journalVouchers', 'V-12', {companyId: CO, status: 'posted'})]);
    const result = await attempt(() => sync(db, [one('invoices', 'I-12', {...draft,
      accountingStatus: 'posted', documentStatus: 'posted', journalVoucherId: 'V-12', documentPostedBy: U})]));
    const rows = await db.query("select data from public.records where collection='invoices' and id='I-12'");
    record('SYNC-12', 'فرستادن documentPostedBy در قطعی‌سازی با گارد فعلی رد می‌شود',
      !result.ok && result.code === 'FINORA_POST_WITH_EDITS' && rows.rows[0].data.accountingStatus === 'draft', result.code);
  }
  // A posted voucher followed by new children is also blocked independently.
  {
    const db = await freshDb();
    const result = await attempt(() => sync(db, [
      one('journalVouchers', 'V-13', {companyId: CO, status: 'posted'}),
      one('journalLines', 'L-13', {companyId: CO, voucherId: 'V-13', debit: 100, credit: 0})]));
    const rows = await db.query("select id from public.records where id in ('V-13','L-13')");
    record('SYNC-13', 'درج آرتیکل پس از سند قطعی در همان دسته رد و rollback می‌شود',
      !result.ok && result.code === 'FINORA_POSTED_CHILDREN_IMMUTABLE' && rows.rows.length === 0, result.code);
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n================ SUMMARY ================');
  console.log(`TOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
  if (failed.length) failed.forEach((f) => console.log(' - ' + f.id));
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.log('HARNESS_ERROR: ' + msgOf(e)); process.exit(2); });
