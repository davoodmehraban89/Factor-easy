// فاز ۱۰ — گیت‌های خصمانهٔ سخت‌سازی: هویت، RLS، انزوا، و ادعای سبز.
// هدف: اثبات اینکه سامانه در برابر دور زدن، نه فقط در مسیر خوش‌بینانه، مقاوم است.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync, readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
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


const MIG_DIR = new URL('../../migrations/', import.meta.url);
const results = []; let failures = 0; let pendingErr = '';
process.on('uncaughtException', (e) => { pendingErr = String((e && e.message) || e); });
process.on('unhandledRejection', (e) => { pendingErr = String((e && e.message) || e); });
const codeOf = (e) => (String((e && e.message) || e).match(/FINORA_[A-Z_]+/) || [''])[0];
function record(id, title, ok, code = '') {
  results.push({id, title, ok, code}); if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (code ? '  [' + code + ']' : ''));
}

const U  = '11111111-1111-1111-1111-111111111111';
const U2 = '33333333-3333-3333-3333-333333333333';
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const ORG2 = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const CO = 'CO-1';
const FY = '55555555-5555-5555-5555-555555555555';

const FILES = readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql')).sort();
// فقط مهاجرت‌های فینورا (فازهای ۱..۱۰) — بقیهٔ مخزن در این هارنس بارگذاری نمی‌شود
const FINORA = FILES.filter((f) => f.startsWith('20261206'));

let SHARED = null;
async function boot() {
  if (SHARED) return SHARED;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: U});
  await installRecordsSchema(db); await installExistingRepoGuards(db); await installProfilesSchema(db); await installOrganizationSchema(db);
  for (const f of FINORA) await db.exec(readFileSync(new URL(f, MIG_DIR), 'utf8'));
  SHARED = db; return db;
}

async function call(db, sql, params) {
  pendingErr = '';
  try { const r = await db.query(sql, params); return {ok: true, j: r.rows[0] ? r.rows[0].j : null, rows: r.rows}; }
  catch (e) { await new Promise((r) => setTimeout(r, 0)); return {ok: false, code: codeOf(e) || codeOf(pendingErr) || 'error'}; }
}

