// ============================================================================
// فاز ۵ (واقعی) — حالت آزمون سمت سرور، هر شرکت، فقط مالک.
//
// مهم‌ترین بخش این آزمون، بخش «رد شدن» است. نشان‌دادن اینکه یک دروازه وقتی
// روشن است کار می‌کند آسان است؛ نشان‌دادن اینکه وقتی خاموش است کار را رد
// می‌کند، همان چیزی است که دروازه را واقعی می‌کند.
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
const ACCOUNTANT = 'aaaaaaaa-0000-4000-8000-000000000002';
const OUTSIDER = 'aaaaaaaa-0000-4000-8000-000000000003';
const CO1 = 'CO-TM1', CO2 = 'CO-TM2';
const FY = '55555555-5555-4555-8555-555555555551';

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
    '20261213130000_finora_company_test_mode.sql']) {
    await db.exec(M(f));
  }
  await db.exec('drop trigger if exists finora_voucher_born_posted_guard on public.records;');

  // سازمان، مالک، حسابدار (عضو غیرمالک)
  await db.query(`insert into public.organizations(id,owner_user_id,name)
                  values($1,$2,'org') on conflict (id) do nothing`, [ORG, OWNER]);
  for (const [uid, isOwner] of [[OWNER, true], [ACCOUNTANT, false]]) {
    await db.query(`insert into public.organization_members(organization_id,user_id,is_owner,status)
                    values($1,$2,$3,'active') on conflict do nothing`, [ORG, uid, isOwner]);
  }
  await setSession(db, {uid: OWNER, license: 'on'});
}

async function seedPosted(id, {co = CO1, createdBy = OWNER} = {}) {
  const r = (await db.query(
    `select public.finora_voucher_next_number_internal($1,$2,'','ref') n`, [OWNER, co])).rows[0].n;
  const d = (await db.query(
    `select public.finora_voucher_next_number_internal($1,$2,$3,'draft') n`, [OWNER, co, FY])).rows[0].n;
  const f = (await db.query(
    `select public.finora_voucher_next_number_internal($1,$2,$3,'final') n`, [OWNER, co, FY])).rows[0].n;
  await db.query(
    `insert into public.records(owner_id,organization_id,collection,id,data)
     values($1,$2,'journalVouchers',$3,$4::jsonb)`,
    [OWNER, ORG, id, JSON.stringify({id, ownerUserId: OWNER, companyId: co, fiscalYearId: FY,
      status: 'posted', refNumber: String(r), draftNumber: String(d), finalNumber: String(f),
      number: String(d), createdBy, date: '1405/09/01', description: 'سند ' + id,
      totalDebit: 100, totalCredit: 100})]);
  await db.query(
    `insert into public.records(owner_id,organization_id,collection,id,data)
     values($1,$2,'journalLines',$3,$4::jsonb)`,
    [OWNER, ORG, id + '-L', JSON.stringify({id: id + '-L', ownerUserId: OWNER,
      companyId: co, voucherId: id, accountId: 'A1', debit: 100, credit: 0})]);
}

const statusOf = async (id) => (await db.query(
  `select data from public.records where collection='journalVouchers' and id=$1`, [id])).rows[0]?.data;

