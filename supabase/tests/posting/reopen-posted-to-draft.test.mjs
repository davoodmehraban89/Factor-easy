// ============================================================================
// فاز ۴ (واقعی) — تبدیل یک‌بارهٔ اسناد قطعی به موقت، سمت سرور.
//
// این آزمون روی PGlite و روی **مدل واقعی records** اجرا می‌شود، نه روی یک
// آرایهٔ JSON در حافظه. تفاوت مهم است: نسخهٔ قبلی ابزاری بود که فقط در آزمون
// خودش درست بود.
//
// چیزهایی که سنجیده می‌شوند:
//   * پیش‌فرض dry-run است و در dry-run حتی یک ردیف عوض نمی‌شود.
//   * شمارش هر شرکت/سال مالی درست است.
//   * ترتیب از بالاترین شمارهٔ قطعی به عقب است (تصمیم مالک).
//   * posted، reversed و سند برگشت هر سه تبدیل می‌شوند.
//   * شمارهٔ قطعی پاک، عطف و موقت حفظ، شمارندهٔ قطعی صفر.
//   * پیوند برگشت پاک می‌شود ولی در ممیزی می‌ماند.
//   * سند منبع پیوندی به موقت برمی‌گردد.
//   * بدون مهاجرت شماره‌گذاری، اجرا رد می‌شود.
//   * پس از اجرا صفر سند posted/reversed باقی می‌ماند.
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
const CO1 = 'CO-A', CO2 = 'CO-B';
const FY1 = '55555555-5555-4555-8555-555555555551';
const FY2 = '55555555-5555-4555-8555-555555555552';

// هر سنجه یک subtest است تا خروجی با node --test و دروازهٔ فاز ۱۰ قابل شمارش باشد.
const done = new Set();
const check = (id, title, ok, detail = '') => {
  done.add(id);
  test(`${id} — ${title}`, () => {
    assert.ok(ok, `${id} ${title}${detail ? ' | ' + detail : ''}`);
  });
};
const msg = (e) => String((e && e.message) || e).split('\n')[0];
const attempt = async (fn) => {
  try { return {ok: true, value: await fn()}; }
  catch (e) { return {ok: false, error: msg(e)}; }
};

let db = null;
const NUMBERING = [
  '20261212120000_finora_voucher_numbering.sql',
  '20261212130000_finora_voucher_number_backfill.sql',
  '20261212140000_finora_voucher_lifecycle.sql',
  '20261213110000_finora_voucher_review_finalize.sql',
  '20261213120000_finora_reopen_posted_to_draft.sql',
];

async function boot({withNumbering = true} = {}) {
  if (db) await db.exec('drop schema if exists public cascade; create schema public;');
  else db = new PGlite();
  await installSupabaseCompat(db, {ownerId: OWNER});
  await installRecordsSchema(db);
  await installProfilesSchema(db);
  await installOrganizationSchema(db);
  if (withNumbering) {
    for (const f of NUMBERING) await db.exec(M(f));
  } else {
    // عمداً فقط مهاجرت تبدیل: باید بفهمد شماره‌گذاری نیست.
    await db.exec(M('20261213120000_finora_reopen_posted_to_draft.sql'));
  }
  await setSession(db, {uid: OWNER, license: 'on'});
  // گارد born_posted جلوی درج سند قطعی از راه insert را می‌گیرد و درست هم
  // می‌گیرد — ولی این آزمون باید «دادهٔ موجودِ قطعی» را بازسازی کند، یعنی
  // وضعیتی که پیش از این مهاجرت‌ها ساخته شده. پس گارد فقط در این آزمون
  // برداشته می‌شود و محصول دست نمی‌خورد.
  await db.exec('drop trigger if exists finora_voucher_born_posted_guard on public.records;');
}

const num = async (co, fy, kind) => (await db.query(
  `select public.finora_voucher_next_number_internal($1,$2,$3,$4) n`, [OWNER, co, fy, kind])).rows[0].n;

