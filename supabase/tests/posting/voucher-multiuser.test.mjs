// ============================================================================
// فاز ۲ (ادامه) — آزمون چندکاربرهٔ واقعی روی Postgres (PGlite) با سه نقش.
//
// این فایل همان چیزی را می‌سنجد که تا امروز فقط روی کاغذ بود: سه کاربر واقعی،
// سه نشست جدا، و گردش کامل draft → submitted → reviewed → posted.
//
// قراردادها:
//   * اختیار اختصاصی: accounting:review برای بازبینی، accounting:finalize برای
//     قطعی‌سازی. دارندهٔ approve/configure هم برای سازگاری عقب‌رو می‌گذرد، ولی
//     آزمون نشان می‌دهد که اختیار اختصاصی واقعاً جدا کار می‌کند.
//   * SoD دوطرفه: بازبین ≠ تهیه‌کننده، قطعی‌کننده ≠ تهیه‌کننده، قطعی‌کننده ≠ بازبین.
//   * قطعی‌سازی **دلیل نمی‌خواهد**؛ برگشت دلیل می‌خواهد.
//   * صف بازبینی و صف قطعی‌سازی از وضعیت سند پاسخ می‌دهند.
//   * حذف سند پیش از قطعی‌سازی: با اختیار سازمانی، ممیزی‌شده، و نه با مالکیت ردیف.
// ============================================================================
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema,
  installProfilesSchema, installOrganizationSchema, setSession} from './pgcompat.mjs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const ORG = '0f000000-0000-4000-8000-000000000001';
const ORG3 = '0f000000-0000-4000-8000-000000000003';
const CO = 'CO-MU';
const FY = '55555555-5555-4555-8555-555555555555';
const PREPARER = 'aaaaaaaa-0000-4000-8000-000000000001';
const REVIEWER = 'aaaaaaaa-0000-4000-8000-000000000002';
const FINALIZER = 'aaaaaaaa-0000-4000-8000-000000000003';
const OUTSIDER = 'aaaaaaaa-0000-4000-8000-000000000004';

const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 240) : ''}`);
};
const msg = (e) => String((e && e.message) || e).split('\n')[0];
const attempt = async (fn) => {
  try { return {ok: true, value: await fn()}; }
  catch (e) { return {ok: false, error: msg(e)}; }
};

let db = null;
async function boot() {
  if (db) await db.exec('drop schema if exists public cascade; create schema public;');
  else db = new PGlite();
  await installSupabaseCompat(db, {ownerId: PREPARER});
  await installRecordsSchema(db);
  // عمداً installExistingRepoGuards اینجا نیست: آزمون فاز ۲ هم آن را ندارد و
  // سبز است. آن مجموعه گاردهای قدیمی جدول records را می‌سازد/جایگزین می‌کند و
  // در این سناریو تابع شماره‌گذاری را از دید PGlite خارج می‌کند. گاردهای
  // مربوط به این گردش (born_posted) در خود مهاجرت فاز ۲ نصب می‌شوند.
  await installProfilesSchema(db);
  await installOrganizationSchema(db);
  await db.exec(`grant usage on schema auth, private to authenticated;
                 grant execute on function auth.uid() to authenticated;
                 grant select,insert,update,delete on public.records to authenticated;`);
  // ترتیب کامل و صریح: موتور ثبت ← شماره‌گذاری ← backfill ← گردش ← اصلاحات.
  // موتور لازم است چون برگشت واقعی از finora_reverse_voucher می‌گذرد، و
  // شماره‌گذاری لازم است چون تابع شمارهٔ قطعی را می‌سازد. حذف هر کدام، آزمون
  // را به خطای «function does not exist» می‌برد، نه به نقص واقعی.
  for (const f of [
    '20261206000000_finora_atomic_posting_engine.sql',
    '20261206030000_finora_cheque_lifecycle.sql',
    '20261206040000_finora_cheque_ledger.sql',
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
    '20261213090000_finora_cheque_post_effect_phase3.sql',
    '20261213100000_finora_cheque_registration_draft.sql',
    '20261213110000_finora_voucher_review_finalize.sql',
    '20261213130000_finora_company_test_mode.sql',
    '20261213140000_finora_company_boundary.sql',
    '20261213140000_finora_company_boundary.sql',
    '20261213160000_finora_cheque_zero_sum.sql',
    '20261213170000_finora_reopen_org_scope.sql',
    '20261213180000_finora_delete_snapshot.sql',
    '20261216210000_finora_voucher_workflow_hardening.sql']) {
    await db.exec(M(f));
  }
  for (const u of [PREPARER, REVIEWER, FINALIZER, OUTSIDER]) {
    await db.query(`insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing`, [u]);
  }
  await db.query(`insert into public.organizations(id,name,status,owner_user_id)
                  values($1,'شرکت چندکاربره','active',$2) on conflict do nothing`, [ORG, PREPARER]);
  const member = async (mid, uid, isOwner = false) => {
    await db.query(`insert into public.organization_members(id,organization_id,user_id,status,is_owner)
                    values($1,$2,$3,'active',$4) on conflict do nothing`, [mid, ORG, uid, isOwner]);
    return mid;
  };
  const grant = async (mid, caps) => db.query(
    `insert into public.member_module_permissions(id,organization_id,member_id,module_key,capabilities)
     values($1,$2,$3,'accounting',$4::text[]) on conflict do nothing`, [mid + '-acc', ORG, mid, caps]);
  // سه نقش با اختیارات اختصاصیِ فاز ۲ (نه approve/configure عمومی)
  const mp = await member('bbbbbbbb-0000-4000-8000-000000000001', PREPARER);
  const mr = await member('bbbbbbbb-0000-4000-8000-000000000002', REVIEWER);
  const mf = await member('bbbbbbbb-0000-4000-8000-000000000003', FINALIZER);
  const mo = await member('bbbbbbbb-0000-4000-8000-000000000004', OUTSIDER);
  await grant(mp, ['create', 'read', 'edit', 'delete']);
  await grant(mr, ['review', 'read']);
  await grant(mf, ['finalize', 'read', 'edit', 'delete']);
  await grant(mo, ['read']);
  await as(PREPARER);
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values
    ($1,$2,'companies',$3,'{}'::jsonb),
    ($1,$2,'fiscalYears',$4,'{"companyId":"CO-MU","status":"open"}'::jsonb),
    ($1,$2,'accounts','A1','{"companyId":"CO-MU","postingAllowed":true}'::jsonb),
    ($1,$2,'accounts','A2','{"companyId":"CO-MU","postingAllowed":true}'::jsonb),
    ($1,$2,'accounts','A-1114','{"companyId":"CO-MU","code":"1114","title":"اسناد دریافتنی","postingAllowed":true,"active":true}'::jsonb),
    ($1,$2,'accounts','A-1102','{"companyId":"CO-MU","code":"1102","title":"حساب‌های دریافتنی","systemRole":"receivable_control","postingAllowed":true,"active":true}'::jsonb),
    ($1,$2,'accounts','A-2101','{"companyId":"CO-MU","code":"2101","title":"حساب‌های پرداختنی","systemRole":"payable_control","postingAllowed":true,"active":true}'::jsonb),
    ($1,$2,'accounts','A-2111','{"companyId":"CO-MU","code":"2111","title":"اسناد پرداختنی","postingAllowed":true,"active":true}'::jsonb),
    ($1,$2,'dimensionTypes','DIM-CP','{"companyId":"CO-MU","code":"COUNTERPARTY","title":"طرف حساب","sourceEntity":"contact","active":true}'::jsonb),
    ($1,$2,'dimensionValues','CONTACT-MU','{"companyId":"CO-MU","dimensionTypeId":"DIM-CP","title":"طرف حساب آزمون","active":true}'::jsonb),
    ($1,$2,'postingProfiles','PP-SALE','{"companyId":"CO-MU","kind":"sale","debitAccountId":"A1","creditAccountId":"A2","active":true}'::jsonb),
    ($1,$2,'postingProfiles','PP-PURCHASE','{"companyId":"CO-MU","kind":"purchase","debitAccountId":"A1","creditAccountId":"A2","active":true}'::jsonb),
    ($1,$2,'invoices','INV-MU-1','{"companyId":"CO-MU","grandTotal":100,"accountingStatus":"draft"}'::jsonb),
    ($1,$2,'purchases','PUR-MU-1','{"companyId":"CO-MU","grandTotal":75,"accountingStatus":"draft"}'::jsonb)
  `,[PREPARER,ORG,CO,FY]);
  return db;
}
let activeUid = PREPARER;
const as = async (uid) => {
  activeUid = uid;
  await setSession(db, {uid, license: 'on'});
};
const asAuthenticated = async (uid, fn, license = 'on') => {
  const previousUid = activeUid;
  await db.exec('set role authenticated');
  await setSession(db, {uid, license});
  try {
    const role = (await db.query('select current_user role')).rows[0].role;
    if (role !== 'authenticated') throw new Error('TEST_ROLE_NOT_AUTHENTICATED: ' + role);
    return await fn();
  } finally {
    await db.exec('reset role');
    await setSession(db, {uid: previousUid, license: 'on'});
  }
};

