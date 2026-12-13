// ============================================================================
// تاریخ رسمی سند = روز قطعی‌سازی. تاریخ صدور در ممیزی می‌ماند.
//
// این فایل هم تصمیم مالک را می‌سنجد و هم **محافظ‌های** آن را. بدون این
// محافظ‌ها، «تاریخ رسمی = روز قطعی‌سازی» یک تصمیم خطرناک است: می‌تواند عددی
// را به دورهٔ بسته اضافه کند یا سند یک سال مالی را به سال دیگر ببرد.
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema,
  installProfilesSchema, installOrganizationSchema, setSession} from './pgcompat.mjs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const ORG = '0f000000-0000-4000-8000-000000000001';
const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001';
const CO = 'CO-DATE';
const FY_OPEN = '55555555-5555-4555-8555-55555555555a';
const FY_LOCKED = '55555555-5555-4555-8555-55555555555b';

let db = null;
const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  test(`${id} — ${title}`, () => {
    assert.ok(ok, `${id} ${title}${detail ? ' | ' + detail : ''}`);
  });
};
const msg = (e) => String((e && e.message) || e).split('\n')[0];
const attempt = async (fn) => {
  try { return {ok: true, value: await fn()}; }
  catch (e) { return {ok: false, error: msg(e)}; }
};

async function boot() {
  if (db) await db.exec('drop schema if exists public cascade; create schema public;');
  else db = new PGlite();
  await installSupabaseCompat(db, {ownerId: OWNER});
  await installRecordsSchema(db);
  await installProfilesSchema(db);
  await installOrganizationSchema(db);
  for (const f of ['20261212120000_finora_voucher_numbering.sql',
    '20261212130000_finora_voucher_number_backfill.sql',
    '20261212140000_finora_voucher_lifecycle.sql',
    '20261213110000_finora_voucher_review_finalize.sql',
    '20261213130000_finora_company_test_mode.sql',
    '20261213140000_finora_company_boundary.sql',
    '20261213150000_finora_official_date.sql']) {
    await db.exec(M(f));
  }
  await db.exec(`drop trigger if exists finora_voucher_born_posted_guard on public.records;`);
  await db.query(`insert into public.organizations(id,owner_user_id,name)
                  values($1,$2,'org') on conflict (id) do nothing`, [ORG, OWNER]);
  await db.query(`insert into public.organization_members(organization_id,user_id,is_owner,status)
                  values($1,$2,true,'active') on conflict do nothing`, [ORG, OWNER]);
  // دو سال مالی: یکی باز، یکی قفل
  for (const [id, title, start, end, status] of [
    [FY_OPEN, 'سال ۱۴۰۵', '1405/01/01', '1405/12/29', 'open'],
    [FY_LOCKED, 'سال ۱۴۰۴', '1404/01/01', '1404/12/29', 'locked'],
  ]) {
    await db.query(
      `insert into public.records(owner_id,organization_id,collection,id,data)
       values($1,$2,'fiscalYears',$3,$4::jsonb)`,
      [OWNER, ORG, id, JSON.stringify({id, ownerUserId: OWNER, title, startDate: start,
        endDate: end, status})]);
  }
  await setSession(db, {uid: OWNER, license: 'on'});
}

async function seed(id, {date = '1405/09/01', fiscal = FY_OPEN} = {}) {
  const r = (await db.query(
    `select public.finora_voucher_next_number_internal($1,$2,'','ref') n`, [OWNER, CO])).rows[0].n;
  const d = (await db.query(
    `select public.finora_voucher_next_number_internal($1,$2,$3,'draft') n`, [OWNER, CO, fiscal])).rows[0].n;
  await db.query(
    `insert into public.records(owner_id,organization_id,collection,id,data)
     values($1,$2,'journalVouchers',$3,$4::jsonb)`,
    [OWNER, ORG, id, JSON.stringify({id, ownerUserId: OWNER, companyId: CO,
      fiscalYearId: fiscal, status: 'draft', refNumber: String(r), draftNumber: String(d),
      number: String(d), date, createdBy: OWNER, description: 'سند ' + id,
      totalDebit: 100, totalCredit: 100})]);
}
const dataOf = async (id) => (await db.query(
  `select data from public.records where collection='journalVouchers' and id=$1`, [id])).rows[0]?.data;

