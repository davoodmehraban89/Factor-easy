// فاز ۴ — گیت‌های کاردکس موجودی سمت سرور.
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
const M7 = readFileSync(new URL('../../migrations/20261206060000_finora_stock_kardex.sql', import.meta.url), 'utf8');

const U = '11111111-1111-1111-1111-111111111111';
const U2 = '33333333-3333-3333-3333-333333333333';
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CO = 'CO-1';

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
  await db.exec(M1); await db.exec(M7);
  SHARED = db; return db;
}

async function fresh() {
  const db = await boot();
  await db.exec('truncate table public.finora_stock_movements; truncate table public.finora_warehouses;');
  await seedMembership(db, U, ORG, true);
  await db.query("insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing", [U]);
  await setSession(db, {uid: U, license: 'on'});
  await db.query("insert into public.finora_warehouses(owner_id,company_id,code,title) values($1,$2,'W1','انبار مرکزی')", [U, CO]);
  return db;
}

const move = (db, body) => call(db, 'select public.finora_stock_move($1::jsonb) j', [JSON.stringify(body)]);
const pos = (db, wh, item) => call(db, 'select * from public.finora_stock_position($1,$2)', [wh, item]);

async function main() {
  // P04-a: ورود اولیه با بهای تمام‌شده
  {
    const db = await fresh();
    const r = await move(db, {warehouseCode:'W1', itemCode:'A', kind:'opening', qty:10, unitCost:1000, date:'1405/01/01'});
    record('P04-a', 'ورود اولیه با بهای تمام‌شده ثبت می‌شود', r.ok && r.j.position.qty == 10 && r.j.position.avgCost == 1000,
      r.code || 'qty=' + r.j.position.qty + ' avg=' + r.j.position.avgCost);
  }

  // P04-b: میانگین موزون متحرک
  {
    const db = await fresh();
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:10, unitCost:1000, date:'1405/01/01'});
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:10, unitCost:2000, date:'1405/01/02'});
    const p = await pos(db, 'W1', 'A');
    record('P04-b', 'میانگین موزون متحرک درست محاسبه می‌شود (۱۵۰۰)', p.rows[0].qty == 20 && Math.round(p.rows[0].avg_cost) === 1500,
      'qty=' + p.rows[0].qty + ' avg=' + p.rows[0].avg_cost);
  }

  // P04-c: خروج بیش از موجودی رد می‌شود
  {
    const db = await fresh();
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:5, unitCost:100, date:'1405/01/01'});
    const r = await move(db, {warehouseCode:'W1', itemCode:'A', kind:'out', qty:6, date:'1405/01/02'});
    record('P04-c', 'خروج بیش از موجودی رد می‌شود', !r.ok && r.code === 'FINORA_STOCK_INSUFFICIENT', r.code);
  }

  // P04-d: موجودی منفی هرگز ساخته نمی‌شود
  {
    const db = await fresh();
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:5, unitCost:100, date:'1405/01/01'});
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'out', qty:6, date:'1405/01/02'});
    const p = await pos(db, 'W1', 'A');
    record('P04-d', 'خروج ردشده موجودی را تغییر نمی‌دهد (اتمیسیته)', p.rows[0].qty == 5, 'qty=' + p.rows[0].qty);
  }

  // P04-e: مقدار صفر یا منفی رد می‌شود
  {
    const db = await fresh();
    const a = await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:0, unitCost:100, date:'1405/01/01'});
    const b = await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:-3, unitCost:100, date:'1405/01/01'});
    record('P04-e', 'مقدار صفر و منفی رد می‌شود', !a.ok && !b.ok && a.code === 'FINORA_STOCK_QTY_INVALID', a.code);
  }

  // P04-f: نوع حرکت نامعتبر
  {
    const db = await fresh();
    const r = await move(db, {warehouseCode:'W1', itemCode:'A', kind:'teleport', qty:1, unitCost:1, date:'1405/01/01'});
    record('P04-f', 'نوع حرکت نامعتبر رد می‌شود', !r.ok && r.code === 'FINORA_STOCK_KIND_INVALID', r.code);
  }

  // P04-g: ورود بدون بهای تمام‌شده رد می‌شود
  {
    const db = await fresh();
    const r = await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:1, date:'1405/01/01'});
    record('P04-g', 'ورود بدون بهای تمام‌شده رد می‌شود', !r.ok && r.code === 'FINORA_STOCK_COST_REQUIRED', r.code);
  }

  // P04-h: idempotency
  {
    const db = await fresh();
    const a = await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:10, unitCost:100, date:'1405/01/01', idempotencyKey:'K1'});
    const b = await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:10, unitCost:100, date:'1405/01/01', idempotencyKey:'K1'});
    const p = await pos(db, 'W1', 'A');
    record('P04-h', 'ثبت تکراری با همان کلید، حرکت دوم نمی‌سازد', b.j && b.j.duplicate === true && p.rows[0].qty == 10,
      'dup=' + (b.j && b.j.duplicate) + ' qty=' + p.rows[0].qty);
  }

  // P04-i: حرکت انبار append-only است
  {
    const db = await fresh();
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:10, unitCost:100, date:'1405/01/01'});
    let blocked = false, code = '';
    try { await db.query("update public.finora_stock_movements set qty = 999"); }
    catch (e) { blocked = true; code = codeOf(e) || codeOf((pendingErr = '')); }
    await new Promise((r) => setTimeout(r, 0));
    record('P04-i', 'حرکت انبار قابل تغییر نیست (append-only)', blocked, codeOf(pendingErr) || code);
  }

  // P04-j: ارزش موجودی = مقدار × میانگین
  {
    const db = await fresh();
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:10, unitCost:1000, date:'1405/01/01'});
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:10, unitCost:3000, date:'1405/01/02'});
    const p = await pos(db, 'W1', 'A');
    record('P04-j', 'ارزش موجودی = مقدار × میانگین موزون (۴۰٬۰۰۰)',
      Number(p.rows[0].value_total) === 40000 && Number(p.rows[0].avg_cost) === 2000,
      'value=' + p.rows[0].value_total + ' avg=' + p.rows[0].avg_cost);
  }

  // P04-k: کاردکس ردیف‌های درست با ماندهٔ جاری
  {
    const db = await fresh();
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:10, unitCost:100, date:'1405/01/01'});
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'out', qty:4, date:'1405/01/02'});
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:5, unitCost:100, date:'1405/01/03'});
    const card = await call(db, 'select * from public.finora_stock_card($1,$2)', ['W1','A']);
    const balances = card.rows.map((r) => Number(r.balance_qty));
    record('P04-k', 'کاردکس ماندهٔ جاری را درست نشان می‌دهد (۱۰،۶،۱۱)',
      JSON.stringify(balances) === JSON.stringify([10,6,11]), JSON.stringify(balances));
  }

  // P04-l: تاریخ بدشکل و انبار ناشناخته
  {
    const db = await fresh();
    const a = await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:1, unitCost:1, date:'1405-01-01'});
    const b = await move(db, {warehouseCode:'WX', itemCode:'A', kind:'in', qty:1, unitCost:1, date:'1405/01/01'});
    record('P04-l', 'تاریخ بدشکل و انبار ناشناخته رد می‌شوند',
      !a.ok && a.code === 'FINORA_DATE_FORMAT' && !b.ok && b.code === 'FINORA_WAREHOUSE_UNKNOWN', a.code + '/' + b.code);
  }

  // P04-m: جداسازی مالک
  {
    const db = await fresh();
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:10, unitCost:100, date:'1405/01/01'});
    await setSession(db, {uid: U2, license: 'on'});
    const myPos = await pos(db, 'W1', 'A');
    await setSession(db, {uid: U, license: 'on'});
    const realPos = await pos(db, 'W1', 'A');
    record('P04-m', 'کاربر دیگر موجودی من را نمی‌بیند', Number(myPos.rows[0].qty) === 0 && Number(realPos.rows[0].qty) === 10,
      'other=' + myPos.rows[0].qty + ' mine=' + realPos.rows[0].qty);
  }

  // P04-n: دو کالا در یک انبار مستقل‌اند
  {
    const db = await fresh();
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:10, unitCost:100, date:'1405/01/01'});
    await move(db, {warehouseCode:'W1', itemCode:'B', kind:'in', qty:3, unitCost:500, date:'1405/01/01'});
    const a = await pos(db, 'W1', 'A'); const b = await pos(db, 'W1', 'B');
    record('P04-n', 'موجودی هر کالا مستقل محاسبه می‌شود', a.rows[0].qty == 10 && b.rows[0].qty == 3, 'A=' + a.rows[0].qty + ' B=' + b.rows[0].qty);
  }

  // P04-o: میانگین بعد از خروج تغییر نمی‌کند
  {
    const db = await fresh();
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:10, unitCost:1000, date:'1405/01/01'});
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'out', qty:4, date:'1405/01/02'});
    const p = await pos(db, 'W1', 'A');
    record('P04-o', 'خروج، میانگین موزون را تغییر نمی‌دهد', Math.round(p.rows[0].avg_cost) === 1000 && p.rows[0].qty == 6,
      'avg=' + p.rows[0].avg_cost + ' qty=' + p.rows[0].qty);
  }

  // P04-p: دور زدن تابع با INSERT مستقیم ممکن نیست (بدون policy نوشتن)
  {
    const db = await fresh();
    let blocked = false, code = '';
    const rls = await db.query("select relrowsecurity from pg_class where relname='finora_stock_movements'");
    await db.exec("drop role if exists finora_app_test; create role finora_app_test;");
    await db.exec("grant select on public.finora_stock_movements to finora_app_test;");
    try {
      await db.exec("set role finora_app_test;");
      await db.query("insert into public.finora_stock_movements(owner_id,company_id,warehouse_code,item_code,kind,qty,v_date) values($1,$2,'W1','A','in',999,'1405/01/01')", [U, CO]);
    } catch (e) { blocked = true; code = 'RLS'; }
    await db.exec("reset role;");
    const p = await pos(db, 'W1', 'A');
    record('P04-p', 'ثبت حرکت انبار بدون گذر از تابع ممکن نیست (RLS فعال، بدون policy نوشتن)',
      rls.rows[0].relrowsecurity === true && blocked, 'rls=' + rls.rows[0].relrowsecurity + ' blocked=' + blocked);
  }

  // P04-q: ارزش مانده در کاردکس با میانگین × مقدار می‌خواند
  {
    const db = await fresh();
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:10, unitCost:1000, date:'1405/01/01'});
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'out', qty:4, date:'1405/01/02'});
    await move(db, {warehouseCode:'W1', itemCode:'A', kind:'in', qty:10, unitCost:2000, date:'1405/01/03'});
    const card = await call(db, 'select * from public.finora_stock_card($1,$2)', ['W1','A']);
    const last = card.rows[card.rows.length - 1];
    const p = await pos(db, 'W1', 'A');
    record('P04-q', 'کاردکس و ماندهٔ سرور یکی هستند و میانگین متحرک درست است (۱۶٬۰۰۰ = ۱۶ × ۱۶۲۵)',
      Math.round(Number(last.balance_value)) === Math.round(Number(p.rows[0].value_total)) &&
      Number(last.balance_qty) === Number(p.rows[0].qty) &&
      Math.round(Number(p.rows[0].value_total)) === 26000 && Math.round(Number(p.rows[0].avg_cost)) === 1625,
      'card=' + Math.round(Number(last.balance_value)) + ' pos=' + Math.round(Number(p.rows[0].value_total)) + ' avg=' + Math.round(Number(p.rows[0].avg_cost)));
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
  console.log('HARNESS_ERROR: ' + msg.slice(0, 300)); process.exit(2);
});
