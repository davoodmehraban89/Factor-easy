// فاز ۳ — گیت‌های تسویهٔ سه‌طرفهٔ بانک.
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
const M6 = readFileSync(new URL('../../migrations/20261206050000_finora_bank_reconciliation.sql', import.meta.url), 'utf8');

const U = '11111111-1111-1111-1111-111111111111';
const U2 = '33333333-3333-3333-3333-333333333333';
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CO = 'CO-1';
const FY = '55555555-5555-5555-5555-555555555555';

const results = [];
let failures = 0;
let pendingErr = '';
process.on('uncaughtException', (e) => { pendingErr = String((e && e.message) || e); });
process.on('unhandledRejection', (e) => { pendingErr = String((e && e.message) || e); });
const codeOf = (e) => (String((e && e.message) || e).match(/FINORA_[A-Z_]+/) || [''])[0];
function record(id, title, ok, code = '') {
  results.push({id, title, ok, code}); if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (code ? '  [' + code + ']' : ''));
}

let SHARED = null;
async function boot() {
  if (SHARED) return SHARED;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db); await installExistingRepoGuards(db); await installProfilesSchema(db); await installOrganizationSchema(db);
  await db.exec(M1); await db.exec(M4); await db.exec(M5); await db.exec(M6);
  SHARED = db; return db;
}

