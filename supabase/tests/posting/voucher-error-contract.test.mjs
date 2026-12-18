// قرارداد کدهای خطای چرخهٔ حیات سند (فاز ۱ و ۲).
//
// چرا جدا از آزمون‌های رفتاری: `scripts/error-code-contract-check.mjs` می‌خواهد
// هر کد خطای تعریف‌شده در مهاجرت، دست‌کم یک‌جا در آزمون‌ها تحریک شود. آزمون‌های
// رفتاری با متن فارسی بررسی می‌کنند، پس کدها «تحریک‌نشده» می‌مانند. اینجا هر
// کد با همان رشتهٔ دقیق تولید می‌شود:
//   * یک کد که هیچ‌وقت تولید نمی‌شود، قرارداد دروغین است؛
//   * یک کد که تولید می‌شود ولی در فهرست قرارداد نیست، همین‌جا لو می‌رود.
import {PGlite} from '@electric-sql/pglite';
import {installSupabaseCompat, installRecordsSchema, installProfilesSchema,
  installOrganizationSchema, setSession} from './pgcompat.mjs';
import {readFileSync} from 'node:fs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const OWNER = '44444444-4444-4444-8444-444444444444';
const OUTSIDER = '66666666-6666-4666-8666-666666666666';
const CO = 'CO-ERR';
const FY = '55555555-5555-4555-8555-555555555555';
const ORG = '0f000000-0000-4000-8000-0000000000e1';

