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
const CO1 = 'CO-TM1', CO2 = 'CO-TM2', CO_BULK = 'CO-TM-BULK';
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
  for (const f of ['20261206000000_finora_atomic_posting_engine.sql',
    '20261206140000_finora_birth_not_posted.sql',
    '20261206160000_finora_posting_helper_privileges.sql',
    '20261206170000_finora_post_source_event.sql',
    '20261208000000_finora_posting_rls_organization.sql',
    '20261211020000_finora_post_event_posting_contract.sql',
    '20261211030000_finora_update_event_posting_contract.sql',
    '20261211050000_finora_post_event_direction_guard.sql',
    '20261211080000_finora_post_event_direction_lowest_layer.sql',
    '20261211110000_finora_post_event_draft_mode.sql',
    '20261212120000_finora_voucher_numbering.sql',
    '20261212130000_finora_voucher_number_backfill.sql',
    '20261212140000_finora_voucher_lifecycle.sql',
    '20261213110000_finora_voucher_review_finalize.sql',
    '20261213120000_finora_reopen_posted_to_draft.sql',
    '20261213130000_finora_company_test_mode.sql',
    '20261213140000_finora_company_boundary.sql',
    // اصلاح این دور: سازمان صریح، snapshot کامل در ممیزی، reset سند منبع
    '20261213170000_finora_reopen_org_scope.sql',
    '20261213180000_finora_delete_snapshot.sql',
    '20261216210000_finora_voucher_workflow_hardening.sql']) {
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
  // شرکت‌ها باید واقعاً در records باشند: finora_test_mode_set حالا شرکت را
  // به سازمانش می‌سنجد تا پرچم برای شرکت سازمان دیگر ساخته نشود.
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values
    ($1,$2,'companies',$3,'{"id":"CO-TM1","name":"شرکت ۱"}'::jsonb),
    ($1,$2,'companies',$4,'{"id":"CO-TM2","name":"شرکت ۲"}'::jsonb),
    ($1,$2,'companies',$5,'{"id":"CO-TM-BULK","name":"شرکت آزمون بازگشایی"}'::jsonb)`, [OWNER, ORG, CO1, CO2, CO_BULK]);
  await db.exec('set session_replication_role = origin;');

  // خطاهای عمدی داخل PL/pgSQL گرفته می‌شوند: رد شدن SQL در PGlite به‌صورت
  // uncaughtException بیرون می‌زند و سنجه را از آزمون جدا می‌کند.
  await db.exec(`
    create or replace function public.finora_test_try_set(p_org uuid, p_co text, p_on boolean)
    returns text language plpgsql security invoker as $$
    begin perform public.finora_test_mode_set(p_org, p_co, p_on, 'x'); return 'ok';
    exception when others then return SQLERRM; end $$;

    create or replace function public.finora_test_try_return(p_id text)
    returns text language plpgsql security invoker as $$
    begin perform public.finora_voucher_return_to_draft(p_id, 'دلیل آزمون'); return 'ok';
    exception when others then return SQLERRM; end $$;

    create or replace function public.finora_test_try_delete(p_id text)
    returns text language plpgsql security invoker as $$
    begin perform public.finora_voucher_direct_delete(p_id, 'دلیل آزمون'); return 'ok';
    exception when others then return SQLERRM; end $$;

    create or replace function public.finora_test_try_legacy_delete(p_id text)
    returns text language plpgsql security invoker as $$
    begin perform public.finora_voucher_delete(p_id, 'حذف سند قطعی'); return 'ok';
    exception when others then return SQLERRM; end $$;

    create or replace function public.finora_test_try_finalize(p_uid uuid)
    returns text language plpgsql security invoker as $$
    begin perform private.finora_post_event_finalize('', p_uid, '', 100, 100); return 'ok';
    exception when others then return SQLERRM; end $$;

    create or replace function public.finora_test_try_finalize_context(
      p_id text,p_txn text,p_debit numeric,p_credit numeric)
    returns text language plpgsql security invoker as $$
    begin
      perform private.finora_post_event_finalize(p_id, auth.uid(), p_txn, p_debit, p_credit);
      return 'ok';
    exception when others then return SQLERRM;
    end $$;
  `);

  await setSession(db, {uid: OWNER, license: 'on'});
}

const trySet = async (org, co, on) => (await db.query(
  `select public.finora_test_try_set($1,$2,$3) e`, [org, co, on])).rows[0].e;

async function seedPosted(id, {co = CO1, createdBy = OWNER} = {}) {
  const r = (await db.query(
    `select public.finora_voucher_next_number_internal($1,$2,'','ref') n`, [OWNER, co])).rows[0].n;
  const d = (await db.query(
    `select public.finora_voucher_next_number_internal($1,$2,$3,'draft') n`, [OWNER, co, FY])).rows[0].n;
  const f = (await db.query(
    `select public.finora_voucher_next_number_internal($1,$2,$3,'final') n`, [OWNER, co, FY])).rows[0].n;
  // Historical posted rows are fixture data, not a live posting operation.
  // Seed parent + children with triggers disabled, then restore the real guards
  // before every assertion/RPC under test.
  await db.exec('set session_replication_role = replica;');
  try {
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
  } finally {
    await db.exec('set session_replication_role = origin;');
  }
}
async function seedDraft(id, {co = CO1, createdBy = OWNER} = {}) {
  const r = (await db.query(
    `select public.finora_voucher_next_number_internal($1,$2,'','ref') n`, [OWNER, co])).rows[0].n;
  const d = (await db.query(
    `select public.finora_voucher_next_number_internal($1,$2,$3,'draft') n`, [OWNER, co, FY])).rows[0].n;
  // Seed the historical parent/line fixture under replication role; the
  // production guards remain enabled for all operations performed by the test.
  await db.exec('set session_replication_role = replica;');
  try {
    await db.query(
      `insert into public.records(owner_id,organization_id,collection,id,data)
       values($1,$2,'journalVouchers',$3,$4::jsonb)`,
      [OWNER, ORG, id, JSON.stringify({id, ownerUserId: OWNER, companyId: co, fiscalYearId: FY,
        status: 'draft', refNumber: String(r), draftNumber: String(d), finalNumber: '',
        number: String(d), createdBy, date: '1405/09/01', description: 'سند ' + id,
        totalDebit: 100, totalCredit: 100})]);
    await db.query(
      `insert into public.records(owner_id,organization_id,collection,id,data)
       values($1,$2,'journalLines',$3,$4::jsonb)`,
      [OWNER, ORG, id + '-L', JSON.stringify({id: id + '-L', ownerUserId: OWNER,
        companyId: co, voucherId: id, accountId: 'A1', debit: 100, credit: 0})]);
  } finally {
    await db.exec('set session_replication_role = origin;');
  }
}

async function seedFinalizeVoucher(id, {
  sourceType = 'sale', sourceCollection = 'invoices',
  sourceId = 'INV-' + id, txn = 'TXN-' + id
} = {}) {
  await seedDraft(id, {co: CO1});
  await db.exec('set session_replication_role = replica;');
  try {
    await db.query(
      "update public.records set data=data || jsonb_build_object(" +
      "'sourceType',$1::text,'sourceId',$2::text,'sourceCollection',$3::text," +
      "'postingEngine','finora_post_event/v1','postingMode','posted'," +
      "'postingTxnId',$4::text,'totalDebit',100,'totalCredit',100) " +
      "where organization_id=$5 and collection='journalVouchers' and id=$6",
      [sourceType, sourceId, sourceCollection, txn, ORG, id]);
  } finally {
    await db.exec('set session_replication_role = origin;');
  }
  return {sourceId, txn};
}

async function seedFinalizeSource(id, {
  documentStatus = 'draft', journalVoucherId = '', accountingStatus = 'draft'
} = {}) {
  await db.exec('set session_replication_role = replica;');
  try {
    await db.query(
      "insert into public.records(owner_id,organization_id,collection,id,data) " +
      "values($1,$2,'invoices',$3,$4::jsonb)",
      [OWNER, ORG, id, JSON.stringify({
        id, companyId: CO1, grandTotal: 100, documentStatus,
        journalVoucherId, accountingStatus
      })]);
  } finally {
    await db.exec('set session_replication_role = origin;');
  }
}

const tryFinalizeContext = async (id, txn, debit = 100, credit = 100) => {
  await db.query("select set_config('finora.txn',$1,false)", [txn]);
  return (await db.query(
    "select public.finora_test_try_finalize_context($1,$2,$3,$4) e",
    [id, txn, debit, credit])).rows[0].e;
};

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
  const byAccountant = await trySet(ORG, CO1, true);
  check('TM-02', 'کاربر غیرمالک، حتی با نقش حسابداری، حالت آزمون را روشن نمی‌کند',
    /FINORA_OWNER_ONLY/.test(byAccountant), byAccountant);

  await setSession(db, {uid: OUTSIDER, license: 'on'});
  const byOutsider = await trySet(ORG, CO1, true);
  check('TM-03', 'کاربر بیرون از سازمان رد می‌شود',
    /FINORA_OWNER_ONLY/.test(byOutsider), byOutsider);

  // ================= ۳) مالک روشن می‌کند =================
  await setSession(db, {uid: OWNER, license: 'on'});
  const on = (await db.query(
    `select public.finora_test_mode_set($1,$2,true,'آزمون روی CO1') r`, [ORG, CO1])).rows[0].r;
  check('TM-04', 'مالک سازمان حالت آزمون را روشن می‌کند و وضعیت قبل را برمی‌گرداند',
    on.ok === true && on.was === false && on.enabled === true,
    `was=${on.was} enabled=${on.enabled}`);

  const co1On = (await db.query(
    `select public.finora_test_mode_enabled($1,$2) e`, [ORG, CO1])).rows[0].e;
  const co2Off = (await db.query(
    `select public.finora_test_mode_enabled($1,$2) e`, [ORG, CO2])).rows[0].e;
  check('TM-05', 'روشن‌کردن یک شرکت، شرکت دیگر را روشن نمی‌کند',
    co1On === true && co2Off === false, `CO1=${co1On} CO2=${co2Off}`);

  // حالت آزمون به‌تنهایی مجوز حسابداری نیست؛ هر دو RPC پرخطر باید
  // اختیار configure/finalize را در خود سرور بررسی کنند.
  await seedPosted('AUTH-RETURN', {co: CO1});
  await seedDraft('AUTH-DELETE', {co: CO1});
  await setSession(db, {uid: ACCOUNTANT, license: 'on'});
  const unauthorizedReturn = (await db.query(
    `select public.finora_test_try_return('AUTH-RETURN') e`)).rows[0].e;
  const unauthorizedDelete = (await db.query(
    `select public.finora_test_try_delete('AUTH-DELETE') e`)).rows[0].e;
  check('TM-05A', 'عضو فاقد configure/finalize نمی‌تواند RPC بازگشایی یا حذف مستقیم را دور بزند',
    /FINORA_CAPABILITY_REQUIRED/.test(unauthorizedReturn)
    && /FINORA_CAPABILITY_REQUIRED/.test(unauthorizedDelete)
    && (await statusOf('AUTH-RETURN'))?.status === 'posted'
    && (await statusOf('AUTH-DELETE'))?.status === 'draft',
    `return=${unauthorizedReturn} delete=${unauthorizedDelete}`);
  await setSession(db, {uid: OWNER, license: 'on'});

  // اختیار بالا به‌تنهایی نباید اجازهٔ عملیات آزمایشی مالک‌محور را به عضو بدهد.
  const accountantMemberId=(await db.query(
    `select id from public.organization_members where organization_id=$1 and user_id=$2`,
    [ORG,ACCOUNTANT])).rows[0].id;
  await db.query(`insert into public.member_module_permissions
    (id,organization_id,member_id,module_key,capabilities)
    values('TM-ACCOUNTANT-PRIV',$1,$2,'accounting',array['configure','finalize'])`,
    [ORG,accountantMemberId]);
  await seedPosted('OWNER-RETURN');
  await seedDraft('OWNER-DELETE');
  await setSession(db, {uid: ACCOUNTANT, license: 'on'});
  const privilegedNonOwnerReturn=(await db.query(
    `select public.finora_test_try_return('OWNER-RETURN') e`)).rows[0].e;
  const privilegedNonOwnerDelete=(await db.query(
    `select public.finora_test_try_delete('OWNER-DELETE') e`)).rows[0].e;
  check('TM-05B', 'عضو غیرمالک حتی با configure/finalize نمی‌تواند بازگشایی یا حذف آزمایشی کند',
    /FINORA_OWNER_ONLY/.test(privilegedNonOwnerReturn)
    && /FINORA_OWNER_ONLY/.test(privilegedNonOwnerDelete)
    && (await statusOf('OWNER-RETURN'))?.status==='posted'
    && (await statusOf('OWNER-DELETE'))?.status==='draft',
    `return=${privilegedNonOwnerReturn} delete=${privilegedNonOwnerDelete}`);
  await setSession(db, {uid: OWNER, license: 'on'});

  // Legacy public delete RPC must retain its explicit posted-document denial.
  await seedPosted('LEGACY-POSTED-DELETE');
  const legacyPostedDelete=(await db.query(
    `select public.finora_test_try_legacy_delete('LEGACY-POSTED-DELETE') e`)).rows[0].e;
  check('TM-05C0', 'RPC قدیمی حذف، سند قطعی را با کد قراردادی رد می‌کند',
    /FINORA_VOUCHER_DELETE_DRAFT_ONLY/.test(legacyPostedDelete)
      && (await statusOf('LEGACY-POSTED-DELETE'))?.status === 'posted',
    legacyPostedDelete || 'سند قطعی نباید حذف شود');

  // The finalizer is intentionally callable only as a guarded internal step;
  // its empty-context branch is tested directly so the server error is not dead code.
  const missingPostingContext=(await db.query(
    `select public.finora_test_try_finalize($1) e`,[OWNER])).rows[0].e;
  check('TM-05C1', 'finalizer بدون شناسه یا تراکنش، کد FINORA_POSTING_CONTEXT_REQUIRED می‌دهد',
    /FINORA_POSTING_CONTEXT_REQUIRED/.test(missingPostingContext),
    missingPostingContext || 'context خالی باید رد شود');

  await seedPosted('POSTED-BYPASS');
  const postedDirectDelete=(await db.query(
    `select public.finora_test_try_delete('POSTED-BYPASS') e`)).rows[0].e;
  check('TM-05C', 'حذف مستقیم سند posted بدون بازگشت به draft رد می‌شود',
    /FINORA_VOUCHER_MUST_BE_DRAFT/.test(postedDirectDelete)
    && (await statusOf('POSTED-BYPASS'))?.status==='posted',
    postedDirectDelete || 'حذف مستقیم باید رد شود');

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
  const reopenP2 = await attempt(() => db.query(
    `select public.finora_voucher_return_to_draft('P2','بازگشایی پیش از حذف') r`));
  const del = await attempt(() => db.query(
    `select public.finora_voucher_direct_delete('P2','آزمون: حذف') r`));
  check('TM-08', 'پس از بازگشت به draft، حذف مستقیم انجام می‌شود و سطرها هم پاک می‌شوند',
    reopenP2.ok && del.ok && (await statusOf('P2')) === undefined
    && (await db.query(`select 1 from public.records where id='P2-L'`)).rows.length === 0,
    reopenP2.error || del.error || 'حذف شد');

  // ================= ۵) دلیل اجباری =================
  await seedPosted('P3', {co: CO1});
  // دلیل تهی: عضویت و حالت آزمون هر دو برقرارند، پس تنها دلیل رد باید
  // FINORA_REASON_REQUIRED باشد — نه خطای دیگری که تصادفاً رخ داده.
  await db.exec(`
    create or replace function public.finora_test_try_noreason(p_kind text, p_id text)
    returns text language plpgsql security invoker as $$
    begin
      if p_kind = 'return' then
        perform public.finora_voucher_return_to_draft(p_id, '   ');
      else
        perform public.finora_voucher_direct_delete(p_id, '');
      end if;
      return 'ok';
    exception when others then return SQLERRM; end $$;
  `);
  const noReason = (await db.query(`select public.finora_test_try_noreason('return','P3') e`)).rows[0].e;
  check('TM-09', 'بازگشت به موقت بدون دلیل رد می‌شود، حتی در حالت آزمون',
    /FINORA_REASON_REQUIRED/.test(noReason), noReason);

  const noReasonDel = (await db.query(`select public.finora_test_try_noreason('delete','P3') e`)).rows[0].e;
  check('TM-10', 'حذف مستقیم بدون دلیل رد می‌شود، حتی در حالت آزمون',
    /FINORA_REASON_REQUIRED/.test(noReasonDel), noReasonDel);

  // ================= ۶) خاموش =================
  const off = (await db.query(
    `select public.finora_test_mode_set($1,$2,false,'پایان آزمون CO1') r`, [ORG, CO1])).rows[0].r;
  check('TM-11', 'مالک حالت آزمون را خاموش می‌کند',
    off.ok === true && off.enabled === false && (await statusOf('P3')).status === 'posted',
    `enabled=${off.enabled}`);

  // ★ مهم‌ترین سنجه: در حالت خاموش، عمل‌ها باید رد شوند
  const backOff = (await db.query(`select public.finora_test_try_return('P3') e`)).rows[0].e;
  check('TM-12', 'در حالت خاموش، بازگشت قطعی به موقت رد می‌شود',
    /FINORA_TEST_MODE_REQUIRED/.test(backOff), backOff);
  check('TM-13', 'سند پس از رد شدن، دست‌نخورده مانده است',
    (await statusOf('P3')).status === 'posted', `status=${(await statusOf('P3')).status}`);

  const delOff = (await db.query(`select public.finora_test_try_delete('P3') e`)).rows[0].e;
  check('TM-14', 'در حالت خاموش، حذف مستقیم رد می‌شود',
    /FINORA_TEST_MODE_REQUIRED/.test(delOff), delOff);
  check('TM-15', 'سند پس از رد شدن حذف، هنوز وجود دارد',
    (await statusOf('P3'))?.status === 'posted', 'سند پاک نشد');

  const noneAudit = (await db.query(
    `select count(*)::int c from public.finora_voucher_events
      where voucher_id='P3' and action in ('return_to_draft','delete')`)).rows[0].c;
  check('TM-16', 'تلاش رد‌شده هیچ رویداد موفقی ثبت نمی‌کند',
    Number(noneAudit) === 0, `رویداد=${noneAudit}`);

  // ================= ۷) مرز شرکت =================
  // CO1 خاموش، CO2 روشن ⇒ عمل روی سند CO1 با پرچم CO2 رد می‌شود.
  await db.query(`select public.finora_test_mode_set($1,$2,true,'آزمون CO2') r`, [ORG, CO2]);
  await seedPosted('Q1', {co: CO2});
  const co2Ok = await attempt(() => db.query(
    `select public.finora_voucher_return_to_draft('Q1','آزمون CO2') r`));
  check('TM-17', 'عمل روی سند شرکتِ روشن، مجاز است',
    co2Ok.ok && (await statusOf('Q1')).status === 'draft', co2Ok.error || 'انجام شد');

  await seedPosted('R1', {co: CO1});
  const co1Blocked = (await db.query(`select public.finora_test_try_return('R1') e`)).rows[0].e;
  check('TM-18', 'روشن‌بودن یک شرکت، دروازهٔ شرکت دیگر را باز نمی‌کند',
    /FINORA_TEST_MODE_REQUIRED/.test(co1Blocked) && (await statusOf('R1')).status === 'posted',
    co1Blocked);

  // ================= ۸) غیرعضو در عمل =================
  await setSession(db, {uid: OUTSIDER, license: 'on'});
  const outsiderAction = (await db.query(`select public.finora_test_try_return('Q1') e`)).rows[0].e;
  check('TM-19', 'کاربر بیرون از سازمان در عمل هم رد می‌شود، نه فقط در روشن‌کردن پرچم',
    /FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED/.test(outsiderAction), outsiderAction);

  // ================= ۹) سازمان صریح =================
  // کاربری که مالک دو سازمان است: پرچم باید در سازمانی بنشیند که صریح
  // خواسته شده، نه در «اولین عضویت مالک» — که می‌توانست بی‌صدا سازمان
  // اشتباه را روشن کند.
  await setSession(db, {uid: OWNER, license: 'on'});
  const ORG2 = '0f000000-0000-4000-8000-000000000099';
  const CO3 = 'CO-TM3';
  await db.query(`insert into public.organizations(id,owner_user_id,name) values($1,$2,'org2')`,
    [ORG2, OWNER]);
  await db.query(`insert into public.organization_members(organization_id,user_id,is_owner,status)
                  values($1,$2,true,'active')`, [ORG2, OWNER]);
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
                  values($1,$2,'companies',$3,'{"id":"CO-TM3","name":"شرکت ۳"}'::jsonb)`,
    [OWNER, ORG2, CO3]);
  await db.exec('set session_replication_role = origin;');

  const twoOrgs = (await db.query(
    `select public.finora_test_mode_set($1,$2,true,'آزمون سازمان دوم') r`, [ORG2, CO3])).rows[0].r;
  const en2 = (await db.query(`select public.finora_test_mode_enabled($1,$2) e`, [ORG2, CO3])).rows[0].e;
  const en1 = (await db.query(`select public.finora_test_mode_enabled($1,$2) e`, [ORG, CO1])).rows[0].e;
  check('TM-20', 'سازمان صریح: پرچم در همان سازمانی می‌نشیند که خواسته شده',
    twoOrgs.organizationId === ORG2 && en2 === true && en1 === false,
    `org=${twoOrgs.organizationId} ORG2=${en2} ORG1/CO1=${en1}`);

  // شرکت سازمان دیگر: پرچم نباید برایش ساخته شود.
  const wrongCo = await trySet(ORG2, CO1, true);
  check('TM-21', 'شرکتِ سازمان دیگر رد می‌شود (پرچم برای شرکت غریبه ساخته نمی‌شود)',
    /FINORA_COMPANY_NOT_IN_ORGANIZATION/.test(wrongCo), wrongCo);

  await db.exec(`
    create or replace function public.finora_test_try_set_nullorg(p_co text)
    returns text language plpgsql security invoker as $$
    begin perform public.finora_test_mode_set(null, p_co, true, 'x'); return 'ok';
    exception when others then return SQLERRM; end $$;
  `);
  const noOrg = (await db.query(`select public.finora_test_try_set_nullorg($1) e`, [CO1])).rows[0].e;
  check('TM-22', 'سازمان تهی رد می‌شود؛ سرور سازمان را حدس نمی‌زند',
    /FINORA_ORGANIZATION_REQUIRED/.test(noOrg), noOrg);

  // ================= ۱۰) snapshot کامل در ممیزی حذف =================
  await db.query(`select public.finora_test_mode_set($1,$2,true,'آزمون حذف') r`, [ORG, CO1]);
  await seedPosted('SD1', {co: CO1});
  // Preserve the posted snapshot first; dimensions are then added to the draft
  // through the real guard, with an explicit voucher parent, before deletion.
  await db.query(`select public.finora_voucher_return_to_draft('SD1','بازگشایی پیش از حذف snapshot')`);
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values($1,$2,'journalLineDimensions','SD1-D',$3::jsonb)`,
    [OWNER, ORG, JSON.stringify({id:'SD1-D',ownerUserId:OWNER,companyId:CO1,
      voucherId:'SD1',journalVoucherId:'SD1',journalLineId:'SD1-L',
      dimensionTypeId:'DT',dimensionValueId:'DV'})]);
  const delSnap = (await db.query(
    `select public.finora_voucher_direct_delete('SD1','آزمون: حذف با snapshot') r`)).rows[0].r;
  const snapRows = (await db.query(
    `select reason from public.finora_voucher_events
      where voucher_id='SD1' and action='snapshot'`)).rows;
  const snapshots = snapRows.map((row) => {
    try { return JSON.parse(row.reason || 'null'); } catch { return null; }
  }).filter(Boolean);
  const postedSnapshot = snapshots.find((snap) => !!snap.numbers?.finalNumber);
  const dimensionSnapshot = snapshots.find((snap) =>
    (snap.lines || []).some((line) =>
      (line.dimensions || []).some((dimension) => dimension.dimensionValueId === 'DV')));

  check('TM-23', 'بازگشایی و حذف، هر دو snapshot ممیزی مستقل ثبت می‌کنند',
    snapshots.length >= 2, `snapshots=${snapshots.length}`);
  check('TM-24', 'snapshot پیش از بازگشایی شماره قطعی، سند و آرتیکل‌ها را حفظ می‌کند',
    !!postedSnapshot && postedSnapshot.voucher?.id === 'SD1'
    && Array.isArray(postedSnapshot.lines) && postedSnapshot.lines.length >= 1,
    postedSnapshot ? `lines=${postedSnapshot.lines?.length} final=${postedSnapshot.numbers?.finalNumber}` : 'snapshot قطعی نیست');
  check('TM-25', 'snapshot پیش از حذف ابعاد هر سطر را جدا نگه می‌دارد',
    !!dimensionSnapshot,
    dimensionSnapshot ? JSON.stringify(dimensionSnapshot.lines[0]?.dimensions) : 'dimension snapshot نیست');
  check('TM-26', 'مبلغ سطر و کد حساب در snapshot هست (برای بازسازی تاریخچه)',
    !!postedSnapshot && Number(postedSnapshot.lines[0].debit) === 100
    && postedSnapshot.voucher.totalDebit === 100,
    postedSnapshot ? `line debit=${postedSnapshot.lines[0]?.debit} voucher=${postedSnapshot.voucher?.totalDebit}` : '—');
  check('TM-27', 'حذف نتیجهٔ snapshot را هم برمی‌گرداند (اندازه، نه ادعا)',
    Number(delSnap.snapshotBytes) > 50, `bytes=${delSnap.snapshotBytes}`);

  // ================= ۱۱) حذف، سند منبع را reset می‌کند =================
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
                  values($1,$2,'invoices','INV-D','{"id":"INV-D","companyId":"CO-TM1","status":"registered","accountingStatus":"posted","documentStatus":"posted","journalVoucherId":"SD2"}'::jsonb)`,
    [OWNER, ORG]);
  await db.exec('set session_replication_role = origin;');
  await seedPosted('SD2', {co: CO1});
  // پیوند دوطرفهٔ واقعی: سند دفتری به فاکتور اشاره کند (با role replica تا
  // دادهٔ موجود بازسازی شود، نه دور زدن گارد در مسیر محصول).
  await db.exec('set session_replication_role = replica;');
  await db.query(`update public.records set data = data || '{"sourceType":"sale","sourceId":"INV-D"}'::jsonb
                   where collection='journalVouchers' and id='SD2'`);
  await db.exec('set session_replication_role = origin;');

  const reopenSD2 = await attempt(() => db.query(
    `select public.finora_voucher_return_to_draft('SD2','بازگشایی پیش از حذف منبع') r`));
  const delSrc = (await db.query(
    `select public.finora_voucher_direct_delete('SD2','آزمون: حذف با منبع') r`)).rows[0].r;
  const invAfter = (await db.query(
    `select data from public.records where collection='invoices' and id='INV-D'`)).rows[0].data;
  check('TM-28', 'پس از بازگشایی مالک، حذف سند منبع پیوندی را در همان شرکت به draft نگه می‌دارد',
    reopenSD2.ok && delSrc.sourceReset === true && invAfter.accountingStatus === 'draft'
    && invAfter.documentStatus === 'draft' && invAfter.status === 'registered',
    `sourceReset=${delSrc.sourceReset} acc=${invAfter.accountingStatus} doc=${invAfter.documentStatus}`);

  // ================= ۱۲) بازگشت به موقت هم snapshot دارد =================
  await seedPosted('SD3', {co: CO1});
  const ret = (await db.query(
    `select public.finora_voucher_return_to_draft('SD3','آزمون: بازگشت با snapshot') r`)).rows[0].r;
  const retSnap = (await db.query(
    `select reason from public.finora_voucher_events
      where voucher_id='SD3' and action='snapshot'`)).rows[0];
  let rs = null; try { rs = JSON.parse(retSnap?.reason || 'null'); } catch (e) { rs = null; }
  check('TM-29', 'بازگشت قطعی به موقت هم snapshot کامل می‌نویسد (شمارهٔ قطعی پیش از پاک شدن)',
    !!rs && !!rs.numbers?.finalNumber && Number(ret.snapshotBytes) > 50,
    rs ? `final=${rs.numbers.finalNumber} bytes=${ret.snapshotBytes}` : 'snapshot نیست');

  // snapshot فقط تابع داخلی است؛ اعطای EXECUTE مستقیم به authenticated
  // می‌توانست دادهٔ سند سازمان دیگر را از مسیر SECURITY DEFINER افشا کند.
  const snapshotExposed = (await db.query(
    `select has_function_privilege('authenticated',
      'public.finora_voucher_snapshot(text,uuid,uuid)','execute') allowed`)).rows[0].allowed;
  check('TM-30', 'snapshot برای فراخوان مستقیم authenticated مجاز نیست',
    snapshotExposed === false, `allowed=${snapshotExposed}`);

  // بازگشت سند ثبت چک باید accountingStatus را reset کند، اما وضعیت بیرونی چک
  // (ثبت‌شده/وصول‌شده/برگشتی) را دست‌کاری نکند.
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values($1,$2,'cheques','CHQ-D','{"id":"CHQ-D","companyId":"CO-TM1","status":"registered","accountingStatus":"posted"}'::jsonb)`,
    [OWNER, ORG]);
  await db.exec('set session_replication_role = origin;');
  await seedPosted('SD4', {co: CO1});
  await db.exec('set session_replication_role = replica;');
  await db.query(`update public.records set data=data || '{"sourceType":"cheque_event","sourceId":"CHQ-D:registration"}'::jsonb
    where collection='journalVouchers' and id='SD4'`);
  await db.exec('set session_replication_role = origin;');
  const chequeReset = (await db.query(
    `select public.finora_voucher_return_to_draft('SD4','آزمون بازگشت چک') r`)).rows[0].r;
  const chequeAfter = (await db.query(
    `select data from public.records where collection='cheques' and id='CHQ-D'`)).rows[0].data;
  check('TM-31', 'بازگشت سند چک، accountingStatus را draft می‌کند ولی status بیرونی را حفظ می‌کند',
    chequeReset.sourceReset === true && chequeAfter.status === 'registered'
      && chequeAfter.accountingStatus === 'draft',
    JSON.stringify({sourceReset:chequeReset.sourceReset,status:chequeAfter.status,
      accountingStatus:chequeAfter.accountingStatus}));

  // اگر سند منبع وجود نداشته باشد، بازگشایی باید اتمیک rollback شود.
  await setSession(db, {uid: OWNER, license: 'on'});
  await seedPosted('SD5', {co: CO1});
  await db.exec('set session_replication_role = replica;');
  await db.query(`update public.records set data=data || '{"sourceType":"cheque_event","sourceId":"CHQ-MISSING:registration"}'::jsonb
    where collection='journalVouchers' and id='SD5'`);
  await db.exec('set session_replication_role = origin;');
  const missingSourceReset = (await db.query(
    `select public.finora_test_try_return('SD5') e`)).rows[0].e;
  check('TM-32', 'بازگشایی بدون تأیید reset منبع rollback می‌شود',
    /FINORA_SOURCE_RESET_NOT_CONFIRMED/.test(missingSourceReset)
      && (await statusOf('SD5'))?.status === 'posted',
    missingSourceReset || 'سند باید posted باقی بماند');

  // A voucher's source link must never reset a same-tenant row owned by
  // another user. owner_id is an authority attribute even inside one org.
  await seedPosted('SD6', {co: CO1});
  await db.exec('set session_replication_role = replica;');
  await db.query(`update public.records set data=data || '{"sourceType":"sale","sourceId":"INV-OWNER-MISMATCH"}'::jsonb
    where collection='journalVouchers' and id='SD6'`);
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values($1,$2,'invoices','INV-OWNER-MISMATCH',
      '{"id":"INV-OWNER-MISMATCH","companyId":"CO-TM1","accountingStatus":"posted","documentStatus":"posted"}'::jsonb)`,
    [ACCOUNTANT, ORG]);
  await db.exec('set session_replication_role = origin;');
  const ownerMismatchReset = (await db.query(
    `select public.finora_test_try_return('SD6') e`)).rows[0].e;
  const mismatchedSource = (await db.query(
    `select data from public.records where collection='invoices' and id='INV-OWNER-MISMATCH'`)).rows[0].data;
  check('TM-33', 'بازگشایی سند نمی‌تواند منبع متعلق به مالک ردیف دیگری را تغییر دهد',
    /FINORA_SOURCE_RESET_NOT_CONFIRMED/.test(ownerMismatchReset)
      && (await statusOf('SD6'))?.status === 'posted'
      && mismatchedSource.accountingStatus === 'posted'
      && mismatchedSource.documentStatus === 'posted',
    ownerMismatchReset || JSON.stringify(mismatchedSource));

  // A source in the same tenant and owner but a different company is also out
  // of scope for this voucher's reset operation.
  await setSession(db, {uid: OWNER, license: 'on'});
  await db.query(`select public.finora_test_mode_set($1,$2,true,'آزمون مرز شرکت')`,[ORG,CO1]);
  await seedPosted('SD7', {co: CO1});
  await db.exec('set session_replication_role = replica;');
  await db.query(`update public.records set data=data || '{"sourceType":"sale","sourceId":"INV-COMPANY-MISMATCH"}'::jsonb
    where collection='journalVouchers' and id='SD7'`);
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values($1,$2,'invoices','INV-COMPANY-MISMATCH',
      '{"id":"INV-COMPANY-MISMATCH","companyId":"CO-TM2","accountingStatus":"posted","documentStatus":"posted"}'::jsonb)`,
    [OWNER, ORG]);
  await db.exec('set session_replication_role = origin;');
  const companyMismatchReset = (await db.query(
    `select public.finora_test_try_return('SD7') e`)).rows[0].e;
  const companyMismatchedSource = (await db.query(
    `select data from public.records where collection='invoices' and id='INV-COMPANY-MISMATCH'`)).rows[0].data;
  check('TM-33B','بازگشایی سند نمی‌تواند منبع متعلق به شرکت دیگری را تغییر دهد',
    /FINORA_SOURCE_RESET_NOT_CONFIRMED/.test(companyMismatchReset)
      && (await statusOf('SD7'))?.status==='posted'
      && companyMismatchedSource.accountingStatus==='posted'
      && companyMismatchedSource.documentStatus==='posted',
    companyMismatchReset || JSON.stringify(companyMismatchedSource));

  // Guard individual reversal transitions: a reversal is reopened/deleted only
  // together with its original through the organization-level operation.
  await setSession(db, {uid: OWNER, license: 'on'});
  await db.query(`select public.finora_test_mode_set($1,$2,true,'گیت برگشت سازمانی')`,[ORG,CO_BULK]);
  await seedPosted('BULK-GUARD-ORIG',{co:CO_BULK});
  await db.exec('set session_replication_role = replica;');
  await db.query(`update public.records
    set data=data || jsonb_build_object('status','reversed','reversalVoucherId','BULK-GUARD-POSTED-REV')
    where organization_id=$1 and collection='journalVouchers' and id='BULK-GUARD-ORIG'`,[ORG]);
  await db.exec('set session_replication_role = origin;');

  await seedPosted('BULK-GUARD-POSTED-REV',{co:CO_BULK});
  await db.exec('set session_replication_role = replica;');
  await db.query(`update public.records
    set data=data || jsonb_build_object('sourceType','reversal','sourceId','BULK-GUARD-ORIG',
      'isReversal',true,'reversalOf','BULK-GUARD-ORIG')
    where organization_id=$1 and collection='journalVouchers' and id='BULK-GUARD-POSTED-REV'`,[ORG]);
  await db.exec('set session_replication_role = origin;');
  const individualReversalReturn=(await db.query(
    `select public.finora_test_try_return('BULK-GUARD-POSTED-REV') e`)).rows[0].e;
  check('TM-34C','سند برگشت قطعی جداگانه بازگشایی نمی‌شود',
    /FINORA_REVERSAL_REQUIRES_ORG_REOPEN/.test(individualReversalReturn)
      && (await statusOf('BULK-GUARD-POSTED-REV'))?.status==='posted',
    individualReversalReturn || 'سند برگشت باید با سند اصلی بازگشایی شود');

  await seedDraft('BULK-GUARD-DRAFT-REV',{co:CO_BULK});
  await db.exec('set session_replication_role = replica;');
  await db.query(`update public.records
    set data=data || jsonb_build_object('sourceType','reversal','sourceId','BULK-GUARD-ORIG',
      'isReversal',true,'reversalOf','BULK-GUARD-ORIG')
    where organization_id=$1 and collection='journalVouchers' and id='BULK-GUARD-DRAFT-REV'`,[ORG]);
  await db.exec('set session_replication_role = origin;');
  const prematureReversalDelete=(await db.query(
    `select public.finora_test_try_delete('BULK-GUARD-DRAFT-REV') e`)).rows[0].e;
  check('TM-34D','سند برگشت موقت تا بازگشایی سند اصلی قابل حذف نیست',
    /FINORA_REVERSAL_ORIGINAL_NOT_REOPENED/.test(prematureReversalDelete)
      && (await statusOf('BULK-GUARD-ORIG'))?.status==='reversed'
      && (await statusOf('BULK-GUARD-DRAFT-REV'))?.status==='draft',
    prematureReversalDelete || 'سند اصلی هنوز بازگشایی نشده است');

  // بازگشایی گروهی باید voucher برگشت را هم بشناسد؛ sourceType=reversal منبع عملیاتی نیست.
  await seedPosted('BULK-ORIG', {co:CO_BULK});
  await db.exec('set session_replication_role = replica;');
  await db.query(`update public.records
    set data=data || jsonb_build_object('status','reversed','reversalVoucherId','BULK-REV','reversedAt',now())
    where organization_id=$1 and collection='journalVouchers' and id='BULK-ORIG'`,[ORG]);
  await db.exec('set session_replication_role = origin;');
  // Allocate real unique reference/draft/final numbers for the reversal fixture.
  await seedPosted('BULK-REV',{co:CO_BULK});
  await db.exec('set session_replication_role = replica;');
  await db.query(`update public.records
    set data=data || jsonb_build_object('sourceType','reversal','sourceId','BULK-ORIG',
      'voucherType','reversal','isReversal',true,'reversalOf','BULK-ORIG')
    where organization_id=$1 and collection='journalVouchers' and id='BULK-REV'`,[ORG]);
  await db.exec('set session_replication_role = origin;');

  // A source row in the same organization but owned by another member must
  // not be reset by a voucher owned by OWNER during the organization reopen.
  await seedPosted('BULK-OWNER-SOURCE-MISMATCH',{co:CO_BULK});
  await db.exec('set session_replication_role = replica;');
  await db.query(`update public.records
    set data=data || jsonb_build_object('sourceType','sale','sourceId','INV-BULK-OWNER-MISMATCH')
    where organization_id=$1 and collection='journalVouchers' and id='BULK-OWNER-SOURCE-MISMATCH'`,[ORG]);
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values($1,$2,'invoices','INV-BULK-OWNER-MISMATCH',
      '{"id":"INV-BULK-OWNER-MISMATCH","companyId":"CO-TM-BULK","accountingStatus":"posted","documentStatus":"posted"}'::jsonb),
    ($1,$2,'invoices','INV-BULK-COMPANY-MISMATCH',
      '{"id":"INV-BULK-COMPANY-MISMATCH","companyId":"CO-TM1","accountingStatus":"posted","documentStatus":"posted"}'::jsonb)`,
    [ACCOUNTANT,ORG]);
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values($1,$2,'journalVouchers','BULK-COMPANY-MISMATCH',
      '{"id":"BULK-COMPANY-MISMATCH","companyId":"CO-TM-BULK","fiscalYearId":"55555555-5555-4555-8555-555555555551","status":"posted","sourceType":"sale","sourceId":"INV-BULK-COMPANY-MISMATCH","createdBy":"aaaaaaaa-0000-4000-8000-000000000001"}'::jsonb)`,
    [OWNER,ORG]);
  await db.exec('set session_replication_role = origin;');

  const bulkReopen=await attempt(()=>db.query(
    `select public.finora_reopen_all_posted($1,false,$2,'بازگشایی آزمون برگشت') r`,[ORG,CO_BULK]));
  const bulkOriginal=(await db.query(
    `select data from public.records where organization_id=$1 and collection='journalVouchers' and id='BULK-ORIG'`,[ORG])).rows[0]?.data;
  const bulkReversal=(await db.query(
    `select data from public.records where organization_id=$1 and collection='journalVouchers' and id='BULK-REV'`,[ORG])).rows[0]?.data;
  check('TM-34', 'بازگشایی گروهی باید سند اصلی و سند برگشت را اتمیک به draft برگرداند',
    bulkReopen.ok && bulkOriginal?.status==='draft' && bulkReversal?.status==='draft'
      && !bulkOriginal?.reversalVoucherId && !bulkReversal?.reversalOf,
    bulkReopen.error || JSON.stringify({original:bulkOriginal?.status,reversal:bulkReversal?.status,
      originalLink:bulkOriginal?.reversalVoucherId,reversalLink:bulkReversal?.reversalOf}));

  const bulkOwnerMismatchSource=(await db.query(
    `select data from public.records where organization_id=$1 and collection='invoices'
      and id='INV-BULK-OWNER-MISMATCH'`,[ORG])).rows[0]?.data;
  check('TM-34A','بازگشایی گروهی منبع متعلق به مالک دیگری در همان سازمان را تغییر نمی‌دهد',
    bulkReopen.ok && bulkOwnerMismatchSource?.accountingStatus==='posted'
      && bulkOwnerMismatchSource?.documentStatus==='posted',
    bulkReopen.error || JSON.stringify(bulkOwnerMismatchSource));

  const bulkCompanyMismatchSource=(await db.query(
    `select data from public.records where organization_id=$1 and collection='invoices'
      and id='INV-BULK-COMPANY-MISMATCH'`,[ORG])).rows[0]?.data;
  check('TM-34E','بازگشایی گروهی منبع متعلق به شرکت دیگری را تغییر نمی‌دهد',
    bulkReopen.ok && bulkCompanyMismatchSource?.accountingStatus==='posted'
      && bulkCompanyMismatchSource?.documentStatus==='posted',
    bulkReopen.error || JSON.stringify(bulkCompanyMismatchSource));

  await db.query(`select public.finora_test_mode_set($1,$2,true,'حذف سند برگشت پس از بازگشایی')`,[ORG,CO_BULK]);
  const deleteReversal=await attempt(()=>db.query(
    `select public.finora_voucher_direct_delete('BULK-REV','حذف دستی پس از بازگشایی گروهی') r`));
  const originalAfterReversalDelete=(await db.query(
    `select data from public.records where organization_id=$1 and collection='journalVouchers' and id='BULK-ORIG'`,[ORG])).rows[0]?.data;
  const reversalAfterDelete=(await db.query(
    `select 1 from public.records where organization_id=$1 and collection='journalVouchers' and id='BULK-REV'`,[ORG])).rows.length;
  check('TM-34B', 'سند برگشت فقط پس از بازگشایی سازمانی قابل حذف دستی است',
    deleteReversal.ok && reversalAfterDelete===0 && originalAfterReversalDelete?.status==='draft'
      && !originalAfterReversalDelete?.reversalVoucherId,
    deleteReversal.error || `reversalRows=${reversalAfterDelete} original=${originalAfterReversalDelete?.status}`);

  // حذف مستقیمِ سند ثبت چک باید پیوند منبع را هم پاک کند؛ منبع نباید به سند حذف‌شده اشاره کند.
  await setSession(db, {uid: OWNER, license: 'on'});
  await seedDraft('CHQ-DIRECT-DELETE',{co:CO_BULK});
  await db.exec('set session_replication_role = replica;');
  await db.query(`update public.records set data=data || jsonb_build_object(
    'sourceType','cheque_event','sourceId','CHQ-DIRECT-DELETE:registration','voucherType','cheque')
    where collection='journalVouchers' and id='CHQ-DIRECT-DELETE'`);
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values($1,$2,'cheques','CHQ-DIRECT-DELETE',
      '{"id":"CHQ-DIRECT-DELETE","companyId":"CO-TM-BULK","status":"registered",
        "journalVoucherId":"CHQ-DIRECT-DELETE","accountingStatus":"draft","documentStatus":"draft"}'::jsonb)`,
    [OWNER,ORG]);
  await db.exec('set session_replication_role = origin;');
  const chequeDraftDelete=await attempt(()=>db.query(
    `select public.finora_voucher_direct_delete('CHQ-DIRECT-DELETE','حذف آزمایشی چک') r`));
  const chequeSourceAfterDelete=(await db.query(
    `select data from public.records where organization_id=$1 and collection='cheques' and id='CHQ-DIRECT-DELETE'`,[ORG])).rows[0]?.data;
  check('TM-35','حذف پیش‌نویس ثبت چک، پیوند منبع را اتمیک پاک می‌کند',
    chequeDraftDelete.ok&&(await statusOf('CHQ-DIRECT-DELETE'))===undefined
      &&!chequeSourceAfterDelete?.journalVoucherId
      &&chequeSourceAfterDelete?.accountingStatus==='draft'
      &&chequeSourceAfterDelete?.documentStatus==='draft',
    chequeDraftDelete.error||JSON.stringify(chequeSourceAfterDelete));

  // شناسهٔ یکسان در دو سازمان مجاز است؛ بازگشایی سازمان اول نباید ردیف سازمان دوم را تغییر دهد.
  await db.query(`insert into public.organization_members(organization_id,user_id,is_owner,status)
    values($1,$2,false,'active') on conflict do nothing`,[ORG2,OUTSIDER]);
  await seedPosted('BULK-COLLIDE',{co:'CO3'});
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
    values($1,$2,'journalVouchers','BULK-COLLIDE',$3::jsonb)`,
    [OUTSIDER,ORG2,JSON.stringify({id:'BULK-COLLIDE',ownerUserId:OUTSIDER,companyId:'CO3',
      fiscalYearId:FY,status:'posted',sourceType:'manual',sourceId:'',refNumber:'2',
      draftNumber:'2',number:'2',finalNumber:'2',totalDebit:100,totalCredit:100})]);
  await db.exec('set session_replication_role = origin;');
  const scopedBulk=await attempt(()=>db.query(
    `select public.finora_reopen_all_posted($1,false,$2,'آزمون مرز سازمان') r`,[ORG,'CO3']));
  const org1Collision=(await db.query(
    `select data->>'status' s from public.records where organization_id=$1 and collection='journalVouchers' and id='BULK-COLLIDE'`,[ORG])).rows[0]?.s;
  const org2Collision=(await db.query(
    `select data->>'status' s from public.records where organization_id=$1 and collection='journalVouchers' and id='BULK-COLLIDE'`,[ORG2])).rows[0]?.s;
  check('TM-35', 'بازگشایی گروهی با شناسهٔ تکراری، فقط همان سازمان را تغییر می‌دهد',
    scopedBulk.ok && org1Collision==='draft' && org2Collision==='posted',
    scopedBulk.error || `org1=${org1Collision} org2=${org2Collision}`);

  // -----------------------------------------------------------------------
  // قرارداد خطاهای finalizer خصوصی: هر شاخه باید واقعاً از PostgreSQL برگردد.
  // -----------------------------------------------------------------------
  await setSession(db, {uid: OWNER, license: 'on'});
  await db.exec('set session_replication_role = replica;');
  await db.query(
    "insert into public.records(owner_id,organization_id,collection,id,data) " +
    "values($1,$2,'fiscalYears',$3,$4::jsonb) on conflict do nothing",
    [OWNER, ORG, FY, JSON.stringify({id: FY, companyId: CO1, name: 'FY test'})]);
  await db.exec('set session_replication_role = origin;');

  const wfBalance = await tryFinalizeContext('WF-NO-VOUCHER-BALANCE', 'WF-TXN-BALANCE', 100, 90);
  check('WF-ERR-01', 'finalizer نامتوازن را با FINORA_VOUCHER_NOT_BALANCED رد می‌کند',
    /FINORA_VOUCHER_NOT_BALANCED/.test(wfBalance), wfBalance);

  await db.query("select set_config('finora.txn','WF-TXN-WRONG',false)");
  const wfContext = (await db.query(
    "select public.finora_test_try_finalize_context('WF-NO-VOUCHER-CONTEXT','WF-TXN-EXPECTED',100,100) e"
  )).rows[0].e;
  check('WF-ERR-02', 'finalizer تراکنش ناهماهنگ را با FINORA_POSTING_CONTEXT_MISMATCH رد می‌کند',
    /FINORA_POSTING_CONTEXT_MISMATCH/.test(wfContext), wfContext);

  const wfMissingVoucher = await tryFinalizeContext('WF-VOUCHER-NOT-FOUND', 'WF-TXN-NOT-FOUND');
  check('WF-ERR-03', 'finalizer سند مفقود/مبهم را با FINORA_VOUCHER_NOT_FOUND_OR_AMBIGUOUS رد می‌کند',
    /FINORA_VOUCHER_NOT_FOUND_OR_AMBIGUOUS/.test(wfMissingVoucher), wfMissingVoucher);

  const wfBadCollection = await seedFinalizeVoucher('WF-BAD-COLLECTION', {
    sourceType: 'sale', sourceCollection: 'not-a-source'
  });
  const wfCollectionError = await tryFinalizeContext('WF-BAD-COLLECTION', wfBadCollection.txn);
  check('WF-ERR-04', 'finalizer source collection نامعتبر را رد می‌کند',
    /FINORA_SOURCE_COLLECTION_INVALID/.test(wfCollectionError), wfCollectionError);

  const wfMismatch = await seedFinalizeVoucher('WF-SOURCE-TYPE-MISMATCH', {
    sourceType: 'purchase', sourceCollection: 'invoices'
  });
  const wfMismatchError = await tryFinalizeContext('WF-SOURCE-TYPE-MISMATCH', wfMismatch.txn);
  check('WF-ERR-05', 'finalizer ناسازگاری source type و collection را رد می‌کند',
    /FINORA_SOURCE_TYPE_COLLECTION_MISMATCH/.test(wfMismatchError), wfMismatchError);

  const wfNoSource = await seedFinalizeVoucher('WF-SOURCE-NOT-FOUND', {
    sourceType: 'sale', sourceCollection: 'invoices', sourceId: 'INV-WF-MISSING'
  });
  const wfNoSourceError = await tryFinalizeContext('WF-SOURCE-NOT-FOUND', wfNoSource.txn);
  check('WF-ERR-06', 'finalizer منبع مفقود/مبهم را رد می‌کند',
    /FINORA_SOURCE_NOT_FOUND_OR_AMBIGUOUS/.test(wfNoSourceError), wfNoSourceError);

  const wfCancelled = await seedFinalizeVoucher('WF-SOURCE-NOT-POSTABLE', {
    sourceType: 'sale', sourceCollection: 'invoices', sourceId: 'INV-WF-CANCELLED'
  });
  await seedFinalizeSource(wfCancelled.sourceId, {documentStatus: 'cancelled'});
  const wfCancelledError = await tryFinalizeContext('WF-SOURCE-NOT-POSTABLE', wfCancelled.txn);
  check('WF-ERR-07', 'finalizer منبع لغوشده را با FINORA_SOURCE_NOT_POSTABLE رد می‌کند',
    /FINORA_SOURCE_NOT_POSTABLE/.test(wfCancelledError), wfCancelledError);

  const wfLinked = await seedFinalizeVoucher('WF-SOURCE-ALREADY-LINKED', {
    sourceType: 'sale', sourceCollection: 'invoices', sourceId: 'INV-WF-LINKED'
  });
  await seedFinalizeSource(wfLinked.sourceId, {journalVoucherId: 'OTHER-VOUCHER'});
  const wfLinkedError = await tryFinalizeContext('WF-SOURCE-ALREADY-LINKED', wfLinked.txn);
  check('WF-ERR-08', 'finalizer منبع متصل به سند دیگر را با FINORA_SOURCE_ALREADY_LINKED رد می‌کند',
    /FINORA_SOURCE_ALREADY_LINKED/.test(wfLinkedError), wfLinkedError);

  const wfLines = await seedFinalizeVoucher('WF-LINES-UNBALANCED', {
    sourceType: 'sale', sourceCollection: 'invoices', sourceId: 'INV-WF-LINES'
  });
  await seedFinalizeSource(wfLines.sourceId);
  const wfLinesError = await tryFinalizeContext('WF-LINES-UNBALANCED', wfLines.txn);
  check('WF-ERR-09', 'finalizer سطرهای نامتوازن/ناقص را با FINORA_VOUCHER_LINES_NOT_BALANCED رد می‌کند',
    /FINORA_VOUCHER_LINES_NOT_BALANCED/.test(wfLinesError), wfLinesError);

  // -----------------------------------------------------------------------
  // Migration patch guards: negative fixtures exercise every fail-closed branch.
  // -----------------------------------------------------------------------
  const migrationSql = M('20261216210000_finora_voucher_workflow_hardening.sql');
  const patchMatch = migrationSql.match(/do \$migration\$[\s\S]*?\$migration\$;/);
  const patchBlock = patchMatch?.[0];
  assert.ok(patchBlock, 'Migration patch DO block must be discoverable');

  function syntheticPostEventSql(flags, security = 'invoker') {
    const body = [];
    if (flags.gate) body.push(
      "  if v_mode not in ('posted','draft') then",
      "    raise exception 'FINORA_MODE_INVALID';",
      "  end if;");
    if (flags.metadata) body.push(
      "  perform jsonb_build_object(",
      "    'postedAt', now(),",
      "    'postedBy', v_uid,",
      "    'placeholderMetadata', true",
      "  );");
    if (flags.source) body.push(
      "  perform jsonb_build_object(",
      "    'sourceType', v_source_type,",
      "    'sourceId', v_source_id,",
      "    'sourceVersion', v_source_version,",
      "    'placeholder', true",
      "  );");
    if (flags.mode) body.push(
      "  perform jsonb_build_object(",
      "    'postingEngine', 'finora_post_event/v1',",
      "    'placeholderMode', v_mode",
      "  );");
    if (flags.finalizer) body.push(
      "  if v_mode = 'posted' then",
      "    update public.records set data=data where owner_id=v_uid and collection='journalVouchers' and id=v_voucher_id;",
      "  end if;");
    return [
      "create or replace function public.finora_post_event(p_event jsonb)",
      "returns jsonb",
      "language plpgsql",
      "security " + security,
      "as $fn$",
      "declare",
      "  v_mode text := 'draft';",
      "  v_source_type text := 'sale';",
      "  v_source_id text := 'SOURCE';",
      "  v_source_version integer := 1;",
      "  v_uid uuid := null;",
      "  v_txn text := 'TXN';",
      "  v_voucher_id text := 'VOUCHER';",
      "  v_totals record;",
      "begin",
      ...body,
      "  return '{}'::jsonb;",
      "end",
      "$fn$;"
    ].join('\n');
  }

  const probeDb = new PGlite();
  await probeDb.exec("create schema if not exists private; " +
    "create table public.records(owner_id uuid, collection text, id text, data jsonb);");
  await probeDb.exec(
    "create or replace function public.finora_ledger_error(p_code text) returns text " +
    "language sql immutable as $f$ select p_code $f$; " +
    "create or replace function public.current_query() returns text " +
    "language sql stable as $f$ select ''::text $f$; " +
    "create or replace function private.finora_post_event_finalize(text,uuid,text,numeric,numeric) " +
    "returns void language plpgsql as $f$ begin return; end $f$; " +
    "create or replace function public.try_migration_guard(p_sql text) returns text " +
    "language plpgsql as $guard$ begin execute p_sql; return 'ok'; " +
    "exception when others then return SQLERRM; end $guard$;"
  );

  async function probeMigrationGuard(variant, flags, security = 'invoker') {
    await probeDb.exec('drop function if exists public.finora_post_event(jsonb);');
    if (variant !== 'missing') await probeDb.exec(syntheticPostEventSql(flags, security));
    return (await probeDb.query(
      "select public.try_migration_guard($1) e", [patchBlock])).rows[0].e;
  }

  const guardCases = [
    {code: 'FINORA_POST_EVENT_MISSING', variant: 'missing', flags: null},
    {code: 'FINORA_POST_EVENT_GUARD_PATCH_FAILED', variant: 'guard', flags: {gate:false,metadata:true,source:true,mode:true,finalizer:true}},
    {code: 'FINORA_POST_EVENT_DRAFT_METADATA_PATCH_FAILED', variant: 'metadata', flags: {gate:true,metadata:false,source:true,mode:true,finalizer:true}},
    {code: 'FINORA_POST_EVENT_SOURCE_COLLECTION_PATCH_FAILED', variant: 'source', flags: {gate:true,metadata:true,source:false,mode:true,finalizer:true}},
    {code: 'FINORA_POST_EVENT_MODE_PATCH_FAILED', variant: 'mode', flags: {gate:true,metadata:true,source:true,mode:false,finalizer:true}},
    {code: 'FINORA_POST_EVENT_FINALIZER_PATCH_FAILED', variant: 'finalizer', flags: {gate:true,metadata:true,source:true,mode:true,finalizer:false}},
    {code: 'FINORA_POST_EVENT_SECURITY_REGRESSION', variant: 'security', flags: {gate:true,metadata:true,source:true,mode:true,finalizer:true}, security:'definer'}
  ];
  for (const c of guardCases) {
    const actual = await probeMigrationGuard(c.variant, c.flags, c.security || 'invoker');
    check('WF-GUARD-' + (guardCases.indexOf(c)+1),
      'Migration guard ' + c.code + ' is raised by its negative fixture',
      new RegExp(c.code).test(actual), actual);
  }
  const patchSuccess = await probeMigrationGuard('success',
    {gate:true,metadata:true,source:true,mode:true,finalizer:true}, 'invoker');
  check('WF-GUARD-08', 'Migration patch accepts the valid SECURITY INVOKER source',
    patchSuccess === 'ok', patchSuccess);
  await probeDb.close();

  const pass = results.filter((r) => r.ok).length;
  const fail = results.length - pass;
  console.log(`\nTOTAL ${results.length} | PASS ${pass} | FAIL ${fail}`);
  if (fail) process.exitCode = 1;
}

await main();