// شماره‌ها از همان شمارندهٔ سرور گرفته می‌شوند، نه از یک شمارندهٔ دستی.
// دلیل: نمایهٔ یکتای عطف روی (شرکت، refNumber) است و اگر آزمون خودش از ۱
// بشمارد، با شمارندهٔ واقعی تصادم می‌کند و خطا «duplicate key» می‌دهد —
// خطایی که به نظر نقص محصول می‌آید ولی نقص آزمون است.
async function putVoucher(id, owner, extra = {}) {
  const n = (await db.query(
    `select public.finora_voucher_next_number_internal($1,$2,'','ref') r,
            public.finora_voucher_next_number_internal($1,$2,$3,'draft') d`,
    [owner, CO, FY])).rows[0];
  return db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
                   values($1,$2,'journalVouchers',$3,$4::jsonb)`,
    [owner, ORG, id, JSON.stringify({id, ownerUserId: owner, companyId: CO, fiscalYearId: FY,
      status: 'draft', number: String(n.d), refNumber: String(n.r), draftNumber: String(n.d),
      createdBy: owner, totalDebit: 1000, totalCredit: 1000, description: 'سند آزمون', ...extra})]);
}

// آرتیکل‌های متوازن لازم است: برگشت، آرتیکل‌های سند را آینه می‌کند و سند
// بی‌آرتیکل عمداً خطای صریح می‌دهد (FINORA_VOUCHER_HAS_NO_LINES).
async function putLines(voucherId, owner) {
  const put = (id, data) => db.query(
    `insert into public.records(owner_id,organization_id,collection,id,data)
     values($1,$2,'journalLines',$3,$4::jsonb)`, [owner, ORG, id, JSON.stringify(data)]);
  await put(voucherId + '-L1', {id: voucherId + '-L1', ownerUserId: owner, companyId: CO,
    voucherId, lineNo: 1, accountId: 'A1', debit: 1000, credit: 0, description: 'بدهکار'});
  await put(voucherId + '-L2', {id: voucherId + '-L2', ownerUserId: owner, companyId: CO,
    voucherId, lineNo: 2, accountId: 'A2', debit: 0, credit: 1000, description: 'بستانکار'});
}
const transition = (id, action, reason) => db.query(
  'select public.finora_voucher_transition($1,$2,$3) j', [id, action, reason ?? null]);
const putCheque = (id, amount = 100) => db.query(
  `insert into public.records(owner_id,organization_id,collection,id,data)
   values($1,$2,'cheques',$3,$4::jsonb)`,
  [PREPARER, ORG, id, JSON.stringify({id, companyId:CO, fiscalYearId:FY,
    direction:'received', amount, status:'registered', contactId:'CONTACT-MU',
    sayad_id:'SAYAD-' + id, due_date:'1405/02/01'})]
);
const statusOf = async (id) => (await db.query(
  `select data->>'status' s, data->>'finalNumber' f, data->>'reviewedBy' rv, data->>'finalizedBy' fi
     from public.records where collection='journalVouchers' and id=$1`, [id])).rows[0];
const events = async (id) => (await db.query(
  `select action, from_status, to_status, actor_id::text actor, reason
     from public.finora_voucher_events where voucher_id=$1 order by id`, [id])).rows;

await boot();

const recordsPk=(await db.query(`
  select string_agg(a.attname,',' order by k.ordinality) key
  from pg_constraint c
  cross join lateral unnest(c.conkey) with ordinality k(attnum,ordinality)
  join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum
  where c.contype='p' and c.conrelid='public.records'::regclass
`)).rows[0].key;
const orgIdNotNull=(await db.query(`
  select attnotnull from pg_attribute
  where attrelid='public.records'::regclass and attname='organization_id'
`)).rows[0].attnotnull;
check('MU-00', 'کلید tenant جدول records با Production یکسان است',
  recordsPk==='organization_id,collection,id' && orgIdNotNull,
  `pk=${recordsPk} organization_id_not_null=${orgIdNotNull}`);

// ---- MU-00b: ایجاد پیش‌نویس از نقش authenticated، مالکیت/تهیه‌کننده را جعل نمی‌کند ----
await asAuthenticated(PREPARER, () => db.query(
  `insert into public.records(owner_id,organization_id,collection,id,data)
   values($1,$2,'journalVouchers','CLIENT-DRAFT',$3::jsonb)`,
  [PREPARER, ORG, JSON.stringify({id:'CLIENT-DRAFT',companyId:CO,status:'draft',description:'client draft'})]
));
const clientDraftCreatedBy=(await db.query(
  `select data->>'createdBy' v from public.records
    where organization_id=$1 and collection='journalVouchers' and id='CLIENT-DRAFT'`,[ORG]
)).rows[0]?.v;
check('MU-00b', 'createdBy پیش‌نویس کلاینت از auth.uid گرفته می‌شود',
  clientDraftCreatedBy===PREPARER, `createdBy=${clientDraftCreatedBy}`);

const spoofInsert=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `insert into public.records(owner_id,organization_id,collection,id,data)
   values($1,$2,'journalVouchers','CLIENT-SPOOF',$3::jsonb)`,
  [PREPARER,ORG,JSON.stringify({id:'CLIENT-SPOOF',companyId:CO,status:'draft',createdBy:REVIEWER})]
)));
check('MU-00c', 'کلاینت نمی‌تواند createdBy کاربر دیگری را جعل کند',
  !spoofInsert.ok && /FINORA_VOUCHER_CREATOR_MISMATCH/.test(spoofInsert.error), spoofInsert.error);
const submittedInsert=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `insert into public.records(owner_id,organization_id,collection,id,data)
   values($1,$2,'journalVouchers','CLIENT-SUBMITTED',$3::jsonb)`,
  [PREPARER,ORG,JSON.stringify({id:'CLIENT-SUBMITTED',companyId:CO,status:'submitted',createdBy:PREPARER})]
)));
check('MU-00d', 'کلاینت فقط می‌تواند پیش‌نویس بسازد، نه سند ارسال‌شده',
  !submittedInsert.ok && /FINORA_VOUCHER_INSERT_DRAFT_ONLY/.test(submittedInsert.error), submittedInsert.error);
const fakeReversal=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `insert into public.records(owner_id,organization_id,collection,id,data)
   values($1,$2,'journalVouchers','CLIENT-REVERSAL',$3::jsonb)`,
  [PREPARER,ORG,JSON.stringify({id:'CLIENT-REVERSAL',companyId:CO,status:'draft',createdBy:PREPARER,
    sourceType:'reversal',voucherType:'reversal',isReversal:true,reversalOf:'V1'})]
)));
check('MU-00e', 'ساخت سند برگشت فقط از RPC سرور مجاز است',
  !fakeReversal.ok && /FINORA_REVERSAL_RPC_REQUIRED/.test(fakeReversal.error), fakeReversal.error);

// ---- MU-01: مسیر عمومی sync نمی‌تواند وضعیت/ممیزی/حذف سند را دور بزند ----
await putVoucher('V1', PREPARER);
await putLines('V1', PREPARER);
await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
  values($1,$2,'journalLineDimensions','V1-D1',$3::jsonb)`,
  [PREPARER,ORG,JSON.stringify({id:'V1-D1',voucherId:'V1',journalLineId:'V1-L1',dimensionTypeId:'DEPT',dimensionValueId:'D1'})]);
const v1Draft=(await db.query(`select data from public.records where organization_id=$1 and collection='journalVouchers' and id='V1'`,[ORG])).rows[0].data;
const forgedPosted={...v1Draft,status:'posted',finalNumber:'FAKE-POSTED',finalizedBy:PREPARER};
const directStatus=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `update public.records set data=$1::jsonb where organization_id=$2 and collection='journalVouchers' and id='V1'`,
  [JSON.stringify(forgedPosted),ORG]
)));
check('MU-01a', 'تغییر draft به posted فقط از RPC گردش مجاز است',
  !directStatus.ok && /FINORA_VOUCHER_TRANSITION_RPC_REQUIRED/.test(directStatus.error), directStatus.error);
const gucBypass=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `do $$ begin
     perform set_config('finora.voucher_workflow_write','trusted',true);
     update public.records set data=data||jsonb_build_object('status','posted')
      where organization_id='${ORG}'::uuid and collection='journalVouchers' and id='V1';
   end $$;`
)));
check('MU-01a2', 'GUC قابل جعل مجوز تغییر وضعیت سند ایجاد نمی‌کند',
  !gucBypass.ok && /FINORA_VOUCHER_TRANSITION_RPC_REQUIRED/.test(gucBypass.error), gucBypass.error);
const forgedCreator={...v1Draft,createdBy:REVIEWER};
const directMetadata=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `update public.records set data=$1::jsonb where organization_id=$2 and collection='journalVouchers' and id='V1'`,
  [JSON.stringify(forgedCreator),ORG]
)));
check('MU-01b', 'فیلدهای گردش/تهیه‌کننده با sync مستقیم قابل جعل نیستند',
  !directMetadata.ok && /FINORA_VOUCHER_WORKFLOW_FIELDS_PROTECTED/.test(directMetadata.error), directMetadata.error);
const directDelete=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `delete from public.records where organization_id=$1 and collection='journalVouchers' and id='V1'`,[ORG]
)));
check('MU-01c', 'حذف سند از مسیر عمومی فقط با RPC ممیزی‌شده مجاز است',
  !directDelete.ok && /FINORA_VOUCHER_DELETE_RPC_REQUIRED/.test(directDelete.error), directDelete.error);
