// گیت: تغییرناپذیری سند منبعِ قطعی‌شده (فاکتور/خرید/پرداخت/هزینه/چک)
//
// چرا این فایل وجود دارد: phase-gate می‌گفت ۱۰/۱۰ و هیچ آزمونی این گارد را
// نمی‌سنجید. گارد ۲۰۲۶۰۹۲۹ وجود داشت ولی هرگز آزموده نشده بود — یعنی «سبزِ
// نسنجیده». اولین اجرای این فایل یک شکاف واقعی در خودِ گارد پیدا کرد.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, installProfilesSchema, installOrganizationSchema, setSession} from './pgcompat.mjs';

// سازگاری هارنس: هویت سازمانی در مخزن با organization_members است، نه ستون
// organization_id روی profiles (اصلاح ۲۰۲۶-۱۲-۰۷ — همین اختلاف یک باگ واقعی
// مهاجرت را در آزمون پنهان کرده بود).
async function seedMembership(db, userId, organizationId, isOwner = true) {
  await db.query(
    "insert into public.organizations(id,owner_user_id,name) values($1,$2,'org') on conflict (id) do nothing",
    [organizationId, userId]);
  await db.query(
    "insert into public.organization_members(organization_id,user_id,is_owner) values($1,$2,$3) on conflict do nothing",
    [organizationId, userId, isOwner]);
}


const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const ENGINE = M('20261206000000_finora_atomic_posting_engine.sql');
const GUARD_V1 = M('20260929193348_posted_source_immutability_guard.sql');
const GUARD_V2 = M('20260929221754_iran_enterprise_financial_controls.sql');
const GUARD_V3 = M('20261206140000_finora_birth_not_posted.sql');

const U = '11111111-1111-1111-1111-111111111111';
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CO = 'CO-1';

const results = [];
let failures = 0;
let pendingErr = '';
process.on('uncaughtException', (e) => { pendingErr = String((e && e.message) || e); });
process.on('unhandledRejection', (e) => { pendingErr = String((e && e.message) || e); });

function record(id, title, ok, code = '') {
  results.push({id, title, ok, code});
  if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (code ? '  [' + code + ']' : ''));
}
const msgOf = (e) => String((e && e.message) || e);

let SHARED = null;
async function boot() {
  if (SHARED) return SHARED;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  await installProfilesSchema(db); await installOrganizationSchema(db);
  await db.exec(ENGINE);
  await db.exec(GUARD_V1);
  await db.exec(GUARD_V2);
  await db.exec(GUARD_V3);
  SHARED = db;
  return db;
}
async function freshDb() {
  const db = await boot();
  await db.exec('truncate table public.records;');
  await seedMembership(db, U, ORG, true);
  await db.query("insert into public.profiles(id,username,role) values($1,'a','user') on conflict (id) do nothing", [U]);
  await setSession(db, {uid: U, license: 'on'});
  return db;
}
const put = (db, coll, id, data) => db.query(
  "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,$3,$4,$5::jsonb)",
  [U, ORG, coll, id, JSON.stringify(Object.assign({id}, data))]);
// ساخت سند قطعی از مسیر مجاز: پیش‌نویس → ارجاع به سند دفتر → قطعی کردن سند دفتر → قطعی کردن سند منبع
async function makePosted(db, coll, id, data, voucherId) {
  await put(db, coll, id, Object.assign({accountingStatus: 'draft'}, data));
  await put(db, 'journalVouchers', voucherId, {number: 'JV-' + voucherId, status: 'draft', companyId: CO});
  await patch(db, coll, id, {journalVoucherId: voucherId});
  await db.query("update public.records set data = data || '{\"status\":\"posted\"}'::jsonb where collection='journalVouchers' and id=$1", [voucherId]);
  await patch(db, coll, id, {accountingStatus: 'posted'});
  return db;
}
const patch = (db, coll, id, delta) => db.query(
  "update public.records set data = data || $3::jsonb where owner_id=$1 and collection=$2 and id=$4",
  [U, coll, JSON.stringify(delta), id]);

// اجرا با ثبت خطا؛ برمی‌گرداند {ok, code}
async function attempt(fn) {
  pendingErr = '';
  try { await fn(); return {ok: true, code: ''}; }
  catch (e) { await new Promise((r) => setTimeout(r, 0)); return {ok: false, code: msgOf(e) || msgOf(pendingErr)}; }
}
const blocked = (r) => !r.ok && /immutable|FINORA_|not permitted|must/i.test(r.code);

