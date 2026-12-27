// بازتولید یافتهٔ (d): ناسازگاری واژگان جهت چهک میان رابط کاربری و سرور.
//
// ادعای مالک: «رابط کاربری inbound/outbound ذخیره می‌کند، سرور received/paid
// می‌خواهد؛ آیا انتقال‌های deposited/endorsed رد می‌شوند و آیا اثر دفتری بی‌صدا
// رد می‌شود؟»
//
// این گیت آن ادعا را روی Postgres واقعی (PGlite) و با مهاجرت‌های واقعی مخزن
// می‌سنجد — نه با شبیه‌ساز. هر سه حالت سنجیده می‌شود:
//   ۱) چهکی که رابط کاربری می‌سازد (direction='inbound') و انتقال «deposited»؛
//   ۲) همان چهک با نگاشت در مرز سرور (direction='received')؛
//   ۳) چهک با direction جعلی ⇒ باید صریح رد شود، نه بی‌صدا.
import {PGlite} from '@electric-sql/pglite';
import {installSupabaseCompat, installRecordsSchema, installProfilesSchema,
  installOrganizationSchema, setSession} from './pgcompat.mjs';
import {readFileSync} from 'node:fs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const U = '11111111-1111-1111-1111-111111111111';
const ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CO = 'CO-DIR';
const FY = '22222222-2222-4222-8222-222222222222';
const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 200) : ''}`);
};

let db = null;
async function fresh() {
  if (!db) {
    db = new PGlite();
    await installSupabaseCompat(db, {ownerId: U});
    await installRecordsSchema(db);
    await installProfilesSchema(db);
    await installOrganizationSchema(db);
    for (const m of ['20261206000000_finora_atomic_posting_engine.sql',
      '20261206030000_finora_cheque_lifecycle.sql',
      '20261206040000_finora_cheque_ledger.sql',
      // فاز ۳: تولید موقت (mode='draft') و بُعد طرف‌حساب. بدون این دو مهاجرت،
      // گیت‌های DIR-05/DIR-06 همان عیب فاز ۰ را نشان می‌دهند.
      '20261211110000_finora_post_event_draft_mode.sql',
      '20261213090000_finora_cheque_post_effect_phase3.sql']) {
      await db.exec(M(m));
    }
    await db.query(`insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing`, [U]);
    await db.query(`insert into public.organizations(id,owner_user_id,name) values($1,$2,'cheque-direction-test') on conflict do nothing`, [ORG,U]);
    await db.query(`insert into public.organization_members(organization_id,user_id,is_owner,status) values($1,$2,true,'active') on conflict do nothing`, [ORG,U]);
  } else {
    await db.exec('drop schema if exists public cascade; create schema public;');
    await installSupabaseCompat(db, {ownerId: U});
    await installRecordsSchema(db);
    await installProfilesSchema(db);
    await installOrganizationSchema(db);
    for (const m of ['20261206000000_finora_atomic_posting_engine.sql',
      '20261206030000_finora_cheque_lifecycle.sql',
      '20261206040000_finora_cheque_ledger.sql',
      // فاز ۳: تولید موقت (mode='draft') و بُعد طرف‌حساب. بدون این دو مهاجرت،
      // گیت‌های DIR-05/DIR-06 همان عیب فاز ۰ را نشان می‌دهند.
      '20261211110000_finora_post_event_draft_mode.sql',
      '20261213090000_finora_cheque_post_effect_phase3.sql']) {
      await db.exec(M(m));
    }
    await db.query(`insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing`, [U]);
  }
  await setSession(db, {uid: U, license: 'on'});
  await seedAccounts();
  await seedCounterpartyDimension();
  await db.query(`insert into public.records(owner_id,collection,id,data) values($1,'companies',$2,$3::jsonb) on conflict do nothing`,
    [U, CO, JSON.stringify({id: CO, ownerUserId: U, name: 'شرکت آزمون جهت', entityType: 'legal'})]);
  await db.query(`insert into public.records(owner_id,collection,id,data) values($1,'fiscalYears',$2,$3::jsonb) on conflict do nothing`,
    [U, FY, JSON.stringify({id: FY, ownerUserId: U, companyId: CO, startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'})]);
  return db;
}

// حساب‌های لازم برای اثر دفتری چهک (نقش‌ها از finora_cheque_account_map خوانده می‌شوند)
async function seedAccounts() {
  const put = (id, code, title) => db.query(
    `insert into public.records(owner_id,collection,id,data) values($1,'accounts',$2,$3::jsonb)
       on conflict do nothing`,
    [U, id, JSON.stringify({id, ownerUserId: U, companyId: CO, code, title,
      active: true, postingAllowed: true, accountType: 'asset'})]);
  // کدها دقیقاً همان‌هایی هستند که finora_cheque_account_map پیش‌فرض می‌دهد
  for (const [id, code, title] of [
    ['A-REC', '1114', 'اسناد دریافتنی'], ['A-IT', '1115', 'اسناد در جریان'],
    ['A-NOTE', '2111', 'اسناد پرداختنی'], ['A-BANK', '1102', 'بانک'],
    ['A-CASH', '1101', 'صندوق']]) await put(id, code, title);
}

// بُعد طرف‌حساب: نوع COUNTERPARTY شرکت + مقدار «CT1» که چک‌ها به آن اشاره
// دارند. بدون این دو، اثر دفتری چک قانوناً حق نوشتن بُعد ندارد.
async function seedCounterpartyDimension() {
  const put = (collection, id, data) => db.query(
    `insert into public.records(owner_id,collection,id,data) values($1,$2,$3,$4::jsonb)
       on conflict do nothing`,
    [U, collection, id, JSON.stringify({id, ownerUserId: U, companyId: CO, active: true, ...data})]);
  await put('dimensionTypes', 'DIM-COUNTERPARTY',
    {code: 'COUNTERPARTY', title: 'طرف حساب', sourceEntity: 'contact', maxDepth: 1});
  await put('dimensionValues', 'CT1',
    {dimensionTypeId: 'DIM-COUNTERPARTY', title: 'طرف حساب آزمون', depth: 1});
}

const putCheque = (id, direction) => db.query(
  `insert into public.records(owner_id,collection,id,data) values($1,'cheques',$2,$3::jsonb)`,
  [U, id, JSON.stringify({id, ownerUserId: U, companyId: CO, fiscalYearId: FY,
    direction, amount: 1000, status: 'registered', sayad_id: 'S' + id,
    contactId: 'CT1', contactName: 'طرف حساب آزمون', bank: 'B', due_date: '1405/02/01'})]);

// قرارداد واقعی: (chequeId, toStatus, reason, date). جهت از خودِ رکورد خوانده می‌شود.
const transition = (id, to) => db.query(
  `select public.finora_cheque_transition_with_ledger($1,$2,$3,$4)`, [id, to, 'آزمون جهت', '1405/05/12']);

const tryErr = async (fn) => {
  try { await fn(); return {ok: false, detail: 'بدون خطا'}; }
  catch (e) { return {ok: true, detail: String(e.message || e).split('\n')[0]}; }
};

const dbOk = await fresh();

// ---- (۱) چهک ساخته‌شده توسط رابط کاربری: direction = 'inbound'
await putCheque('CHQ-IN', 'inbound');
const dep1 = await tryErr(() => transition('CHQ-IN', 'deposited'));
check('DIR-01', 'انتقال «خواباندن» برای چهک direction=inbound (همان‌طور که UI ذخیره می‌کند) رد می‌شود',
  dep1.ok, dep1.ok ? 'رد شد: ' + dep1.detail : 'بی‌خطا پذیرفته شد — یعنی واژگان سرور inbound را هم می‌پذیرد');

// ---- (۲) همان چهک با نگاشت مرز سرور: direction = 'received'
await putCheque('CHQ-REC', 'received');
const dep2 = await tryErr(() => transition('CHQ-REC', 'deposited'));
check('DIR-02', 'انتقال «خواباندن» با direction=received (نگاشت مرز سرور) پذیرفته می‌شود',
  !dep2.ok, dep2.ok ? `رد شد: ${dep2.detail}` : 'accepted');

// ---- (۳) جهت ناشناخته باید صریح رد شود (نه بی‌صدا)
await putCheque('CHQ-BAD', 'sideways');
const dep3 = await tryErr(() => transition('CHQ-BAD', 'deposited'));
check('DIR-03', 'جهت ناشناخته صریحاً رد می‌شود (نه بی‌صدا)',
  dep3.ok, dep3.ok ? dep3.detail : 'بدون خطا پذیرفته شد — این همان «سقوط خاموش» است');

// ---- (۴) آیا انتقال پذیرفته‌شده، اثر دفتری واقعی ساخته است؟
const vouchers = await db.query(
  `select count(*)::int n from public.records where collection='journalVouchers'`);
const lines = await db.query(
  `select count(*)::int n from public.records where collection='journalLines'`);
check('DIR-04', 'انتقال پذیرفته‌شده سند و آرتیکل دفتری واقعی ساخته است',
  vouchers.rows[0].n > 0 && lines.rows[0].n > 0,
  `vouchers=${vouchers.rows[0].n} lines=${lines.rows[0].n}`);

// ---- (۵) انتقال بین اسناد/بانک نباید بُعد طرف‌حساب بگیرد.
 // بُعد فقط روی سطر حساب کنترل طرف‌حساب قرار می‌گیرد؛ این انتقال با نقش‌های
 // inTransit/receivable انجام شده و هیچ‌یک حساب کنترل طرف‌حساب نیستند.
const withDim = await db.query(
  `select count(*)::int n from public.records where collection='journalLineDimensions'`);
check('DIR-05', 'انتقال بین اسناد/بانک بُعد طرف‌حساب اضافه نمی‌کند؛ بُعد فقط روی سطر کنترل است',
  withDim.rows[0].n === 0, `journalLineDimensions=${withDim.rows[0].n}`);

// ---- (۶) آیا سند ساخته‌شده draft است یا مستقیماً posted؟ (بند ۱ هدف)
const posted = await db.query(
  `select count(*)::int n from public.records where collection='journalVouchers'
     and data->>'status' = 'posted'`);
check('DIR-06', 'سندِ حاصل از انتقال چهک موقت (draft) است، نه مستقیماً قطعی',
  posted.rows[0].n === 0, `posted=${posted.rows[0].n} از ${vouchers.rows[0].n}`);

// انتظارهای این آزمون، قرارداد فعلی را می‌سنجند: انتقال سند/بانک بی‌بُعد است؛
// ثبت چک و ماندهٔ طرف‌حساب در cheque-registration-ledger.test.mjs پوشش داده می‌شود.
const EXPECTED_GAPS = new Set();
const unexpected = results.filter((r) => !r.ok && !EXPECTED_GAPS.has(r.id));
const fixed = results.filter((r) => r.ok && EXPECTED_GAPS.has(r.id));
if (fixed.length) console.log(`توجه: ${fixed.map((r) => r.id).join(', ')} اکنون سبز است — از EXPECTED_GAPS بردارید`);
// اگر گیت تازه‌ای اضافه شود، نامش هم باید در این فهرست بیاید وگرنه ناشناخته رد می‌شود.

console.log('================ SUMMARY ================');
const failed = results.filter((r) => !r.ok).length;
const gaps = results.filter((r) => !r.ok && EXPECTED_GAPS.has(r.id)).length;
console.log(`TOTAL ${results.length} | PASS ${results.length - failed} | FAIL ${failed}` +
  (gaps ? ` (${gaps} عیب شناخته‌شدهٔ باز — شاهد فاز ۰)` : ''));
if (db) await db.close();
if (unexpected.length) {
  console.log(`FAIL غیرمنتظره: ${unexpected.map((r) => r.id).join(', ')}`);
  process.exit(1);
}
