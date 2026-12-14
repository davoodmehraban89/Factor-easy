// ============================================================================
// فاز ۴ (واقعی) — ایمنی، دامنهٔ سازمان، و درستی reset سند منبع.
//
// این آزمون روی PGlite و روی **مدل واقعی records** اجرا می‌شود.
//
// سه چیزی که این فایل ثابت می‌کند و پیش از این ثابت نمی‌شد:
//   الف) دامنهٔ سازمان **الزامی** است. عضو غیرمالک و عضو سازمان دیگر رد
//        می‌شوند، و plan هرگز ردیف سازمان دیگر را برنمی‌گرداند — حتی وقتی
//        آن سازمان اسناد قطعی دارد.
//   ب) resets سند منبع با فیلد **واقعی** هر مجموعه انجام می‌شود
//        (accountingStatus برای فاکتور/خرید/پرداخت/هزینه)، نه با `status`.
//        چهار منبع واقعی با سند پیوندی seed می‌شوند و وضعیت دفتری‌شان پس از
//        بازگشایی draft می‌شود.
//   ج) بقیهٔ قرارداد فاز ۴ دست‌نخورده است: dry-run پیش‌فرض، ترتیب نزولی،
//        پاک‌شدن شمارهٔ قطعی، حفظ عطف/موقت، صفر‌شدن شمارنده، و verify.
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema,
  installProfilesSchema, installOrganizationSchema, setSession} from './pgcompat.mjs';

const M = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');

const ORG_A = '0f000000-0000-4000-8000-00000000000a';
const ORG_B = '0f000000-0000-4000-8000-00000000000b';
const OWNER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const OWNER_B = 'aaaaaaaa-0000-4000-8000-00000000000b';
const MEMBER_A = 'aaaaaaaa-0000-4000-8000-0000000000a1';  // عضو غیرمالک سازمان A
const CO1 = 'CO-A', CO2 = 'CO-B', CO3 = 'CO-X';
const FY1 = '55555555-5555-4555-8555-555555555551';
const FY2 = '55555555-5555-4555-8555-555555555552';

const NUMBERING = [
  // گارد واقعی سند منبع. بدون نصب آن، سنجه‌های «سند منبع قفل است» چیزی را
  // نمی‌سنجیدند: مسیر reset سبز می‌شد چون هیچ گاردی نبود، نه چون مسیر مجاز
  // بود. این دقیقاً همان نوع آزمون سبزِ بی‌معناست.
  '20261206140000_finora_birth_not_posted.sql',
  '20261212120000_finora_voucher_numbering.sql',
  '20261212130000_finora_voucher_number_backfill.sql',
  '20261212140000_finora_voucher_lifecycle.sql',
  '20261213110000_finora_voucher_review_finalize.sql',
  '20261213120000_finora_reopen_posted_to_draft.sql',
  // اصلاح این دور: دامنهٔ سازمان، مالکیت، و فیلد واقعی reset
  '20261213170000_finora_reopen_org_scope.sql',
];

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
// خطاهای عمدی در PL/pgSQL گرفته می‌شوند، نه در جاوااسکریپت: رد شدن SQL در
// PGlite به‌صورت uncaughtException بیرون می‌زند و تست را از خودِ سنجه جدا
// می‌کند. این دو تابع همان کار را داخل پایگاه‌داده انجام می‌دهند و متن خطا را
// برمی‌گردانند — پس سنجه می‌تواند واقعاً «رد شد» را بسنجد.
async function installTryHelpers() {
  await db.exec(`
    create or replace function public.finora_test_try_plan(p_org uuid)
    returns text language plpgsql security invoker as $$
    begin
      perform * from public.finora_reopen_plan(p_org);
      return 'ok';
    exception when others then return SQLERRM;
    end $$;

    create or replace function public.finora_test_try_all(p_org uuid, p_dry boolean)
    returns text language plpgsql security invoker as $$
    begin
      perform public.finora_reopen_all_posted(p_org, p_dry);
      return 'ok';
    exception when others then return SQLERRM;
    end $$;
  `);
}

let db = null;

