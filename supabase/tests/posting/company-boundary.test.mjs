// ============================================================================
// مرز شرکت در چرخهٔ سند — آزمون **منفی**.
//
// این فایل عمداً چیزی را «موفق» نمی‌سنجد. هر سنجه اینجا ثابت می‌کند که یک
// دسترسی **رد** می‌شود. آزمونی که فقط مسیر مجاز را می‌سنجد، نبود مرز را
// نمی‌بیند: پیش از این فایل، کاربر عضو سازمان می‌توانست سند هر شرکتی را
// قطعی کند و هیچ آزمونی قرمز نمی‌شد.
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
const CLERK = 'aaaaaaaa-0000-4000-8000-000000000002';   // عضو، فقط شرکت A
const OUTSIDER = 'aaaaaaaa-0000-4000-8000-000000000003';
const CO_A = 'CO-A', CO_B = 'CO-B';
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
    '20261213130000_finora_company_test_mode.sql',
    '20261213140000_finora_company_boundary.sql']) {
    await db.exec(M(f));
  }
  await db.exec('drop trigger if exists finora_voucher_born_posted_guard on public.records;');
  await db.query(`insert into public.organizations(id,owner_user_id,name)
                  values($1,$2,'org') on conflict (id) do nothing`, [ORG, OWNER]);
  for (const [uid, isOwner] of [[OWNER, true], [CLERK, false]]) {
    await db.query(`insert into public.organization_members(organization_id,user_id,is_owner,status)
                    values($1,$2,$3,'active') on conflict do nothing`, [ORG, uid, isOwner]);
  }
  await setSession(db, {uid: OWNER, license: 'on'});
}

async function seedDraft(id, co) {
  const r = (await db.query(
    `select public.finora_voucher_next_number_internal($1,$2,'','ref') n`, [OWNER, co])).rows[0].n;
  const d = (await db.query(
    `select public.finora_voucher_next_number_internal($1,$2,$3,'draft') n`, [OWNER, co, FY])).rows[0].n;
  await db.query(
    `insert into public.records(owner_id,organization_id,collection,id,data)
     values($1,$2,'journalVouchers',$3,$4::jsonb)`,
    [OWNER, ORG, id, JSON.stringify({id, ownerUserId: OWNER, companyId: co, fiscalYearId: FY,
      status: 'draft', refNumber: String(r), draftNumber: String(d), number: String(d),
      createdBy: OWNER, date: '1405/09/01', description: 'سند ' + id})]);
}
const statusOf = async (id) => (await db.query(
  `select data from public.records where collection='journalVouchers' and id=$1`, [id])).rows[0]?.data;

