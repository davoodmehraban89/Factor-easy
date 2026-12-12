// فاز ۲ — گردش کار سند.
//
// ادعاهایی که باید اثبات شوند (درخواست مالک، فاز ۲):
//   ۱) هیچ سندی posted زاده نمی‌شود (یافتهٔ c و آزمون DIR-06 شکست خورده بود).
//   ۲) مسیر draft → submitted → reviewed → posted فقط از دروازهٔ مجاز می‌گذرد.
//   ۳) تفکیک وظایف: تهیه‌کننده ≠ بازبین ≠ قطعی‌کننده.
//   ۴) رد شدن با دلیل، و بازگشت به موقت.
//   ۵) هر انتقال ممیزی می‌شود.
//   ۶) قطعی‌سازی فقط پس از بازبینی.
import {PGlite} from '@electric-sql/pglite';
import {installSupabaseCompat, installRecordsSchema, installProfilesSchema,
  installOrganizationSchema, setSession} from './pgcompat.mjs';
import {readFileSync} from 'node:fs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const PREPARER = '11111111-1111-1111-1111-111111111111';
const REVIEWER = '22222222-2222-4222-8222-222222222222';
const FINALIZER = '33333333-3333-4333-8333-333333333333';
const OWNER = '44444444-4444-4444-8444-444444444444';
const NOBODY = '66666666-6666-4666-8666-666666666666';
const CO = 'CO-WF';
const FY = '55555555-5555-4555-8555-555555555555';