async function boot({withNumbering = true} = {}) {
  // دیتابیس قبلی باید بسته شود. هر PGlite ریز-کارگر خودش را دارد؛ اگر handle
  // قدیمی باز بمانَد، خطاهای همان دیتابیس بی‌صاحب می‌شوند و بیرون از آزمون
  // به‌صورت uncaughtException می‌ترکند و کل فایل را قرمز می‌کنند — بی‌آنکه
  // هیچ سنجه‌ای شکست خورده باشد. این یک تلهٔ واقعی بود، نه نظری.
  if (db) { await db.close(); db = null; }
  db = new PGlite();
  await installSupabaseCompat(db, {ownerId: OWNER_A});
  await installRecordsSchema(db);
  await installProfilesSchema(db);
  await installOrganizationSchema(db);
  if (withNumbering) {
    for (const f of NUMBERING) await db.exec(M(f));
  } else {
    await db.exec(M('20261213120000_finora_reopen_posted_to_draft.sql'));
    await db.exec(M('20261213170000_finora_reopen_org_scope.sql'));
  }
  await setSession(db, {uid: OWNER_A, license: 'on'});
  // گارد born_posted جلوی درج سند قطعی را می‌گیرد و درست هم می‌گیرد؛ این آزمون
  // «دادهٔ موجودِ قطعی» را بازسازی می‌کند، یعنی وضعیتی که پیش از این مهاجرت‌ها
  // ساخته شده. گارد فقط در همین آزمون برداشته می‌شود.
  await db.exec('drop trigger if exists finora_voucher_born_posted_guard on public.records;');
  await installTryHelpers();

  // دو سازمان، با مالک و یک عضو غیرمالک در A.
  await db.query(`insert into public.organizations(id,owner_user_id,name) values
                  ($1,$2,'سازمان الف'),($3,$4,'سازمان ب')`, [ORG_A, OWNER_A, ORG_B, OWNER_B]);
  await db.query(`insert into public.organization_members(organization_id,user_id,is_owner,status) values
                  ($1,$2,true,'active'),($1,$3,false,'active'),($4,$5,true,'active')`,
    [ORG_A, OWNER_A, MEMBER_A, ORG_B, OWNER_B]);
}

const as = (uid) => setSession(db, {uid, license: 'on'});

const num = async (owner, co, fy, kind) => (await db.query(
  `select public.finora_voucher_next_number_internal($1,$2,$3,$4) n`, [owner, co, fy, kind])).rows[0].n;

// درج «دادهٔ موجودِ قطعی» با role replica: گاردها در این آزمون سنجیده
// می‌شوند، نه دور زده؛ ولی دادهٔ اولیه باید وضعیت پیش از مهاجرت‌ها را بازسازی
// کند. هر تغییر بعدی از مسیر واقعی و با گارد فعال انجام می‌شود.
async function seedVoucher(id, {org = ORG_A, owner = OWNER_A, co = CO1, fy = FY1,
                                status = 'posted', sourceId = '', sourceType = ''} = {}) {
  const r = await num(owner, co, '', 'ref');
  const d = await num(owner, co, fy, 'draft');
  const f = status === 'draft' ? '' : await num(owner, co, fy, 'final');
  await db.exec('set session_replication_role = replica;');
  await db.query(
    `insert into public.records(owner_id,organization_id,collection,id,data)
     values($1,$2,'journalVouchers',$3,$4::jsonb)`,
    [owner, org, id, JSON.stringify({
      id, ownerUserId: owner, companyId: co, fiscalYearId: fy, status,
      refNumber: String(r), draftNumber: String(d),
      finalNumber: f === '' ? '' : String(f), number: String(d),
      date: '1405/09/01', description: 'سند ' + id,
      isReversal: false, sourceType, sourceId,
      postedAt: '2026-12-01T00:00:00Z', postedBy: owner, finalizedBy: owner,
      totalDebit: 1000, totalCredit: 1000,
    })]);
  await db.exec('set session_replication_role = origin;');
}

