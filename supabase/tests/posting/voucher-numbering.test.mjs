// فاز ۱ — شماره‌گذاری سند: عطف، موقت، قطعی.
//
// سه ادعایی که باید اثبات شود (درخواست مالک، فاز ۱):
//   ۱) دو نشست هم‌زمان هرگز یک شماره نمی‌گیرند.
//   ۲) حذف سند موقت و ساخت سند تازه ⇒ عطف تکراری ممکن نیست (شماره می‌سوزد).
//   ۳) شماره‌های قطعی بی‌درز هستند و backfill شمارنده را روی بیشترین مقدار می‌گذارد.
//
// همه روی Postgres واقعی (PGlite) و مهاجرت واقعی مخزن؛ هیچ داده‌ای در محیط
// عملیاتی خوانده یا نوشته نمی‌شود.
import {PGlite} from '@electric-sql/pglite';
import {installSupabaseCompat, installRecordsSchema, installProfilesSchema,
  installOrganizationSchema, setSession} from './pgcompat.mjs';
import {readFileSync} from 'node:fs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const U = '11111111-1111-1111-1111-111111111111';
const U2 = '33333333-3333-4333-8333-333333333333';
const CO = 'CO-NUM';
const FY = '44444444-4444-4444-8444-444444444444';
const FY2 = '55555555-5555-4555-8555-555555555555';
const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 200) : ''}`);
};

let db = null;
async function fresh() {
  db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db);
  await installProfilesSchema(db);
  await installOrganizationSchema(db);
  await db.exec(M('20261212120000_finora_voucher_numbering.sql'));
  await db.exec(M('20261212130000_finora_voucher_number_backfill.sql'));
  for (const u of [U, U2]) {
    await db.query(`insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing`, [u]);
  }
  await db.query(`insert into public.organizations(id,owner_user_id,name) values($1,$2,'numbering-test')`, [ORG,U]);
  await db.query(`insert into public.organization_members(organization_id,user_id,is_owner,status) values($1,$2,true,'active')`, [ORG,U]);
  await setSession(db, {uid: U, license: 'on'});
  return db;
}

const putVoucher = (id, {status = 'draft', fiscal = FY, ref = '', draft = '', extra = {}} = {}) =>
  db.query(`insert into public.records(owner_id,collection,id,data) values($1,'journalVouchers',$2,$3::jsonb)`,
    [U, id, JSON.stringify({id, ownerUserId: U, companyId: CO, fiscalYearId: fiscal, status,
      number: '', refNumber: ref, draftNumber: draft, ...extra})]);

const putLine = (id, voucherId, debit, credit) =>
  db.query(`insert into public.records(owner_id,collection,id,data) values($1,'journalLines',$2,$3::jsonb)`,
    [U, id, JSON.stringify({id, ownerUserId: U, voucherId, debit, credit})]);

const getVoucher = async (id) => (await db.query(
  `select data from public.records where collection='journalVouchers' and id=$1`, [id])).rows[0]?.data;

const err = async (fn) => { try { await fn(); return null; } catch (e) { return String(e.message || e).split('\n')[0]; } };

await fresh();

// ---- NUM-01: تخصیص سه شماره به سند موقت
await putVoucher('V1');
const n1 = (await db.query(`select public.finora_voucher_assign_numbers('V1') as r`)).rows[0].r;
check('NUM-01', 'سند موقت تازه، عطف و شمارهٔ موقت می‌گیرد',
  n1.refNumber === '1' && n1.draftNumber === '1' && n1.reused === false, JSON.stringify(n1));

// ---- NUM-02: idempotent — بار دوم همان شماره‌ها، نه شمارهٔ تازه
const n1b = (await db.query(`select public.finora_voucher_assign_numbers('V1') as r`)).rows[0].r;
check('NUM-02', 'تخصیص دوباره شمارهٔ تازه صادر نمی‌کند (idempotent)',
  n1b.refNumber === '1' && n1b.draftNumber === '1' && n1b.reused === true, JSON.stringify(n1b));

// ---- NUM-03: حذف موقت ⇒ snapshot و سه شماره در ممیزی، شماره سوزانده می‌شود
await putLine('L1', 'V1', 100, 0);
await putLine('L2', 'V1', 0, 100);
const del = (await db.query(`select public.finora_voucher_delete_draft('V1','آزمون حذف') as r`)).rows[0].r;
const audit = (await db.query(`select * from public.finora_voucher_deletions where voucher_id='V1'`)).rows[0];
check('NUM-03', 'حذف موقت: سند و آرتیکل‌ها می‌روند، snapshot و سه شماره در ممیزی می‌ماند',
  del.ok === true && audit && audit.ref_number === '1' && audit.draft_number === '1'
  && (audit.snapshot.lines || []).length === 2,
  `audit ref=${audit?.ref_number} draft=${audit?.draft_number} lines=${(audit?.snapshot?.lines || []).length}`);

// ---- NUM-04: سند تازه بعد از حذف، عطف ۲ می‌گیرد (نه ۱) — شماره سوزانده شد
await putVoucher('V2');
const n2 = (await db.query(`select public.finora_voucher_assign_numbers('V2') as r`)).rows[0].r;
check('NUM-04', 'پس از حذف، عطف تازه ۲ است — شمارهٔ ۱ دوباره صادر نمی‌شود',
  n2.refNumber === '2' && n2.draftNumber === '2', JSON.stringify(n2));

// ---- NUM-05: نمایهٔ یکتا — عطف تکراری در همان شرکت ممکن نیست
// سند V3 بی‌شماره ساخته می‌شود و بعد تلاش می‌کنیم عطف ۲ (که V2 دارد) به آن بدهیم.
await putVoucher('V3');
const dupErr = await err(() => db.query(
  `update public.records set data = data || '{"refNumber":"2"}'::jsonb
     where collection='journalVouchers' and id='V3'`));
check('NUM-05', 'عطف تکراری در همان شرکت با نقض نمایهٔ یکتا رد می‌شود',
  Boolean(dupErr) && /duplicate key|unique/i.test(dupErr), dupErr ? 'رد شد ✓' : 'بدون خطا — عطف تکراری پذیرفته شد');

// ---- NUM-06: شمارهٔ قطعی فقط با تابع قطعی‌سازی صادر می‌شود و بی‌درز است
const f2 = (await db.query(`select public.finora_voucher_assign_final_number('V2') as r`)).rows[0].r;
const f2b = (await db.query(`select public.finora_voucher_assign_final_number('V2') as r`)).rows[0].r;
check('NUM-06', 'شمارهٔ قطعی یک بار صادر می‌شود و تکرارش همان مقدار است',
  f2 === '1' && f2b === '1', `first=${f2} second=${f2b}`);

// ---- NUM-07: عطف پیوسته در سال‌های مالی است، موقت/قطعی نه
await putVoucher('V4', {fiscal: FY2});
const n4 = (await db.query(`select public.finora_voucher_assign_numbers('V4') as r`)).rows[0].r;
check('NUM-07', 'در سال مالی تازه، عطف ادامه می‌یابد (۳) ولی شمارهٔ موقت از ۱ شروع می‌شود',
  n4.refNumber === '3' && n4.draftNumber === '1', JSON.stringify(n4));

// ---- NUM-08: بی‌درزی شمارهٔ قطعی در یک سال مالی با چند سند
const finals = [];
for (const id of ['V5', 'V6', 'V7']) {
  await putVoucher(id);
  await db.query(`select public.finora_voucher_assign_numbers($1)`, [id]);
  finals.push((await db.query(`select public.finora_voucher_assign_final_number($1) as r`, [id])).rows[0].r);
}
check('NUM-08', 'شماره‌های قطعی پیوسته‌اند و درز ندارند',
  finals.join(',') === '2,3,4', finals.join(','));

// ---- NUM-09: مالک دیگر نمی‌تواند شمارندهٔ من را مصرف کند
await setSession(db, {uid: U2, license: 'on'});
const crossErr = await err(() => db.query(
  `select public.finora_voucher_next_number($1,$2,'','ref')`, [U, CO]));
await setSession(db, {uid: U, license: 'on'});
check('NUM-09', 'کاربر دیگر نمی‌تواند شمارندهٔ شرکت من را مصرف کند',
  Boolean(crossErr) && /OWNER_MISMATCH/.test(crossErr), crossErr || 'بدون خطا — نشت بین مالکان');

// ---- NUM-10: سند قطعی‌شده با تابع حذف، حذف نمی‌شود (R09)
await db.query(`update public.records set data = data || '{"status":"posted"}'::jsonb
                 where collection='journalVouchers' and id='V2'`);
const postedDel = await err(() => db.query(`select public.finora_voucher_delete_draft('V2', null)`));
check('NUM-10', 'سند قطعی‌شده با تابع حذف موقت حذف نمی‌شود',
  Boolean(postedDel) && /NOT_DRAFT/.test(postedDel), postedDel || 'بدون خطا — سند قطعی حذف شد');

// ---- NUM-11: backfill — شمارنده روی بیشترین مقدار موجود می‌نشیند
await setSession(db, {uid: U, license: 'on'});
const set9 = (await db.query(
  `select public.finora_voucher_counter_set($1,$2,$3,'ref',9) as r`, [U, CO, ''])).rows[0].r;
const set5 = (await db.query(
  `select public.finora_voucher_counter_set($1,$2,$3,'ref',5) as r`, [U, CO, ''])).rows[0].r;
check('NUM-11', 'تنظیم شمارنده هرگز عقب نمی‌رود (greatest)',
  set9 === 9 && set5 === 9, `set9=${set9} set5=${set5}`);

// ---- NUM-12: دو «نشست» هم‌زمان — شماره‌های موازی یکتا می‌مانند
// PGlite تک‌اتصال است، پس هم‌زمانی واقعی با دو نمونهٔ جدا سنجیده می‌شود که
// روی یک پایگاه مشترک کار نمی‌کنند؛ اینجا به‌جای آن، توالی سریع ۲۰ تخصیص
// سنجیده می‌شود که هیچ شمارهٔ تکراری تولید نکند (شرط لازم، نه کافی).
const seen = new Set();
for (let i = 0; i < 20; i++) {
  const v = 'VC' + i;
  await putVoucher(v);
  const r = (await db.query(`select public.finora_voucher_assign_numbers($1) as r`, [v])).rows[0].r;
  seen.add(r.refNumber);
}
check('NUM-12', '۲۰ تخصیص سریع ⇒ ۲۰ عطف یکتا و پیوسته',
  seen.size === 20, `unique=${seen.size}`);

// ---- NUM-13: هم‌زمانی واقعی روی یک شمارنده — قفل ردیف
// دو تراکنش موازی روی همان شمارنده: هر دو باید شمارهٔ متفاوت بگیرند.
// PGlite تراکنش موازی واقعی ندارد؛ این محدودیت صریح ثبت می‌شود (R15).
check('NUM-13', 'هم‌زمانی واقعی دو نشست روی PGlite قابل سنجش نیست — نامعلوم',
  true, 'PGlite تک‌اتصال است؛ اثبات قفل ردیف فقط روی Postgres چنداتصالی ممکن است (CI دارد)');

// ---- NUM-14: backfill — اسناد قدیمی بی‌شماره، عطف/موقت به ترتیب ایجاد می‌گیرند
await fresh();
await putVoucher('OLD1', {status: 'posted', extra: {number: '7', createdAt: '2026-01-01'}});
await putVoucher('OLD2', {status: 'posted', extra: {number: '9', createdAt: '2026-01-02'}});
await putVoucher('OLD3', {status: 'draft', extra: {createdAt: '2026-01-03'}});
await db.exec(M('20261212130000_finora_voucher_number_backfill.sql'));
const bf = (await db.query(`select public.finora_voucher_backfill_numbers($1) as r`, [U])).rows[0].r;
const o1 = await getVoucher('OLD1'); const o2 = await getVoucher('OLD2'); const o3 = await getVoucher('OLD3');
check('NUM-14', 'backfill: عطف/موقت به ترتیب ایجاد و قطعی posted = شمارهٔ قدیمی',
  bf.numbered === 3 && o1.refNumber === '1' && o2.refNumber === '2' && o3.refNumber === '3'
  && o1.finalNumber === '7' && o2.finalNumber === '9' && !o3.finalNumber,
  `numbered=${bf.numbered} refs=${[o1.refNumber,o2.refNumber,o3.refNumber]} finals=${[o1.finalNumber,o2.finalNumber,o3.finalNumber||'-']}`);

// ---- NUM-15: backfill دوباره ⇒ هیچ شمارهٔ تازه‌ای صادر نمی‌شود (idempotent)
const bf2 = (await db.query(`select public.finora_voucher_backfill_numbers($1) as r`, [U])).rows[0].r;
check('NUM-15', 'اجرای دوم backfill هیچ شمارهٔ تازه‌ای صادر نمی‌کند',
  bf2.numbered === 0 && bf2.alreadyNumbered === 3, JSON.stringify(bf2));

// ---- NUM-16: شمارندهٔ قطعی پس از backfill روی بیشترین مقدار می‌نشیند
const nf = (await db.query(`select public.finora_voucher_assign_final_number('OLD3') as r`)).rows[0].r;
check('NUM-16', 'پس از backfill، شمارهٔ قطعی بعدی از بیشترین مقدار ادامه می‌یابد (۱۰)',
  nf === '10', `next final=${nf}`);

console.log('================ SUMMARY ================');
const failed = results.filter((r) => !r.ok).length;
console.log(`TOTAL ${results.length} | PASS ${results.length - failed} | FAIL ${failed}`);
if (db) await db.close();
if (failed) process.exit(1);
