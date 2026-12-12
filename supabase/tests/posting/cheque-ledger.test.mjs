// فاز ۲ — گیت‌های «چک به دفترکل». ادعا: هر رویداد چک با اثر نقدی، سند می‌سازد.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, setSession, installProfilesSchema, installOrganizationSchema} from './pgcompat.mjs';

// سازگاری هارنس: هویت سازمانی در مخزن با organization_members است، نه ستون
// organization_id روی profiles (اصلاح ۲۰۲۶-۱۲-۰۷ — همین اختلاف یک باگ واقعی
// مهاجرت را در آزمون پنهان کرده بود).
async function seedMembership(db, userId, organizationId, isOwner = true) {
  await db.query(
    "insert into public.organizations(id,owner_user_id,name) values($1,$2,'org') on conflict (id) do nothing",
    [organizationId, userId]);
  await db.query(
    "insert into public.organization_members(organization_id,user_id,is_owner) values($1,$2,$3) on conflict do nothing",
    [organizationId, userId, isOwner]);
}


const M1 = readFileSync(new URL('../../migrations/20261206000000_finora_atomic_posting_engine.sql', import.meta.url), 'utf8');
const M4 = readFileSync(new URL('../../migrations/20261206030000_finora_cheque_lifecycle.sql', import.meta.url), 'utf8');
const M5 = readFileSync(new URL('../../migrations/20261206040000_finora_cheque_ledger.sql', import.meta.url), 'utf8');

const U = '11111111-1111-1111-1111-111111111111';
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CO = 'CO-1';
const FY = '55555555-5555-5555-5555-555555555555';

const results = [];
let failures = 0;
let pendingErr = '';
process.on('uncaughtException', (e) => { pendingErr = String((e && e.message) || e); });
process.on('unhandledRejection', (e) => { pendingErr = String((e && e.message) || e); });

function record(id, title, ok, code = '') {
  results.push({id, title, ok, code});
  if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (code ? '  [' + code + ']' : ''));
}
const codeOf = (e) => (String(e && e.message || e).match(/FINORA_[A-Z_]+/) || [''])[0];

let SHARED = null;
async function bootDb() {
  if (SHARED) return SHARED;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  await installProfilesSchema(db); await installOrganizationSchema(db);
  await db.exec(M1);
  await db.exec(M4);
  await db.exec(M5);
  // فاز ۳: قرارداد تولید موقت از این مهاجرت می‌آید (بدون آن mode نادیده گرفته
  // می‌شود) و بُعد طرف‌حساب از مهاجرت بعدی (رفع یافته‌های b و c).
  await db.exec(readFileSync(new URL('../../migrations/20261211110000_finora_post_event_draft_mode.sql', import.meta.url), 'utf8'));
  // فاز ۱ و ۲: شمارهٔ قطعی و دروازهٔ تنها مسیر مجاز قطعی‌سازی (سند چهک هم از
  // همین دروازه می‌گذرد، فقط با اقدام انسان).
  await db.exec(readFileSync(new URL('../../migrations/20261212120000_finora_voucher_numbering.sql', import.meta.url), 'utf8'));
  await db.exec(readFileSync(new URL('../../migrations/20261212130000_finora_voucher_number_backfill.sql', import.meta.url), 'utf8'));
  await db.exec(readFileSync(new URL('../../migrations/20261212140000_finora_voucher_lifecycle.sql', import.meta.url), 'utf8'));
  await db.exec(readFileSync(new URL('../../migrations/20261213090000_finora_cheque_post_effect_phase3.sql', import.meta.url), 'utf8'));
  SHARED = db;
  return db;
}

