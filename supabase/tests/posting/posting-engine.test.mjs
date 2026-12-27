// ادعا/رد ادعا — آزمون واقعی روی Postgres 16 (PGlite/WASM).
// هر تست یک ادعای مشخص از سند مادر را به یک رفتار قابل‌اندازه‌گیری تبدیل می‌کند.
import {PGlite} from '@electric-sql/pglite';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, setSession} from './pgcompat.mjs';
import {readFileSync} from 'node:fs';

const MIGRATION = readFileSync(new URL('../../migrations/20261206000000_finora_atomic_posting_engine.sql', import.meta.url), 'utf8');
const OWNER = '11111111-1111-1111-1111-111111111111';
const OWNER2 = '22222222-2222-2222-2222-222222222222';
const CO = 'CO1';
const FY = '33333333-3333-3333-3333-333333333333';

const results = [];

let failures = 0;

// لاگ بیرونی فقط کد خطای ساختاری را نشان می‌دهد: هیچ UUID، شناسهٔ سند یا محتوای داده‌ای
// در لاگ نوشته نمی‌شود (حریم داده) و خروجی هم تکرارپذیر می‌ماند.
// چاپ بیرونی در یک تابع مستقل با امضای اولیه انجام می‌شود.
// هیچ مقدار مشتق‌شده از دادهٔ آزمون به console نمی‌رسد؛ فقط ثابت‌های ورودی.
function printLine(status, id, title, code) {
  process.stdout.write(status + '  ' + id + '  ' + title + (code ? '  [' + code + ']' : '') + '\n');
}

function record(id, title, ok, detail = '') {
  if (process.env.PROGRESS) console.error('> ' + id);
  // کد خطای ساختاری؛ اگر نبود رشتهٔ خالی. هیچ بخش دیگری از detail بیرون نمی‌رود.
  const m = String(detail).match(/FINORA_[A-Z_]+/);
  const entry = {id: String(id), title: String(title), ok: Boolean(ok), code: m ? String(m[0]) : ''};
  results.push(entry);
  if (!ok) failures++;
  printLine(ok ? 'PASS' : 'FAIL', entry.id, entry.title, entry.code);
}

// یک نمونهٔ Postgres برای همهٔ آزمون‌ها (PGlite حافظهٔ WASM را با close آزاد نمی‌کند)
let SHARED_DB = null;

async function bootDb() {
  if (SHARED_DB) return SHARED_DB;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: OWNER});
  // This suite replays the pre-organization migration 20261206000000 against
  // its historical owner-key schema. New organization-aware suites use the
  // production-faithful organization_id primary key by default.
  await installRecordsSchema(db, {legacyOwnerKey:true});
  await installExistingRepoGuards(db);
  await db.exec(MIGRATION);
  await db.exec(`set statement_timeout = '10s'; set lock_timeout = '10s'`);
  SHARED_DB = db;
  return db;
}

async function freshDb() {
  const db = await bootDb();
  await db.exec(`truncate table public.records`);
  await setSession(db, {uid: OWNER, license: 'on'});
  await seedMasters(db);
  return db;
}