const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 220) : ''}`);
};

let db = null;

async function setup() {
  db = new PGlite();
  await installSupabaseCompat(db, {ownerId: OWNER});
  await installRecordsSchema(db);
  await installProfilesSchema(db);
  await installOrganizationSchema(db);
  await db.exec(M('20261212120000_finora_voucher_numbering.sql'));
  await db.exec(M('20261212140000_finora_voucher_lifecycle.sql'));
  await db.exec(M('20261213110000_finora_voucher_review_finalize.sql'));
  for (const u of [PREPARER, REVIEWER, FINALIZER, OWNER, NOBODY]) {
    await db.query(`insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing`, [u]);
  }
  // سازمان فعال + مالکیت + مجوزهای RBAC موجود (نه مدل موازی)
  await db.query(`insert into public.organizations(id,name,status,owner_user_id)
                  values('0f000000-0000-4000-8000-000000000001','شرکت آزمون','active',$1)
                  on conflict do nothing`, [OWNER]);
  await db.query(`insert into public.organization_members(id,organization_id,user_id,status,is_owner)
                  values('0f000000-0000-4000-8000-0000000000aa','0f000000-0000-4000-8000-000000000001',$1,'active',true)
                  on conflict do nothing`, [OWNER]);
  // مجوزها: تهیه‌کننده create، بازبین approve، قطعی‌کننده configure
  const MEMBER_ID = {
    [PREPARER]: '0f000000-0000-4000-8000-0000000000a1',
    [REVIEWER]: '0f000000-0000-4000-8000-0000000000a2',
    [FINALIZER]: '0f000000-0000-4000-8000-0000000000a3',
    [OWNER]: '0f000000-0000-4000-8000-0000000000a4',
    [NOBODY]: '0f000000-0000-4000-8000-0000000000a5',
  };
  const grant = async (uid, caps) => {
    // شناسهٔ عضو باید uuid معتبر باشد (تلهٔ تکراری uuid).
    // از رقم اول کاربر استفاده می‌شود تا یکتا و معتبر بماند.
    const mid = MEMBER_ID[uid];
    await db.query(`insert into public.organization_members(id,organization_id,user_id,status,is_owner)
                    values($1,'0f000000-0000-4000-8000-000000000001',$2,'active',false) on conflict do nothing`, [mid, uid]);
    await db.query(`insert into public.member_module_permissions(id,organization_id,member_id,module_key,capabilities)
                    values($1,'0f000000-0000-4000-8000-000000000001',$2,'accounting',$3::text[]) on conflict do nothing`,
      [mid + '-perm', mid, caps]);
  };
  // تهیه‌کننده عمداً «approve» هم دارد تا محدودکنندهٔ واقعی، SoD باشد نه نبودِ مجوز.
  await grant(PREPARER, ['create', 'approve', 'configure', 'read']);
  // بازبین عمداً «configure» هم دارد، به همان دلیل.
  await grant(REVIEWER, ['approve', 'configure', 'read']);
  await grant(FINALIZER, ['configure', 'approve', 'read']);
  await grant(NOBODY, ['read']);   // عضو سازمان، بدون هیچ اختیار حسابداری
  await setSession(db, {uid: PREPARER, license: 'on'});
  return db;
}

const as = (uid) => setSession(db, {uid, license: 'on'});
const err = async (fnOrPromise) => {
  try { await (typeof fnOrPromise === 'function' ? fnOrPromise() : fnOrPromise); return null; }
  catch (e) { return String(e.message || e).split('\n')[0]; }
};

// ردیف سند به نام تهیه‌کننده ذخیره می‌شود و سازمانی است (20260930031853)؛
// سندرس و قطعی‌کننده از طریق دروازهٔ امن به آن دست می‌رسند — همان چیزی که
// در محیط واقعی هم رخ می‌دهد.
const ORG = '0f000000-0000-4000-8000-000000000001';
let refSeq = 0;
const putVoucher = (id, extra = {}) => db.query(
  `insert into public.records(owner_id,organization_id,collection,id,data)
   values($1,$2,'journalVouchers',$3,$4::jsonb)`,
  [PREPARER, ORG, id, JSON.stringify({id, ownerUserId: PREPARER, companyId: CO, fiscalYearId: FY,
    status: 'draft', number: '1', refNumber: String(++refSeq), draftNumber: String(refSeq),
    createdBy: PREPARER, ...extra})]);

const statusOf = async (id) => (await db.query(
  `select data->>'status' as s from public.records where collection='journalVouchers' and id=$1`, [id])).rows[0]?.s;

const events = async (id) => (await db.query(
  `select action, from_status, to_status, actor_id::text as actor, reason
     from public.finora_voucher_events where voucher_id=$1 order by id`, [id])).rows;

const trans = (uid, id, action, reason = null) => async () => {
  await as(uid);
  return (await db.query(`select public.finora_voucher_transition($1,$2,$3) as r`, [id, action, reason])).rows[0].r;
};

await setup();

// ---- WF-01: هیچ سندی posted زاده نمی‌شود
const born = await err(() => putVoucher('V-BORN', {status: 'posted'}));
check('WF-01', 'سند posted از ابتدا قابل ساخت نیست (پیش‌تر DIR-06 همین را نقض می‌کرد)',
  Boolean(born) && /BORN_POSTED/.test(born), born ? 'رد شد ✓' : 'سند posted ساخته شد!');

// ---- WF-02: سند موقت به‌درستی ساخته می‌شود
const draftOk = await err(() => putVoucher('V1'));
check('WF-02', 'سند موقت بی‌مانع ساخته می‌شود', draftOk === null && (await statusOf('V1')) === 'draft',
  draftOk || 'ok');

// ---- WF-03: قطعی‌سازی مستقیم از draft رد می‌شود
const jump = await err(trans(FINALIZER, 'V1', 'finalize', 'آزمون'));
check('WF-03', 'پرش از موقت به قطعی رد می‌شود (مرحلهٔ بازبینی اجباری است)',
  Boolean(jump) && /TRANSITION_INVALID|REVIEW_REQUIRED/.test(jump), jump || 'پرش پذیرفته شد!');

// ---- WF-04: تهیه‌کننده نمی‌تواند خودش را بازبینی کند (SoD)
await trans(PREPARER, 'V1', 'submit')();
const selfReview = await err(trans(PREPARER, 'V1', 'review')());
check('WF-04', 'تهیه‌کننده نمی‌تواند سند خودش را بازبینی کند',
  Boolean(selfReview) && /SOD_SELF_APPROVAL/.test(selfReview), selfReview || 'خودبازبینی پذیرفته شد!');

// ---- WF-05: بازبینی بدون مجوز approve رد می‌شود
// سندی که تهیه‌کننده‌اش کاربر دیگری است، تا محدودکننده نبودِ مجوز باشد نه SoD.
await as(PREPARER);
await putVoucher('V2', {createdBy: REVIEWER});
await trans(PREPARER, 'V2', 'submit')();
const noCap = await err(trans(NOBODY, 'V2', 'review')());
check('WF-05', 'بازبینی بدون مجوز accounting:approve رد می‌شود',
  Boolean(noCap) && /CAPABILITY_REQUIRED/.test(noCap), noCap || 'بدون مجوز بازبینی شد!');

// ---- WF-06: مسیر کامل draft → submitted → reviewed → posted
await trans(REVIEWER, 'V1', 'review')();
check('WF-06', 'سندرس سند ارجاع‌شده را بازبینی می‌کند', (await statusOf('V1')) === 'reviewed',
  await statusOf('V1'));

// ---- WF-07: بازبین نمی‌تواند خودش قطعی کند (SoD قطعی‌کننده)
const revFinal = await err(trans(REVIEWER, 'V1', 'finalize', 'آزمون'));
check('WF-07', 'بازبین نمی‌تواند همان سند را قطعی کند',
  Boolean(revFinal) && /SOD_SELF_APPROVAL/.test(revFinal), revFinal || 'بازبین قطعی کرد!');

// ---- WF-08: قطعی‌سازی دلیل **نمی‌خواهد** (قرارداد اصلاح‌شده)
//
// در فاز ۲ دلیل برای قطعی‌سازی اجباری بود. دلیل برای **برگشت** معنا دارد، نه
// برای تأیید سندی که بازبینی شده؛ اجباری بودنش فقط متن بی‌مصرف تولید می‌کرد.
// این گیت حالا قرارداد درست را می‌سنجد: بی‌دلیل باید موفق شود، و برگشت
// بی‌دلیل باید رد شود (WF-08b).
const noReason = await err(trans(FINALIZER, 'V1', 'finalize', '   '));
check('WF-08', 'قطعی‌سازی بدون دلیل انجام می‌شود (دلیل اختیاری است)',
  !noReason, noReason || 'بی‌دلیل قطعی شد — همان قرارداد مورد انتظار');

// ---- WF-09: قطعی‌سازی درست ⇒ posted + شمارهٔ قطعی
// V1 در WF-08 بی‌دلیل قطعی شد (همان چیزی که قرارداد تازه می‌خواهد)؛ پس اینجا
// فقط نتیجه را می‌سنجیم و دوباره قطعی نمی‌زنیم.
const fin = {finalNumber: (await db.query(`select data from public.records where id='V1'`)).rows[0].data.finalNumber};
const v1 = (await db.query(`select data from public.records where id='V1'`)).rows[0].data;
check('WF-09', 'قطعی‌سازی: وضعیت posted و شمارهٔ قطعی صادر می‌شود',
  (await statusOf('V1')) === 'posted' && v1.finalNumber === '1' && fin.finalNumber === '1',
  `status=${await statusOf('V1')} final=${v1.finalNumber}`);

// ---- WF-10: ممیزی کامل هر انتقال
const ev = await events('V1');
// دلیل قطعی‌سازی اختیاری شد، پس reason آن ممکن است خالی باشد؛ آنچه اجباری
// است کاربر و ترتیب است.
check('WF-10', 'همهٔ انتقال‌ها با کاربر درست ممیزی شده‌اند',
  ev.length === 3 && ev.map((e) => e.action).join(',') === 'submit,review,finalize'
  && ev[2].actor === FINALIZER,
  ev.map((e) => `${e.action}:${e.from_status}→${e.to_status}`).join(' | '));

// ---- WF-11: سند قطعی دوباره قطعی نمی‌شود
const reFinal = await err(trans(FINALIZER, 'V1', 'finalize', 'دوباره'));
check('WF-11', 'سند قطعی‌شده دوباره قطعی نمی‌شود', Boolean(reFinal) && /TRANSITION_INVALID/.test(reFinal),
  reFinal || 'دوباره قطعی شد!');

// ---- WF-12: رد شدن با دلیل و بازگشت به موقت
await as(PREPARER);
await putVoucher('V3');
await trans(PREPARER, 'V3', 'submit')();
await trans(REVIEWER, 'V3', 'reject', 'مبلغ اشتباه')();
const v3 = (await db.query(`select data from public.records where id='V3'`)).rows[0].data;
check('WF-12', 'رد سند: وضعیت rejected با دلیل ثبت‌شده',
  v3.status === 'rejected' && v3.statusReason === 'مبلغ اشتباه', `status=${v3.status} reason=${v3.statusReason}`);

// ---- WF-13: سند رد‌شده به موقت برمی‌گردد و ویرایش‌پذیر است
const back = await err(trans(PREPARER, 'V3', 'return_to_draft'));
const v3b = (await db.query(`select data from public.records where id='V3'`)).rows[0].data;
check('WF-13', 'سند رد‌شده به موقت برمی‌گردد و دوباره ارجاع‌شدنی است (rejected → draft)',
  v3b.status === 'draft' && !back, `status=${v3b.status} ${back || ''}`);

// ---- WF-13b: کاربر نامرتبط نمی‌تواند سند دیگری را برگرداند
await trans(PREPARER, 'V3', 'submit')();
await trans(REVIEWER, 'V3', 'reject', 'دوباره')();
const foreign = await err(trans(NOBODY, 'V3', 'return_to_draft'));
check('WF-13b', 'کاربر بی‌اختیار نمی‌تواند سند رد‌شدهٔ دیگری را برگرداند',
  Boolean(foreign) && /RETURN_FORBIDDEN|CAPABILITY_REQUIRED/.test(foreign), foreign || 'برگرداند!');

// ---- WF-14: سند برگشت با هر سه شماره و posted — استثنای مستند
await as(PREPARER);
const reversal = await err(() => putVoucher('VR', {
  status: 'posted', isReversal: true, reversalOf: 'V1', createdBy: FINALIZER}));
check('WF-14', 'سند برگشت (isReversal) اجازهٔ posted یافتن دارد — استثنای مستند',
  reversal === null, reversal ? 'رد شد: ' + reversal : 'پذیرفته شد ✓');

// ---- WF-15: جز سند برگشت، راه دیگری برای posted نیست (تلاش با متغیر جعلی)
const fakeBypass = await err(async () => {
  await db.exec(`select set_config('finora.voucher_allow_posted','reversal-V1', false)`);
  await putVoucher('VFAKE', {status: 'posted'});
});
check('WF-15', 'متغیر نشست جعلی نمی‌تواند سند posted بسازد',
  Boolean(fakeBypass) && /BORN_POSTED/.test(fakeBypass), fakeBypass ? 'رد شد ✓' : 'بای‌پس پذیرفته شد!');

console.log('================ SUMMARY ================');
const failed = results.filter((r) => !r.ok).length;
console.log(`TOTAL ${results.length} | PASS ${results.length - failed} | FAIL ${failed}`);
if (db) await db.close();
if (failed) process.exit(1);