const draftEdit=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `update public.records set data=data||jsonb_build_object('description','ویرایش مجاز پیش‌نویس')
    where organization_id=$1 and collection='journalVouchers' and id='V1'`,[ORG]
)));
check('MU-01d', 'ویرایش محتوای پیش‌نویس همچنان از مسیر sync مجاز است',
  draftEdit.ok && (await db.query(`select data->>'description' d from public.records where organization_id=$1 and collection='journalVouchers' and id='V1'`,[ORG])).rows[0].d==='ویرایش مجاز پیش‌نویس',
  draftEdit.error || 'draft content updated');
const draftLineEdit=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `update public.records set data=data||jsonb_build_object('description','ویرایش آرتیکل draft')
    where organization_id=$1 and collection='journalLines' and id='V1-L1'`,[ORG]
)));
check('MU-01g', 'آرتیکل سند draft همچنان قابل ویرایش است', draftLineEdit.ok, draftLineEdit.error || 'draft line updated');
const orphanLine=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `insert into public.records(owner_id,organization_id,collection,id,data)
   values($1,$2,'journalLines','ORPHAN-LINE',$3::jsonb)`,
  [PREPARER,ORG,JSON.stringify({id:'ORPHAN-LINE',voucherId:'MISSING-VOUCHER',debit:1,credit:0})]
)));
check('MU-01h', 'آرتیکل بدون سند والد پذیرفته نمی‌شود',
  !orphanLine.ok && /FINORA_VOUCHER_LINE_PARENT_REQUIRED/.test(orphanLine.error), orphanLine.error);
const identityChange=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `update public.records set organization_id=$1 where organization_id=$2 and collection='journalVouchers' and id='V1'`,
  ['cccccccc-0000-4000-8000-000000000001',ORG]
)));
// RLS may reject the authenticated attempt first because the target tenant is
// outside the actor's memberships. Exercise the immutable-identity trigger
// separately as the database owner (RLS bypass). Clear the simulated JWT actor:
// the earlier company-boundary trigger intentionally returns early for a
// maintenance/migration session with no auth.uid(), allowing the independent
// identity-immutability guard in finora_voucher_write_guard to be exercised.
await setSession(db, {uid: null, license: 'on'});
const identityChangeTenantPrivileged=await attempt(()=>db.query(
  `update public.records set organization_id=$1 where organization_id=$2 and collection='journalVouchers' and id='V1'`,
  ['cccccccc-0000-4000-8000-000000000001',ORG]
));
const identityChangeOwnerPrivileged=await attempt(()=>db.query(
  `update public.records set owner_id=$1 where organization_id=$2 and collection='journalVouchers' and id='V1'`,
  [REVIEWER,ORG]
));
await setSession(db, {uid: PREPARER, license: 'on'});
const identityAfter=(await db.query(
  `select organization_id::text organization_id,owner_id::text owner_id from public.records
    where organization_id=$1 and collection='journalVouchers' and id='V1'`,[ORG]
)).rows[0];
check('MU-01e', 'RLS جابه‌جایی tenant را می‌بندد و trigger تغییر tenant/owner را مستقل از RLS رد می‌کند',
  !identityChange.ok
  && !identityChangeTenantPrivileged.ok && /FINORA_VOUCHER_IDENTITY_IMMUTABLE/.test(identityChangeTenantPrivileged.error)
  && !identityChangeOwnerPrivileged.ok && /FINORA_VOUCHER_IDENTITY_IMMUTABLE/.test(identityChangeOwnerPrivileged.error)
  && identityAfter?.organization_id===ORG && identityAfter?.owner_id===PREPARER,
  `authenticated=${identityChange.error || 'unexpected success'} | privilegedTenant=${identityChangeTenantPrivileged.error || 'unexpected success'} | privilegedOwner=${identityChangeOwnerPrivileged.error || 'unexpected success'} | persisted=${identityAfter?.organization_id}/${identityAfter?.owner_id}`);

// ---- MU-01: تهیه‌کننده ارجاع می‌دهد؛ RPC مجاز حتی از نقش authenticated ----
let r = await attempt(() => asAuthenticated(PREPARER,()=>transition('V1', 'submit', 'برای بازبینی')));
check('MU-01', 'تهیه‌کننده با اختیار create می‌تواند سند را ارجاع دهد',
  r.ok && (await statusOf('V1')).s === 'submitted', r.error || 'submitted');
const submittedEdit=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `update public.records set data=data||jsonb_build_object('description','تغییر غیرمجاز')
    where organization_id=$1 and collection='journalVouchers' and id='V1'`,[ORG]
)));
check('MU-01f', 'سند ارسال‌شده تا تصمیم گردش قابل ویرایش نیست',
  !submittedEdit.ok && /FINORA_VOUCHER_STATE_IMMUTABLE/.test(submittedEdit.error), submittedEdit.error);

// ---- MU-02: تهیه‌کننده نمی‌تواند سند خودش را بازبینی کند (SoD) ----
r = await attempt(() => transition('V1', 'review', 'خودم تأیید می‌کنم'));
check('MU-02', 'تهیه‌کنندهٔ سند نمی‌تواند بازبین همان سند باشد',
  !r.ok && /SOD_SELF_APPROVAL/.test(r.error), r.error);

// ---- MU-03: بازبینِ واقعی با اختیار review بازبینی می‌کند ----
await as(REVIEWER);
r = await attempt(() => transition('V1', 'review', 'بررسی شد'));
const afterReview = await statusOf('V1');
check('MU-03', 'بازبین با اختیار اختصاصی accounting:review بازبینی می‌کند',
  r.ok && afterReview.s === 'reviewed' && afterReview.rv === REVIEWER,
  r.error || `status=${afterReview.s} reviewedBy=${afterReview.rv ? 'set' : 'empty'}`);

// ---- MU-04: کسی که هر دو اختیار را دارد، باز هم نمی‌تواند بازبین و قطعی‌کنندهٔ
//      یک سند باشد. این تفکیک SoD است، نه نبود اختیار — پس برای اینکه آزمون
//      واقعاً SoD را بسنجد، به همان کاربر اختیار finalize هم می‌دهیم.
await db.query(`update public.member_module_permissions
                   set capabilities = array['review','finalize','read']
                 where member_id = 'bbbbbbbb-0000-4000-8000-000000000002'`);
r = await attempt(() => transition('V1', 'finalize', null));
check('MU-04', 'دارندهٔ هر دو اختیار هم نمی‌تواند بازبین و قطعی‌کنندهٔ یک سند باشد',
  !r.ok && /SOD_SELF_APPROVAL/.test(r.error),
  r.error || 'cutoff: unexpected success');
await db.query(`update public.member_module_permissions
                   set capabilities = array['review','read']
                 where member_id = 'bbbbbbbb-0000-4000-8000-000000000002'`);

// ---- MU-05: قطعی‌سازی بدون دلیل مجاز است ----
await as(FINALIZER);
r = await attempt(() => transition('V1', 'finalize', null));
const posted = await statusOf('V1');
check('MU-05', 'قطعی‌سازی دلیل نمی‌خواهد و شمارهٔ قطعی صادر می‌شود',
  r.ok && posted.s === 'posted' && String(posted.f || '') !== '',
  r.error || `status=${posted.s} finalNumber=${posted.f}`);
const postedEdit=await asAuthenticated(FINALIZER,()=>attempt(()=>db.query(
  `update public.records set data=data||jsonb_build_object('description','تغییر غیرمجاز')
    where organization_id=$1 and collection='journalVouchers' and id='V1'`,[ORG]
)));
check('MU-05a', 'سند قطعی از مسیر عمومی sync تغییرپذیر نیست',
  !postedEdit.ok && /FINORA_VOUCHER_STATE_IMMUTABLE/.test(postedEdit.error), postedEdit.error);
const postedDirectDelete=await asAuthenticated(FINALIZER,()=>attempt(()=>db.query(
  `delete from public.records where organization_id=$1 and collection='journalVouchers' and id='V1'`,[ORG]
)));
check('MU-05b', 'سند قطعی از مسیر عمومی sync حذف‌پذیر نیست',
  !postedDirectDelete.ok && /FINORA_VOUCHER_DELETE_RPC_REQUIRED/.test(postedDirectDelete.error), postedDirectDelete.error);
const postedLineEdit=await asAuthenticated(FINALIZER,()=>attempt(()=>db.query(
  `update public.records set data=data||jsonb_build_object('description','دستکاری آرتیکل قطعی')
    where organization_id=$1 and collection='journalLines' and id='V1-L1'`,[ORG]
)));
check('MU-05c', 'آرتیکل سند قطعی از مسیر عمومی sync تغییرپذیر نیست',
  !postedLineEdit.ok && /FINORA_VOUCHER_LINES_IMMUTABLE/.test(postedLineEdit.error), postedLineEdit.error);
const postedDimensionDelete=await asAuthenticated(FINALIZER,()=>attempt(()=>db.query(
  `delete from public.records where organization_id=$1 and collection='journalLineDimensions' and id='V1-D1'`,[ORG]
)));
check('MU-05d', 'تفصیلی آرتیکل سند قطعی از مسیر عمومی sync حذف‌پذیر نیست',
  !postedDimensionDelete.ok && /FINORA_VOUCHER_LINES_IMMUTABLE/.test(postedDimensionDelete.error), postedDimensionDelete.error);