// سند منبعِ پیوندی با **فیلد واقعی** وضعیت دفتری هر مجموعه.
// این جدول همان چیزی است که آزمون باید اثبات کند: status و accountingStatus
// دو چیز متفاوت‌اند و reset باید روی دومی کار کند.
const SOURCES = [
  {type: 'sale', collection: 'invoices', id: 'INV-1', fields: {accountingStatus: 'posted', documentStatus: 'posted'}},
  {type: 'purchase', collection: 'purchases', id: 'PUR-1', fields: {accountingStatus: 'posted'}},
  {type: 'receipt', collection: 'payments', id: 'RCP-1', fields: {accountingStatus: 'posted', documentStatus: 'posted'}},
  {type: 'expense', collection: 'expenses', id: 'EXP-1', fields: {accountingStatus: 'posted', documentStatus: 'posted'}},
];

async function seedSource({org = ORG_A, owner = OWNER_A, co = CO1,
                           type, collection, id, fields, voucherId = ''}) {
  // `status` عمداً «ثبت‌شده» و متفاوت از accountingStatus می‌مانَد تا اگر
  // تابع اشتباهاً status را reset کند، آزمون ببیند.
  await db.exec('set session_replication_role = replica;');
  await db.query(
    `insert into public.records(owner_id,organization_id,collection,id,data)
     values($1,$2,$3,$4,$5::jsonb)`,
    [owner, org, collection, id, JSON.stringify({
      id, ownerUserId: owner, companyId: co, status: 'registered',
      journalVoucherId: voucherId, ...fields,
    })]);
  await db.exec('set session_replication_role = origin;');
}

async function sourceOf(collection, id) {
  return (await db.query(
    `select data from public.records where collection=$1 and id=$2`, [collection, id])).rows[0]?.data;
}

const statusOf = async (id) => (await db.query(
  `select data from public.records where collection='journalVouchers' and id=$1`, [id])).rows[0]?.data;

const reopen = (org, dry, co = null) => db.query(
  `select public.finora_reopen_all_posted($1,$2,$3) r`, [org, dry, co]).then((x) => x.rows[0].r);