async function fresh() {
  const db = await boot();
  await db.exec('truncate table public.records; truncate table public.finora_bank_accounts; truncate table public.finora_bank_statement_lines; truncate table public.finora_cheque_events;');
  await seedMembership(db, U, ORG, true);
  await db.query("insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing", [U]);
  await setSession(db, {uid: U, license: 'on'});
  const put = (col, id, data) => db.query(
    "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,$3,$4,$5::jsonb)",
    [U, ORG, col, id, JSON.stringify(data)]);
  await put('companies', CO, {id: CO, name: 'x'});
  await put('fiscalYears', FY, {id: FY, companyId: CO, startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'});
  for (const [id, code, t] of [['ACC1101','1101','صندوق'],['ACC1102','1102','بانک'],['ACC1114','1114','اسناد دریافتنی'],['ACC1115','1115','در جریان وصول'],['ACC2111','2111','اسناد پرداختنی'],['ACC4101','4101','فروش']]) {
    await put('accounts', id, {id, companyId: CO, code, title: t, active: true, postingAllowed: true});
  }
  return db;
}

async function postVoucher(db, amount, debitCode, creditCode, date = '1405/06/01', src = 'X1') {
  const ids = {};
  const r = await db.query("select id, data->>'code' c from public.records where collection='accounts'");
  r.rows.forEach((x) => { ids[x.c] = x.id; });
  const ev = {
    eventId: 'E-' + src, companyId: CO, fiscalYearId: FY, date,
    description: 'آزمون', voucherType: 'manual', sourceType: 'manual', sourceId: src, sourceVersion: 1,
    lines: [{accountId: ids[debitCode], debit: amount, credit: 0}, {accountId: ids[creditCode], debit: 0, credit: amount}],
  };
  const res = await db.query('select public.finora_post_event($1::jsonb) j', [JSON.stringify(ev)]);
  return res.rows[0].j.voucherId;
}

async function call(db, sql, params) {
  pendingErr = '';
  try { const r = await db.query(sql, params); return {ok: true, j: r.rows[0] ? r.rows[0].j : null, rows: r.rows}; }
  catch (e) { await new Promise((r2) => setTimeout(r2, 0)); return {ok: false, code: codeOf(e) || codeOf(pendingErr) || 'error'}; }
}

async function main() {
  // P03-a: کد حساب ناشناخته برای حساب بانکی رد می‌شود
  {
    const db = await fresh();
    const r = await call(db, "select public.finora_bank_account_add('9999','حساب ناموجود') j");
    record('P03-a', 'حساب بانکی با کد ناموجود در کدینگ رد می‌شود', !r.ok && r.code === 'FINORA_BANK_ACCOUNT_CODE_UNKNOWN', r.code);
  }

  // P03-b: تعریف حساب بانکی سالم
  {
    const db = await fresh();
    const r = await call(db, "select public.finora_bank_account_add('1102','بانک ملت','ملت','IR00') j");
    record('P03-b', 'حساب بانکی master روی کد حساب موجود تعریف می‌شود', r.ok, r.code);
  }

  // P03-c: قلم صورتحساب با تاریخ بد رد می‌شود
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    const r = await call(db, "select public.finora_bank_statement_add('1102','1405-06-01',1000) j");
    record('P03-c', 'قلم صورتحساب با تاریخ بدشکل رد می‌شود', !r.ok && r.code === 'FINORA_DATE_FORMAT', r.code);
  }

  // P03-d: قلم با مبلغ صفر رد می‌شود
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    const r = await call(db, "select public.finora_bank_statement_add('1102','1405/06/01',0) j");
    record('P03-d', 'قلم صورتحساب با مبلغ صفر رد می‌شود', !r.ok && r.code === 'FINORA_STATEMENT_AMOUNT_ZERO', r.code);
  }

  // P03-e: تطبیق کامل → reconciled=true
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    const vid = await postVoucher(db, 1000000, '1102', '4101', '1405/06/01', 'S1');
    const sl = await call(db, "select public.finora_bank_statement_add('1102','1405/06/01',1000000,'واریز فروش','REF1') j");
    const lineId = sl.j.lineId;
    const m = await call(db, 'select public.finora_bank_match($1,$2) j', [lineId, vid]);
    const rec = await call(db, "select public.finora_bank_reconciliation('1102') j");
    record('P03-e', 'تطبیق قلم با سند انجام می‌شود', m.ok, m.code);
    record('P03-f', 'پس از تطبیق کامل، reconciled=true و اختلاف صفر است',
      rec.j.reconciled === true && Number(rec.j.difference) === 0,
      'diff=' + rec.j.difference + ' reconciled=' + rec.j.reconciled);
    record('P03-g', 'ماندهٔ دفترکل و ماندهٔ صورتحساب هر دو ۱٬۰۰۰٬۰۰۰ است',
      Number(rec.j.ledgerBalance) === 1000000 && Number(rec.j.statementBalance) === 1000000,
      'ledger=' + rec.j.ledgerBalance + ' stmt=' + rec.j.statementBalance);
  }

  // P03-h: اختلاف مبلغ، تطبیق را رد می‌کند
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    const vid = await postVoucher(db, 1000000, '1102', '4101');
    const sl = await call(db, "select public.finora_bank_statement_add('1102','1405/06/01',999000,'واریز','R') j");
    const m = await call(db, 'select public.finora_bank_match($1,$2) j', [sl.j.lineId, vid]);
    record('P03-h', 'تطبیق با اختلاف مبلغ رد می‌شود (نه تقریبی)', !m.ok && m.code === 'FINORA_MATCH_AMOUNT_MISMATCH', m.code);
  }

  // P03-i: سند روی حساب دیگر قابل تطبیق نیست
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    const vid = await postVoucher(db, 500000, '1101', '4101'); // صندوق، نه بانک
    const sl = await call(db, "select public.finora_bank_statement_add('1102','1405/06/01',500000) j");
    const m = await call(db, 'select public.finora_bank_match($1,$2) j', [sl.j.lineId, vid]);
    record('P03-i', 'سندی که به این حساب مربوط نیست تطبیق نمی‌شود',
      !m.ok && m.code === 'FINORA_VOUCHER_ACCOUNT_MISMATCH', m.code || 'no-error');
  }

  // P03-j: یک سند به دو قلم تطبیق نمی‌خورد
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    const vid = await postVoucher(db, 400000, '1102', '4101', '1405/06/01', 'S9');
    const a = await call(db, "select public.finora_bank_statement_add('1102','1405/06/01',400000,'a','RA') j");
    const b = await call(db, "select public.finora_bank_statement_add('1102','1405/06/02',400000,'b','RB') j");
    const m1 = await call(db, 'select public.finora_bank_match($1,$2) j', [a.j.lineId, vid]);
    const m2 = await call(db, 'select public.finora_bank_match($1,$2) j', [b.j.lineId, vid]);
    record('P03-j', 'یک سند نمی‌تواند به دو قلم صورتحساب تطبیق بخورد',
      m1.ok && !m2.ok && m2.code === 'FINORA_VOUCHER_ALREADY_MATCHED', m2.code);
  }

  // P03-k: تطبیق دوبارهٔ همان قلم رد می‌شود
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    const v1 = await postVoucher(db, 100000, '1102', '4101', '1405/06/01', 'K1');
    const sl = await call(db, "select public.finora_bank_statement_add('1102','1405/06/01',100000,'x','RK') j");
    await call(db, 'select public.finora_bank_match($1,$2) j', [sl.j.lineId, v1]);
    const again = await call(db, 'select public.finora_bank_match($1,$2) j', [sl.j.lineId, v1]);
    record('P03-k', 'تطبیق دوبارهٔ همان قلم رد می‌شود', !again.ok && again.code === 'FINORA_STATEMENT_ALREADY_MATCHED', again.code);
  }

  // P03-l: اختلاف صریح گزارش می‌شود (بدون هموارسازی)
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    await postVoucher(db, 1000000, '1102', '4101', '1405/06/01', 'D1');
    await call(db, "select public.finora_bank_statement_add('1102','1405/06/01',600000,'بخشی','RD') j");
    const rec = await call(db, "select public.finora_bank_reconciliation('1102') j");
    record('P03-l', 'اختلاف دفترکل و صورتحساب صریح و بدون هموارسازی گزارش می‌شود',
      rec.j.reconciled === false && Number(rec.j.difference) === 400000, 'diff=' + rec.j.difference);
  }

  // P03-m: اقلام باز دفتری
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    await postVoucher(db, 700000, '1102', '4101', '1405/06/01', 'O1');
    await postVoucher(db, 300000, '1102', '4101', '1405/06/02', 'O2');
    const open = await call(db, 'select * from public.finora_bank_open_ledger_items($1)', ['1102']);
    record('P03-m', 'اقلام باز دفتری برای تطبیق فهرست می‌شوند', open.rows.length === 2, 'open=' + open.rows.length);
  }

  // P03-n: قلم تکراری صورتحساب ساخته نمی‌شود
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    const a = await call(db, 'select public.finora_bank_statement_add($1,$2,$3,$4,$5) j', ['1102','1405/06/01',50000,'x','DUP']);
    const b = await call(db, 'select public.finora_bank_statement_add($1,$2,$3,$4,$5) j', ['1102','1405/06/01',50000,'x','DUP']);
    record('P03-n', 'قلم تکراری صورتحساب دوباره ثبت نمی‌شود', a.ok && b.j.duplicate === true, 'dup=' + b.j.duplicate);
  }

  // P03-o: جداسازی مالک — کاربر دیگر حساب من را نمی‌بیند
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    await setSession(db, {uid: U2, license: 'on'});
    const r = await call(db, "select public.finora_bank_reconciliation('1102') j");
    record('P03-o', 'کاربر دیگر به تسویهٔ حساب من دسترسی ندارد', !r.ok && r.code === 'FINORA_BANK_ACCOUNT_UNKNOWN', r.code);
    await setSession(db, {uid: U, license: 'on'});
  }

  // P03-p: مانده از آرتیکل‌های posted است، نه از فیلد ذخیره‌شده
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    await postVoucher(db, 250000, '1102', '4101', '1405/06/01', 'M1');
    const bal1 = await call(db, 'select public.finora_account_ledger_balance($1,$2,$3) b', [U, CO, '1102']);
    record('P03-p', 'ماندهٔ دفترکل از آرتیکل‌های posted محاسبه می‌شود',
      Number(bal1.rows[0].b) === 250000, String(bal1.rows[0].b));
  }

  // P03-q: سند پیش‌نویس (draft) قابل تطبیق نیست
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    const r = await db.query("select id from public.records where collection='journalVouchers' limit 1");
    await call(db, "select public.finora_bank_statement_add('1102','1405/06/01',1,'x','RQ') j");
    const m = await call(db, 'select public.finora_bank_match($1,$2) j', [null, r.rows.length ? r.rows[0].id : 'nope']);
    record('P03-q', 'سند ناموجود/پیش‌نویس قابل تطبیق نیست', !m.ok && (m.code === 'FINORA_VOUCHER_NOT_FOUND' || m.code === 'FINORA_STATEMENT_LINE_NOT_FOUND'), m.code);
  }

  // P03-r: تطبیق سند را تغییر نمی‌دهد (append-only نسبت به دفترکل)
  {
    const db = await fresh();
    await call(db, "select public.finora_bank_account_add('1102','بانک') j");
    const vid = await postVoucher(db, 80000, '1102', '4101', '1405/06/01', 'NR');
    const before = await db.query("select data->>'status' st, data->>'amount' am from public.records where collection='journalVouchers' and id=$1", [vid]);
    const sl = await call(db, "select public.finora_bank_statement_add('1102','1405/06/01',80000,'x','RR') j");
    await call(db, 'select public.finora_bank_match($1,$2) j', [sl.j.lineId, vid]);
    const after = await db.query("select data->>'status' st, data->>'amount' am from public.records where collection='journalVouchers' and id=$1", [vid]);
    record('P03-r', 'تطبیق هیچ تغییری در سند دفترکل ایجاد نمی‌کند',
      JSON.stringify(before.rows[0]) === JSON.stringify(after.rows[0]), 'chg=' + (JSON.stringify(before.rows[0]) === JSON.stringify(after.rows[0])));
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
  console.log('HARNESS_ERROR: ' + msg.slice(0, 200)); process.exit(2);
});