async function main() {
  await boot();

  // ================= ۱) پیش‌فرض: خاموش =================
  const initial = (await db.query(
    `select public.finora_test_mode_enabled($1,$2) e`, [ORG, CO1])).rows[0].e;
  check('TM-01', 'حالت آزمون یک شرکت تازه، بدون هیچ ردیفی، خاموش است',
    initial === false, `enabled=${initial}`);

  // ================= ۲) فقط مالک =================
  await setSession(db, {uid: ACCOUNTANT, license: 'on'});
  const byAccountant = await attempt(() => db.query(
    `select public.finora_test_mode_set($1,true,'تلاش حسابدار') r`, [CO1]));
  check('TM-02', 'کاربر غیرمالک، حتی با نقش حسابداری، حالت آزمون را روشن نمی‌کند',
    !byAccountant.ok && /FINORA_OWNER_ONLY/.test(byAccountant.error), byAccountant.error || 'روشن شد!');

  await setSession(db, {uid: OUTSIDER, license: 'on'});
  const byOutsider = await attempt(() => db.query(
    `select public.finora_test_mode_set($1,true,'تلاش غریبه') r`, [CO1]));
  check('TM-03', 'کاربر بیرون از سازمان رد می‌شود',
    !byOutsider.ok && /FINORA_OWNER_ONLY/.test(byOutsider.error), byOutsider.error || 'روشن شد!');

  // ================= ۳) مالک روشن می‌کند =================
  await setSession(db, {uid: OWNER, license: 'on'});
  const on = (await db.query(
    `select public.finora_test_mode_set($1,true,'آزمون روی CO1') r`, [CO1])).rows[0].r;
  check('TM-04', 'مالک سازمان حالت آزمون را روشن می‌کند و وضعیت قبل را برمی‌گرداند',
    on.ok === true && on.was === false && on.enabled === true,
    `was=${on.was} enabled=${on.enabled}`);

  const co1On = (await db.query(
    `select public.finora_test_mode_enabled($1,$2) e`, [ORG, CO1])).rows[0].e;
  const co2Off = (await db.query(
    `select public.finora_test_mode_enabled($1,$2) e`, [ORG, CO2])).rows[0].e;
  check('TM-05', 'روشن‌کردن یک شرکت، شرکت دیگر را روشن نمی‌کند',
    co1On === true && co2Off === false, `CO1=${co1On} CO2=${co2Off}`);

  // ================= ۴) در حالت روشن، عمل‌ها مجازند =================
  await seedPosted('P1', {co: CO1});
  const back = await attempt(() => db.query(
    `select public.finora_voucher_return_to_draft('P1','آزمون: بازگشت') r`));
  check('TM-06', 'در حالت روشن، بازگشت قطعی به موقت انجام می‌شود',
    back.ok && (await statusOf('P1')).status === 'draft',
    back.error || `status=${(await statusOf('P1')).status}`);

  const backAudit = (await db.query(
    `select count(*)::int c from public.finora_voucher_events
      where action='return_to_draft' and voucher_id='P1'`)).rows[0].c;
  check('TM-07', 'بازگشت به موقت با دلیل در ممیزی ثبت شد',
    Number(backAudit) === 1, `رویداد=${backAudit}`);

  await seedPosted('P2', {co: CO1});
  const del = await attempt(() => db.query(
    `select public.finora_voucher_direct_delete('P2','آزمون: حذف') r`));
  check('TM-08', 'در حالت روشن، حذف مستقیم انجام می‌شود و سطرها هم پاک می‌شوند',
    del.ok && (await statusOf('P2')) === undefined
    && (await db.query(`select 1 from public.records where id='P2-L'`)).rows.length === 0,
    del.error || 'حذف شد');

  // ================= ۵) دلیل اجباری =================
  await seedPosted('P3', {co: CO1});
  const noReason = await attempt(() => db.query(
    `select public.finora_voucher_return_to_draft('P3','') r`));
  check('TM-09', 'بازگشت به موقت بدون دلیل رد می‌شود، حتی در حالت آزمون',
    !noReason.ok && /FINORA_REASON_REQUIRED/.test(noReason.error), noReason.error || 'بدون دلیل انجام شد!');

  const noReasonDel = await attempt(() => db.query(
    `select public.finora_voucher_direct_delete('P3','   ') r`));
  check('TM-10', 'حذف مستقیم بدون دلیل رد می‌شود، حتی در حالت آزمون',
    !noReasonDel.ok && /FINORA_REASON_REQUIRED/.test(noReasonDel.error),
    noReasonDel.error || 'حذف شد!');

  // ================= ۶) خاموش =================
  const off = (await db.query(
    `select public.finora_test_mode_set($1,false,'پایان آزمون CO1') r`, [CO1])).rows[0].r;
  check('TM-11', 'مالک حالت آزمون را خاموش می‌کند',
    off.ok === true && off.enabled === false && (await statusOf('P3')).status === 'posted',
    `enabled=${off.enabled}`);

  // ★ مهم‌ترین سنجه: در حالت خاموش، عمل‌ها باید رد شوند
  const backOff = await attempt(() => db.query(
    `select public.finora_voucher_return_to_draft('P3','تلاش در حالت خاموش') r`));
  check('TM-12', 'در حالت خاموش، بازگشت قطعی به موقت رد می‌شود',
    !backOff.ok && /FINORA_TEST_MODE_REQUIRED/.test(backOff.error),
    backOff.error || 'در حالت خاموش هم انجام شد!');
  check('TM-13', 'سند پس از رد شدن، دست‌نخورده مانده است',
    (await statusOf('P3')).status === 'posted', `status=${(await statusOf('P3')).status}`);

  const delOff = await attempt(() => db.query(
    `select public.finora_voucher_direct_delete('P3','تلاش در حالت خاموش') r`));
  check('TM-14', 'در حالت خاموش، حذف مستقیم رد می‌شود',
    !delOff.ok && /FINORA_TEST_MODE_REQUIRED/.test(delOff.error),
    delOff.error || 'در حالت خاموش هم حذف شد!');
  check('TM-15', 'سند پس از رد شدن حذف، هنوز وجود دارد',
    (await statusOf('P3'))?.status === 'posted', 'سند پاک نشد');

  const noneAudit = (await db.query(
    `select count(*)::int c from public.finora_voucher_events
      where voucher_id='P3' and action in ('return_to_draft','delete')`)).rows[0].c;
  check('TM-16', 'تلاش رد‌شده هیچ رویداد موفقی ثبت نمی‌کند',
    Number(noneAudit) === 0, `رویداد=${noneAudit}`);

  // ================= ۷) مرز شرکت =================
  // CO1 خاموش، CO2 روشن ⇒ عمل روی سند CO1 با پرچم CO2 رد می‌شود.
  await db.query(`select public.finora_test_mode_set($1,true,'آزمون CO2') r`, [CO2]);
  await seedPosted('Q1', {co: CO2});
  const co2Ok = await attempt(() => db.query(
    `select public.finora_voucher_return_to_draft('Q1','آزمون CO2') r`));
  check('TM-17', 'عمل روی سند شرکتِ روشن، مجاز است',
    co2Ok.ok && (await statusOf('Q1')).status === 'draft', co2Ok.error || 'انجام شد');

  await seedPosted('R1', {co: CO1});
  const co1Blocked = await attempt(() => db.query(
    `select public.finora_voucher_return_to_draft('R1','شرکت خاموش') r`));
  check('TM-18', 'روشن‌بودن یک شرکت، دروازهٔ شرکت دیگر را باز نمی‌کند',
    !co1Blocked.ok && /FINORA_TEST_MODE_REQUIRED/.test(co1Blocked.error)
    && (await statusOf('R1')).status === 'posted',
    co1Blocked.error || 'از شرکت دیگر عبور کرد!');

  // ================= ۸) غیرعضو در عمل =================
  await setSession(db, {uid: OUTSIDER, license: 'on'});
  const outsiderAction = await attempt(() => db.query(
    `select public.finora_voucher_return_to_draft('Q1','تلاش غریبه') r`));
  check('TM-19', 'کاربر بیرون از سازمان در عمل هم رد می‌شود، نه فقط در روشن‌کردن پرچم',
    !outsiderAction.ok && /FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED/.test(outsiderAction.error),
    outsiderAction.error || 'عبور کرد!');

  const pass = results.filter((r) => r.ok).length;
  const fail = results.length - pass;
  console.log(`\nTOTAL ${results.length} | PASS ${pass} | FAIL ${fail}`);
  if (fail) process.exitCode = 1;
}

await main();