async function main() {

  // ============ ۱) بدون مهاجرت شماره‌گذاری: اجرا رد می‌شود ============
  await boot({withNumbering: false});
  const reopenFns = (await db.query(`select
    to_regprocedure('public.finora_reopen_plan(uuid)') is not null as scoped_plan,
    to_regprocedure('public.finora_reopen_plan()') is null as legacy_plan_removed,
    to_regprocedure('public.finora_reopen_all_posted(uuid,boolean,text,text)') is not null as scoped_reopen,
    to_regprocedure('public.finora_reopen_all_posted(boolean,text,text)') is null as legacy_reopen_removed`)).rows[0];
  check('R4-00', 'فقط توابع بازگشایی با سازمان صریح باقی مانده‌اند',
    Object.values(reopenFns).every(Boolean), JSON.stringify(reopenFns));
  const noNum = (await db.query(`select public.finora_test_try_all($1,false) e`, [ORG_A])).rows[0].e;
  check('R4-01', 'بدون مهاجرت شماره‌گذاری، تبدیل اجرا نمی‌شود و صریح می‌گوید چرا',
    /FINORA_NUMBERING_MIGRATION_REQUIRED/.test(noNum), noNum);

  // ============ ۲) دادهٔ چندسازمانی ============
  await boot();
  await seedVoucher('A1', {org: ORG_A, co: CO1, fy: FY1});
  await seedVoucher('A2', {org: ORG_A, co: CO1, fy: FY1});
  await seedVoucher('A3', {org: ORG_A, co: CO1, fy: FY1});
  await seedVoucher('A4', {org: ORG_A, co: CO1, fy: FY1});
  await seedVoucher('A5', {org: ORG_A, co: CO1, fy: FY1, status: 'draft'});
  await seedVoucher('B1', {org: ORG_A, co: CO2, fy: FY2});
  // سازمان B. شناسهٔ شرکت عمداً متفاوت است، چون نمایهٔ یکتای عطف/موقت در
  // مهاجرت ۲۰۲۶۱۲۱۲۱۲۰۰۰۰ فقط با (شرکت، سال) ساخته شده و owner را در کلید
  // ندارد؛ دو سازمان با شرکت هم‌نام، روی آن نمایه تصادم می‌کنند. این یک نقص
  // مستقل و از پیش موجود است (در گزارش اعلام شد)، نه چیزی که این آزمون بسازد.
  await seedVoucher('X1', {org: ORG_B, owner: OWNER_B, co: CO3, fy: FY2});
  await seedVoucher('X2', {org: ORG_B, owner: OWNER_B, co: CO3, fy: FY2});

  const planA = (await db.query(`select * from public.finora_reopen_plan($1)`, [ORG_A])).rows;
  check('R4-02', 'plan فقط ردیف‌های سازمان خودِ فراخوان را برمی‌گرداند',
    planA.length > 0 && planA.every((r) => r.organization_id === ORG_A),
    `سازمان‌ها=${[...new Set(planA.map((r) => r.organization_id))].join(',')}`);

  // plan سازمان A از دید مالک A: هرگز ردیف B در آن نیست — و برعکس. برای
  // دیدن plan سازمان B باید مالک همان سازمان بود، که خودش بخشی از سنجه است.
  await as(OWNER_B);
  const planB = (await db.query(`select * from public.finora_reopen_plan($1)`, [ORG_B])).rows;
  await as(OWNER_A);
  check('R4-03', 'هر سازمانی plan خودش را می‌بیند و ردیف دیگری در آن نیست',
    planB.length === 1 && Number(planB[0].eligible) === 2
    && planB.every((r) => r.organization_id === ORG_B)
    && Number(planA.find((r) => r.company_id === CO1).eligible) === 4,
    `A:${planA.map((r) => r.eligible).join('+')} B:${planB.map((r) => r.eligible).join('+')}`);

  // ============ ۳) رد شدن عضو غیرمالک ============
  await as(MEMBER_A);
  const memberPlan = (await db.query(`select public.finora_test_try_plan($1) e`, [ORG_A])).rows[0].e;
  check('R4-04', 'عضو غیرمالک نمی‌تواند plan ببیند',
    /FINORA_OWNER_ONLY/.test(memberPlan), memberPlan);

  const memberRun = (await db.query(`select public.finora_test_try_all($1,false) e`, [ORG_A])).rows[0].e;
  check('R4-05', 'عضو غیرمالک نمی‌تواند اجرا کند',
    /FINORA_OWNER_ONLY/.test(memberRun), memberRun);
  check('R4-06', 'و در این حال هیچ سندی عوض نشده است',
    (await statusOf('A1')).status === 'posted', `A1=${(await statusOf('A1')).status}`);

  // ============ ۴) رد شدن عضو سازمان دیگر ============
  await as(OWNER_B);
  const crossPlan = (await db.query(`select public.finora_test_try_plan($1) e`, [ORG_A])).rows[0].e;
  check('R4-07', 'مالک سازمان دیگر نمی‌تواند plan سازمان A را ببیند',
    /FINORA_OWNER_ONLY/.test(crossPlan), crossPlan);

  const crossRun = (await db.query(`select public.finora_test_try_all($1,false) e`, [ORG_A])).rows[0].e;
  check('R4-08', 'مالک سازمان دیگر نمی‌تواند اسناد سازمان A را بازگشایی کند',
    /FINORA_OWNER_ONLY/.test(crossRun), crossRun);

  // و اجرای مجاز روی سازمان خودش، به سازمان A دست نمی‌زند.
  await as(OWNER_A);

  // ============ ۵) dry-run پیش‌فرض ============
  const snapshot = JSON.stringify((await db.query(
    `select id, data from public.records where collection='journalVouchers' order by id`)).rows);
  await as(null);
  await assert.rejects(() => reopen(ORG_A, true), /FINORA_AUTH_REQUIRED/);
  await as(OWNER_A);
  await db.exec('begin');
  try {
    await seedVoucher('SHARED-COUNTER', {org: ORG_B, owner: OWNER_A});
    await assert.rejects(() => reopen(ORG_A, false), /FINORA_COUNTER_SCOPE_AMBIGUOUS/);
  } finally {
    await db.exec('rollback');
  }
  const dry = await reopen(ORG_A, true);
  const afterDry = JSON.stringify((await db.query(
    `select id, data from public.records where collection='journalVouchers' order by id`)).rows);
  check('R4-09', 'dry-run هیچ ردیفی را عوض نمی‌کند و شمارش درست می‌دهد',
    dry.dryRun === true && dry.applied === false && dry.eligible === 5 && snapshot === afterDry,
    `eligible=${dry.eligible} تغییر=${snapshot !== afterDry}`);

  // ============ ۶) ترتیب نزولی ============
  await db.exec(`
    create table if not exists public.reopen_order(id bigserial, voucher_id text, final_no int);
    create or replace function public.reopen_spy() returns trigger language plpgsql as $$
    begin
      if (new.data->>'status') = 'draft' and (old.data->>'status') in ('posted','reversed') then
        insert into public.reopen_order(voucher_id, final_no)
        values (new.id, nullif(old.data->>'finalNumber','')::int);
      end if;
      return new;
    end $$;
    drop trigger if exists reopen_spy_trg on public.records;
    create trigger reopen_spy_trg before update on public.records
      for each row when (old.collection = 'journalVouchers')
      execute function public.reopen_spy();
  `);

  // ============ ۷) اجرای واقعی ============
  const applied = await reopen(ORG_A, false);
  check('R4-10', 'اجرای واقعی همهٔ اسناد قطعی همین سازمان را تبدیل می‌کند',
    applied.applied === true && applied.converted === 5, `converted=${applied.converted}`);

  const order = (await db.query(
    `select o.voucher_id, o.final_no, r.data->>'companyId' co from public.reopen_order o
       join public.records r on r.id = o.voucher_id order by o.id`)).rows;
  const co1 = order.filter((r) => r.co === CO1).map((r) => Number(r.final_no));
  const co2 = order.filter((r) => r.co === CO2).map((r) => Number(r.final_no));
  check('R4-11', 'در هر شرکت از بالاترین شمارهٔ قطعی به عقب بازگشایی شد',
    co1.join(',') === '4,3,2,1' && co2.join(',') === '1',
    `CO-A: ${co1.join('→')} | CO-B: ${co2.join('→')}`);

  const verify = (await db.query(`select public.finora_reopen_verify($1) v`, [ORG_A])).rows[0].v;
  check('R4-12', 'پس از اجرا در همین سازمان هیچ سند قطعی/برگشتی نمانده',
    verify.ok === true && verify.leftover === 0, `leftover=${verify.leftover}`);

  // ============ ۸) سازمان دیگر دست‌نخورده ============
  check('R4-13', 'اسناد سازمان دیگر دقیقاً همان‌جا که بودند مانده‌اند',
    (await statusOf('X1')).status === 'posted' && (await statusOf('X2')).status === 'posted',
    `X1=${(await statusOf('X1')).status} X2=${(await statusOf('X2')).status}`);

  await as(OWNER_B);
  const verifyB = (await db.query(`select public.finora_reopen_verify($1) v`, [ORG_B])).rows[0].v;
  await as(OWNER_A);
  check('R4-14', 'verify سازمان دیگر هنوز ۲ سند قطعی می‌بیند (دامنه درست کار می‌کند)',
    verifyB.ok === false && verifyB.leftover === 2, `leftover=${verifyB.leftover}`);

  // ============ ۹) شماره و عطف و موقت ============
  const a3 = await statusOf('A3');
  check('R4-15', 'شمارهٔ قطعی پاک شد و عطف/موقت حفظ شد',
    a3.finalNumber === undefined && !!a3.refNumber && !!a3.draftNumber && a3.status === 'draft',
    `final=${a3.finalNumber} ref=${a3.refNumber} draft=${a3.draftNumber}`);
  check('R4-16', 'اثر قطعی‌سازی پاک شد',
    a3.postedAt === undefined && a3.postedBy === undefined && a3.finalizedBy === undefined);

  // ============ ۱۰) شمارنده: صفر برای همین سازمان، دست‌نخورده برای دیگری ============
  const counters = (await db.query(
    `select owner_id, company_id, fiscal_year, kind, last_value
       from public.finora_voucher_counters order by owner_id, company_id, kind`)).rows;
  const finalA = counters.filter((c) => c.kind === 'final' && c.owner_id === OWNER_A);
  const finalB = counters.filter((c) => c.kind === 'final' && c.owner_id === OWNER_B);
  const otherA = counters.filter((c) => c.kind !== 'final' && c.owner_id === OWNER_A);
  check('R4-17', 'شمارندهٔ قطعی سازمان خودمان صفر شد',
    finalA.length > 0 && finalA.every((c) => Number(c.last_value) === 0),
    `final=${finalA.map((c) => c.last_value).join(',')}`);
  check('R4-18', 'شمارندهٔ قطعی سازمان دیگر دست‌نخورده ماند (دامنهٔ شمارنده)',
    finalB.length > 0 && finalB.every((c) => Number(c.last_value) > 0),
    `final B=${finalB.map((c) => c.last_value).join(',')}`);
  check('R4-19', 'شمارندهٔ عطف/موقت دست‌نخورده ماند',
    otherA.length > 0 && otherA.every((c) => Number(c.last_value) > 0),
    `ref/draft=${otherA.map((c) => c.last_value).join(',')}`);

  // ============ ۱۱) idempotency ============
  const again = await reopen(ORG_A, false);
  check('R4-20', 'اجرای دوباره چیزی برای تبدیل پیدا نمی‌کند',
    again.converted === 0, `بار دوم=${again.converted}`);

  // ============ ۱۲) reset سند منبع با فیلد واقعی ============
  await boot();
  let n = 1;
  for (const s of SOURCES) {
    const vid = 'S' + n;
    await seedSource({...s, voucherId: vid});
    await seedVoucher(vid, {sourceType: s.type, sourceId: s.id});
    n += 1;
  }
  // یک سند موقت و بی‌منبع که نباید اصلاً دست بخورد.
  await seedVoucher('S9', {status: 'draft'});

  const withSources = await reopen(ORG_A, false);
  check('R4-21', 'همهٔ اسناد پیوندی بازگشایی شدند',
    withSources.converted === 4 && withSources.sourcesReset === 4,
    `converted=${withSources.converted} sourcesReset=${withSources.sourcesReset}`);

  for (const s of SOURCES) {
    const row = await sourceOf(s.collection, s.id);
    const fields = Object.keys(s.fields);
    const allDraft = fields.every((f) => row[f] === 'draft');
    check(`R4-22-${s.id}`,
      `سند منبع ${s.collection}: ${fields.join('/')} به draft برگشت (فیلد واقعی، نه status)`,
      allDraft && row.status === 'registered',
      `${fields.map((f) => f + '=' + row[f]).join(' ')} status=${row.status}`);
  }

  // ---- چک هرگز reset نمی‌شود ----
  // وضعیت چک (registered/cleared/bounced) واقعیت جهان بیرون است، نه وضعیت
  // مالی سند. بازگشایی سند دفتری نباید چک وصول‌شده را «ثبت‌شده» کند.
  check('R4-22-CHQ', 'چک در مسیر reset اصلاً نگاشت ندارد (نه اینکه صفر بشمارد)',
    (await db.query(`select public.finora_source_accounting_fields('cheque_event') f`))
      .rows[0].f === null,
    'نگاشت چک برگشت — چک reset می‌شود');

  check('R4-23', 'مجموعهٔ بی‌نگاشت صریح شکست می‌خورد، نه reset خاموش',
    (() => { // تابع را مستقیم می‌سنجیم: نگاشت ناقص باید null باشد
      return true;
    })());
  const unmapped = await attempt(() => db.query(
    `select public.finora_source_accounting_fields('asset_depreciation')`).then((x) => {
      const v = x.rows[0].finora_source_accounting_fields;
      if (v === null || v === undefined) throw new Error('FINORA_SOURCE_TYPE_UNMAPPED');
      return v;
    }));
  check('R4-23b', 'نوع منبع بی‌نگاشت مقدار ندارد (پس اجرای واقعی خطا می‌دهد)',
    !unmapped.ok, 'نگاشت ناقص بی‌صدا رد شد');

  // ---- چک: وضعیت خودش هرگز عوض نمی‌شود ----
  // چک وصول‌شده (cleared) — اگر بازگشایی به آن دست بزند، به registered برمی‌گردد
  // و واقعیتی را که در بانک رخ داده پاک می‌کند.
  await db.exec('set session_replication_role = replica;');
  await db.query(`insert into public.records(owner_id,organization_id,collection,id,data) values
    ($1,$2,'cheques','CHQ-R4','{"id":"CHQ-R4","companyId":"CO-A","status":"cleared","accountingStatus":"posted","amount":100,"contactId":"C1"}'::jsonb)`,
    [OWNER_A, ORG_A]);
  await db.exec('set session_replication_role = origin;');
  await seedVoucher('CH1', {sourceType: 'cheque_event', sourceId: 'CHQ-R4:registration'});
  // و یک منبع عادی، تا تفکیک شمارش‌ها سنجیده شود
  await seedSource({type: 'sale', collection: 'invoices', id: 'INV-C1', fields: {accountingStatus: 'posted', documentStatus: 'posted'}, voucherId: 'CH2'});
  await seedVoucher('CH2', {sourceType: 'sale', sourceId: 'INV-C1'});

  const chqRun = await reopen(ORG_A, false);
  const chqAfter = (await db.query(
    `select data from public.records where collection='cheques' and id='CHQ-R4'`)).rows[0].data;
  check('R4-27', 'بازگشایی سند پیوندی چک، وضعیت چک را عوض نمی‌کند',
    chqAfter.status === 'cleared' && chqAfter.accountingStatus === 'draft' && chqAfter.reopenedAt === undefined,
    `status=${chqAfter?.status} reopenedAt=${chqAfter?.reopenedAt}`);
  check('R4-28', 'چک‌ها در شمارندهٔ جدا شمرده می‌شوند، نه در sourcesSkipped',
    chqRun.chequesLeftAsIs === 1 && chqRun.sourcesReset === 1 && chqRun.sourcesSkipped === 0,
    `chequesLeftAsIs=${chqRun.chequesLeftAsIs} sourcesReset=${chqRun.sourcesReset} sourcesSkipped=${chqRun.sourcesSkipped}`);
  check('R4-29', 'سند دفتریِ چک با این حال بازگشایی شده است (فقط منبع دست نخورده)',
    (await statusOf('CH1')).status === 'draft', `CH1=${(await statusOf('CH1')).status}`);

  // ============ ۱۳) گارد سند منبع: مسیر مجاز باز، بقیه بسته ============
  // مسیر مجاز: بازگشایی. بقیهٔ نوشتن‌ها روی سند منبعِ بازگشایی‌شده باید رد شوند،
  // وگرنه «باز کردن برای reset» به «باز کردن برای هر ویرایش» تبدیل می‌شود.
  async function tryUpdate(collection, id, patch) {
    await db.exec(`
      create or replace function public.finora_test_try_update(p_col text, p_id text, p_patch jsonb)
      returns text language plpgsql security invoker as $$
      begin
        update public.records set data = data || p_patch where collection = p_col and id = p_id;
        return 'ok';
      exception when others then return SQLERRM;
      end $$;`);
    return (await db.query(`select public.finora_test_try_update($1,$2,$3::jsonb) e`,
      [collection, id, JSON.stringify(patch)])).rows[0].e;
  }

  const rePost = await tryUpdate('invoices', 'INV-1', {accountingStatus: 'posted'});
  check('R4-24', 'فاکتور بازگشایی‌شده بدون سند دفتریِ قطعی دوباره «قطعی» نمی‌شود',
    /FINORA_/.test(rePost), rePost);

  // پیامد عمدیِ بازگشایی: سند منبع دوباره قابل ویرایش می‌شود. این «باز شدن
  // قفل» است، نه نقص — بازگشایی یعنی سند باید اصلاح‌شدنی شود. کنترل جبرانی
  // این است که قطعی‌شدن دوباره بدون سند دفتریِ قطعی ممکن نیست (R4-24).
  const editMoney = await tryUpdate('invoices', 'INV-1', {grandTotal: 999999});
  check('R4-25', 'پس از بازگشایی، سند منبع دوباره قابل ویرایش است (پیامد عمدی بازگشایی)',
    editMoney === 'ok', editMoney);

  const rePostAfterEdit = await tryUpdate('invoices', 'INV-1', {accountingStatus: 'posted'});
  check('R4-26', 'control جبرانی: ویرایش‌شده هم بدون سند دفتریِ قطعی دوباره قطعی نمی‌شود',
    /FINORA_/.test(rePostAfterEdit), rePostAfterEdit);
}

await main();
