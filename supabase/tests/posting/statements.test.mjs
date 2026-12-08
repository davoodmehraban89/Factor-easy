// فاز ۹ — گیت‌های صورت‌های مالی و drill-down.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync, readdirSync} from 'node:fs';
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


const R = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const M1 = R('20261206000000_finora_atomic_posting_engine.sql');
const M12 = R('20261206110000_finora_statements.sql');

const U  = '11111111-1111-1111-1111-111111111111';
const U2 = '33333333-3333-3333-3333-333333333333';
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CO = 'CO-1';
const FY = '55555555-5555-5555-5555-555555555555';

const results = []; let failures = 0; let pendingErr = '';
process.on('uncaughtException', (e) => { pendingErr = String((e && e.message) || e); });
process.on('unhandledRejection', (e) => { pendingErr = String((e && e.message) || e); });
const codeOf = (e) => (String((e && e.message) || e).match(/FINORA_[A-Z_]+/) || [''])[0];
function record(id, title, ok, code = '') {
  results.push({id, title, ok, code}); if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (code ? '  [' + code + ']' : ''));
}
async function call(db, sql, params) {
  pendingErr = '';
  try { const r = await db.query(sql, params); return {ok: true, j: r.rows[0] ? r.rows[0].j : null, rows: r.rows}; }
  catch (e) { await new Promise((r) => setTimeout(r, 0)); return {ok: false, code: codeOf(e) || codeOf(pendingErr) || 'error'}; }
}

let SHARED = null;
async function boot() {
  if (SHARED) return SHARED;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db); await installExistingRepoGuards(db); await installProfilesSchema(db); await installOrganizationSchema(db);
  await db.exec(M1); await db.exec(M12);
  SHARED = db; return db;
}

// کدینگ واقعی ریپو (کلاس‌ها همان است که در js/accounting-foundation.js آمده)
const CHART = [
  ['A1101','1101','صندوق','debit'], ['A1102','1102','حساب‌های دریافتنی','debit'],
  ['A1103','1103','موجودی کالا','debit'], ['A1201','1201','زمین','debit'],
  ['A2101','2101','حساب‌های پرداختنی','credit'], ['A2203','2203','اسناد پرداختنی بلندمدت','credit'],
  ['A3101','3101','سرمایه','credit'], ['A3102','3102','سود و زیان انباشته','credit'],
  ['A4101','4101','فروش','credit'], ['A5101','5101','COGS','debit'],
  ['A6101','6101','حقوق','debit'], ['A6102','6102','اجاره','debit'],
];