async function finalize(id, onDate) {
  return db.query(
    `update public.records
        set data = data || jsonb_build_object('status','posted','finalizedOn',$2::text)
      where collection='journalVouchers' and id=$1 returning data`, [id, onDate]);
}

async function main() {
  await boot();

  // ================= ۱) تصمیم مالک =================
  await seed('D1', {date: '1405/09/01'});
  await finalize('D1', '1405/09/15');
  const d1 = await dataOf('D1');
  check('D1-01', 'تاریخ رسمی سند، روز قطعی‌سازی است نه روز صدور',
    d1.officialDate === '1405/09/15' && d1.date === '1405/09/15',
    `official=${d1.officialDate} date=${d1.date}`);
  check('D1-02', 'تاریخ صدور اصلی حفظ می‌شود',
    d1.issueDate === '1405/09/01', `issue=${d1.issueDate}`);
  check('D1-03', 'دلیل جابه‌جایی تاریخ ثبت می‌شود',
    typeof d1.dateShiftReason === 'string' && d1.dateShiftReason.length > 0,
    d1.dateShiftReason);

  // ================= ۲) سندی که همان روز صادر و قطعی می‌شود =================
  await seed('D2', {date: '1405/09/20'});
  await finalize('D2', '1405/09/20');
  const d2 = await dataOf('D2');
  check('D2-01', 'اگر صدور و قطعی‌سازی همان روز باشد، تاریخی جابه‌جا نمی‌شود و دلیلی هم ثبت نمی‌شود',
    d2.officialDate === '1405/09/20' && d2.issueDate === '1405/09/20'
    && (d2.dateShiftReason === null || d2.dateShiftReason === undefined),
    `official=${d2.officialDate} reason=${d2.dateShiftReason}`);

  // ================= ۳) محافظ: دورهٔ بسته =================
  await seed('D3', {date: '1404/06/01', fiscal: FY_LOCKED});
  const lockedFinal = await attempt(() => finalize('D3', '1404/06/10'));
  check('D3-01', 'قطعی‌سازی در دورهٔ قفل‌شده رد می‌شود',
    !lockedFinal.ok && /FINORA_PERIOD_LOCKED/.test(lockedFinal.error),
    lockedFinal.error || 'در دورهٔ قفل قطعی شد!');
  check('D3-02', 'سند پس از رد شدن، موقت مانده است',
    (await dataOf('D3')).status === 'draft', `status=${(await dataOf('D3')).status}`);

  // ★ خطر اصلی: سند در دورهٔ باز صادر، ولی در روزی قطعی می‌شود که در دورهٔ قفل است
  await seed('D4', {date: '1405/01/10', fiscal: FY_OPEN});
  const crossLocked = await attempt(() => finalize('D4', '1404/11/20'));
  check('D3-03', 'سندِ دورهٔ باز که روز قطعی‌سازی‌اش در دورهٔ قفل است، رد می‌شود',
    !crossLocked.ok && /FINORA_PERIOD_LOCKED/.test(crossLocked.error),
    crossLocked.error || 'به دورهٔ قفل وارد شد!');

  // ================= ۴) محافظ: جابه‌جایی سال مالی =================
  await seed('D5', {date: '1405/11/20', fiscal: FY_OPEN});
  const crossFiscal = await attempt(() => finalize('D5', '1406/01/10'));
  check('D4-01', 'جابه‌جایی سال مالی بین صدور و قطعی‌سازی، بدون تأیید صریح رد می‌شود',
    !crossFiscal.ok && /FINORA_CROSS_FISCAL_YEAR/.test(crossFiscal.error),
    crossFiscal.error || 'بی‌صدا به سال بعد رفت!');

  const allowed = await attempt(() => db.query(
    `update public.records
        set data = data || jsonb_build_object('status','posted',
             'finalizedOn','1406/01/10','allowCrossFiscal','true')
      where collection='journalVouchers' and id='D5' returning data`));
  check('D4-02', 'با تأیید صریح، عبور از سال مالی ممکن است (تصمیم آگاهانه، نه تصادف)',
    allowed.ok && (await dataOf('D5')).officialDate === '1406/01/10',
    allowed.error || `official=${(await dataOf('D5')).officialDate}`);

  // ================= ۵) محافظ: تاریخ نامعتبر =================
  await seed('D6', {date: '1405/05/05'});
  const badDate = await attempt(() => finalize('D6', '15/09/1405'));
  check('D5-01', 'تاریخ قطعی‌سازی با قالب نامعتبر رد می‌شود',
    !badDate.ok && /FINORA_DATE_FORMAT/.test(badDate.error), badDate.error || 'پذیرفته شد!');

  // ---- تاریخ قطعی‌سازی خالی ----
  await seed('D7', {date: '1405/05/05'});
  await db.query(`update public.records set data = data - 'date'
                   where collection='journalVouchers' and id='D7'`);
  const noDate = await attempt(() => finalize('D7', ''));
  check('D5-02', 'قطعی‌سازی بدون هیچ تاریخی رد می‌شود (FINORA_DATE_REQUIRED)',
    !noDate.ok && /FINORA_DATE_REQUIRED/.test(noDate.error), noDate.error || 'بی‌تاریخ قطعی شد!');

  // ================= ۶) سند قطعی‌شده، تاریخ رسمی‌اش تکان نمی‌خورد =================
  const before = (await dataOf('D1')).officialDate;
  await attempt(() => db.query(
    `update public.records set data = data || jsonb_build_object('description','ویرایش')
      where collection='journalVouchers' and id='D1' and data->>'status'='posted' returning id`));
  check('D6-01', 'ویرایش سند قطعی‌شده تاریخ رسمی را جابه‌جا نمی‌کند',
    (await dataOf('D1')).officialDate === before, `${before} → ${(await dataOf('D1')).officialDate}`);

  // ================= ۷) گزارش: هر دو تاریخ =================
  const report = (await db.query(
    `select * from public.finora_voucher_date_report where voucher_id='D1'`)).rows[0];
  check('D7-01', 'نمای گزارش هر دو تاریخ را نشان می‌دهد',
    report.issue_date === '1405/09/01' && report.official_date === '1405/09/15',
    `issue=${report.issue_date} official=${report.official_date}`);
  check('D7-02', 'اختلاف تاریخ‌ها در گزارش پرچم می‌خورد',
    report.dates_differ === true && /→/.test(report.date_display),
    `dates_differ=${report.dates_differ} display=${report.date_display}`);

  const sameDay = (await db.query(
    `select * from public.finora_voucher_date_report where voucher_id='D2'`)).rows[0];
  check('D7-03', 'سندی که اختلاف تاریخ ندارد، پرچم نمی‌خورد',
    sameDay.dates_differ === false, `dates_differ=${sameDay.dates_differ}`);

  // ================= ۸) تاریخ جلالی عددی =================
  const k1 = (await db.query(`select public.finora_jalali_key('1405/09/15') k`)).rows[0].k;
  const k2 = (await db.query(`select public.finora_jalali_key('1405/9/5') k`)).rows[0].k;
  const bad = (await db.query(`select public.finora_jalali_key('نامعتبر') k`)).rows[0].k;
  check('D8-01', 'تبدیل تاریخ جلالی به عدد مقایسه‌پذیر درست است',
    Number(k1) === 14050915 && Number(k2) === 14050905 && bad === null,
    `k1=${k1} k2=${k2} bad=${bad}`);

  const pass = results.filter((r) => r.ok).length;
  const fail = results.length - pass;
  console.log(`\nTOTAL ${results.length} | PASS ${pass} | FAIL ${fail}`);
  if (fail) process.exitCode = 1;
}

await main();