// ---- MU-06: کسی با اختیار read نمی‌تواند بازبینی کند ----
await putVoucher('V2', PREPARER);
await as(PREPARER); await attempt(() => transition('V2', 'submit', null));
await as(OUTSIDER);
r = await attempt(() => transition('V2', 'review', 'بازبینی غیرمجاز'));
check('MU-06', 'عضو سازمان بدون اختیار بازبینی رد می‌شود',
  !r.ok && /CAPABILITY_REQUIRED/.test(r.error), r.error);

// ---- MU-07: اختیار اختصاصی، اختیار عمومی را جایگزین نمی‌کند بلکه اضافه می‌شود
//      (دارندهٔ approve قدیمی هنوز می‌تواند بازبینی کند — سازگاری عقب‌رو) ----
await db.query(`insert into public.profiles(id,username,role) values($1,'legacy','user') on conflict do nothing`,
  ['aaaaaaaa-0000-4000-8000-000000000005']);
await db.query(`insert into public.organization_members(id,organization_id,user_id,status,is_owner)
                values('bbbbbbbb-0000-4000-8000-000000000005',$1,$2,'active',false) on conflict do nothing`,
  [ORG, 'aaaaaaaa-0000-4000-8000-000000000005']);
await db.query(`insert into public.member_module_permissions(id,organization_id,member_id,module_key,capabilities)
                values('bbbbbbbb-0000-4000-8000-000000000005-acc',$1,'bbbbbbbb-0000-4000-8000-000000000005','accounting',$2::text[])`,
  [ORG, ['approve', 'read']]);
await as('aaaaaaaa-0000-4000-8000-000000000005');
r = await attempt(() => transition('V2', 'review', 'با اختیار قدیمی approve'));
check('MU-07', 'دارندهٔ اختیار قدیمی approve هنوز می‌تواند بازبینی کند (سازگاری عقب‌رو)',
  r.ok && (await statusOf('V2')).s === 'reviewed', r.error || 'reviewed');

// ---- MU-08: صف بازبینی فقط submitted را نشان می‌دهد ----
await putVoucher('V3', PREPARER);
await as(PREPARER); await attempt(() => transition('V3', 'submit', null));
const reviewQueue = await db.query(`select * from public.finora_voucher_queue($1,$2,$3,'review')`, [ORG, PREPARER, CO]);
const finalizeQueue = await db.query(`select * from public.finora_voucher_queue($1,$2,$3,'finalize')`, [ORG, PREPARER, CO]);
check('MU-08', 'صف بازبینی فقط سندهای ارسال‌شده و صف قطعی‌سازی فقط بازبینی‌شده‌ها را دارد',
  reviewQueue.rows.length === 1 && reviewQueue.rows[0].voucher_id === 'V3'
  && finalizeQueue.rows.length === 1 && finalizeQueue.rows[0].voucher_id === 'V2',
  `review=${reviewQueue.rows.map(x => x.voucher_id)} finalize=${finalizeQueue.rows.map(x => x.voucher_id)}`);

// ---- MU-09: حذف پیش‌نویس دیگران بدون اختیار رد می‌شود ----
await putVoucher('V6', PREPARER);
await putLines('V6', PREPARER);
await as(REVIEWER);
r = await attempt(() => db.query(`select public.finora_voucher_delete($1,$2)`, ['V6', 'تلاش بازبین']));
check('MU-09', 'عضو بدون اختیار create/configure نمی‌تواند پیش‌نویس دیگری را حذف کند',
  !r.ok && /CAPABILITY_REQUIRED/.test(r.error), r.error);

// ---- MU-10: حذف موفق فقط برای draft، ممیزی می‌شود و آرتیکل‌ها را هم می‌برد ----
await as(PREPARER);
r = await attempt(() => asAuthenticated(PREPARER,()=>db.query(`select public.finora_voucher_delete($1,$2)`, ['V6', 'سند تکراری بود'])));
const gone = (await db.query(`select count(*)::int n from public.records
                               where organization_id=$1 and collection='journalVouchers' and id='V6'`,[ORG])).rows[0].n;
const ev = await events('V6');
const delEvent = ev.find(e => e.action === 'delete');
const snapshotEvent = ev.find(e => e.action === 'snapshot');
let deleteSnapshot = null; try { deleteSnapshot = JSON.parse(snapshotEvent?.reason || 'null'); } catch (e) {}
const linesRemain = (await db.query(`select count(*)::int n from public.records
  where organization_id=$1 and collection='journalLines' and data->>'voucherId'='V6'`,[ORG])).rows[0].n;
check('MU-10', 'حذف سند دستی با قفل، snapshot کامل، ممیزی و حذف آرتیکل‌ها انجام می‌شود',
  r.ok && gone === 0 && delEvent?.to_status === 'deleted' && delEvent?.actor === PREPARER
  && !!deleteSnapshot?.voucher && deleteSnapshot.voucher.id === 'V6'
  && Array.isArray(deleteSnapshot.lines) && deleteSnapshot.lines.length > 0 && linesRemain === 0,
  r.error || `remaining=${gone} lines=${linesRemain} snapshotLines=${deleteSnapshot?.lines?.length||0}`);

// ---- MU-11: سند قطعی‌شده حذف نمی‌شود ----
r = await attempt(() => db.query(`select public.finora_voucher_delete($1,$2)`, ['V1', 'حذف سند قطعی']));
check('MU-11', 'سند قطعی‌شده حذف نمی‌شود (فقط برگشت می‌خورد)',
  !r.ok && /FINORA_VOUCHER_DELETE_DRAFT_ONLY/.test(r.error), r.error);

// ---- MU-12: برگشت دلیل می‌خواهد، با دلیل پذیرفته می‌شود ----
// سند تازه می‌سازیم و تا posted می‌بریم، وگرنه V1 وضعیت مبهم دارد.
await putVoucher('V5', PREPARER);
await putLines('V5', PREPARER);
await as(PREPARER); await attempt(() => transition('V5', 'submit', null));
await as(REVIEWER); await attempt(() => transition('V5', 'review', null));
await as(FINALIZER); await attempt(() => transition('V5', 'finalize', null));
const noReason = await attempt(() => transition('V5', 'reverse', null));
const counterValue = async (kind,fiscalYear) => (await db.query(`
  select coalesce((select last_value from public.finora_voucher_counters
    where owner_id=$1 and company_id=$2 and fiscal_year=$3 and kind=$4),0)::int n
`,[PREPARER,CO,fiscalYear,kind])).rows[0].n;
const draftCounterBefore = await counterValue('draft',FY);
const refCounterBefore = await counterValue('ref','');
const withReason = await attempt(() => transition('V5', 'reverse', 'اصلاح اشتباه'));
const draftCounterAfter = await counterValue('draft',FY);
const refCounterAfter = await counterValue('ref','');
check('MU-12', 'برگشت دلیل می‌خواهد (برخلاف قطعی‌سازی)',
  !noReason.ok && /REVERSAL_REASON_REQUIRED/.test(noReason.error) && withReason.ok,
  `${noReason.error} | با دلیل: ${withReason.ok ? 'پذیرفته' : withReason.error}`);

const reversalId=(await db.query(`
  select data->>'reversalVoucherId' id from public.records
  where collection='journalVouchers' and id='V5'
`)).rows[0].id;
const reversalData=(await db.query(`
  select data from public.records where collection='journalVouchers' and id=$1
`,[reversalId])).rows[0]?.data;
check('MU-12A', 'شمارهٔ موقت و number یکسان‌اند و شمارندهٔ draft و ref هرکدام دقیقاً یک‌بار افزایش می‌یابند',
  !!reversalData && reversalData.draftNumber===reversalData.number
    && draftCounterAfter===draftCounterBefore+1
    && refCounterAfter===refCounterBefore+1,
  `draftNumber=${reversalData?.draftNumber} number=${reversalData?.number} draftCounter=${draftCounterBefore}->${draftCounterAfter} refCounter=${refCounterBefore}->${refCounterAfter}`);

// ---- MU-13: زنجیرهٔ ممیزی کامل و به‌ترتیب است ----
const trail = (await events('V5')).filter(e => e.action !== 'reverse')
  .concat((await events('V5')).filter(e => e.action === 'reverse'));
check('MU-13', 'زنجیرهٔ ممیزی گام‌ها را با کاربر درست ثبت کرده است',
  trail.map(e => e.action).join('>') === 'submit>review>finalize>reverse'
  && trail[0].actor === PREPARER && trail[1].actor === REVIEWER && trail[2].actor === FINALIZER,
  trail.map(e => `${e.action}:${e.actor === PREPARER ? 'P' : e.actor === REVIEWER ? 'R' : e.actor === FINALIZER ? 'F' : '?'}`).join(','));