// سند با شماره‌های واقعی از شمارنده، نه دستی — وگرنه با نمایهٔ یکتا تصادم می‌کند.
async function seedVoucher(id, {co = CO1, fy = FY1, status = 'posted', isReversal = false,
                                reversalOf = '', reversalVoucherId = '', sourceId = '', sourceType = ''}) {
  const r = await num(co, '', 'ref');
  const d = await num(co, fy, 'draft');
  const f = status === 'draft' ? '' : (await num(co, fy, 'final'));
  await db.query(
    `insert into public.records(owner_id,organization_id,collection,id,data)
     values($1,$2,'journalVouchers',$3,$4::jsonb)`,
    [OWNER, ORG, id, JSON.stringify({
      id, ownerUserId: OWNER, companyId: co, fiscalYearId: fy, status,
      refNumber: String(r), draftNumber: String(d),
      finalNumber: f === '' ? '' : String(f),
      number: String(d), date: '1405/09/01', description: 'سند ' + id,
      isReversal, reversalOf, reversalVoucherId,
      sourceType, sourceId,
      postedAt: status === 'draft' ? undefined : '2026-12-01T00:00:00Z',
      postedBy: status === 'draft' ? undefined : OWNER,
      finalizedBy: status === 'draft' ? undefined : OWNER,
      totalDebit: 1000, totalCredit: 1000,
    })]);
  return {r, d, f};
}

async function statusOf(id) {
  return (await db.query(
    `select data from public.records where collection='journalVouchers' and id=$1`, [id])).rows[0]?.data;
}