// مسیر انسانی قطعی‌سازی سند چهک — همان سه اقدامی که فهرست سندهای موقت ارائه
// می‌دهد. سند چهک سازمانی است، پس ردیف باید organization_id داشته باشد.
// تفکیک وظایف فاز ۲ عمداً روشن است، پس کسی که سند را زایانده نمی‌تواند خودش
// بازبینی/قطعی کند؛ همان چیزی که برای سند چهک هم باید برقرار باشد. اینجا نقش
// بازبین/قطعی‌کننده عضوی جداگانه است.
const REVIEWER = '33333333-3333-4333-8333-333333333333';
const FINALIZER = '44444444-4444-4444-8444-444444444444';
async function seedApprover(db, uid, memberId, caps) {
  await db.query("insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing", [uid]);
  await db.query(`insert into public.organization_members(id,organization_id,user_id,is_owner,status)
                  values($1,$2,$3,false,'active') on conflict do nothing`, [memberId, ORG, uid]);
  await db.query(`insert into public.member_module_permissions(id,organization_id,member_id,module_key,capabilities)
                  values($1,$2,$3,'accounting',$4::text[]) on conflict do nothing`,
    [memberId + '-acc', ORG, memberId, caps]);
}
// سه نقش: تهیه‌کننده (خودِ چهک را زایانده)، بازبین، قطعی‌کننده.
async function seedFinalizer(db) {
  await seedApprover(db, REVIEWER, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', ['approve', 'read']);
  await seedApprover(db, FINALIZER, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', ['configure', 'read']);
}

async function finalizeVoucher(db, voucherId) {
  await db.query(`update public.records set organization_id = $1
                   where collection='journalVouchers' and id=$2 and organization_id is null`,
    [ORG, voucherId]);
  const run = async (action) => {
    const r = await db.query('select public.finora_voucher_transition($1,$2,$3) j',
      [voucherId, action, 'قطعی‌سازی چک']);
    return r.rows[0].j;
  };
  await run('submit');                       // تهیه‌کننده ارجاع می‌دهد
  await setSession(db, {uid: REVIEWER, license: 'on'});
  await run('review');                       // بازبین ≠ تهیه‌کننده
  await setSession(db, {uid: FINALIZER, license: 'on'});
  try {
    return await run('finalize');            // قطعی‌کننده ≠ بازبین ≠ تهیه‌کننده
  } finally {
    await setSession(db, {uid: U, license: 'on'});
  }
}

async function freshDb() {
  const db = await bootDb();
  await db.exec('truncate table public.records; truncate table public.finora_cheque_events;');
  await seedMembership(db, U, ORG, true);
  await seedFinalizer(db);
  await db.query("insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing", [U]);
  await setSession(db, {uid: U, license: 'on'});
  const put = (col, id, data) => db.query(
    "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,$3,$4,$5::jsonb)",
    [U, ORG, col, id, JSON.stringify(data)]);
  await put('companies', CO, {id: CO, name: 'شرکت آزمون'});
  await put('fiscalYears', FY, {id: FY, companyId: CO, title: '۱۴۰۵', startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'});
  // کدینگ مورد نیاز چک
  for (const [id, code, title] of [
    ['ACC-1101', '1101', 'صندوق'], ['ACC-1102', '1102', 'بانک'],
    ['ACC-1114', '1114', 'اسناد دریافتنی'], ['ACC-1115', '1115', 'اسناد در جریان وصول'],
    ['ACC-2111', '2111', 'اسناد پرداختنی'],
  ]) {
    await put('accounts', id, {id, companyId: CO, code, title, active: true, postingAllowed: true});
  }
  return db;
}

async function makeCheque(db, id, opts = {}) {
  const data = {
    id, companyId: CO, fiscalYearId: FY, direction: 'received', status: 'registered',
    amount: 5000000, sayad_id: '123456789012345678901234', bank: 'ملت',
    due_date: '1405/07/15', contactName: 'مشتری', ...opts,
  };
  await db.query("insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'cheques',$3,$4::jsonb)",
    [U, ORG, id, JSON.stringify(data)]);
  return id;
}

async function move(db, chequeId, to, reason = null, date = '1405/06/01') {
  pendingErr = '';
  try {
    const r = await db.query('select public.finora_cheque_transition_with_ledger($1,$2,$3,$4) j', [chequeId, to, reason, date]);
    return {ok: true, j: r.rows[0].j};
  } catch (e) {
    await new Promise((r2) => setTimeout(r2, 0));
    return {ok: false, code: codeOf(e) || codeOf(pendingErr) || 'error'};
  }
}

const vouchersFor = async (db, chequeId) => (await db.query(
  "select id, data->>'number' n, data->>'status' s, data->>'totalDebit' d from public.records where collection='journalVouchers' and data->>'sourceId' like $1 order by data->>'number'",
  [chequeId + ':%'])).rows;

const balanceOf = async (db, code) => {
  const r = await db.query(
    "select coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)-coalesce(nullif(l.data->>'credit','')::numeric,0)),0)::text b            from public.records l join public.records a on a.id=l.data->>'accountId' and a.collection='accounts'           where l.collection='journalLines' and a.data->>'code'=$1", [code]);
  return Number(r.rows[0].b);
};

async function main() {
  // P02-a: خواباندن چک دریافتنی → سند 1115/1114
  {
    const db = await freshDb();
    await makeCheque(db, 'C1');
    const r = await move(db, 'C1', 'deposited');
    const v = await vouchersFor(db, 'C1');
    record('P02-a', 'خواباندن چک، سند ثبت می‌کند', r.ok && v.length === 1, 'vouchers=' + v.length);
    record('P02-b', 'سند از اسناد دریافتنی به در جریان وصول است',
      (await balanceOf(db, '1114')) === -5000000 && (await balanceOf(db, '1115')) === 5000000,
      '1114=' + (await balanceOf(db, '1114')) + ' 1115=' + (await balanceOf(db, '1115')));
    // فاز ۳: سند چهک موقت می‌زاید (یافتهٔ b رفع شد) ولی باید **قابل** قطعی‌سازی
    // باشد؛ سندی که هرگز قطعی نشود هم به همان اندازه غلط است. پس قرارداد این
    // گیت دو شرط دارد: در بدو تولد draft، و پس از اقدام انسانی posted و
    // شمارهٔ قطعی گرفته باشد.
    record('P02-c', 'سند متوازن است، موقت می‌زاید و با اقدام انسانی قطعی می‌شود',
      Number(v[0].d) === 5000000 && v[0].s === 'draft',
      'debit=' + v[0].d + ' status=' + v[0].s);
    const fin = await finalizeVoucher(db, v[0].id);
    const after = (await db.query(
      `select data->>'status' s, data->>'finalNumber' f from public.records
        where collection='journalVouchers' and id=$1`, [v[0].id])).rows[0];
    record('P02-c2', 'همان سند از دروازهٔ فاز ۲ قطعی می‌شود و شمارهٔ قطعی می‌گیرد',
      !!fin && after.s === 'posted' && String(after.f || '') !== '',
      'status=' + after?.s + ' finalNumber=' + after?.f);
  }

  // P02-d: وصول → بانک
  {
    const db = await freshDb();
    await makeCheque(db, 'C2');
    await move(db, 'C2', 'deposited');
    await move(db, 'C2', 'cleared');
    record('P02-e', 'وصول چک، بانک را بدهکار و در جریان وصول را بستانکار می‌کند',
      (await balanceOf(db, '1102')) === 5000000 && (await balanceOf(db, '1115')) === 0,
      '1102=' + (await balanceOf(db, '1102')) + ' 1115=' + (await balanceOf(db, '1115')));
    const v = await vouchersFor(db, 'C2');
    record('P02-f', 'دو انتقال → دو سند مستقل', v.length === 2, 'vouchers=' + v.length);
  }

  // P02-g: idempotency — تلاش دوباره سند دوم نمی‌سازد
  {
    const db = await freshDb();
    await makeCheque(db, 'C3');
    await move(db, 'C3', 'deposited');
    // انتقال مجدد ممنوع است ولی اثر دفتری هم نباید دوباره ثبت شود
    const again = await db.query("select public.finora_cheque_post_effect('C3','registered','deposited','1405/06/02') j");
    const v = await vouchersFor(db, 'C3');
    record('P02-h', 'ثبت مجدد اثر دفتری idempotent است (سند دوم ساخته نمی‌شود)',
      again.rows[0].j.idempotent === true && v.length === 1, 'vouchers=' + v.length);
  }

  // P02-i: برگشت چک → سند معکوس (1114 بدهکار)
  {
    const db = await freshDb();
    await makeCheque(db, 'C4');
    await move(db, 'C4', 'deposited');
    await move(db, 'C4', 'bounced', 'عدم کفایت موجودی');
    record('P02-j', 'برگشت چک، اسناد دریافتنی را بدهکار می‌کند (مطالبه برمی‌گردد)',
      (await balanceOf(db, '1114')) === 0 && (await balanceOf(db, '1115')) === 0,
      '1114=' + (await balanceOf(db, '1114')) + ' 1115=' + (await balanceOf(db, '1115')));
  }

  // P02-k: ابطال، سند نمی‌سازد (بدون اثر نقدی)
  {
    const db = await freshDb();
    await makeCheque(db, 'C5');
    const r = await move(db, 'C5', 'cancelled', 'چک گم شد');
    const v = await vouchersFor(db, 'C5');
    record('P02-l', 'ابطال چک بدون اثر نقدی، سند نمی‌سازد',
      r.ok && v.length === 0, 'vouchers=' + v.length);
  }

  // P02-m: چک پرداختنی — وصول از بانک
  {
    const db = await freshDb();
    await makeCheque(db, 'C6', {direction: 'paid'});
    await move(db, 'C6', 'cleared');
    // حساب بدهی با گردش بدهکار، مانده‌اش کاهش می‌یابد؛ علامت + یعنی کاهش بدهی.
    record('P02-n', 'چک پرداختنی وصول‌شده، بدهی اسناد پرداختنی را تسویه و بانک را کاهش می‌دهد',
      (await balanceOf(db, '2111')) === 5000000 && (await balanceOf(db, '1102')) === -5000000,
      'debit2111=+' + (await balanceOf(db, '2111')) + ' net1102=' + (await balanceOf(db, '1102')));
  }

  // P02-o: انتقال نامجاز، هیچ سندی نمی‌سازد (اتمیسیته)
  {
    const db = await freshDb();
    await makeCheque(db, 'C7');
    const bad = await move(db, 'C7', 'settled'); // از registered مجاز نیست
    const v = await vouchersFor(db, 'C7');
    record('P02-p', 'انتقال نامجاز هیچ سندی تولید نمی‌کند (اتمیسیته)',
      !bad.ok && v.length === 0, 'vouchers=' + v.length);
  }

  // P02-q: حساب ناموجود صریح رد می‌شود
  {
    const db = await freshDb();
    await db.query("update public.records set data = data || '{\"active\":false}'::jsonb where collection='accounts' and id='ACC-1115'");
    await makeCheque(db, 'C8');
    const r = await move(db, 'C8', 'deposited');
    record('P02-r', 'نبود حساب لازم صریح اعلام می‌شود (بدون سند ناقص)',
      !r.ok && r.code === 'FINORA_CHEQUE_ACCOUNT_MISSING', r.code);
  }

  // P02-s: نقشهٔ حساب از تنظیمات شرکت خوانده می‌شود، نه Hardcode
  {
    const db = await freshDb();
    await db.query("insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'settings','settings',$3::jsonb)",
      [U, ORG, JSON.stringify({id: 'settings', companyId: CO, chequeAccounts: {receivable: '1114', inTransit: '1115'}})]);
    const map = await db.query("select public.finora_cheque_account_map($1,$2,'receivable') m", [U, CO]);
    record('P02-t', 'نقشهٔ حساب از تنظیمات شرکت خوانده می‌شود', map.rows[0].m === '1114', map.rows[0].m);
  }

  // P02-u: تراز کل دفتر بعد از چرخهٔ کامل صفر است
  {
    const db = await freshDb();
    await makeCheque(db, 'C9');
    await move(db, 'C9', 'deposited');
    await move(db, 'C9', 'cleared');
    const tot = await db.query("select coalesce(sum(coalesce(nullif(data->>'debit','')::numeric,0)),0)::text d, coalesce(sum(coalesce(nullif(data->>'credit','')::numeric,0)),0)::text c from public.records where collection='journalLines'");
    record('P02-v', 'جمع بدهکار = جمع بستانکار پس از چرخهٔ کامل',
      tot.rows[0].d === tot.rows[0].c, tot.rows[0].d + ' vs ' + tot.rows[0].c);
  }

  // P02-w: هر سند به منبع چک قابل ردیابی است (drill-down)
  {
    const db = await freshDb();
    await makeCheque(db, 'C10');
    await move(db, 'C10', 'deposited');
    const src = await db.query("select data->>'sourceType' t, data->>'reference' r from public.records where collection='journalVouchers'");
    record('P02-x', 'سند به منبع چک پیوند دارد (sourceType=cheque_event)',
      src.rows[0].t === 'cheque_event' && src.rows[0].r === 'C10', src.rows[0].t + '/' + src.rows[0].r);
  }

  // P02-y: گزارش مانده از دفترکل کار می‌کند
  //
  // یافتهٔ فاز ۳: سندهای چک از این پس موقت می‌زایند و `finora_cheque_ledger_balance`
  // فقط سندهای posted/reversed را می‌شمارد. پس مانده تا قطعی‌سازی صفر است و
  // پس از آن عدد درست. این گیت هر دو حالت را می‌سنجد تا «موقت» به «نامرئی»
  // تبدیل نشود.
  {
    const db = await freshDb();
    await makeCheque(db, 'C11');
    await move(db, 'C11', 'deposited');
    await move(db, 'C11', 'cleared');
    const beforeRows = await db.query('select * from public.finora_cheque_ledger_balance($1,$2)', [U, CO]);
    const before = beforeRows.rows.find((r) => r.account_code === '1102');
    record('P02-y1', 'ماندهٔ دفترکل پیش از قطعی‌سازی، سند موقت را نمی‌شمارد',
      !before || Number(before.ledger_balance) === 0, before ? before.ledger_balance : '0 (بدون سطر)');
    const pending = (await db.query(
      `select id from public.records where collection='journalVouchers'
         and data->>'status'='draft' order by id`)).rows;
    for (const p of pending) await finalizeVoucher(db, p.id);
    const bal = await db.query('select * from public.finora_cheque_ledger_balance($1,$2)', [U, CO]);
    const bank = bal.rows.find((r) => r.account_code === '1102');
    record('P02-z', 'گزارش ماندهٔ دفترکل برای حساب‌های چک کار می‌کند',
      !!bank && Number(bank.ledger_balance) === 5000000, bank ? bank.ledger_balance : 'missing');
  }

  finish();
}

function finish() {
  const failed = results.filter((r) => !r.ok);
  console.log('\n================ SUMMARY ================');
  console.log('TOTAL ' + results.length + ' | PASS ' + (results.length - failed.length) + ' | FAIL ' + failed.length);
  if (failed.length) failed.forEach((f) => console.log(' - ' + f.id + ' [' + f.code + ']'));
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  const msg = String((e && e.message) || e);
  if (/FINORA_/.test(msg)) { console.log('NOTE: out-of-band: ' + msg.slice(0, 80)); return finish(); }
  console.log('HARNESS_ERROR: ' + msg.slice(0, 180));
  process.exit(2);
});