async function main() {
  await boot();
  await seedDraft('A1', CO_A);
  await seedDraft('B1', CO_B);

  // ================= ۱) بی محدودیت: سازگاری عقب‌رو =================
  const noScope = (await db.query(
    `select public.finora_company_allowed($1,$2,$3) a`, [ORG, CLERK, CO_B])).rows[0].a;
  check('CB-01', 'کاربر بی محدودیت به همهٔ شرکت‌ها دسترسی دارد (نصب موجود نمی‌شکند)',
    noScope === true, `allowed=${noScope}`);

  const ownerAll = (await db.query(
    `select public.finora_company_allowed($1,$2,$3) a`, [ORG, OWNER, CO_B])).rows[0].a;
  check('CB-02', 'مالک سازمان همیشه به همهٔ شرکت‌ها دسترسی دارد',
    ownerAll === true, `allowed=${ownerAll}`);

  // ================= ۲) با محدودیت: فقط شرکت مجاز =================
  await db.query(`insert into public.finora_company_scopes(organization_id,user_id,company_id,granted_by)
                  values($1,$2,$3,$4)`, [ORG, CLERK, CO_A, OWNER]);

  const allowedA = (await db.query(
    `select public.finora_company_allowed($1,$2,$3) a`, [ORG, CLERK, CO_A])).rows[0].a;
  const deniedB = (await db.query(
    `select public.finora_company_allowed($1,$2,$3) a`, [ORG, CLERK, CO_B])).rows[0].a;
  check('CB-03', 'با محدودیت، شرکت مجاز باز و شرکت دیگر بسته است',
    allowedA === true && deniedB === false, `A=${allowedA} B=${deniedB}`);

  // ================= ۳) مرز در تغییر وضعیت =================
  // کلرک باید اختیار حسابداری داشته باشد، وگرنه آزمون پیش از رسیدن به مرز
  // شرکت با CAPABILITY_REQUIRED متوقف می‌شود و مرز سنجیده نمی‌شود.
  await setSession(db, {uid: OWNER, license: 'on'});
  const clerkMember = (await db.query(
    `select id from public.organization_members
      where organization_id=$1 and user_id=$2`, [ORG, CLERK])).rows[0].id;
  await db.query(
    `insert into public.member_module_permissions(id, organization_id, member_id, module_key, capabilities)
     values(gen_random_uuid(), $1, $2, 'accounting',
            array['create','review','finalize','configure','delete','read'])`, [ORG, clerkMember]);
  await setSession(db, {uid: CLERK, license: 'on'});
  const ownOk = await attempt(() => db.query(
    `select public.finora_voucher_transition('A1','submit',null) r`));
  check('CB-04', 'در شرکت مجاز، تغییر وضعیت انجام می‌شود',
    ownOk.ok && (await statusOf('A1')).status === 'submitted', ownOk.error || 'انجام شد');

  const crossDenied = await attempt(() => db.query(
    `select public.finora_voucher_transition('B1','submit',null) r`));
  check('CB-05', 'در شرکت غیرمجاز، تغییر وضعیت با COMPANY_SCOPE_DENIED رد می‌شود',
    !crossDenied.ok && /FINORA_COMPANY_SCOPE_DENIED/.test(crossDenied.error),
    crossDenied.error || 'از مرز شرکت عبور کرد!');
  check('CB-06', 'سند شرکت غیرمجاز پس از رد شدن، دست‌نخورده مانده است',
    (await statusOf('B1')).status === 'draft', `status=${(await statusOf('B1')).status}`);

  // ================= ۴) مرز در حذف =================
  const delCross = await attempt(() => db.query(
    `select public.finora_voucher_delete('B1','تلاش حذف بین‌شرکتی') r`));
  check('CB-07', 'حذف سند شرکت غیرمجاز رد می‌شود',
    !delCross.ok && /FINORA_COMPANY_SCOPE_DENIED/.test(delCross.error),
    delCross.error || 'حذف شد!');
  check('CB-08', 'سند پس از رد شدن حذف، هنوز وجود دارد',
    (await statusOf('B1'))?.status === 'draft', 'سند پاک نشد');

  // ================= ۵) مرز حتی با اختیار حسابداری =================
  // کلرک اختیار create/configure می‌گیرد؛ باز هم نباید از مرز شرکت بگذرد.
  await setSession(db, {uid: OWNER, license: 'on'});
  await db.query(
    `insert into public.organization_members(organization_id,user_id,is_owner,status)
     values($1,$2,false,'active') on conflict do nothing`, [ORG, CLERK]);
  await setSession(db, {uid: CLERK, license: 'on'});
  const stillDenied = await attempt(() => db.query(
    `select public.finora_voucher_delete('B1','با اختیار ولی شرکت دیگر') r`));
  check('CB-09', 'اختیار سازمانی، مرز شرکت را باز نمی‌کند',
    !stillDenied.ok && /FINORA_COMPANY_SCOPE_DENIED/.test(stillDenied.error),
    stillDenied.error || 'عبور کرد!');

  // ================= ۶) سند بدون شرکت =================
  await setSession(db, {uid: OWNER, license: 'on'});
  await db.query(
    `insert into public.records(owner_id,organization_id,collection,id,data)
     values($1,$2,'journalVouchers','NOCO',$3::jsonb)`,
    [OWNER, ORG, JSON.stringify({id: 'NOCO', ownerUserId: OWNER, fiscalYearId: FY,
      status: 'draft', createdBy: OWNER, description: 'بی شرکت'})]);
  const noCompany = await attempt(() => db.query(
    `update public.records set data = data || '{"status":"submitted"}'::jsonb
      where collection='journalVouchers' and id='NOCO' returning id`));
  check('CB-10', 'تغییر وضعیت سند بدون شرکت رد می‌شود',
    !noCompany.ok && /FINORA_COMPANY_REQUIRED/.test(noCompany.error),
    noCompany.error || 'انجام شد!');

  // ================= ۷) غیرعضو =================
  await setSession(db, {uid: OUTSIDER, license: 'on'});
  // غریبه نه عضو است، نه محدودیت دارد. بدون مرز عضویت در تابع، «نبود محدودیت»
  // می‌توانست به «مجاز» تعبیر شود — خطرناک‌ترین حالت fail-open.
  const outsider = await attempt(() => db.query(
    `select public.finora_require_company_access($1,$2,'read') r`, [ORG, CO_A]));
  check('CB-11', 'کاربر بیرون از سازمان در مرز شرکت هم رد می‌شود، نه فقط در انتقال',
    !outsider.ok && /FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED/.test(outsider.error),
    outsider.error || 'غریبه عبور کرد!');
  const outsiderTransition = await attempt(() => db.query(
    `select public.finora_voucher_transition('A1','review',null) r`));
  check('CB-12', 'کاربر بیرون از سازمان نمی‌تواند وضعیت سند را عوض کند',
    !outsiderTransition.ok
    && /FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED|FINORA_COMPANY_SCOPE_DENIED/.test(outsiderTransition.error),
    outsiderTransition.error || 'عبور کرد!');

  // ================= ۸) تریگر، نه یک مسیر خاص =================
  // عمداً مسیر انتقال را دور می‌زنیم و مستقیم UPDATE می‌زنیم. تریگر باید بگیرد.
  await setSession(db, {uid: CLERK, license: 'on'});
  const bypass = await attempt(() => db.query(
    `update public.records set data = data || '{"status":"submitted"}'::jsonb
      where collection='journalVouchers' and id='B1' returning id`));
  check('CB-13', 'دور زدن تابع انتقال هم کار نمی‌کند: تریگر مرز را می‌سنجد',
    !bypass.ok && /FINORA_COMPANY_SCOPE_DENIED/.test(bypass.error),
    bypass.error || 'با UPDATE مستقیم عبور کرد!');

  // ================= ۹) هر ویرایش، نه فقط تغییر وضعیت =================
  // نسخهٔ اول تریگر فقط «تغییر وضعیت» را می‌سنجید. ولی سندی که در وضعیت draft
  // است با UPDATE مستقیم به submitted می‌رود و همان تغییر وضعیت است؛ شرط
  // «وضعیت عوض شد» با یک UPDATE روی data هم می‌شکند. پس دروازه روی هر ویرایش
  // است، و این سنجه ثابت می‌کند ویرایش ساده هم از مرز رد می‌شود.
  await setSession(db, {uid: CLERK, license: 'on'});
  const editCross = await attempt(() => db.query(
    `update public.records set data = data || '{"description":"ویرایش شرح"}'::jsonb
      where collection='journalVouchers' and id='B1' returning id`));
  check('CB-14', 'ویرایش سادهٔ سند شرکت غیرمجاز هم رد می‌شود، نه فقط تغییر وضعیت',
    !editCross.ok && /FINORA_COMPANY_SCOPE_DENIED/.test(editCross.error),
    editCross.error || 'ویرایش عبور کرد');

  // و در شرکت مجاز، همان ویرایش انجام می‌شود — تا ثابت شود دروازه «همه چیز را
  // رد می‌کند» نیست.
  const editOwn = await attempt(() => db.query(
    `update public.records set data = data || '{"description":"ویرایش مجاز"}'::jsonb
      where collection='journalVouchers' and id='A1' returning id`));
  check('CB-15', 'همان ویرایش در شرکت مجاز انجام می‌شود (دروازه، نه دیوار)',
    editOwn.ok, editOwn.error || 'انجام شد');

  const pass = results.filter((r) => r.ok).length;
  const fail = results.length - pass;
  console.log(`\nTOTAL ${results.length} | PASS ${pass} | FAIL ${fail}`);
  if (fail) process.exitCode = 1;
}

await main();