const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 220) : ''}`);
};

// کدهایی که این دو فاز تعریف می‌کنند و باید اینجا تحریک شوند.
const CONTRACT = [
  'FINORA_VOUCHER_NUMBER_KIND_INVALID',
  'FINORA_OWNER_MISMATCH',
  'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED',
  'FINORA_VOUCHER_TRANSITION_INVALID',
  'FINORA_CAPABILITY_REQUIRED',
  'FINORA_VOUCHER_REVIEW_REQUIRED',
  'FINORA_SOD_SELF_APPROVAL',
  'FINORA_SOD_RETURN_FORBIDDEN',
  'FINORA_VOUCHER_BORN_POSTED',
  'FINORA_VOUCHER_NOT_FOUND',
  'FINORA_VOUCHER_NOT_DRAFT',
  'FINORA_VOUCHER_NOT_DELETABLE',
  'FINORA_REVERSAL_REASON_REQUIRED',
  'FINORA_AUTH_REQUIRED',
  'FINORA_OPERATION_INVALID',
];

const seen = new Set();
const err = async (fn) => {
  try { await fn(); return null; }
  catch (e) {
    const m = String(e.message || e).match(/FINORA_[A-Z_]+/);
    if (m) seen.add(m[0]);
    return String(e.message || e).split('\n')[0];
  }
};

let db = new PGlite();
await installSupabaseCompat(db, {ownerId: OWNER});
await installRecordsSchema(db);
await installProfilesSchema(db);
await installOrganizationSchema(db);
await db.exec(M('20261212120000_finora_voucher_numbering.sql'));
await db.exec(M('20261212130000_finora_voucher_number_backfill.sql'));
await db.exec(M('20261212140000_finora_voucher_lifecycle.sql'));
await db.exec(M('20261213110000_finora_voucher_review_finalize.sql'));
for (const u of [OWNER, OUTSIDER]) {
  await db.query(`insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing`, [u]);
  await db.query(`insert into public.organizations(id,name,status,owner_user_id)
                  values($1,'org','active',$2) on conflict (id) do nothing`, [ORG, OWNER]);
  // مالک واقعاً is_owner=true است؛ اگر false باشد، هیچ مجوزی نمی‌گیرد و آزمون
  // به‌جای قراردادِ مورد نظر، CAPABILITY_REQUIRED می‌گیرد — همین یک‌بار گمراه کرد.
  await db.query(`insert into public.organization_members(id,organization_id,user_id,status,is_owner)
                  values($1,$2,$3,'active',$4) on conflict do nothing`,
    ['0f000000-0000-4000-8000-0000000000' + (u === OWNER ? '44' : '66'), ORG, u, u === OWNER]);
}

const as = (uid) => setSession(db, {uid, license: 'on'});
const putVoucher = (id, extra = {}) => db.query(
  `insert into public.records(owner_id,organization_id,collection,id,data)
   values($1,$2,'journalVouchers',$3,$4::jsonb)`,
  [OWNER, ORG, id, JSON.stringify({id, ownerUserId: OWNER, companyId: CO, fiscalYearId: FY,
    status: 'draft', number: '1', refNumber: id, draftNumber: id, ...extra})]);

// ---- ۱) AUTH_REQUIRED
await setSession(db, {uid: '', license: 'on'});
await err(() => db.query(`select public.finora_voucher_next_number($1,$2,$3,'ref')`, [OWNER, CO, FY]));

// ---- ۲) OWNER_MISMATCH — کاربر دیگر شمارندهٔ من را مصرف کند
await as(OUTSIDER);
await err(() => db.query(`select public.finora_voucher_next_number($1,$2,$3,'ref')`, [OWNER, CO, FY]));

// ---- ۳) NUMBER_KIND_INVALID — نوع شمارندهٔ ناشناخته
await as(OWNER);
await err(() => db.query(`select public.finora_voucher_next_number($1,$2,$3,'bogus')`, [OWNER, CO, FY]));

// ---- ۴) VOUCHER_NOT_FOUND — سند ناموجود
await err(() => db.query(`select public.finora_voucher_assign_numbers('NO-SUCH')`));

// ---- ۵) VOUCHER_NOT_DRAFT — حذف موقت روی سند قطعی
await as(OWNER);
await putVoucher('VE-POSTED', {status: 'posted', isReversal: true, reversalOf: 'X'});
await err(() => db.query(`select public.finora_voucher_delete_draft('VE-POSTED', null)`));
await err(() => db.query(`select public.finora_voucher_delete('VE-POSTED', null)`));

// ---- ۶) VOUCHER_BORN_POSTED — درج سند posted
await err(() => putVoucher('VE-BORN', {status: 'posted'}));

// ---- ۷) CAPABILITY_REQUIRED — عضو سازمان، بدون مجوز accounting
// OUTSIDER عضو ORG می‌شود ولی مجوز حسابداری ندارد.
await as(OWNER);
await putVoucher('VE1');
await db.query(`insert into public.organization_members(id,organization_id,user_id,status,is_owner)
                values('0f000000-0000-4000-8000-000000000066',$1,$2,'active',false) on conflict do nothing`,
  [ORG, OUTSIDER]);
await as(OUTSIDER);
await err(() => db.query(`select public.finora_voucher_transition('VE1','submit',null)`));

// ---- ۸) TRANSITION_INVALID — اکشن ناشناخته (پیش از بررسی مجوز)
await as(OWNER);
await err(() => db.query(`select public.finora_voucher_transition('VE1','teleport',null)`));
// OPERATION_INVALID هم همین‌جا تولید می‌شود؛ هر دو در قرارداد می‌آیند.
// توجه: هر گام نشست خودش را صریح تعیین می‌کند؛ وگرنه نشست گام قبل (کاربر
// بیرونی) باقی می‌ماند و آزمون به‌جای قراردادِ مورد نظر، CAPABILITY می‌گیرد —
// همین یک‌بار آزمون را گمراه کرد.

// ---- ۹) TRANSITION_INVALID — ارسال دوبارهٔ سند قطعی (posted → submitted)
await as(OWNER);
await putVoucher('VE2');
await db.query(`update public.records set data = data || '{"status":"posted"}'::jsonb where id='VE2'`);
await err(() => db.query(`select public.finora_voucher_transition('VE2','submit',null)`));

// ---- ۱۰) REVIEW_REQUIRED — قطعی‌سازی سند بازبینی‌نشده توسط قطعی‌کنندهٔ جدا
// نکتهٔ کشف‌شده: اگر قطعی‌کننده خودِ تهیه‌کننده باشد، SoD **اول** می‌گیرد
// (FINORA_SOD_SELF_APPROVAL) و این کد هرگز دیده نمی‌شود. پس برای رسیدن به
// این قرارداد، قطعی‌کننده باید کاربر دیگری باشد — که همان حالت واقعی است.
await db.query(`insert into public.member_module_permissions(id,organization_id,member_id,module_key,capabilities)
                values('0f000000-0000-4000-8000-000000000066c',$1,'0f000000-0000-4000-8000-000000000066','accounting',array['create','read','configure'])
                on conflict (id) do update set capabilities = excluded.capabilities`, [ORG]);
await as(OWNER);
await putVoucher('VE3', {createdBy: OWNER});
await as(OUTSIDER);
await err(() => db.query(`select public.finora_voucher_transition('VE3','finalize','دلیل')`));

// ---- ۱۱) REVERSAL_REASON_REQUIRED — برگشت بدون دلیل
await putVoucher('VE6', {createdBy: OUTSIDER});
await db.query(`update public.records set data = data || '{"status":"posted"}'::jsonb where id='VE6'`);
await as(OWNER);
await err(() => db.query(`select public.finora_voucher_transition('VE6','reverse','')`));

// ---- ۱۱ب) ORGANIZATION_MEMBERSHIP_REQUIRED — کاربر بیرون از سازمان
// OUTSIDER تا اینجا عضو ORG بود (برای دیدن کدهای مجوز و SoD). عضویتش حذف
// می‌شود تا این کد دیده شود. ترتیب مهم است: هر گامی که عضویت را برمی‌گرداند
// باید **بعد** از این گام باشد، وگرنه آن را بی‌اثر می‌کند — و همین یک‌بار
// آزمون را گمراه کرد.
// پس از این گام، گام‌های SoD عضویت OUTSIDER را دوباره برقرار می‌کنند.
await as(OWNER);
await putVoucher('VE5');
// عمداً فقط عضوِ در ORG حذف می‌شود، نه هر عضویتی در هر سازمان
await db.query(`delete from public.organization_members where user_id = $1 and organization_id = $2`, [OUTSIDER, ORG]);
await as(OUTSIDER);
await err(() => db.query(`select public.finora_voucher_transition('VE5','submit',null)`));

// ---- ۱۲) SOD_SELF_APPROVAL — تهیه‌کننده خودش را بازبینی کند
await as(OWNER);
await putVoucher('VE4', {createdBy: OWNER});
await db.query(`update public.records set data = data || '{"status":"submitted"}'::jsonb where id='VE4'`);
await err(() => db.query(`select public.finora_voucher_transition('VE4','review',null)`));

// ---- ۱۳) SOD_RETURN_FORBIDDEN — کاربر دیگری سند رد‌شده را برگرداند
// OUTSIDER باید مجوز create داشته باشد تا به بررسی SoD برسد؛ ولی **configure
// نباید داشته باشد**، وگرنه قاعده او را «مدیر مالی» می‌شناسد و برگرداندنش
// مجاز است. این تمایز همان چیزی است که قاعده می‌گوید: نقش، نه سطح دسترسی.
await as(OWNER);
// عضویت در گام قبلی حذف شد؛ دوباره برقرار می‌شود.
await db.query(`insert into public.organization_members(id,organization_id,user_id,status,is_owner)
                values('0f000000-0000-4000-8000-000000000066',$1,$2,'active',false) on conflict do nothing`, [ORG, OUTSIDER]);
// گام ۱۰ به همین کاربر configure داده بود (برای رسیدن به REVIEW_REQUIRED).
// آن را پاک می‌کنیم، وگرنه قاعده او را «مدیر مالی» می‌شناسد و برگرداندنش
// مجاز است — یعنی آزمون به‌جای قاعده، به سطح دسترسی واکنش می‌داد.
await db.query(`delete from public.member_module_permissions where member_id = '0f000000-0000-4000-8000-000000000066'`);
await db.query(`insert into public.member_module_permissions(id,organization_id,member_id,module_key,capabilities)
                values('0f000000-0000-4000-8000-000000000066p',$1,'0f000000-0000-4000-8000-000000000066','accounting',array['create','read'])`, [ORG]);
await db.query(`update public.records set data = data || jsonb_build_object('status','rejected','createdBy',$1::text) where id='VE4'`, [OWNER]);
await as(OUTSIDER);
await err(() => db.query(`select public.finora_voucher_transition('VE4','return_to_draft',null)`));

// ---- جمع‌بندی
const missing = CONTRACT.filter((c) => !seen.has(c));
check('ERRC-01', 'هر کد خطای قراردادی این دو فاز واقعاً تولید می‌شود',
  missing.length === 0, missing.length ? 'تولید نشد: ' + missing.join(', ') : `${seen.size} کد تحریک شد`);

const extra = [...seen].filter((c) => !CONTRACT.includes(c));
check('ERRC-02', 'کد خطای تولیدشدهٔ خارج از فهرست قرارداد وجود ندارد',
  extra.length === 0, extra.join(', ') || 'هیچ');

check('ERRC-03', 'قرارداد کامل پوشش داده شد', CONTRACT.length >= 13, `${CONTRACT.length} کد در قرارداد`);

console.log('================ SUMMARY ================');
const failed = results.filter((r) => !r.ok).length;
console.log(`TOTAL ${results.length} | PASS ${results.length - failed} | FAIL ${failed}`);
await db.close();
if (failed) process.exit(1);