// ---- MU-14: تنظیم requireReview خاموش ⇒ مسیر بازبینی لازم نیست ----
await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
                values($1,$2,'settings','settings',$3::jsonb)`,
  [PREPARER, ORG, JSON.stringify({id: 'settings', ownerUserId: PREPARER,
    voucherWorkflow: {requireReview: false, requireSeparateFinalizer: false}})]);
await putVoucher('V4-DRAFT-JUMP', PREPARER);
await as(FINALIZER);
const directDraftFinalize = await attempt(() => transition('V4-DRAFT-JUMP', 'finalize', null));
check('MU-14A', 'حتی با requireReview=false پرش مستقیم draft→posted رد می‌شود',
  !directDraftFinalize.ok && /TRANSITION_INVALID/.test(directDraftFinalize.error)
  && (await statusOf('V4-DRAFT-JUMP')).s === 'draft',
  directDraftFinalize.error || 'پرش مستقیم پذیرفته شد');
await putVoucher('V4', PREPARER);
await as(PREPARER); await attempt(() => transition('V4', 'submit', null));
await as(FINALIZER);
r = await attempt(() => transition('V4', 'finalize', null));
check('MU-14', 'با requireReview=false مسیر submitted→posted بدون بازبینی مجاز است',
  r.ok && (await statusOf('V4')).s === 'posted', r.error || 'posted');

// ---- MU-15: تنظیم در سطح شرکت خوانده می‌شود، نه ثابت ----
const settingRow = (await db.query(
  `select public.finora_voucher_workflow_setting($1,$2,'requireReview') v`, [ORG, CO])).rows[0].v;
check('MU-15', 'تنظیم گردش سند از شرکت خوانده می‌شود (نه مقدار ثابت)',
  settingRow === false, `requireReview=${settingRow}`);

// ---- MU-16: سند یک سازمان دیگر، بدون عضویت فعال، قابل انتقال نیست ----
await db.query(`insert into public.organizations(id,name,status,owner_user_id)
  values($1,'سازمان خارج از عضویت','active',$2) on conflict do nothing`,[ORG3,OUTSIDER]);
await db.query(`insert into public.organization_members(id,organization_id,user_id,status,is_owner)
  values('bbbbbbbb-0000-4000-8000-000000000030',$1,$2,'active',true) on conflict do nothing`,
  [ORG3,OUTSIDER]);
await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
  values($1,$2,'journalVouchers','V-FOREIGN-ORG',$3::jsonb)`,
  [OUTSIDER,ORG3,JSON.stringify({id:'V-FOREIGN-ORG',ownerUserId:OUTSIDER,companyId:CO,
    fiscalYearId:FY,status:'draft',createdBy:OUTSIDER})]);
await as(PREPARER);
r = await attempt(() => transition('V-FOREIGN-ORG', 'submit', null));
check('MU-16', 'سند سازمانی که کاربر عضو آن نیست قابل انتقال نیست (مرز امنیتی صریح)',
  !r.ok && /ORGANIZATION_MEMBERSHIP_REQUIRED/.test(r.error), r.error);


// ---- MU-17: helperهای ساخت برگشت و بررسی اختیار مسیر مستقیم ندارند
const reversalHelperExposed = (await db.query(
  `select has_function_privilege('authenticated',
    'public.finora_post_reversal_event(text,text)','execute') allowed`)).rows[0].allowed;
const reversalScopedHelperExposed = (await db.query(
  `select has_function_privilege('authenticated',
    'public.finora_post_reversal_event(text,uuid,uuid,text)','execute') allowed`)).rows[0].allowed;
const finalNumberHelperExposed = (await db.query(
  `select has_function_privilege('authenticated',
    'public.finora_voucher_assign_final_number_for(text,uuid,uuid)','execute') allowed`)).rows[0].allowed;
const legacyFinalNumberHelperExposed = (await db.query(
  `select has_function_privilege('authenticated',
    'public.finora_voucher_assign_final_number_for(text)','execute') allowed`)).rows[0].allowed;
const capabilityHelperExposed = (await db.query(
  `select has_function_privilege('authenticated',
    'public.finora_voucher_has_any(uuid,uuid,text,text[])','execute') allowed`)).rows[0].allowed;
check('MU-17', 'helperهای privileged فقط از داخل دروازهٔ SECURITY DEFINER قابل استفاده‌اند',
  reversalHelperExposed === false && reversalScopedHelperExposed === false
  && finalNumberHelperExposed === false && legacyFinalNumberHelperExposed === false && capabilityHelperExposed === false,
  `reversal=${reversalHelperExposed} scopedReversal=${reversalScopedHelperExposed} finalNumber=${finalNumberHelperExposed} legacyFinalNumber=${legacyFinalNumberHelperExposed} capability=${capabilityHelperExposed}`);

// ---- MU-18: اسناد منبع از گردش عمومی دفتر عبور نمی‌کنند
await as(PREPARER);
await putVoucher('V-SOURCE', PREPARER, {sourceType:'sale',sourceId:'INV-SOURCE'});
const sourceTransition = await attempt(() => transition('V-SOURCE','submit',null));
const sourceDelete = await attempt(() => db.query(
  `select public.finora_voucher_delete($1,$2)`, ['V-SOURCE','حذف آزمایشی']));
check('MU-18', 'سند منبع فقط از دروازهٔ ماژول خودش گردش/حذف می‌شود',
  !sourceTransition.ok && /FINORA_SOURCE_WORKFLOW_USE_ORIGIN/.test(sourceTransition.error)
  && !sourceDelete.ok && /FINORA_SOURCE_DELETE_USE_ORIGIN/.test(sourceDelete.error),
  `${sourceTransition.error} | ${sourceDelete.error}`);

// ---- MU-19: metadataی برگشت باید در هر سه فیلد سازگار باشد
await as(PREPARER);
await putVoucher('V-REVERSAL-TYPE-MISMATCH', PREPARER,
  {sourceType:'reversal',sourceId:'V1',voucherType:'manual',isReversal:true});
const badType = await attempt(() => transition('V-REVERSAL-TYPE-MISMATCH','submit',null));
await putVoucher('V-REVERSAL-FLAG-MISMATCH', PREPARER,
  {sourceType:'reversal',sourceId:'V1',voucherType:'reversal',isReversal:false});
const badFlag = await attempt(() => transition('V-REVERSAL-FLAG-MISMATCH','submit',null));
check('MU-19', 'sourceType/voucherType/isReversal ناسازگار از دروازهٔ گردش عبور نمی‌کنند',
  !badType.ok && /FINORA_REVERSAL_VOUCHER_INVALID/.test(badType.error)
  && !badFlag.ok && /FINORA_REVERSAL_VOUCHER_INVALID/.test(badFlag.error),
  `${badType.error} | ${badFlag.error}`);

// ---- MU-20: صف هر مرحله فقط برای نقش مجاز همان مرحله قابل مشاهده است ----
const ORG2='0f000000-0000-4000-8000-000000000002';
await db.query(`insert into public.organizations(id,name,status,owner_user_id)
  values($1,'سازمان دوم','active',$2) on conflict do nothing`,[ORG2,OUTSIDER]);
await db.query(`insert into public.organization_members(id,organization_id,user_id,status,is_owner)
  values('bbbbbbbb-0000-4000-8000-000000000020',$1,$2,'active',true) on conflict do nothing`,[ORG2,OUTSIDER]);
await db.query(`insert into public.organization_members(id,organization_id,user_id,status,is_owner)
  values('bbbbbbbb-0000-4000-8000-000000000021',$1,$2,'active',false) on conflict do nothing`,[ORG2,PREPARER]);
await db.query(`insert into public.member_module_permissions(id,organization_id,member_id,module_key,capabilities)
  values('bbbbbbbb-0000-4000-8000-000000000022',$1,'bbbbbbbb-0000-4000-8000-000000000020','accounting',array['review'])
  on conflict do nothing`,[ORG2]);
await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
  values($1,$2,'journalVouchers','V-QUEUE-ORG2',$3::jsonb)`,
  [PREPARER,ORG2,JSON.stringify({id:'V-QUEUE-ORG2',ownerUserId:PREPARER,companyId:CO,
    fiscalYearId:FY,status:'submitted',createdBy:PREPARER,totalDebit:1000,totalCredit:1000})]);
await as(PREPARER);
await putVoucher('V-QUEUE-REVIEW',PREPARER);
await transition('V-QUEUE-REVIEW','submit',null);
await db.query(`update public.member_module_permissions set capabilities=array['review']
  where member_id='bbbbbbbb-0000-4000-8000-000000000004'`);
await as(OUTSIDER);
const reviewOnly = await db.query(`select * from public.finora_voucher_queue($1,$2,$3,'review')`,[ORG,PREPARER,CO]);
const finalizeHidden = await db.query(`select * from public.finora_voucher_queue($1,$2,$3,'finalize')`,[ORG,PREPARER,CO]);
check('MU-20', 'دارندهٔ فقط review صف بازبینی را می‌بیند، نه صف قطعی‌سازی را',
  reviewOnly.rows.some(x=>x.voucher_id==='V-QUEUE-REVIEW') && finalizeHidden.rows.length===0,
  `review=${reviewOnly.rows.map(x=>x.voucher_id)} finalize=${finalizeHidden.rows.map(x=>x.voucher_id)}`);
const queueOrg1=await db.query(`select * from public.finora_voucher_queue($1,$2,$3,'review')`,[ORG,PREPARER,CO]);
const queueOrg2=await db.query(`select * from public.finora_voucher_queue($1,$2,$3,'review')`,[ORG2,PREPARER,CO]);
check('MU-20A', 'صف هر سازمان، فقط ردیف همان سازمان را برمی‌گرداند',
  queueOrg1.rows.some(x=>x.voucher_id==='V-QUEUE-REVIEW')
    && !queueOrg1.rows.some(x=>x.voucher_id==='V-QUEUE-ORG2')
    && queueOrg2.rows.some(x=>x.voucher_id==='V-QUEUE-ORG2')
    && !queueOrg2.rows.some(x=>x.voucher_id==='V-QUEUE-REVIEW'),
  `org1=${queueOrg1.rows.map(x=>x.voucher_id)} org2=${queueOrg2.rows.map(x=>x.voucher_id)}`);

// ---- MU-20B/C: SECURITY DEFINER queue/delete must retain the company boundary.
await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
  values($1,$2,'companies','CO-OTHER','{"companyId":"CO-OTHER","name":"شرکت دیگر"}'::jsonb)
  on conflict do nothing`,[PREPARER,ORG]);