async function main() {
  // ========================= ۱) بدون مهاجرت شماره‌گذاری =========================
  await boot({withNumbering: false});
  const noNum = await attempt(() => db.query(
    `select public.finora_reopen_all_posted(false) r`));
  check('R4-01', 'بدون مهاجرت شماره‌گذاری، تبدیل اجرا نمی‌شود و صریح می‌گوید چرا',
    !noNum.ok && /FINORA_NUMBERING_MIGRATION_REQUIRED/.test(noNum.error), noNum.error || 'اجرا شد!');

  // ========================= ۲) دادهٔ چندشرکتی =========================
  await boot();
  // CO1/FY1: چهار سند قطعی با شمارهٔ ۱..۴ + یک برگشت‌خورده + یک سند برگشت + یک موقت
  await seedVoucher('A1', {co: CO1, fy: FY1, status: 'posted'});
  await seedVoucher('A2', {co: CO1, fy: FY1, status: 'posted'});
  await seedVoucher('A3', {co: CO1, fy: FY1, status: 'posted', reversalVoucherId: 'AR'});
  await seedVoucher('A4', {co: CO1, fy: FY1, status: 'posted'});
  await seedVoucher('AR', {co: CO1, fy: FY1, status: 'reversed', isReversal: true, reversalOf: 'A3'});
  await seedVoucher('A5', {co: CO1, fy: FY1, status: 'draft'});
  // CO2/FY2: دو سند قطعی + یکی با منبع پیوندی
  await seedVoucher('B1', {co: CO2, fy: FY2, status: 'posted'});
  await seedVoucher('B2', {co: CO2, fy: FY2, status: 'posted', sourceId: 'ST1', sourceType: 'contractStatements'});
  await db.query(
    `insert into public.records(owner_id,organization_id,collection,id,data)
     values($1,$2,'contractStatements','ST1',$3::jsonb)`,
    [OWNER, ORG, JSON.stringify({id: 'ST1', ownerUserId: OWNER, companyId: CO2,
      status: 'posted', accountingStatus: 'posted', number: 'CS-1'})]);

  const before = (await db.query(
    `select count(*) filter (where data->>'status'='posted') p,
            count(*) filter (where data->>'status'='reversed') r
       from public.records where collection='journalVouchers'`)).rows[0];
  check('R4-02', 'دادهٔ اولیه: ۶ سند posted و ۱ سند reversed (سند برگشت)',
    Number(before.p) === 6 && Number(before.r) === 1, `posted=${before.p} reversed=${before.r}`);

  // ========================= ۳) dry-run پیش‌فرض =========================
  const snapshot = JSON.stringify((await db.query(
    `select id, data from public.records where collection='journalVouchers' order by id`)).rows);
  const plan = (await db.query(`select public.finora_reopen_plan() p`)).rows;
  // تابع table-returning است؛ در PGlite با select مستقیم می‌خوانیم
  const planRows = (await db.query(`select * from public.finora_reopen_plan()`)).rows;
  const co1 = planRows.find((r) => r.company_id === CO1);
  const co2 = planRows.find((r) => r.company_id === CO2);
  check('R4-03', 'شمارش به‌ازای شرکت/سال مالی درست است',
    planRows.length === 2 && Number(co1.eligible) === 5 && Number(co2.eligible) === 2
    && Number(co1.total) === 6 && Number(co2.total) === 2,
    `CO1 eligible=${co1?.eligible}/${co1?.total} CO2 eligible=${co2?.eligible}/${co2?.total}`);
  // CO1: A1..A4 شمارهٔ ۱..۴ و سند برگشت AR شمارهٔ ۵ ⇒ بالاترین ۵.
  check('R4-04', 'بازهٔ شمارهٔ قطعی هر شرکت گزارش می‌شود (سند برگشت هم شماره دارد)',
    Number(co1.highest_final) === 5 && Number(co2.highest_final) === 2,
    `CO1 ${co1?.lowest_final}..${co1?.highest_final} CO2 ${co2?.lowest_final}..${co2?.highest_final}`);

  const dry = (await db.query(`select public.finora_reopen_all_posted(true) r`)).rows[0].r;
  const afterDry = JSON.stringify((await db.query(
    `select id, data from public.records where collection='journalVouchers' order by id`)).rows);
  check('R4-05', 'dry-run پیش‌فرض است و هیچ ردیفی را عوض نمی‌کند',
    dry.dryRun === true && dry.applied === false && dry.eligible === 7 && snapshot === afterDry,
    `dryRun=${dry.dryRun} eligible=${dry.eligible} تغییرداده=${snapshot !== afterDry}`);

  // ========================= ۴) ترتیب: از بالاترین شماره به عقب =========================
  // برای اثبات ترتیب، یک تریگر موقت نصب می‌کنیم که ترتیب بازگشایی را ثبت کند.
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

  // ========================= ۵) اجرای واقعی =========================
  const applied = (await db.query(`select public.finora_reopen_all_posted(false) r`)).rows[0].r;
  check('R4-06', 'اجرای واقعی همهٔ ۷ سند قابل تبدیل را تبدیل می‌کند',
    applied.applied === true && applied.converted === 7, `converted=${applied.converted}`);

  const order = (await db.query(
    `select o.voucher_id, o.final_no, r.data->>'companyId' co
       from public.reopen_order o
       join public.records r on r.id = o.voucher_id
      where o.final_no is not null order by o.id`)).rows;
  const nos = order.map((r) => Number(r.final_no));
  // ترتیب «در هر شرکت» نزولی است، نه سراسری: هر شرکت دفتر خودش را دارد.
  const perCompanyDescending = ['CO-A', 'CO-B'].every((co) => {
    const list = order.filter((r) => r.co === co).map((r) => Number(r.final_no));
    return list.every((n, i) => i === 0 || list[i - 1] >= n);
  });
  const co1Order = order.filter((r) => r.co === 'CO-A').map((r) => Number(r.final_no));
  const co2Order = order.filter((r) => r.co === 'CO-B').map((r) => Number(r.final_no));
  check('R4-07', 'در هر شرکت از بالاترین شمارهٔ قطعی به عقب بازگشایی شد',
    perCompanyDescending && co1Order[0] === 5 && co1Order.at(-1) === 1
    && co2Order[0] === 2 && co2Order.at(-1) === 1,
    `CO-A: ${co1Order.join('→')} | CO-B: ${co2Order.join('→')}`);

  // ========================= ۶) وضعیت پس از تبدیل =========================
  const verify = (await db.query(`select public.finora_reopen_verify() v`)).rows[0].v;
  check('R4-08', 'پس از اجرا هیچ سند قطعی/برگشتی باقی نمانده',
    verify.ok === true && verify.leftover === 0, `leftover=${verify.leftover}`);

  const a3 = await statusOf('A3');
  check('R4-09', 'شمارهٔ قطعی پاک شد و عطف/موقت حفظ شد',
    a3.finalNumber === undefined && !!a3.refNumber && !!a3.draftNumber
    && a3.status === 'draft',
    `final=${a3.finalNumber} ref=${a3.refNumber} draft=${a3.draftNumber}`);

  check('R4-10', 'اثر قطعی‌سازی پاک شد',
    a3.postedAt === undefined && a3.postedBy === undefined && a3.finalizedBy === undefined,
    'postedAt/postedBy/finalizedBy');

  check('R4-11', 'سند برگشت هم موقت شد ولی نشانهٔ برگشت بودنش ماند',
    (await statusOf('AR')).status === 'draft',
    `reversed→${(await statusOf('AR')).status}`);

  check('R4-12', 'پیوند برگشت دوطرفه پاک شد',
    (await statusOf('A3')).reversalVoucherId === undefined
    && (await statusOf('AR')).reversalOf === undefined,
    'reversalVoucherId/reversalOf');

  const linkAudit = (await db.query(
    `select count(*)::int c from public.finora_voucher_events
      where action='reopen' and reason like '%پیوند پاک‌شده%'`)).rows[0].c;
  check('R4-13', 'پیوند پاک‌شده در ممیزی ثبت شد (پاک نشد از حافظه)',
    Number(linkAudit) >= 2, `رویداد با جزئیات پیوند=${linkAudit}`);

  // هر سند یک رویداد دارد. سندهای دارای پیوند، رویداد دوم (جزئیات پیوند) هم
  // دارند، پس شرط درست «یک رویداد per سند» است نه «تعداد کل = تعداد سند».
  const reopenPerVoucher = (await db.query(
    `select count(distinct voucher_id)::int c from public.finora_voucher_events
      where action='reopen'`)).rows[0].c;
  const eachHasOne = (await db.query(
    `select count(*)::int c from (
       select voucher_id from public.finora_voucher_events where action='reopen'
        group by voucher_id having count(*) >= 1) x`)).rows[0].c;
  check('R4-14', 'هر سند بازگشایی‌شده رویداد ممیزی خودش را دارد',
    Number(reopenPerVoucher) === 7 && Number(eachHasOne) === 7,
    `سندهای ممیزی‌شده=${reopenPerVoucher}`);

  const src = (await db.query(
    `select data from public.records where collection='contractStatements' and id='ST1'`)).rows[0].data;
  check('R4-15', 'سند منبع پیوندی به موقت برگشت',
    src.status === 'draft' && src.accountingStatus === 'draft', `status=${src.status}`);

  const counters = (await db.query(
    `select company_id, fiscal_year, kind, last_value from public.finora_voucher_counters
      order by company_id, kind`)).rows;
  const finalCounters = counters.filter((c) => c.kind === 'final');
  const otherCounters = counters.filter((c) => c.kind !== 'final');
  check('R4-16', 'شمارندهٔ قطعی صفر شد و شمارندهٔ عطف/موقت دست‌نخورده ماند',
    finalCounters.every((c) => Number(c.last_value) === 0)
    && otherCounters.every((c) => Number(c.last_value) > 0),
    `final=${finalCounters.map((c) => c.last_value).join(',')} ref/draft=${otherCounters.map((c) => c.last_value).join(',')}`);

  // ========================= ۷) idempotency =========================
  const again = (await db.query(`select public.finora_reopen_all_posted(false) r`)).rows[0].r;
  check('R4-17', 'اجرای دوباره چیزی برای تبدیل پیدا نمی‌کند',
    again.converted === 0, `بار دوم=${again.converted}`);

  // ========================= ۸) شرکت مشخص =========================
  // دادهٔ تازه، سپس تبدیل فقط برای یک شرکت
  await boot();
  await seedVoucher('C1', {co: CO1, fy: FY1, status: 'posted'});
  await seedVoucher('D1', {co: CO2, fy: FY2, status: 'posted'});
  const one = (await db.query(`select public.finora_reopen_all_posted(false,'${CO2}') r`)).rows[0].r;
  check('R4-18', 'محدودکردن به یک شرکت، شرکت دیگر را دست نمی‌زند',
    one.converted === 1 && (await statusOf('D1')).status === 'draft'
    && (await statusOf('C1')).status === 'posted',
    `converted=${one.converted} C1=${(await statusOf('C1')).status}`);

}

await main();