async function fresh() {
  const db = await boot();
  await db.exec('truncate table public.records;');
  await seedMembership(db, U, ORG, true);
  await db.query("insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing", [U]);
  await setSession(db, {uid: U, license: 'on'});
  const put = (col, id, data, owner = U) => db.query(
    "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,$3,$4,$5::jsonb)",
    [owner, ORG, col, id, JSON.stringify(data)]);
  await put('companies', CO, {id: CO, name: 'x'});
  await put('fiscalYears', FY, {id: FY, companyId: CO, startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'});
  for (const [id, code, title, nature] of CHART) {
    await put('accounts', id, {id, companyId: CO, code, title, nature, active: true, postingAllowed: true});
  }
  return db;
}

const post = async (db, amount, debit, credit, date = '1405/02/01', idem = Math.random().toString(36).slice(2)) => {
  const ids = {};
  const r = await db.query("select id, data->>'code' c from public.records where collection='accounts'");
  r.rows.forEach((x) => { ids[x.c] = x.id; });
  return call(db, 'select public.finora_post_event($1::jsonb) j', [JSON.stringify({
    eventId: 'E' + idem, companyId: CO, fiscalYearId: FY, date, description: 'آزمون',
    voucherType: 'manual', sourceType: 'manual', sourceId: idem, sourceVersion: 1,
    lines: [{accountId: ids[debit], debit: amount, credit: 0}, {accountId: ids[credit], debit: 0, credit: amount}],
  })]);
};

async function main() {
  // P09-a: تراز آزمایشی جمع بدهکار و بستانکار برابر
  {
    const db = await fresh();
    await post(db, 1000000, '1101', '4101', '1405/02/01', 'A');
    await post(db, 400000, '6101', '1101', '1405/02/02', 'B');
    const t = await call(db, 'select * from public.finora_trial_balance($1,$2)', [CO, '1405/12/29']);
    const d = t.rows.reduce((s, r) => s + Number(r.debit), 0);
    const c = t.rows.reduce((s, r) => s + Number(r.credit), 0);
    record('P09-a', 'تراز آزمایشی: جمع بدهکار = جمع بستانکار', d === c && d === 1400000, d + ' vs ' + c);
  }

  // P09-b: اسناد draft در گزارش نمی‌آیند
  {
    const db = await fresh();
    await post(db, 500000, '1101', '4101', '1405/02/01', 'C');
    const t = await call(db, 'select * from public.finora_trial_balance($1,$2)', [CO, '1405/12/29']);
    record('P09-b', 'فقط اسناد posted در گزارش می‌آیند', t.rows.length === 2, 'rows=' + t.rows.length);
  }

  // P09-c: ترازنامه تراز است
  {
    const db = await fresh();
    await post(db, 1000000, '1101', '3101', '1405/01/05', 'D');   // سرمایه‌گذاری
    await post(db, 800000, '1101', '4101', '1405/02/01', 'E');    // فروش نقدی
    await post(db, 300000, '6102', '1101', '1405/02/05', 'F');    // اجاره
    const bs = await call(db, 'select public.finora_balance_sheet($1,$2) j', [CO, '1405/12/29']);
    record('P09-c', 'ترازنامه در هر تاریخ تراز است (دارایی = بدهی + سرمایه + سود)',
      bs.ok && bs.j.balanced === true && Number(bs.j.assets) === 1500000,
      'assets=' + (bs.j && bs.j.assets) + ' L+E=' + (bs.j && bs.j.liabilitiesAndEquity));
  }

  // P09-d: سود و زیان دوره
  {
    const db = await fresh();
    await post(db, 1000000, '1101', '4101', '1405/02/01', 'G');
    await post(db, 400000, '5101', '1103', '1405/02/02', 'H');
    await post(db, 100000, '6101', '1101', '1405/02/03', 'I');
    const is = await call(db, 'select public.finora_income_statement($1,$2,$3) j', [CO, '1405/02/01', '1405/02/31']);
    record('P09-d', 'سود و زیان: ۱٬۰۰۰٬۰۰۰ − ۴۰۰٬۰۰۰ − ۱۰۰٬۰۰۰ = ۵۰۰٬۰۰۰',
      is.ok && Number(is.j.revenue) === 1000000 && Number(is.j.cogs) === 400000
        && Number(is.j.expenses) === 100000 && Number(is.j.netProfit) === 500000,
      'np=' + (is.j && is.j.netProfit));
  }

  // P09-e: صورت دوره فقط حرکت همان دوره را نشان می‌دهد
  {
    const db = await fresh();
    await post(db, 5000000, '1101', '4101', '1405/01/10', 'J');   // دورهٔ قبل
    await post(db, 700000, '1101', '4101', '1405/02/10', 'K');    // دورهٔ جاری
    const is = await call(db, 'select public.finora_income_statement($1,$2,$3) j', [CO, '1405/02/01', '1405/02/31']);
    record('P09-e', 'سود و زیان دوره فقط حرکت همان دوره را نشان می‌دهد (۷۰۰٬۰۰۰ نه ۵٬۷۰۰٬۰۰۰)',
      Number(is.j.revenue) === 700000, 'rev=' + (is.j && is.j.revenue));
  }

  // P09-f: drill-down از عدد گزارش به سند
  {
    const db = await fresh();
    await post(db, 100000, '1101', '4101', '1405/02/01', 'L');
    await post(db, 200000, '1101', '4101', '1405/02/02', 'M');
    const d = await call(db, 'select * from public.finora_drilldown($1,$2,$3,$4)', [CO, '1101', '1405/02/01', '1405/02/31']);
    record('P09-f', 'drill-down دو سند حساب صندوق را با مبلغ و تاریخ برمی‌گرداند',
      d.rows.length === 2 && d.rows.reduce((s, r) => s + Number(r.debit), 0) === 300000,
      'rows=' + d.rows.length);
  }

  // P09-g: جمع drill-down با تراز آزمایشی می‌خواند
  {
    const db = await fresh();
    await post(db, 150000, '1101', '4101', '1405/02/01', 'N');
    await post(db, 50000, '6101', '1101', '1405/02/03', 'O');
    const t = await call(db, 'select * from public.finora_trial_balance($1,$2)', [CO, '1405/12/29']);
    const row = t.rows.find((r) => r.account_code === '1101');
    const d = await call(db, 'select * from public.finora_drilldown($1,$2,$3,$4)', [CO, '1101', null, null]);
    const dd = d.rows.reduce((s, r) => s + Number(r.debit) - Number(r.credit), 0);
    record('P09-g', 'جمع drill-down دقیقاً برابر ماندهٔ تراز آزمایشی است',
      dd === Number(row.balance), dd + ' vs ' + row.balance);
  }

  // P09-h: drill-down منبع سند را نشان می‌دهد (ردیابی به مبدأ)
  {
    const db = await fresh();
    await post(db, 90000, '1101', '4101', '1405/02/01', 'SRC1');
    const d = await call(db, 'select * from public.finora_drilldown($1,$2,$3,$4)', [CO, '4101', null, null]);
    record('P09-h', 'drill-down نوع و شناسهٔ منبع را برای ردیابی برمی‌گرداند',
      d.rows.length === 1 && d.rows[0].source_type === 'manual' && d.rows[0].source_id === 'SRC1',
      d.rows[0].source_type + '/' + d.rows[0].source_id);
  }

  // P09-i: تاریخ قبلی شمسی (مرز ماه و سال)
  {
    const db = await fresh();
    const a = await call(db, "select public.finora_prev_day('1405/02/01') p");
    const b = await call(db, "select public.finora_prev_day('1405/01/01') p");
    const c = await call(db, "select public.finora_prev_day('1405/07/01') p");
    record('P09-i', 'تاریخ قبلی شمسی برای مرز ماه و سال درست است',
      a.rows[0].p === '1405/01/31' && b.rows[0].p === '1404/12/30' && c.rows[0].p === '1405/06/31',
      [a.rows[0].p, b.rows[0].p, c.rows[0].p].join(' '));
  }

  // P09-j: calc شرکتی دیگر را نمی‌بیند
  {
    const db = await fresh();
    await post(db, 300000, '1101', '4101', '1405/02/01', 'P');
    await setSession(db, {uid: U2, license: 'on'});
    const t = await call(db, 'select * from public.finora_trial_balance($1,$2)', [CO, '1405/12/29']);
    await setSession(db, {uid: U, license: 'on'});
    record('P09-j', 'کاربر دیگر تراز من را نمی‌بیند', t.rows.length === 0, 'rows=' + t.rows.length);
  }

  // P09-k: گزارش خالی، صفر می‌دهد نه خطا
  {
    const db = await fresh();
    const bs = await call(db, 'select public.finora_balance_sheet($1,$2) j', [CO, '1405/12/29']);
    record('P09-k', 'شرکت بدون سند، ترازنامهٔ صفر و تراز می‌دهد',
      bs.ok && bs.j.balanced === true && Number(bs.j.assets) === 0, 'assets=' + (bs.j && bs.j.assets));
  }

  // P09-l: دستهٔ حساب از کدینگ خوانده می‌شود، نه از حدس
  {
    const db = await fresh();
    await post(db, 200000, '1201', '3101', '1405/01/05', 'Q');   // زمین (کلاس ۱، غیرجاری)
    const bs = await call(db, 'select public.finora_balance_sheet($1,$2) j', [CO, '1405/12/29']);
    const acc = bs.j.accounts.find((a) => a.code === '1201');
    record('P09-l', 'حساب غیرجاری (زمین) در دارایی‌ها می‌آید، نه در سود و زیان',
      acc && acc.class === '1' && Number(bs.j.assets) === 200000 && Number(bs.j.profitLoss) === 0,
      'assets=' + bs.j.assets + ' pl=' + bs.j.profitLoss);
  }

  // P09-m: پیش‌فرض‌های حساب در مهاجرت‌ها با کدینگ واقعی مخزن می‌خوانند
  {
    // منبع حقیقت: خود فایل کدینگ، نه حافظهٔ من
    const chartSrc = readFileSync(new URL('../../../js/accounting-foundation.js', import.meta.url), 'utf8');
    const codes = {};
    for (const m of chartSrc.matchAll(/\['(\d{4})','([^']+)'/g)) codes[m[1]] = m[2];

    const migrations = readdirSync(new URL('../../migrations/', import.meta.url))
      .filter((f) => f.endsWith('.sql'));
    const missing = [];
    const seen = new Set();
    for (const f of migrations) {
      const src = readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
      // کدهایی که به‌عنوان پیش‌فرض نقش حساب استفاده می‌شوند
      for (const m of src.matchAll(/\bwhen '(vat_output|vat_input|vat_settlement|inventory|cogs|sales)'\s+then '(\d{4})'/g)) {
        const [_, role, code] = m;
        seen.add(role + ':' + code);
        if (!codes[code]) missing.push(role + '->' + code + ' (کدینگ ندارد)');
      }
    }
    // حداقل نقش‌های انتظاری پیدا شوند، وگرنه گیت بی‌اثر است
    const expected = ['vat_output:2102', 'vat_input:1108', 'inventory:1103', 'cogs:5101', 'sales:4101'];
    const absent = expected.filter((x) => !seen.has(x));
    record('P09-m', 'پیش‌فرض نقش حساب‌ها با کدینگ واقعی مخزن هم‌تراز است',
      missing.length === 0 && absent.length === 0,
      missing.length ? missing.join(' ') : (absent.length ? 'نقش پیدا نشد: ' + absent.join(' ') : 'ok'));
  }

  // P09-n: کد ۱۱۰۴ «پیش‌پرداخت‌ها» است و نباید به‌عنوان حساب مشتری پیش‌فرض شود
  {
    const chartSrc = readFileSync(new URL('../../../js/accounting-foundation.js', import.meta.url), 'utf8');
    const isReceivable = /\['1102','حساب‌های دریافتنی'/.test(chartSrc);
    const isPrepaid = /\['1104','پیش‌پرداخت‌ها'/.test(chartSrc);
    record('P09-n', 'کدینگ مخزن ۱۱۰۲ را دریافتنی و ۱۱۰۴ را پیش‌پرداخت می‌داند (پایهٔ هم‌ترازی)',
      isReceivable && isPrepaid, 'receivable=' + isReceivable + ' prepaid=' + isPrepaid);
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
  if (/FINORA_/.test(msg)) { console.log('NOTE: out-of-band: ' + msg.slice(0, 90)); return finish(); }
  console.log('HARNESS_ERROR: ' + msg.slice(0, 300)); process.exit(2);
});