await db.query(`insert into public.finora_company_scopes(organization_id,user_id,company_id,granted_by)
  values($1,$2,'CO-OTHER',$3) on conflict do nothing`,[ORG,OUTSIDER,PREPARER]);
await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
  values($1,$2,'journalVouchers','V-QUEUE-OTHER',$3::jsonb)`,[PREPARER,ORG,
  JSON.stringify({id:'V-QUEUE-OTHER',ownerUserId:PREPARER,companyId:'CO-OTHER',
    fiscalYearId:FY,status:'submitted',createdBy:PREPARER,totalDebit:1000,totalCredit:1000})]);
await as(OUTSIDER);
const companyQueueDenied=await db.query(
  `select * from public.finora_voucher_queue($1,$2,$3,'review')`,[ORG,PREPARER,CO]);
const companyQueueAllowed=await db.query(
  `select * from public.finora_voucher_queue($1,$2,$3,'review')`,[ORG,PREPARER,'CO-OTHER']);
check('MU-20B','صف SECURITY DEFINER فقط شرکت‌های مجاز همان کاربر را برمی‌گرداند',
  companyQueueDenied.rows.length===0
    && companyQueueAllowed.rows.some(x=>x.voucher_id==='V-QUEUE-OTHER'),
  `denied=${companyQueueDenied.rows.map(x=>x.voucher_id)} allowed=${companyQueueAllowed.rows.map(x=>x.voucher_id)}`);
await db.query(`update public.member_module_permissions set capabilities=array['read','create','review']
  where member_id='bbbbbbbb-0000-4000-8000-000000000004'`);
await as(PREPARER);
await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
  values($1,$2,'journalVouchers','V-DELETE-SCOPE',$3::jsonb)`,[PREPARER,ORG,
  JSON.stringify({id:'V-DELETE-SCOPE',companyId:CO,status:'draft',sourceType:'manual',
    sourceId:'',createdBy:PREPARER,totalDebit:100,totalCredit:100})]);
const scopedDelete=await asAuthenticated(OUTSIDER,()=>attempt(()=>db.query(
  `select public.finora_voucher_delete($1,$2)`,['V-DELETE-SCOPE','scope denial test'])));
const scopedDeleteRemaining=(await db.query(
  `select count(*)::int n from public.records where organization_id=$1
    and collection='journalVouchers' and id='V-DELETE-SCOPE'`,[ORG])).rows[0].n;
check('MU-20C','حذف SECURITY DEFINER خارج از دامنه شرکت مجاز نیست',
  !scopedDelete.ok&&/FINORA_COMPANY_SCOPE_DENIED/.test(scopedDelete.error)
    &&scopedDeleteRemaining===1,
  `${scopedDelete.error||'unexpected success'} remaining=${scopedDeleteRemaining}`);
// ---- MU-20D onward: SECURITY DEFINER write RPCs must retain the active-license
// gate that ordinary records RLS enforces. Read-only queue paths remain usable.
// These owner-only RPC tests temporarily model the actual organization owner;
// restore the non-owner preparer fixture before the later cheque SoD scenarios.
await db.query(`update public.organization_members set is_owner=true
  where organization_id=$1 and user_id=$2`,[ORG,PREPARER]);
await as(PREPARER);
const expiredModeEnable=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `select public.finora_test_mode_set($1,$2,true,'expired license must not enable test mode')`,[ORG,CO])),'off');
const modeAfterDenied=(await db.query(
  `select public.finora_test_mode_enabled($1,$2) enabled`,[ORG,CO])).rows[0].enabled;
check('MU-20D','لایسنس منقضی اجازه فعال‌کردن حالت آزمون را نمی‌دهد',
  !expiredModeEnable.ok&&/FINORA_CAPABILITY_REQUIRED/.test(expiredModeEnable.error)&&modeAfterDenied===false,
  `${expiredModeEnable.error||'unexpected success'} enabled=${modeAfterDenied}`);

const nullModeEnable=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `select public.finora_test_mode_set($1,$2,$3,'null must be rejected')`,[ORG,CO,null])));
check('MU-20D1','حالت آزمون مقدار null را نمی‌پذیرد',
  !nullModeEnable.ok&&/FINORA_OPERATION_INVALID/.test(nullModeEnable.error),
  nullModeEnable.error||'unexpected success');
await asAuthenticated(PREPARER,()=>db.query(
  `select public.finora_test_mode_set($1,$2,true,'active-license test window')`,[ORG,CO]));
await as(PREPARER);
const licenseVoucher=(id,status='draft',extra={})=>db.query(
  `insert into public.records(owner_id,organization_id,collection,id,data)
   values($1,$2,'journalVouchers',$3,$4::jsonb)`,
  [PREPARER,ORG,id,JSON.stringify({id,ownerUserId:PREPARER,companyId:CO,fiscalYearId:FY,
    status,sourceType:'manual',sourceId:'',createdBy:PREPARER,totalDebit:100,totalCredit:100,
    finalNumber:status==='posted'?'900':undefined,postedAt:status==='posted'?'2026-12-01T00:00:00Z':undefined,
    postedBy:status==='posted'?PREPARER:undefined,...extra})]);
await licenseVoucher('V-LICENSE-TRANSITION');
const expiredTransition=await asAuthenticated(PREPARER,()=>attempt(()=>transition('V-LICENSE-TRANSITION','submit',null)),'off');
const transitionStatus=await statusOf('V-LICENSE-TRANSITION');
check('MU-20E','لایسنس منقضی RPC قطعی گردش سند را متوقف می‌کند',
  !expiredTransition.ok&&/FINORA_CAPABILITY_REQUIRED/.test(expiredTransition.error)&&transitionStatus.s==='draft',
  `${expiredTransition.error||'unexpected success'} status=${transitionStatus.s}`);

await licenseVoucher('V-LICENSE-DELETE');
const expiredDelete=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `select public.finora_voucher_delete($1,$2)`,['V-LICENSE-DELETE','expired license'])), 'off');
const deleteStillThere=(await db.query(
  `select count(*)::int n from public.records where organization_id=$1 and collection='journalVouchers' and id='V-LICENSE-DELETE'`,[ORG])).rows[0].n;
check('MU-20F','لایسنس منقضی RPC حذف سند را متوقف می‌کند',
  !expiredDelete.ok&&/FINORA_CAPABILITY_REQUIRED/.test(expiredDelete.error)&&deleteStillThere===1,
  `${expiredDelete.error||'unexpected success'} remaining=${deleteStillThere}`);

// Keep this fixture draft: the license gate must run before the later posted-state guard.
await licenseVoucher('V-LICENSE-RETURN');
const expiredReturn=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `select public.finora_voucher_return_to_draft($1,$2)`,['V-LICENSE-RETURN','expired license'])), 'off');
const returnStatus=await statusOf('V-LICENSE-RETURN');
check('MU-20G','لایسنس منقضی بازگشایی سند قطعی را متوقف می‌کند',
  !expiredReturn.ok&&/FINORA_CAPABILITY_REQUIRED/.test(expiredReturn.error)&&returnStatus.s==='draft',
  `${expiredReturn.error||'unexpected success'} status=${returnStatus.s}`);

await licenseVoucher('V-LICENSE-DIRECT');
const expiredDirectDelete=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `select public.finora_voucher_direct_delete($1,$2)`,['V-LICENSE-DIRECT','expired license'])), 'off');
const directDeleteStillThere=(await db.query(
  `select count(*)::int n from public.records where organization_id=$1 and collection='journalVouchers' and id='V-LICENSE-DIRECT'`,[ORG])).rows[0].n;
check('MU-20H','لایسنس منقضی حذف مستقیم در حالت آزمون را متوقف می‌کند',
  !expiredDirectDelete.ok&&/FINORA_CAPABILITY_REQUIRED/.test(expiredDirectDelete.error)&&directDeleteStillThere===1,
  `${expiredDirectDelete.error||'unexpected success'} remaining=${directDeleteStillThere}`);

const expiredBulkReopen=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `select public.finora_reopen_all_posted($1,false,$2,$3)`,[ORG,CO,'expired license'])), 'off');
check('MU-20I','لایسنس منقضی بازگشایی گروهی را متوقف می‌کند',
  !expiredBulkReopen.ok&&/FINORA_CAPABILITY_REQUIRED/.test(expiredBulkReopen.error),
  expiredBulkReopen.error||'unexpected success');
const nullBulkReopen=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  `select public.finora_reopen_all_posted($1,$2,$3,$4)`,[ORG,null,CO,'null must be rejected'])));
check('MU-20I1','بازگشایی گروهی مقدار null برای dry_run را نمی‌پذیرد',
  !nullBulkReopen.ok&&/FINORA_OPERATION_INVALID/.test(nullBulkReopen.error),
  nullBulkReopen.error||'unexpected success');