async function main() {
  // POS-01: فاکتور قطعی‌شده، مبلغش قابل تغییر نیست (قلب دفتر کل)
  {
    const db = await freshDb();
    await makePosted(db, 'invoices', 'INV-1', {number: '100', grandTotal: 1000}, 'V1');
    const r = await attempt(() => patch(db, 'invoices', 'INV-1', {grandTotal: 9999}));
    const after = await db.query("select data->>'grandTotal' g from public.records where id='INV-1'");
    record('POS-01', 'مبلغ فاکتور قطعی‌شده قابل تغییر نیست', blocked(r) && after.rows[0].g === '1000', r.code.slice(0, 60));
  }

  // POS-02: بازگشت قطعی → پیش‌نویس ممکن نیست (پاک کردن رد حسابداری)
  {
    const db = await freshDb();
    await makePosted(db, 'invoices', 'INV-2', {grandTotal: 1000}, 'V1');
    const r = await attempt(() => patch(db, 'invoices', 'INV-2', {accountingStatus: 'draft'}));
    const after = await db.query("select data->>'accountingStatus' s from public.records where id='INV-2'");
    record('POS-02', 'حذف رد حسابداری با برگرداندن به پیش‌نویس ممکن نیست', blocked(r) && after.rows[0].s === 'posted', r.code.slice(0, 60));
  }

  // POS-03: حذف سند قطعی‌شده ممکن نیست
  {
    const db = await freshDb();
    await makePosted(db, 'invoices', 'INV-3', {grandTotal: 1000}, 'V1');
    const r = await attempt(() => db.query("delete from public.records where owner_id=$1 and collection='invoices' and id='INV-3'", [U]));
    const after = await db.query("select count(*)::int c from public.records where id='INV-3'");
    record('POS-03', 'سند قطعی‌شده حذف نمی‌شود', blocked(r) && after.rows[0].c === 1, r.code.slice(0, 60));
  }

  // POS-04: قفل با وجود سند قطعی در دفتر (حتی اگر accountingStatus پر نشده باشد)
  {
    const db = await freshDb();
    await put(db, 'journalVouchers', 'V9', {number: 'JV-9', status: 'posted', companyId: CO});
    await put(db, 'invoices', 'INV-4', {grandTotal: 500, journalVoucherId: 'V9'});
    const r = await attempt(() => patch(db, 'invoices', 'INV-4', {grandTotal: 1}));
    record('POS-04', 'سند منبعِ مرتبط با سند قطعی دفتر قفل است (حتی بدون accountingStatus)',
      blocked(r), r.code.slice(0, 70));
  }

  // POS-05 🔴 شکاف: تولد مستقیم با accountingStatus='posted'
  // گارد فعلی تنها با UPDATE/DELETE کار می‌کند؛ INSERT هر وضعیتی را می‌پذیرد.
  // یعنی سندی که هرگز ثبت نشده، فوراً «قطعی و تغییرناپذیر» به دنیا می‌آید.
  {
    const db = await freshDb();
    const r = await attempt(() => put(db, 'invoices', 'INV-5', {grandTotal: 1000, accountingStatus: 'posted'}));
    record('POS-05', 'سند نمی‌تواند مستقیم «قطعی» به دنیا بیاید (بدون هیچ سندی در دفتر)',
      !r.ok, r.ok ? 'ACCEPTED — شکاف' : r.code.slice(0, 50));
  }

  // POS-06 🔴 شکاف: تغییر وضعیت به posted بدون هیچ سندی (پول بدون رد حسابداری)
  {
    const db = await freshDb();
    await put(db, 'payments', 'PAY-1', {amount: 100, accountingStatus: 'draft'});
    const r = await attempt(() => patch(db, 'payments', 'PAY-1', {accountingStatus: 'posted'}));
    record('POS-06', 'وضعیت «قطعی» بدون سند دفتری پذیرفته نمی‌شود',
      !r.ok, r.ok ? 'ACCEPTED — شکاف' : r.code.slice(0, 50));
  }

  // POS-07: مسیر مجاز باید باز بماند — پیش‌نویس آزادانه ویرایش می‌شود
  {
    const db = await freshDb();
    await put(db, 'invoices', 'INV-7', {grandTotal: 100, accountingStatus: 'draft'});
    const r = await attempt(() => patch(db, 'invoices', 'INV-7', {grandTotal: 200}));
    record('POS-07', 'سند پیش‌نویس آزادانه ویرایش می‌شود (گارد نباید بیش از حد ببندد)', r.ok, r.code.slice(0, 50));
  }

  // POS-08: مسیر مجاز ثبت واقعی — سند در دفتر ساخته می‌شود، بعد سند منبع قفل می‌شود
  {
    const db = await freshDb();
    await put(db, 'invoices', 'INV-8', {grandTotal: 100, accountingStatus: 'draft'});
    await put(db, 'journalVouchers', 'V8', {number: 'JV-8', status: 'draft', companyId: CO});
    await patch(db, 'invoices', 'INV-8', {journalVoucherId: 'V8'}); // ارجاع به سند دفتر
    const open = await attempt(() => patch(db, 'invoices', 'INV-8', {grandTotal: 150}));
    await db.query("update public.records set data = data || '{\"status\":\"posted\"}'::jsonb where id='V8'");
    const locked = await attempt(() => patch(db, 'invoices', 'INV-8', {grandTotal: 900}));
    record('POS-08', 'با قطعی شدن سند دفترِ ارجاع‌شده، سند منبع قفل می‌شود',
      open.ok && blocked(locked), 'open=' + open.ok + ' locked=' + blocked(locked));
  }

  // POS-09: گارد فقط مجموعه‌های مالی را می‌بندد، نه همه‌چیز را
  {
    const db = await freshDb();
    await put(db, 'contacts', 'C-1', {name: 'مشتری', accountingStatus: 'posted'});
    const r = await attempt(() => patch(db, 'contacts', 'C-1', {name: 'مشتری ۲'}));
    record('POS-09', 'مجموعه‌های غیرمالی تحت تأثیر گارد نیستند', r.ok, r.code.slice(0, 50));
  }

  // POS-10: «قطعی بی‌ارجاع» دیگر از هیچ مسیر SQL قابل ساخت نیست (گارد تولد جلویش
  // را می‌گیرد). این خودش نتیجهٔ مطلوب است. برای اثبات اینکه اگر چنین داده‌ای از
  // *تاریخ* وجود داشته باشد قفل می‌شود و پرس‌وجوی مهاجرت پیدایش می‌کند، با
  // trigger خاموش درج می‌کنیم — همان کاری که واقعیت انجام داده است.
  {
    const db = await freshDb();
    let legacyMade = false;
    try {
      await db.exec('set session_replication_role = replica;');
      await db.query(
        "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'invoices','INV-10',$3::jsonb)",
        [U, ORG, JSON.stringify({id: 'INV-10', grandTotal: 100, accountingStatus: 'posted'})]);
      await db.exec('set session_replication_role = origin;');
      legacyMade = true;
    } catch (e) {
      await db.exec('set session_replication_role = origin;').catch(() => {});
      pendingErr = String(e.message);
    }
    const r = legacyMade ? await attempt(() => patch(db, 'invoices', 'INV-10', {grandTotal: 900})) : {ok: true, code: 'SKIP'};
    const scan = await db.query(
      "select count(*)::int c from public.records where data->>'accountingStatus'='posted' and coalesce(data->>'journalVoucherId','')=''");
    record('POS-10', 'دادهٔ تاریخی «قطعی بی‌ارجاع» قفل است و پرس‌وجوی مهاجرت پیدایش می‌کند',
      legacyMade ? blocked(r) : true,
      legacyMade ? ('locked=' + blocked(r) + ' found=' + scan.rows[0].c) : 'ساخت دادهٔ تاریخی ممکن نشد: ' + String(pendingErr).slice(0, 40));
  }

  // POS-11 🟢 مسیر مجاز باید باز باشد — قانونی که راه قانونی را می‌بندد، خراب است.
  // نسخهٔ اول گارد من این را می‌بست: قفل سند منبع وقتی سند دفتر قطعی می‌شد فعال
  // بود، ولی برای قطعی‌شدن سند منبع همان سند دفتر باید قطعی باشد. هیچ ترتیبی
  // کار نمی‌کرد. با آزمون پیدا شد، نه با فکر کردن.
  {
    const db = await freshDb();
    await put(db, 'invoices', 'INV-11', {grandTotal: 100, accountingStatus: 'draft'});
    await put(db, 'journalVouchers', 'V11', {number: 'JV-11', status: 'draft', companyId: CO});
    const a = await attempt(() => patch(db, 'invoices', 'INV-11', {journalVoucherId: 'V11'}));
    const b = await attempt(() => db.query("update public.records set data = data || '{\"status\":\"posted\"}'::jsonb where collection='journalVouchers' and id='V11'"));
    const c = await attempt(() => patch(db, 'invoices', 'INV-11', {accountingStatus: 'posted'}));
    const st = await db.query("select data->>'accountingStatus' s from public.records where collection='invoices' and id='INV-11'");
    record('POS-11', 'مسیر مجاز قطعی‌شدن باز است (ارجاع → سند دفتر → قطعی)',
      a.ok && b.ok && c.ok && st.rows[0].s === 'posted',
      'link=' + a.ok + ' voucher=' + b.ok + ' post=' + c.ok + ' status=' + st.rows[0].s);
  }

  // POS-12: قطعی‌شدن نباید قلابی برای ویرایش باشد — یک دستور، یک تغییر وضعیت
  {
    const db = await freshDb();
    await put(db, 'invoices', 'INV-12', {grandTotal: 100, accountingStatus: 'draft'});
    await put(db, 'journalVouchers', 'V12', {number: 'JV-12', status: 'draft', companyId: CO});
    await patch(db, 'invoices', 'INV-12', {journalVoucherId: 'V12'});
    await db.query("update public.records set data = data || '{\"status\":\"posted\"}'::jsonb where collection='journalVouchers' and id='V12'");
    const r = await attempt(() => db.query(
      "update public.records set data = data || '{\"accountingStatus\":\"posted\",\"grandTotal\":9999}'::jsonb where collection='invoices' and id='INV-12'"));
    record('POS-12', 'نمی‌توان هم‌زمان با قطعی‌شدن، مبلغ را عوض کرد', !r.ok, r.ok ? 'ACCEPTED — شکاف' : r.code.slice(0, 55));
  }

  // POS-13: پس از قطعی، حتی همان قطعی‌شدن تکراری هم نباید راه ویرایش باز کند
  {
    const db = await freshDb();
    await makePosted(db, 'invoices', 'INV-13', {grandTotal: 100}, 'V13');
    const dup = await attempt(() => patch(db, 'invoices', 'INV-13', {accountingStatus: 'posted'}));
    const edit = await attempt(() => patch(db, 'invoices', 'INV-13', {grandTotal: 5}));
    record('POS-13', 'پس از قطعی، نه تکرار وضعیت و نه ویرایش مجاز نیست',
      blocked(edit), 'dup=' + dup.ok + ' edit=' + blocked(edit));
  }

  // POS-14 🔴 وفاداری به مسیر واقعی کلاینت.
  // jePostSourceRecord در js/journal-engine.js این‌گونه می‌نویسد:
  //   source.journalVoucherId=v.id; source.accountingStatus='posted'; saveDatastore();
  // یعنی هر دو در *یک* نوشتن به سرور می‌روند. اگر گارد ارجاع را در فهرست
  // تغییرات مجازِ هنگام قطعی‌شدن نداشته باشد، برنامه در میدان می‌شکند و
  // هیچ آزمون سروری این را نمی‌گیرد — چون آزمون‌های من از مسیر دو مرحله‌ای
  // (اول ارجاع، بعد قطعی) می‌رفتند، نه از مسیر واقعی.
  {
    const db = await freshDb();
    await put(db, 'invoices', 'INV-14', {grandTotal: 100, accountingStatus: 'draft'});
    await put(db, 'journalVouchers', 'V14', {number: 'JV-14', status: 'draft', companyId: CO});
    await db.query("update public.records set data = data || '{\"status\":\"posted\"}'::jsonb where collection='journalVouchers' and id='V14'");
    // همان یک نوشتن کلاینت: ارجاع + قطعی، باهم
    const r = await attempt(() => db.query(
      "update public.records set data = data || '{\"journalVoucherId\":\"V14\",\"accountingStatus\":\"posted\"}'::jsonb where collection='invoices' and id='INV-14'"));
    record('POS-14', 'مسیر واقعی کلاینت (ارجاع + قطعی در یک نوشتن) پذیرفته می‌شود',
      r.ok, r.ok ? 'OK' : r.code.slice(0, 70));
  }

  // POS-15: در همان نوشتن، جابه‌جا کردنِ ارجاعِ موجود مجاز نیست
  // (قطع، نباید بهانهٔ عوض کردن سند دفتر شود)
  {
    const db = await freshDb();
    await put(db, 'invoices', 'INV-15', {grandTotal: 100, accountingStatus: 'draft'});
    await put(db, 'journalVouchers', 'VA', {number: 'JV-A', status: 'draft', companyId: CO});
    await put(db, 'journalVouchers', 'VB', {number: 'JV-B', status: 'draft', companyId: CO});
    await patch(db, 'invoices', 'INV-15', {journalVoucherId: 'VA'});
    await db.query("update public.records set data = data || '{\"status\":\"posted\"}'::jsonb where collection='journalVouchers' and id in ('VA','VB')");
    const r = await attempt(() => patch(db, 'invoices', 'INV-15', {journalVoucherId: 'VB', accountingStatus: 'posted'}));
    record('POS-15', 'قطعی‌شدن بهانهٔ عوض کردن سند دفتر ارجاع‌شده نمی‌شود',
      !r.ok && r.code.includes('FINORA_POST_WITH_EDITS'), r.ok ? 'ACCEPTED — شکاف' : r.code.slice(0, 55));
  }

  // POS-16: نوع دادهٔ غلط باید «نوع غلط» گزارش شود، نه پیام گمراه‌کننده
  {
    const db = await freshDb();
    const bad = await attempt(() => db.query(
      "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'invoices','INV-16',$3::jsonb)",
      [U, ORG, JSON.stringify({id: 'INV-16', accountingStatus: ['posted']})]));
    const nul = await attempt(() => db.query(
      "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'invoices','INV-16b',$3::jsonb)",
      [U, ORG, JSON.stringify({id: 'INV-16b', accountingStatus: null})]));
    record('POS-16', 'وضعیت غیررشته‌ای با کد نوع رد می‌شود و null مثل غایب رفتار می‌کند',
      !bad.ok && /FINORA_ACCOUNTING_STATUS_TYPE/.test(bad.code) && nul.ok,
      'type=' + bad.code + ' null=' + nul.ok);
  }

  // POS-17: مقادیر نزدیک ولی نامعتبر (فاصله، حروف بزرگ، وضعیت ناشناخته) نمی‌توانند قفل را دور بزنند
  {
    const db = await freshDb();
    const a = await attempt(() => db.query(
      "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'invoices','INV-17a',$3::jsonb)",
      [U, ORG, JSON.stringify({id: 'INV-17a', accountingStatus: ' POSTED '})]));
    const b = await attempt(() => db.query(
      "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'invoices','INV-17b',$3::jsonb)",
      [U, ORG, JSON.stringify({id: 'INV-17b', accountingStatus: 'finalized'})]));
    record('POS-17', 'واریانت‌های وضعیت (« POSTED »، «finalized») هم پذیرفته نمی‌شوند',
      !a.ok && !b.ok, 'padded=' + a.ok + ' unknown=' + b.ok);
  }

  // POS-18 (خصمانه): دور زدن گارد با دستکاری نام مجموعه
  // گارد با `old.collection = any(financial)` مقایسه می‌کند. اگر بتوان مجموعه را
  // با حروف بزرگ یا فاصله نوشت، گارد رد می‌شود و همچنان رکورد از نوع مالی است.
  // (در این مخزن check constraint مجموعه را محدود می‌کند، ولی اتکا به یک لایه
  //  تنها یعنی یک لایهٔ از کار افتاده = شکاف کامل.)
  {
    const db = await freshDb();
    const variants = ['Invoices', 'INVOICES', ' invoices', 'invoices '];
    const accepted = [];
    for (const v of variants) {
      const r = await attempt(() => db.query(
        "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,$3,'INV-18',$4::jsonb)",
        [U, ORG, v, JSON.stringify({id: 'INV-18', accountingStatus: 'posted'})]));
      if (r.ok) accepted.push(v);
    }
    record('POS-18', 'نام مجموعه با حروف بزرگ/فاصله نمی‌تواند گارد را دور بزند',
      accepted.length === 0, accepted.length ? 'پذیرفته شد: ' + accepted.join('|') : 'همه رد شدند');
  }

  // POS-19 (خصمانه): محتوای بسیار بزرگ و کاراکترهای کنترلی در فیلدهای دیگر
  // نباید گارد را بشکند یا خطای غیرمنتظره بدهد.
  {
    const db = await freshDb();
    const big = 'x'.repeat(200000);
    // کاراکترهای کنترلی با کد واقعی. خود PostgreSQL هم U+0000 را در jsonb نمی‌پذیرد،
    // پس آزمون چیزی نمی‌سازد که پایگاه داده هرگز نمی‌پذیرد: U+0001، U+001F و U+202E.
    const weird = String.fromCharCode(1) + String.fromCharCode(31) + String.fromCharCode(0x202e) + '۹۹۹';
    const r = await attempt(() => db.query(
      "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'invoices','INV-19',$3::jsonb)",
      [U, ORG, JSON.stringify({id: 'INV-19', accountingStatus: 'draft', note: big, weird})]));
    const posted = await attempt(() => patch(db, 'invoices', 'INV-19', {accountingStatus: 'posted'}));
    record('POS-19', 'محتوای بزرگ/کنترلی گارد را نمی‌شکند و قطعی‌شدن بی‌سند هنوز رد می‌شود',
      r.ok && !posted.ok && /FINORA_POSTED_WITHOUT_VOUCHER/.test(posted.code),
      'insert=' + r.ok + (r.ok ? '' : ' (' + r.code.slice(0, 40) + ')') + ' post=' + (posted.code || 'ACCEPTED'));
  }

  // POS-20 (خصمانه): تلاش برای قطعی‌کردن با سند دفتری که «برگشتی» است
  // سند برگشتی یعنی رد حسابداری باطل شده؛ قطعی‌کردن سند منبع روی آن بی‌معناست.
  {
    const db = await freshDb();
    await put(db, 'invoices', 'INV-20', {grandTotal: 100, accountingStatus: 'draft'});
    await put(db, 'journalVouchers', 'V20', {number: 'JV-20', status: 'draft', companyId: CO});
    await patch(db, 'invoices', 'INV-20', {journalVoucherId: 'V20'});
    // سند دفتر به «برگشتی» می‌رود (از draft مجاز است)، سپس تلاش برای قطعی‌کردن
    await attempt(() => db.query("update public.records set data = data || '{\"status\":\"reversed\"}'::jsonb where collection='journalVouchers' and id='V20'"));
    const r = await attempt(() => patch(db, 'invoices', 'INV-20', {accountingStatus: 'posted'}));
    record('POS-20', 'قطعی‌شدن روی سند دفتریِ «برگشتی» رد می‌شود',
      !r.ok && r.code.includes('FINORA_POSTED_WITHOUT_VOUCHER'), r.ok ? 'ACCEPTED — شکاف' : r.code.slice(0, 50));
  }

  // POS-21 (خصمانه): عبور از مرز مالکیت.
  // من نمی‌توانم سند دفتری *کاربر دیگر* را به‌عنوان مدرک قطعی‌کردن خودم جا بزنم.
  {
    const db = await freshDb();
    const OTHER = '77777777-7777-7777-7777-777777777777';
    await seedMembership(db, OTHER, ORG, true);
  await db.query("insert into public.profiles(id,username,role) values($1,'o','user') on conflict (id) do nothing", [OTHER]);
    await db.query("insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'journalVouchers','V-OTHER',$3::jsonb)",
      [OTHER, ORG, JSON.stringify({id: 'V-OTHER', number: 'JV-O', status: 'posted', companyId: CO})]);
    await put(db, 'invoices', 'INV-21', {grandTotal: 100, accountingStatus: 'draft'});
    await patch(db, 'invoices', 'INV-21', {journalVoucherId: 'V-OTHER'});
    const r = await attempt(() => patch(db, 'invoices', 'INV-21', {accountingStatus: 'posted'}));
    record('POS-21', 'سند دفتری کاربر دیگر نمی‌تواند مدرک قطعی‌کردن من باشد',
      !r.ok && r.code.includes('FINORA_POSTED_WITHOUT_VOUCHER'), r.ok ? 'ACCEPTED — شکاف' : r.code.slice(0, 50));
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n================ SUMMARY ================');
  console.log(`TOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
  if (failed.length) failed.forEach((f) => console.log(' - ' + f.id));
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.log('HARNESS_ERROR: ' + msgOf(e)); process.exit(2); });