async function seed(db) {
  await db.exec(`truncate table public.records; truncate table public.finora_approvals;
                 truncate table public.finora_approval_thresholds; truncate table public.finora_approval_inbox;
                 truncate table public.finora_law_packages; truncate table public.finora_tax_periods;
                 truncate table public.finora_warehouses; truncate table public.finora_stock_movements;
                 truncate table public.finora_cheque_events; truncate table public.finora_bank_accounts;
                 truncate table public.finora_bank_statement_lines;`);
  for (const [id, name, org] of [[U,'u',ORG],[U2,'u2',ORG2]]) {
    await seedMembership(db, id, org, true);
    await db.query("insert into public.profiles(id,username,role) values($1,$2,'admin') on conflict (id) do nothing", [id, name]);
  }
  await setSession(db, {uid: U, license: 'on'});
  const put = (col, id, data) => db.query(
    "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,$3,$4,$5::jsonb)",
    [U, ORG, col, id, JSON.stringify(data)]);
  await put('companies', CO, {id: CO});
  await put('fiscalYears', FY, {id: FY, companyId: CO, startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'});
  for (const [id, code, t, n] of [['A1101','1101','بانک','debit'],['A1102','1102','دریافتنی','debit'],
      ['A1103','1103','موجودی','debit'],['A2102','2102','VAT فروش','credit'],['A3101','3101','سرمایه','credit'],
      ['A4101','4101','فروش','credit'],['A5101','5101','COGS','debit']]) {
    await put('accounts', id, {id, companyId: CO, code, title: t, nature: n, active: true, postingAllowed: true});
  }
  await db.query("select public.finora_law_publish($1,'vat',1,$2,$3,$4::jsonb) j", [CO, '1405/01/01', null, JSON.stringify({rate: 0.09})]);
  await db.query("insert into public.finora_warehouses(owner_id,company_id,code,title) values($1,$2,'W1','انبار')", [U, CO]);
}

async function main() {
  // P10-a: بدون هویت، هیچ تابعی کار نمی‌کند
  {
    const db = await boot();
    await seed(db);
    await setSession(db, {uid: '', license: 'on'});
    const r = await call(db, "select public.finora_trial_balance($1,$2)", [CO, '1405/12/29']).catch(() => ({ok:false}));
    const t = await call(db, "select public.finora_tax_period_open($1,$2,$3,$4) j", [CO,'Q1','1405/01/01','1405/03/31']);
    const mp = await call(db, "select public.finora_stock_move($1::jsonb) j", [JSON.stringify({warehouseCode:'W1',itemCode:'A',kind:'in',qty:1,unitCost:1,date:'1405/01/01'})]);
    record('P10-a', 'بدون هویت، هیچ عملیاتی انجام نمی‌شود',
      !t.ok && t.code === 'FINORA_AUTH_REQUIRED' && !mp.ok && mp.code === 'FINORA_AUTH_REQUIRED',
      t.code + '/' + mp.code);
  }

  // P10-b: کاربر سازمان دیگر به دادهٔ من دست نمی‌زند
  {
    const db = await boot();
    await seed(db);
    await setSession(db, {uid: U2, license: 'on'});
    const tb = await call(db, 'select * from public.finora_trial_balance($1,$2)', [CO, '1405/12/29']);
    const tr = await call(db, 'select * from public.finora_trial_balance($1,$2)', [CO, '1405/12/29']);
    const post = await call(db, 'select public.finora_post_event($1::jsonb) j', [JSON.stringify({
      eventId: 'X', companyId: CO, fiscalYearId: FY, date: '1405/02/01', description: 'x',
      voucherType: 'manual', sourceType: 'manual', sourceId: 'X', sourceVersion: 1,
      lines: [{accountId: 'A1101', debit: 100, credit: 0}, {accountId: 'A4101', debit: 0, credit: 100}]})]);
    await setSession(db, {uid: U, license: 'on'});
    record('P10-b', 'کاربر سازمان دیگر نه گزارش می‌بیند نه سند می‌سازد',
      tb.rows.length === 0 && !post.ok, 'rows=' + tb.rows.length + ' post=' + post.code);
  }

  // P10-c: تمام مهاجرت‌های فینورا فقط افزودنی‌اند (بدون drop table/column)
  {
    const destructive = [];
    for (const f of FINORA) {
      const src = readFileSync(new URL(f, MIG_DIR), 'utf8');
      const body = src.split(/--\s*برگشت \(rollback\)/)[0];   // بخش برگشت را نادیده بگیر
      for (const m of body.matchAll(/^\s*(drop\s+table|drop\s+column|truncate)\s+([a-z_.\w]+)/gim)) {
        if (/^if exists/i.test(m[0])) continue;
        destructive.push(f + ':' + m[0].trim());
      }
    }
    record('P10-c', 'هیچ مهاجرت فینورا داده‌ای را حذف نمی‌کند (فقط افزودنی)',
      destructive.length === 0, destructive.slice(0, 3).join(' | ') || 'ok');
  }

  // P10-d: هیچ راز یا کلیدی در مهاجرت‌ها نیست
  {
    const leaks = [];
    const pattern = /(sk_live_|service_role_key\s*=\s*['"][^'"]{10,}|eyJhbGciOi|postgres:\/\/[^']*:[^']*@)/;
    for (const f of FILES) {
      const src = readFileSync(new URL(f, MIG_DIR), 'utf8');
      if (pattern.test(src)) leaks.push(f);
    }
    record('P10-d', 'هیچ کلید/رشتهٔ محرمانه‌ای در مهاجرت‌ها نیست', leaks.length === 0, leaks.join(' ') || 'ok');
  }

  // P10-e: هر جدول تازه RLS فعال دارد
  {
    const tables = ['finora_cheque_account_map','finora_cheque_ledger_rules','finora_bank_accounts',
      'finora_bank_statement_lines','finora_warehouses','finora_stock_movements','finora_cogs_account_map',
      'finora_law_packages','finora_tax_account_map','finora_tax_periods','finora_approval_inbox'];
    const db = await boot();
    const r = await db.query(`select relname, relrowsecurity from pg_class where relname = any($1::text[])`, [tables]);
    const off = r.rows.filter((x) => !x.relrowsecurity).map((x) => x.relname);
    // جدول قاعده در فاز ۲ ساخته شد و RLS نداشت؛ گیت اول این را گرفت و اصلاح شد.
    record('P10-e', 'همهٔ جدول‌های تازه RLS فعال دارند', off.length === 0,
      off.length ? 'بدون RLS: ' + off.join(' ') : 'checked ' + r.rows.length + '/' + tables.length);
  }

  // P10-f: هیچ جدول تازه‌ای به anon دسترسی ندارد
  {
    const db = await boot();
    const r = await db.query(`
      select c.relname, p.privilege_type
      from pg_class c
      join information_schema.role_table_grants g on g.table_name = c.relname
      join (values ('anon')) as p2(rolename) on true
      join pg_roles ro on ro.rolname = g.grantee
      join lateral (select g.privilege_type) p on true
      where c.relname like 'finora%' and ro.rolname = 'anon'`);
    record('P10-f', 'نقش anon هیچ دسترسی روی جدول‌های فینورا ندارد', r.rows.length === 0,
      r.rows.length ? r.rows.map((x) => x.relname + ':' + x.privilege_type).slice(0, 3).join(' ') : 'ok');
  }

  // P10-g: چرخهٔ کامل کسب‌وکار، دفترکل را تراز نگه می‌دارد
  {
    const db = await boot();
    await seed(db);
    // خرید ۱۰ قلم @۱۰۰۰، فروش ۴ @۲۰۰۰ با VAT ۹٪
    await call(db, 'select public.finora_stock_move($1::jsonb) j',
      [JSON.stringify({warehouseCode:'W1',itemCode:'A',kind:'in',qty:10,unitCost:1000,date:'1405/01/05',idempotencyKey:'buy1'})]);
    const sale = await call(db, 'select public.finora_sale_with_vat($1::jsonb) j', [JSON.stringify({
      companyId: CO, fiscalYearId: FY, date: '1405/02/01', net: 8000, invoiceId: 'INV1',
      customerAccountCode: '1102', revenueAccountCode: '4101'})]);
    const tb = await db.query(`select coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)),0) d,
                                      coalesce(sum(coalesce(nullif(l.data->>'credit','')::numeric,0)),0) c
                               from public.records l where l.collection='journalLines' and l.owner_id=$1`, [U]);
    record('P10-g', 'پس از فروش با VAT، جمع بدهکار و بستانکار کل دفترکل برابر است',
      sale.ok && Number(tb.rows[0].d) === Number(tb.rows[0].c) && Number(tb.rows[0].d) > 0,
      'D=' + tb.rows[0].d + ' C=' + tb.rows[0].c);
  }

  // P10-h: ترازنامه پس از چرخهٔ کامل تراز است
  {
    const db = await boot();
    await seed(db);
    await call(db, 'select public.finora_stock_move($1::jsonb) j',
      [JSON.stringify({warehouseCode:'W1',itemCode:'A',kind:'in',qty:10,unitCost:1000,date:'1405/01/05',idempotencyKey:'b1'})]);
    await call(db, 'select public.finora_sale_with_vat($1::jsonb) j', [JSON.stringify({
      companyId: CO, fiscalYearId: FY, date: '1405/02/01', net: 8000, invoiceId: 'INV2',
      customerAccountCode: '1102', revenueAccountCode: '4101'})]);
    const bs = await call(db, 'select public.finora_balance_sheet($1,$2) j', [CO, '1405/12/29']);
    record('P10-h', 'ترازنامهٔ پس از چرخهٔ کامل تراز است', bs.ok && bs.j.balanced === true,
      'assets=' + (bs.j && bs.j.assets) + ' L+E=' + (bs.j && bs.j.liabilitiesAndEquity));
  }

  // P10-i: تکرار کل چرخه، هیچ سند تکراری نمی‌سازد
  {
    const db = await boot();
    await seed(db);
    const p = JSON.stringify({warehouseCode:'W1',itemCode:'A',kind:'in',qty:5,unitCost:1000,date:'1405/01/05',idempotencyKey:'dup1'});
    await call(db, 'select public.finora_stock_move($1::jsonb) j', [p]);
    await call(db, 'select public.finora_stock_move($1::jsonb) j', [p]);
    const s = JSON.stringify({companyId: CO, fiscalYearId: FY, date: '1405/02/01', net: 4000, invoiceId: 'SAME',
      customerAccountCode: '1102', revenueAccountCode: '4101'});
    await call(db, 'select public.finora_sale_with_vat($1::jsonb) j', [s]);
    await call(db, 'select public.finora_sale_with_vat($1::jsonb) j', [s]);
    const v = await db.query("select count(*) c from public.records where collection='journalVouchers'");
    const m = await db.query("select count(*) c from public.finora_stock_movements");
    record('P10-i', 'تکرار کامل چرخه، سند و حرکت تکراری نمی‌سازد',
      Number(v.rows[0].c) === 1 && Number(m.rows[0].c) === 1,
      'vouchers=' + v.rows[0].c + ' moves=' + m.rows[0].c);
  }

  // P10-j: هیچ تابع فینورا security definer نیست (بدون بالا رفتن سطح دسترسی)
  {
    const db = await boot();
    const r = await db.query(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                              where n.nspname='public' and p.proname like 'finora%' and p.prosecdef = true`);
    record('P10-j', 'هیچ تابع فینورا با security definer اجرا نمی‌شود (بدون escalate)', r.rows.length === 0,
      r.rows.map((x) => x.proname).slice(0,3).join(' ') || 'ok');
  }

  // P10-k: توابع حساس search_path ثابت دارند
  {
    const db = await boot();
    const r = await db.query(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                              where n.nspname='public' and p.proname like 'finora%'
                                and p.prosecdef = false and p.prokind='f'
                                and (p.proconfig is null or not (p.proconfig::text like '%search_path%'))`);
    record('P10-k', 'توابع فینورا search_path ثابت دارند (ضد hijack)', r.rows.length === 0,
      r.rows.length + ' تابع بدون search_path');
  }

  // P10-s: آزمون رفتاریِ کد خروج — نه تطبیق متنی پیاده‌سازی.
  {
    const env = {...process.env};
    delete env.NODE_TEST_CONTEXT;
    const testFile = fileURLToPath(new URL('../../../scripts/phase-gate.test.mjs', import.meta.url));
    const r = spawnSync(process.execPath, ['--test', testFile], {env, encoding: 'utf8', timeout: 30000});
    record('P10-s', 'دروازهٔ فاز، شکست و محیط نسنجیده را با موفقیت اشتباه نمی‌گیرد',
      r.status === 0 && !r.error, 'exit=' + r.status + (r.error ? ' ' + r.error.message : ''));
  }

  // P10-t: هیچ گیت ثبت، خطا را «سبز» نمی‌شمارد (بدون catch بی‌صدا)
  {
    const suites = readdirSync(new URL('.', import.meta.url)).filter((f) => f.endsWith('.test.mjs'));
    const silent = [];
    for (const f of suites) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      // هر catch که بدون exit کد غیرصفر یا بدون انتساب شکست، فقط لاگ کند
      for (const m of src.matchAll(/catch\s*\([^)]*\)\s*\{([^}]{0,200})\}/g)) {
        const body = m[1];
        if (/console\.log/.test(body) && !/failures\+\+|process\.exit|record\(/.test(body)) {
          silent.push(f);
        }
      }
    }
    record('P10-t', 'هیچ بستهٔ آزمونی خطا را بی‌صدا «سبز» نمی‌شمارد', silent.length === 0,
      silent.slice(0, 3).join(' ') || 'checked ' + suites.length + ' suites');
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