await asAuthenticated(PREPARER,()=>db.query(
  `select public.finora_test_mode_set($1,$2,false,'close test window')`,[ORG,CO]));
await db.query(`update public.organization_members set is_owner=false
  where organization_id=$1 and user_id=$2`,[ORG,PREPARER]);
await as(PREPARER);

// ---- MU-21: شناسهٔ تکراری میان دو سازمان عضو مشترک مبهم است ----
await putVoucher('V-AMBIGUOUS',PREPARER);
await db.query(`insert into public.records(owner_id,organization_id,collection,id,data)
  values($1,$2,'journalVouchers','V-AMBIGUOUS',$3::jsonb)`,
  [OUTSIDER,ORG2,JSON.stringify({id:'V-AMBIGUOUS',companyId:CO,fiscalYearId:FY,status:'draft',
    createdBy:PREPARER,totalDebit:1000,totalCredit:1000})]);
await as(PREPARER);
const ambiguous = await attempt(()=>transition('V-AMBIGUOUS','submit',null));
check('MU-21', 'شناسهٔ سند تکراری در دو سازمان عضو مشترک، مبهم و غیرقابل انتقال است',
  !ambiguous.ok && /FINORA_VOUCHER_ID_AMBIGUOUS/.test(ambiguous.error),ambiguous.error);

// ---- MU-22: برگشتِ سند برگشت‌شده مجاز نیست ----
await putVoucher('V-REVERSAL-POSTED',PREPARER,
  {status:'posted',sourceType:'reversal',sourceId:'V5',voucherType:'reversal',isReversal:true,
    reversalVoucherId:'JVR-EXISTING'});
await as(FINALIZER);
const reverseAgain = await attempt(()=>transition('V-REVERSAL-POSTED','reverse','برگشت دوباره'));
check('MU-22', 'سند برگشت‌شده دوباره قابل برگشت نیست',
  !reverseAgain.ok && /FINORA_REVERSAL_NOT_REVERSIBLE/.test(reverseAgain.error),reverseAgain.error);

// ---- MU-23: conflict در update باید کل انتقال و ممیزی را متوقف کند ----
await as(PREPARER);
await putVoucher('V-CONFLICT',PREPARER);
await db.exec(`
  create or replace function public.finora_test_suppress_voucher_update()
  returns trigger language plpgsql as $$
  begin
    if old.collection='journalVouchers' and old.id='V-CONFLICT' then return null; end if;
    return new;
  end $$;
  drop trigger if exists finora_test_suppress_voucher_update on public.records;
  create trigger finora_test_suppress_voucher_update before update on public.records
    for each row execute function public.finora_test_suppress_voucher_update();
`);
const versionConflict = await attempt(()=>transition('V-CONFLICT','submit',null));
await db.exec('drop trigger if exists finora_test_suppress_voucher_update on public.records;');
check('MU-23', 'به‌روزرسانی صفرردیفی با خطای version conflict رد می‌شود',
  !versionConflict.ok && /FINORA_VOUCHER_VERSION_CONFLICT/.test(versionConflict.error),versionConflict.error);

// ---- MU-24: گاردهای داخلی سازندهٔ برگشت هم قابل آزمون‌اند ----
await db.exec(`
  create or replace function public.finora_test_reversal_helper(p_id text)
  returns text language plpgsql security definer as $$
  begin
    perform public.finora_post_reversal_event(p_id,
      '0f000000-0000-4000-8000-000000000001'::uuid,
      'aaaaaaaa-0000-4000-8000-000000000001'::uuid,'آزمون داخلی');
    return 'ok';
  exception when others then return SQLERRM; end $$;
`);
await putVoucher('V-NOT-POSTED',PREPARER);
const notPostedGuard=(await db.query(`select public.finora_test_reversal_helper($1) e`,['V-NOT-POSTED'])).rows[0].e;
const alreadyReversedGuard=(await db.query(`select public.finora_test_reversal_helper($1) e`,['V-REVERSAL-POSTED'])).rows[0].e;
check('MU-24', 'گارد داخلی برگشت فقط سند قطعی و برگشت‌نخورده را می‌پذیرد',
  /FINORA_ONLY_POSTED_REVERSIBLE/.test(notPostedGuard)
  && /FINORA_ALREADY_REVERSED/.test(alreadyReversedGuard),
  `notPosted=${notPostedGuard} alreadyReversed=${alreadyReversedGuard}`);


// ---- MU-25: finora_post_event مستقیم اجازهٔ قطعی‌سازی منبع را ندارد ----
const sourcePayload = {
  companyId: CO, fiscalYearId: FY, date: '1405/01/01', description: 'synthetic sale',
  sourceType: 'sale', sourceId: 'INV-MU-1', sourceVersion: 1, sourceCollection: 'invoices',
  postingKind: 'sale', voucherType: 'sale',
  lines: [{accountId:'A1',debit:100,credit:0},{accountId:'A2',debit:0,credit:100}]
};
const directPosted = await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  'select public.finora_post_event($1::jsonb) as r',
  [JSON.stringify({...sourcePayload,mode:'posted'})]
)));
check('MU-25', 'RPC عمومی finora_post_event نمی‌تواند مسیر قطعی‌سازی منبع را دور بزند',
  !directPosted.ok && /FINORA_POST_SOURCE_EVENT_REQUIRED/.test(directPosted.error), directPosted.error);

// ---- MU-26: ایجاد draft از RPC مجاز است، اما postedAt/postedBy ندارد ----
const draftPayload = {
  companyId: CO, fiscalYearId: FY, date: '1405/01/01', description: 'synthetic purchase draft',
  sourceType: 'purchase', sourceId: 'PUR-MU-1', sourceVersion: 1, sourceCollection: 'purchases',
  postingKind: 'purchase', voucherType: 'purchase', mode: 'draft',
  lines: [{accountId:'A1',debit:75,credit:0},{accountId:'A2',debit:0,credit:75}]
};
const draftCall = await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  'select public.finora_post_event($1::jsonb) as r',[JSON.stringify(draftPayload)]
)));
const draftResult = draftCall.ok ? draftCall.value.rows[0].r : null;
const draftRow = draftResult?.voucherId
  ? (await db.query(`select data from public.records where collection='journalVouchers' and id=$1`,[draftResult.voucherId])).rows[0]?.data
  : null;
check('MU-26', 'ثبت draft از مسیر سرور وضعیت draft را حفظ می‌کند و زمان/عامل قطعی ندارد',
  draftCall.ok && draftResult?.ok===true && draftRow?.status==='draft'
    && !draftRow.postedAt && !draftRow.postedBy,
  draftCall.error || JSON.stringify({result:draftResult,status:draftRow?.status,postedAt:draftRow?.postedAt}));

// ---- MU-27: مسیر source-validated RPC می‌تواند همان رویداد را اتمیک قطعی کند ----
const sourceCall = await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  'select public.finora_post_source_event($1::jsonb) as r',[JSON.stringify(sourcePayload)]
)));
const sourceResult = sourceCall.ok ? sourceCall.value.rows[0].r : null;
const invoiceRow = (await db.query(
  `select data from public.records where organization_id=$1 and collection='invoices' and id='INV-MU-1'`,[ORG]
)).rows[0]?.data;
const postedSourceVoucher = sourceResult?.voucherId
  ? (await db.query(`select data from public.records where organization_id=$1 and collection='journalVouchers' and id=$2`,[ORG,sourceResult.voucherId])).rows[0]?.data
  : null;
check('MU-27', 'source RPC معتبر می‌تواند سند و منبع را در یک تراکنش posted و linked کند',
  sourceCall.ok && sourceResult?.ok===true && sourceResult?.sourceLinked===true
    && invoiceRow?.accountingStatus==='posted'
    && invoiceRow?.journalVoucherId===sourceResult?.voucherId
    && postedSourceVoucher?.status==='posted',
  sourceCall.error || JSON.stringify({result:sourceResult,invoice:invoiceRow?.accountingStatus,voucher:postedSourceVoucher?.status}));

await as(PREPARER);
await putCheque('CHQ-MU-REG', 100);
const chequeRegister=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  'select public.finora_cheque_register_draft($1,$2) j',['CHQ-MU-REG','1405/01/01'])));
const chequeResult=chequeRegister.ok?chequeRegister.value.rows[0].j:null;
const chequeVoucherId=chequeResult?.voucherId;
const chequeSourceAfterRegister=(await db.query(
  `select data from public.records where organization_id=$1 and collection='cheques' and id='CHQ-MU-REG'`,[ORG])).rows[0]?.data;
check('MU-28','ثبت چک، سند draft و پیوند منبع را در یک تراکنش می‌سازد',
  chequeRegister.ok&&chequeResult?.ok===true&&chequeResult?.status==='draft'
    &&chequeSourceAfterRegister?.journalVoucherId===chequeVoucherId
    &&chequeSourceAfterRegister?.accountingStatus==='draft'
    &&chequeSourceAfterRegister?.documentStatus==='draft',
  chequeRegister.error||JSON.stringify({result:chequeResult,source:chequeSourceAfterRegister}));
const chequeDraftQueue=await db.query(
  `select * from public.finora_voucher_queue($1,$2,$3,'drafts')`,[ORG,PREPARER,CO]);