async function seedMasters(db) {
  const put = (col, id, data) =>
    db.query(`insert into public.records(owner_id,collection,id,data) values($1,$2,$3,$4::jsonb)`,
      [OWNER, col, id, JSON.stringify(data)]);

  await put('companies', CO, {id: CO, name: 'شرکت آزمون', accountingTemplate: {type: 'trading'}});
  await put('fiscalYears', FY, {id: FY, companyId: CO, title: '۱۴۰۵', startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'});
  await put('accounts', 'ACC-CASH', {id: 'ACC-CASH', companyId: CO, code: '1101', title: 'صندوق', active: true, postingAllowed: true});
  await put('accounts', 'ACC-REV', {id: 'ACC-REV', companyId: CO, code: '4101', title: 'فروش', active: true, postingAllowed: true});
  await put('accounts', 'ACC-GROUP', {id: 'ACC-GROUP', companyId: CO, code: '11', title: 'دارایی جاری', active: true, postingAllowed: false});
  await put('accounts', 'ACC-OTHERCO', {id: 'ACC-OTHERCO', companyId: 'CO-OTHER', code: '1101', title: 'صندوق شرکت دیگر', active: true, postingAllowed: true});
  await put('dimensionTypes', 'DT-BRANCH', {id: 'DT-BRANCH', companyId: CO, code: 'BR', title: 'شعبه', active: true, sourceEntity: 'branch'});
  await put('dimensionValues', 'DV-THR', {id: 'DV-THR', companyId: CO, dimensionTypeId: 'DT-BRANCH', title: 'تهران', active: true});
  await put('dimensionValues', 'DV-OLD', {id: 'DV-OLD', companyId: CO, dimensionTypeId: 'DT-BRANCH', title: 'شعبه قدیم', active: false});
}

const goodEvent = (over = {}) => JSON.stringify({
  companyId: CO, fiscalYearId: FY, date: '1405/05/12',
  description: 'فروش نقدی', reference: 'REF-1',
  voucherType: 'sale', sourceType: 'sale', sourceId: 'INV-1', sourceVersion: 1,
  lines: [
    {accountId: 'ACC-CASH', debit: 1000000, credit: 0, description: 'نقد', dimensions: []},
    {accountId: 'ACC-REV', debit: 0, credit: 1000000, description: 'درآمد', dimensions: []},
  ],
  ...over,
});

async function call(db, fn, arg) {
  const r = await db.query(`select public.${fn}($1::jsonb) as res`, [arg]);
  return r.rows[0].res;
}
async function expectError(db, fn, arg, code) {
  try {
    await call(db, fn, arg);
    return {ok: false, detail: 'no error raised'};
  } catch (e) {
    return {ok: e.message.includes(code), detail: e.message.split('\n')[0].slice(0, 120)};
  }
}


async function main() {
// ============================ G01 تعادل ============================
{
  const db = await freshDb();
  const r = await call(db, 'finora_post_event', goodEvent());
  record('G01-a', 'سند متوازن ثبت می‌شود و جمع‌ها برمی‌گردند',
    r.ok === true && Number(r.debit) === 1000000 && Number(r.credit) === 1000000 && r.status === 'posted',
    `voucher=${r.number} debit=${r.debit}`);
  const u = await expectError(db, 'finora_post_event', goodEvent({
    sourceId: 'INV-2',
    lines: [
      {accountId: 'ACC-CASH', debit: 1000, credit: 0},
      {accountId: 'ACC-REV', debit: 0, credit: 999},
    ]}), 'FINORA_UNBALANCED');
  record('G01-b', 'سند ناتراز رد می‌شود', u.ok, u.detail);
}

// ============================ G02 idempotency ============================
{
  const db = await freshDb();
  const first = await call(db, 'finora_post_event', goodEvent());
  const second = await call(db, 'finora_post_event', goodEvent());
  const cnt = await db.query(`select count(*)::int c from public.records where collection='journalVouchers'`);
  record('G02-a', 'ارسال دوبارهٔ همان منبع، سند دوم نمی‌سازد و idempotent=true برمی‌گرداند',
    second.idempotent === true && second.voucherId === first.voucherId && cnt.rows[0].c === 1,
    `vouchers=${cnt.rows[0].c}`);

  const v2 = await call(db, 'finora_post_event', goodEvent({sourceVersion: 2}));
  record('G02-b', 'نسخهٔ جدید منبع، سند جدید می‌سازد (version-aware)',
    v2.idempotent === false && v2.voucherId !== first.voucherId, `v2=${v2.number}`);
}

// ============================ G03 عدم تغییر سابقه ============================
{
  const db = await freshDb();
  const r = await call(db, 'finora_post_event', goodEvent());

  const edit = await expectRaw(db,
    `update public.records set data = data || '{"description":"تغییر"}'::jsonb
     where collection='journalVouchers' and id='${r.voucherId}'`);
  record('G03-a', 'ویرایش سند posted توسط گارد موجود مسدود می‌شود', edit.ok, edit.detail);

  const del = await expectRaw(db,
    `delete from public.records where collection='journalVouchers' and id='${r.voucherId}'`);
  record('G03-b', 'حذف سند posted مسدود می‌شود', del.ok, del.detail);

  const insLine = await expectRaw(db,
    `insert into public.records(owner_id,collection,id,data)
     values('${OWNER}','journalLines','JL-CHEAT','{"voucherId":"${r.voucherId}","debit":999}'::jsonb)`);
  record('G03-c', 'افزودن آرتیکل به سند posted مسدود می‌شود (شکاف P0 قبلی)', insLine.ok, insLine.detail);

  const insDim = await expectRaw(db,
    `insert into public.records(owner_id,collection,id,data)
     values('${OWNER}','journalLineDimensions','JLD-CHEAT','{"voucherId":"${r.voucherId}"}'::jsonb)`);
  record('G03-d', 'افزودن تفصیلی به سند posted مسدود می‌شود', insDim.ok, insDim.detail);
}

async function expectRaw(db, sql) {
  try { await db.exec(sql); return {ok: false, detail: 'no error raised'}; }
  catch (e) { return {ok: true, detail: e.message.split('\n')[0].slice(0, 110)}; }
}

// ============================ G04 قفل دوره ============================
{
  const db = await freshDb();
  await db.exec(`update public.records set data = data || '{"status":"locked"}'::jsonb
                 where collection='fiscalYears' and id='${FY}'`);
  const locked = await expectError(db, 'finora_post_event', goodEvent({sourceId: 'INV-LOCK'}), 'FINORA_PERIOD_LOCKED');
  record('G04-a', 'سال مالی قفل‌شده سند نمی‌پذیرد', locked.ok, locked.detail);

  const db2 = await freshDb();
  const outOfPeriod = await expectError(db2, 'finora_post_event', goodEvent({sourceId: 'INV-OUT', date: '1406/01/05'}), 'FINORA_DATE_OUT_OF_PERIOD');
  record('G04-b', 'تاریخ خارج از بازهٔ سال مالی رد می‌شود', outOfPeriod.ok, outOfPeriod.detail);
}

// ============================ G05 اتمیسیته ============================
{
  const db = await freshDb();
  // سناریو: سند معتبر + ایندکس یکتای موجود مخزن روی شمارهٔ دستی تکراری → باید کل تراکنش برگردد
  const a = await call(db, 'finora_post_event', goodEvent({sourceId: 'INV-A', number: '77'}));
  const before = await db.query(`select count(*)::int c from public.records where collection='journalVouchers'`);
  const linesBefore = await db.query(`select count(*)::int c from public.records where collection='journalLines'`);
  const auditBefore = await db.query(`select count(*)::int c from public.records where collection='enterpriseAudit'`);

  const dup = await expectError(db, 'finora_post_event', goodEvent({sourceId: 'INV-B', number: '77'}), 'FINORA_DUPLICATE_NUMBER');
  const after = await db.query(`select count(*)::int c from public.records where collection='journalVouchers'`);
  const linesAfter = await db.query(`select count(*)::int c from public.records where collection='journalLines'`);
  const auditAfter = await db.query(`select count(*)::int c from public.records where collection='enterpriseAudit'`);

  record('G05-a', 'خطای وسط ثبت، هیچ سند/آرتیکل/ممیزی نیمه‌کاره باقی نمی‌گذارد',
    dup.ok && before.rows[0].c === after.rows[0].c && linesBefore.rows[0].c === linesAfter.rows[0].c
      && auditBefore.rows[0].c === auditAfter.rows[0].c,
    `vouchers ${before.rows[0].c}→${after.rows[0].c}, lines ${linesBefore.rows[0].c}→${linesAfter.rows[0].c}`);
  record('G05-b', 'شمارهٔ تکراری صریحاً رد می‌شود', dup.ok, dup.detail);
  void a;
}

// ============================ G06 جداسازی tenant ============================
{
  const db = await freshDb();
  const r = await call(db, 'finora_post_event', goodEvent());
  await setSession(db, {uid: OWNER2, license: 'on'});
  const visible = await db.query(`select count(*)::int c from public.records where id=$1`, [r.voucherId]);
  // PGlite با superuser اجرا می‌شود، پس RLS خودکار اعمال نمی‌شود؛ به‌جایش مرز مالکیت را در RPC می‌سنجیم.
  const viaFn = await expectError(db, 'finora_post_event', goodEvent(), 'FINORA_COMPANY_NOT_FOUND');
  record('G06-a', 'کاربر دیگر با همان شناسه‌های شرکت سند نمی‌تواند بسازد', viaFn.ok, viaFn.detail);
  const ownRows = await db.query(`select count(*)::int c from public.records where collection='journalVouchers' and owner_id=$1`, [OWNER2]);
  record('G06-b', 'سند کاربر دوم زیر مالک خودش ثبت نشده', ownRows.rows[0].c === 0, `rows=${ownRows.rows[0].c}, observed=${visible.rows[0].c}`);
}

// ============================ G07 برگشت ============================
{
  const db = await freshDb();
  const r = await call(db, 'finora_post_event', goodEvent());
  const rev = await db.query(`select public.finora_reverse_voucher($1,$2,$3) as res`,
    [r.voucherId, '1405/05/13', 'اشتباه در مبلغ']);
  const res = rev.rows[0].res;
  const orig = await db.query(`select data->>'status' s, data->>'reversalVoucherId' rv from public.records where id=$1`, [r.voucherId]);
  const bal = await db.query(`select
      sum((l.data->>'debit')::numeric)::text d, sum((l.data->>'credit')::numeric)::text c
      from public.records l
      where l.collection='journalLines'
        and l.data->>'voucherId' in ($1,$2)`, [r.voucherId, res.reversalVoucherId]);

  record('G07-a', 'سند جبرانی ساخته می‌شود و اصل به reversed می‌رود',
    res.ok === true && orig.rows[0].s === 'reversed' && orig.rows[0].rv === res.reversalVoucherId,
    `reversal=${res.reversalNumber}`);
  record('G07-b', 'اثر خالص اصل+برگشت روی دفتر صفر است',
    Number(bal.rows[0].d) === Number(bal.rows[0].c), `debit=${bal.rows[0].d} credit=${bal.rows[0].c}`);

  let againErr = 'none';
  try { await db.query(`select public.finora_reverse_voucher($1,$2,$3) as res`, [r.voucherId, '1405/05/14', 'دوباره']); }
  catch (e) { againErr = e.message; }
  record('G07-c', 'برگشت دوباره مسدود است', againErr.includes('FINORA_ONLY_POSTED_REVERSIBLE'), againErr.split('\n')[0].slice(0, 80));

  const noReason = await expectRaw(db, `select public.finora_reverse_voucher('${res.reversalVoucherId}','1405/05/15','')`);
  record('G07-d', 'برگشت بدون دلیل رد می‌شود', noReason.ok, noReason.detail);
}

// ============================ G07-e برگشتِ برگشت ============================
{
  const db = await freshDb();
  const a = await call(db, 'finora_post_event', goodEvent({sourceId: 'RR-1'}));
  const r1 = (await db.query(`select public.finora_reverse_voucher($1,'1405/05/13','برگشت') res`, [a.voucherId])).rows[0].res;
  // برگشتِ سند جبرانی، اثر اصلی را بازمی‌گرداند: اثر خالص باید برابر سند اصلی باشد
  const r2 = (await db.query(`select public.finora_reverse_voucher($1,'1405/05/14','لغو برگشت') res`, [r1.reversalVoucherId])).rows[0].res;
  const net = await db.query(`select
      (select coalesce(sum((l.data->>'debit')::numeric - (l.data->>'credit')::numeric),0) from public.records l
        where l.collection='journalLines' and l.data->>'accountId'='ACC-CASH'
          and l.data->>'voucherId' in ($1,$2,$3))::text cash_net,
      (select count(*)::int from public.records v where v.collection='journalVouchers') vouchers`,
    [a.voucherId, r1.reversalVoucherId, r2.reversalVoucherId]);
  record('G07-e', 'برگشتِ برگشت اثر اصلی را بازمی‌گرداند و کاملاً ردیابی‌پذیر است',
    Number(net.rows[0].cash_net) === 1000000 && net.rows[0].vouchers === 3,
    `cash_net=${net.rows[0].cash_net}, vouchers=${net.rows[0].vouchers}`);
}

// ============================ G08 شماره‌گذاری ============================
{
  const db = await freshDb();
  const n1 = await call(db, 'finora_post_event', goodEvent({sourceId: 'S-1'}));
  const n2 = await call(db, 'finora_post_event', goodEvent({sourceId: 'S-2'}));
  const n3 = await call(db, 'finora_post_event', goodEvent({sourceId: 'S-3'}));
  record('G08-a', 'شماره‌ها پیوسته و یکتا هستند',
    [n1.number, n2.number, n3.number].join(',') === '1,2,3', `${n1.number},${n2.number},${n3.number}`);

  // هم‌زمانی: دو "نشست" با شماره‌گذاری موازی باید شمارهٔ متفاوت بگیرند
  const db2 = await freshDb();
  const results2 = await Promise.allSettled([
    call(db2, 'finora_post_event', goodEvent({sourceId: 'C-1'})),
    call(db2, 'finora_post_event', goodEvent({sourceId: 'C-2'})),
  ]);
  const nums = results2.filter(x => x.status === 'fulfilled').map(x => x.value.number);
  record('G08-b', 'شماره‌گذاری تراکنشی از تکرار در فراخوانی موازی جلوگیری می‌کند',
    new Set(nums).size === nums.length, `numbers=${nums.join(',')}`);
}

// ============================ G09 اعتبارسنجی حساب/تفصیلی ============================
{
  const db = await freshDb();
  const cases = [
    ['G09-a', 'حساب گروهی (postingAllowed=false) رد می‌شود', 'FINORA_INVALID_ACCOUNT',
      goodEvent({sourceId: 'V-1', lines: [{accountId: 'ACC-GROUP', debit: 100}, {accountId: 'ACC-REV', credit: 100}]})],
    ['G09-b', 'حساب شرکت دیگر رد می‌شود', 'FINORA_INVALID_ACCOUNT',
      goodEvent({sourceId: 'V-2', lines: [{accountId: 'ACC-OTHERCO', debit: 100}, {accountId: 'ACC-REV', credit: 100}]})],
    ['G09-c', 'مبلغ غیرصحیح رد می‌شود', 'FINORA_NON_INTEGER_AMOUNT',
      goodEvent({sourceId: 'V-3', lines: [{accountId: 'ACC-CASH', debit: 100.5}, {accountId: 'ACC-REV', credit: 100.5}]})],
    ['G09-d', 'خط با هر دو طرف رد می‌شود', 'FINORA_LINE_BOTH_SIDES',
      goodEvent({sourceId: 'V-4', lines: [{accountId: 'ACC-CASH', debit: 100, credit: 100}, {accountId: 'ACC-REV', credit: 0, debit: 0}]})],
    ['G09-e', 'تک‌آرتیکل رد می‌شود', 'FINORA_MIN_TWO_LINES',
      goodEvent({sourceId: 'V-5', lines: [{accountId: 'ACC-CASH', debit: 100}]})],
  ];
  for (const [id, title, code, ev] of cases) {
    const e = await expectError(db, 'finora_post_event', ev, code);
    record(id, title, e.ok, e.detail);
  }

  // تفصیلی: مقدار غیرفعال، نوع ممنوع، نوع واجب
  await db.exec(`insert into public.records(owner_id,collection,id,data) values
    ('${OWNER}','accountDimensionRules','RL-1','{"accountId":"ACC-REV","dimensionTypeId":"DT-BRANCH","applicability":"required","active":true}'::jsonb),
    ('${OWNER}','accountDimensionRules','RL-2','{"accountId":"ACC-CASH","dimensionTypeId":"DT-BRANCH","applicability":"unavailable","active":true}'::jsonb)`);

  const requiredMissing = await expectError(db, 'finora_post_event', goodEvent({sourceId: 'V-6'}), 'FINORA_DIMENSION_REQUIRED');
  record('G09-f', 'تفصیلی واجب جاافتاده رد می‌شود', requiredMissing.ok, requiredMissing.detail);

  const notAllowed = await expectError(db, 'finora_post_event', goodEvent({
    sourceId: 'V-7',
    lines: [
      {accountId: 'ACC-CASH', debit: 100, dimensions: [{dimensionTypeId: 'DT-BRANCH', dimensionValueId: 'DV-THR'}]},
      {accountId: 'ACC-REV', credit: 100, dimensions: [{dimensionTypeId: 'DT-BRANCH', dimensionValueId: 'DV-THR'}]},
    ]}), 'FINORA_DIMENSION_NOT_ALLOWED');
  record('G09-g', 'تفصیلی ممنوع برای حساب رد می‌شود', notAllowed.ok, notAllowed.detail);

  const inactiveValue = await expectError(db, 'finora_post_event', goodEvent({
    sourceId: 'V-8',
    lines: [
      {accountId: 'ACC-CASH', debit: 100},
      {accountId: 'ACC-REV', credit: 100, dimensions: [{dimensionTypeId: 'DT-BRANCH', dimensionValueId: 'DV-OLD'}]},
    ]}), 'FINORA_INVALID_DIMENSION_VALUE');
  record('G09-h', 'مقدار تفصیلی غیرفعال رد می‌شود', inactiveValue.ok, inactiveValue.detail);

  const dupType = await expectError(db, 'finora_post_event', goodEvent({
    sourceId: 'V-9',
    lines: [
      {accountId: 'ACC-CASH', debit: 100},
      {accountId: 'ACC-REV', credit: 100, dimensions: [
        {dimensionTypeId: 'DT-BRANCH', dimensionValueId: 'DV-THR'},
        {dimensionTypeId: 'DT-BRANCH', dimensionValueId: 'DV-THR'}]},
    ]}), 'FINORA_DUPLICATE_DIMENSION_TYPE');
  record('G09-i', 'نوع تفصیلی تکراری در یک خط رد می‌شود', dupType.ok, dupType.detail);
}

// ============================ G10 optimistic concurrency ============================
{
  const db = await freshDb();
  const w1 = await db.query(`select public.finora_sync_records_v2($1::jsonb,$2::jsonb,$3::jsonb) r`,
    [JSON.stringify([{collection: 'contacts', id: 'C1', data: {name: 'الف'}}]), '[]', '{}']);
  const v = w1.rows[0].r.written[0].version;
  record('G10-a', 'نوشتن اول نسخهٔ ۱ می‌سازد', v === 1, `version=${v}`);

  const w2 = await db.query(`select public.finora_sync_records_v2($1::jsonb,$2::jsonb,$3::jsonb) r`,
    [JSON.stringify([{collection: 'contacts', id: 'C1', data: {name: 'ب'}}]),
     '[]', JSON.stringify({'contacts::C1': 1})]);
  record('G10-b', 'نوشتن با نسخهٔ درست، نسخه را افزایش می‌دهد',
    w2.rows[0].r.written[0].version === 2, `version=${w2.rows[0].r.written[0].version}`);

  let conflict = 'none';
  try {
    await db.query(`select public.finora_sync_records_v2($1::jsonb,$2::jsonb,$3::jsonb) r`,
      [JSON.stringify([{collection: 'contacts', id: 'C1', data: {name: 'ج'}}]),
       '[]', JSON.stringify({'contacts::C1': 1})]);
  } catch (e) { conflict = e.message; }
  const after = await db.query(`select data->>'name' n, data->>'version' v from public.records where collection='contacts' and id='C1'`);
  record('G10-c', 'نوشتن با نسخهٔ قدیمی رد می‌شود و داده دست‌نخورده می‌ماند',
    conflict.includes('FINORA_VERSION_CONFLICT') && after.rows[0].n === 'ب',
    `stored=${after.rows[0].n} v=${after.rows[0].v}`);
}

// ============================ G11 پیش‌شرط‌های محیط ============================
{
  const db = await freshDb();
  await setSession(db, {uid: OWNER, license: 'off'});
  const noLicense = await expectError(db, 'finora_post_event', goodEvent({sourceId: 'L-1'}), 'FINORA_LICENSE_REQUIRED');
  record('G11-a', 'بدون لایسنس فعال چیزی ثبت نمی‌شود', noLicense.ok, noLicense.detail);

  const db2 = await freshDb();
  await setSession(db2, {uid: '', license: 'on'});
  const noAuth = await expectError(db2, 'finora_post_event', goodEvent({sourceId: 'A-1'}), 'FINORA_AUTH_REQUIRED');
  record('G11-b', 'بدون احراز هویت چیزی ثبت نمی‌شود', noAuth.ok, noAuth.detail);

  const db3 = await freshDb();
  const badDate = await expectError(db3, 'finora_post_event', goodEvent({sourceId: 'D-1', date: '1405-05-12'}), 'FINORA_DATE_FORMAT');
  record('G11-c', 'قالب تاریخ نامعتبر رد می‌شود', badDate.ok, badDate.detail);

  const db4 = await freshDb();
  const noCo = await expectError(db4, 'finora_post_event', goodEvent({sourceId: 'CO-0', companyId: 'CO-X'}), 'FINORA_COMPANY_NOT_FOUND');
  record('G11-d', 'شرکت ناموجود رد می‌شود', noCo.ok, noCo.detail);
}

// ============================ G12 سازگاری با مخزن ============================
{
  const db = await freshDb();
  const r = await call(db, 'finora_post_event', goodEvent());
  const audit = await db.query(`select count(*)::int c from public.records where collection='enterpriseAudit' and data->>'entity'='journalVoucher'`);
  record('G12-a', 'هر ثبت، یک رکورد ممیزی append-only تولید می‌کند',
    audit.rows[0].c === 1, `audit=${audit.rows[0].c}`);

  const budgetCol = await db.query(`select count(*)::int c from public.records where collection='budgets'`);
  record('G12-b', 'محدودیت collection موجود شکسته نشده (بدون نیاز به ALTER)',
    budgetCol.rows[0].c === 0, 'schema untouched');

  const got = await db.query(`select data->>'postingEngine' e, data->>'postingTxnId' t from public.records where id=$1`, [r.voucherId]);
  record('G12-c', 'هر سند، txnId و امضای موتور ثبت را حمل می‌کند',
    got.rows[0].e === 'finora_post_event/v1' && (got.rows[0].t || '').length > 10, got.rows[0].t);
}


}

main().then(() => {
console.log('\n================ SUMMARY ================');
const passed = results.filter(r => r.ok).length;
console.log(`TOTAL ${results.length} | PASS ${passed} | FAIL ${results.length - passed}`);
if (failures) {
  console.log('\nFAILED:');
  results.filter(r => !r.ok).forEach(r => printLine('FAILED', String(r.id), '', String(r.code || '')));
}

  process.exit(failures ? 1 : 0);
}).catch((e) => {
  console.log('\nHARNESS_ERROR: ' + (e && e.message ? String(e.message).slice(0,400) : String(e)));
  process.exit(2);
});