check('MU-28A','سند ثبت چک در صف پیش‌نویس تهیه‌کننده دیده می‌شود',
  !!chequeVoucherId&&chequeDraftQueue.rows.some(x=>x.voucher_id===chequeVoucherId),
  chequeDraftQueue.rows.map(x=>x.voucher_id).join(','));
await as(PREPARER);
const chequeSubmit=await attempt(()=>transition(chequeVoucherId,'submit',null));
await as(REVIEWER);
const chequeReviewQueue=await db.query(
  `select * from public.finora_voucher_queue($1,$2,$3,'review')`,[ORG,PREPARER,CO]);
const chequeReview=await attempt(()=>transition(chequeVoucherId,'review',null));
check('MU-29','سند ثبت چک در صف بازبینی عضو مستقل قرار می‌گیرد',
  chequeSubmit.ok&&chequeReviewQueue.rows.some(x=>x.voucher_id===chequeVoucherId)&&chequeReview.ok,
  chequeSubmit.error||chequeReview.error||chequeReviewQueue.rows.map(x=>x.voucher_id).join(','));
await as(PREPARER);
const chequeSelfFinalize=await attempt(()=>transition(chequeVoucherId,'finalize',null));
check('MU-29A','تهیه‌کنندهٔ چک نمی‌تواند سند را خودش قطعی کند',
  !chequeSelfFinalize.ok&&/FINORA_(SOD_SELF_APPROVAL|CAPABILITY_REQUIRED)/.test(chequeSelfFinalize.error),
  chequeSelfFinalize.error);
await as(FINALIZER);
const chequeFinalizeQueue=await db.query(
  `select * from public.finora_voucher_queue($1,$2,$3,'finalize')`,[ORG,PREPARER,CO]);
const chequeFinalize=await attempt(()=>transition(chequeVoucherId,'finalize',null));
const chequeSourceAfterFinalize=(await db.query(
  `select data from public.records where organization_id=$1 and collection='cheques' and id='CHQ-MU-REG'`,[ORG])).rows[0]?.data;
const chequeBalance=(await db.query(
  `select * from public.finora_counterparty_balance($1,$2,$3,false)`,[PREPARER,CO,'CONTACT-MU'])).rows[0];
check('MU-30','قطعی‌کنندهٔ مستقل، سند چک را قطعی و منبع/مانده را هم‌زمان به‌روز می‌کند',
  chequeFinalizeQueue.rows.some(x=>x.voucher_id===chequeVoucherId)&&chequeFinalize.ok
    &&chequeSourceAfterFinalize?.accountingStatus==='posted'
    &&chequeSourceAfterFinalize?.documentStatus==='posted'
    &&chequeSourceAfterFinalize?.journalVoucherId===chequeVoucherId
    &&Number(chequeBalance?.total_credit)===100&&Number(chequeBalance?.balance)===-100,
  chequeFinalize.error||JSON.stringify({source:chequeSourceAfterFinalize,balance:chequeBalance}));
const chequeReverse=await attempt(()=>transition(chequeVoucherId,'reverse','آزمون'));
check('MU-31','برگشت ثبت چک از گردش سند عمومی رد می‌شود و به ماژول چک می‌ماند',
  !chequeReverse.ok&&/FINORA_SOURCE_WORKFLOW_USE_ORIGIN/.test(chequeReverse.error),
  chequeReverse.error);


// ---- MU-32: پاسخ RPC بدون voucher معتبر نباید منبع چک را پیوند بزند
await as(PREPARER);
await putCheque('CHQ-MU-BAD-VOUCHER', 125);
const originalPostEventDefinition = (await db.query(
  `select pg_get_functiondef('public.finora_post_event(jsonb)'::regprocedure) definition`
)).rows[0]?.definition;
let invalidVoucherRegistration;
try {
  if (!originalPostEventDefinition) throw new Error('TEST_FIXTURE: original finora_post_event definition is unavailable');
  await db.exec(`
    create or replace function public.finora_post_event(p_event jsonb)
    returns jsonb language sql security invoker set search_path = public
    as $test$ select jsonb_build_object('ok',true,'voucherId','NO-SUCH-CHEQUE-VOUCHER') $test$;
  `);
  invalidVoucherRegistration = await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
    'select public.finora_cheque_register_draft($1,$2) j',
    ['CHQ-MU-BAD-VOUCHER','1405/01/01']
  )));
} finally {
  if (originalPostEventDefinition) await db.exec(originalPostEventDefinition);
}
const invalidVoucherSource=(await db.query(
  `select data from public.records where organization_id=$1 and collection='cheques' and id='CHQ-MU-BAD-VOUCHER'`,
  [ORG])).rows[0]?.data;
const invalidVoucherRows=Number((await db.query(
  `select count(*) n from public.records where organization_id=$1 and collection='journalVouchers'
    and data->>'sourceId'='CHQ-MU-BAD-VOUCHER:registration'`,[ORG])).rows[0].n);
check('MU-32','شناسهٔ سند ناموجود از ثبت چک عبور نمی‌کند و هیچ پیوند/سند نیمه‌کاره نمی‌ماند',
  !!invalidVoucherRegistration&&!invalidVoucherRegistration.ok
    &&/FINORA_CHEQUE_VOUCHER_LINK_INVALID/.test(invalidVoucherRegistration.error)
    &&!invalidVoucherSource?.journalVoucherId&&invalidVoucherRows===0,
  invalidVoucherRegistration?.error||JSON.stringify({source:invalidVoucherSource,vouchers:invalidVoucherRows}));

// ---- MU-33: اختلاف پیوند بازگشتی باید کل ثبت چک و سند را rollback کند
await putCheque('CHQ-MU-LINK-CONFLICT', 130);
await db.exec(`
  create or replace function public.finora_test_cheque_source_link_conflict()
  returns trigger language plpgsql as $test$
  begin
    if new.collection='cheques' and new.id='CHQ-MU-LINK-CONFLICT' then
      new.data := jsonb_set(new.data,'{journalVoucherId}',to_jsonb('FORGED-LINK'::text),true);
    end if;
    return new;
  end $test$;
  drop trigger if exists zzzz_finora_test_cheque_source_link_conflict on public.records;
  create trigger zzzz_finora_test_cheque_source_link_conflict
    before update on public.records for each row
    execute function public.finora_test_cheque_source_link_conflict();
`);
const sourceLinkConflict=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  'select public.finora_cheque_register_draft($1,$2) j',
  ['CHQ-MU-LINK-CONFLICT','1405/01/01']
)));
await db.exec(`
  drop trigger if exists zzzz_finora_test_cheque_source_link_conflict on public.records;
  drop function if exists public.finora_test_cheque_source_link_conflict();
`);
const conflictSource=(await db.query(
  `select data from public.records where organization_id=$1 and collection='cheques' and id='CHQ-MU-LINK-CONFLICT'`,
  [ORG])).rows[0]?.data;
const conflictVoucherRows=Number((await db.query(
  `select count(*) n from public.records where organization_id=$1 and collection='journalVouchers'
    and data->>'sourceId'='CHQ-MU-LINK-CONFLICT:registration'`,[ORG])).rows[0].n);
check('MU-33','تعارض پیوند سند و منبع، کل تراکنش ثبت چک را rollback می‌کند',
  !sourceLinkConflict.ok&&/FINORA_CHEQUE_SOURCE_LINK_CONFLICT/.test(sourceLinkConflict.error)
    &&!conflictSource?.journalVoucherId&&conflictVoucherRows===0,
  sourceLinkConflict.error||JSON.stringify({source:conflictSource,vouchers:conflictVoucherRows}));

// ---- MU-34: سند cheque_event بدون منبع هم‌سازمانی هرگز وارد گردش نمی‌شود
const orphanChequeEvent=await asAuthenticated(PREPARER,()=>attempt(()=>db.query(
  'select public.finora_post_event($1::jsonb) as r',
  [JSON.stringify({
    companyId:CO,fiscalYearId:FY,date:'1405/01/01',description:'orphan cheque event',
    sourceType:'cheque_event',sourceId:'NO-CHEQUE:registration',sourceVersion:1,
    sourceCollection:'cheques',postingKind:'cheque',voucherType:'cheque',mode:'draft',
    lines:[
      {accountId:'A1',debit:50,credit:0,description:'debit'},
      {accountId:'A2',debit:0,credit:50,description:'credit'}
    ]
  })]
)));
const orphanChequeVoucherId=orphanChequeEvent.ok?orphanChequeEvent.value.rows[0].r?.voucherId:null;
const orphanChequeTransition=orphanChequeVoucherId
  ? await asAuthenticated(PREPARER,()=>attempt(()=>transition(orphanChequeVoucherId,'submit',null)))
  : {ok:false,error:'draft creation failed: '+(orphanChequeEvent.error||'no voucher id')};
check('MU-34','سند cheque_event بدون رکورد منبع دقیق، در همان دروازهٔ گردش رد می‌شود',
  !!orphanChequeVoucherId&&!orphanChequeTransition.ok
    &&/FINORA_CHEQUE_SOURCE_LINK_INVALID/.test(orphanChequeTransition.error),
  orphanChequeTransition.error||orphanChequeEvent.error||String(orphanChequeVoucherId));


console.log('\n================ SUMMARY ================');
const failed = results.filter(x => !x.ok);
console.log(`TOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
if (failed.length) failed.forEach(f => console.log(' - ' + f.id));
process.exit(failed.length ? 1 : 0);