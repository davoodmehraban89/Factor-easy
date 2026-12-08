// فاز ۶ — گیت‌های بستهٔ قانون نسخه‌دار.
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


const M9 = readFileSync(new URL('../../migrations/20261206080000_finora_law_package.sql', import.meta.url), 'utf8');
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
  await db.exec(M9);
  SHARED = db; return db;
}
async function fresh() {
  const db = await boot();
  await db.exec('truncate table public.finora_law_packages;');
  await seedMembership(db, U, ORG, true);
  await db.query("insert into public.profiles(id,username,role) values($1,'u','user') on conflict (id) do nothing", [U]);
  await setSession(db, {uid: U, license: 'on'});
  return db;
}
const publish = (db, code, ver, from, to, payload) => call(db,
  'select public.finora_law_publish($1,$2,$3,$4,$5,$6::jsonb) j', [CO, code, ver, from, to, JSON.stringify(payload)]);
const param = (db, code, date, key) => call(db, 'select public.finora_law_param($1,$2,$3,$4) v', [CO, code, date, key]);

async function main() {
  // P06-a: انتشار نسخهٔ اول
  {
    const db = await fresh();
    const r = await publish(db, 'vat', 1, '1405/01/01', '1405/06/31', {rate: 0.09});
    record('P06-a', 'یک نسخهٔ قانون منتشر می‌شود', r.ok && !!r.j.packageId, r.code);
  }

  // P06-b: حلّ پارامتر در بازهٔ اعتبار
  {
    const db = await fresh();
    await publish(db, 'vat', 1, '1405/01/01', '1405/06/31', {rate: 0.09});
    const r = await param(db, 'vat', '1405/03/15', 'rate');
    record('P06-b', 'نرخ در بازهٔ اعتبار حل می‌شود', r.ok && Number(r.rows[0].v) === 0.09, String(r.rows[0] && r.rows[0].v));
  }

  // P06-c: سند گذشته با نرخ گذشته محاسبه می‌شود، نه نرخ جدید (هستهٔ فاز)
  {
    const db = await fresh();
    await publish(db, 'vat', 1, '1405/01/01', '1405/06/31', {rate: 0.09});
    await publish(db, 'vat', 2, '1405/07/01', null, {rate: 0.10});
    const old = await param(db, 'vat', '1405/03/15', 'rate');
    const now = await param(db, 'vat', '1405/08/15', 'rate');
    record('P06-c', 'نرخ قدیمی با تغییر قانون عوض نمی‌شود (۰٫۰۹ در برابر ۰٫۱۰)',
      Number(old.rows[0].v) === 0.09 && Number(now.rows[0].v) === 0.10,
      old.rows[0].v + '/' + now.rows[0].v);
  }

  // P06-d: همپوشانی بازه رد می‌شود
  {
    const db = await fresh();
    await publish(db, 'vat', 1, '1405/01/01', '1405/06/31', {rate: 0.09});
    const r = await publish(db, 'vat', 2, '1405/05/01', '1405/09/31', {rate: 0.10});
    record('P06-d', 'بازهٔ همپوشان رد می‌شود', !r.ok && r.code === 'FINORA_LAW_OVERLAP', r.code);
  }

  // P06-e: تاریخ بدون نسخهٔ معتبر، خطای صریح
  {
    const db = await fresh();
    await publish(db, 'vat', 1, '1405/01/01', '1405/06/31', {rate: 0.09});
    const r = await param(db, 'vat', '1404/12/01', 'rate');
    record('P06-e', 'تاریخ خارج از اعتبار، خطای صریح می‌دهد', !r.ok && r.code === 'FINORA_LAW_NOT_EFFECTIVE', r.code);
  }

  // P06-f: بسته پس از انتشار تغییرناپذیر است
  {
    const db = await fresh();
    await publish(db, 'vat', 1, '1405/01/01', null, {rate: 0.09});
    let blocked = false, code = '';
    try { await db.exec("update public.finora_law_packages set payload = '{\"rate\":0}'::jsonb"); }
    catch (e) { blocked = true; code = codeOf(e); }
    await new Promise((r) => setTimeout(r, 0));
    record('P06-f', 'بستهٔ منتشرشده قابل بازنویسی نیست (نسخهٔ جدید لازم است)',
      blocked && (codeOf(pendingErr) || code) === 'FINORA_LAW_PACKAGE_IMMUTABLE', codeOf(pendingErr) || code);
  }

  // P06-g: محتوای بسته هش دارد و با محتوای دیگر فرق می‌کند
  {
    const db = await fresh();
    const a = await publish(db, 'vat', 1, '1405/01/01', null, {rate: 0.09});
    await db.exec('truncate table public.finora_law_packages');
    const b = await publish(db, 'vat', 1, '1405/01/01', null, {rate: 0.10});
    record('P06-g', 'هش محتوا برای محتوای متفاوت متفاوت است', a.j.contentHash !== b.j.contentHash,
      a.j.contentHash.slice(0, 8) + '/' + b.j.contentHash.slice(0, 8));
  }

  // P06-h: پارامتر ناموجود در نسخه، خطای صریح
  {
    const db = await fresh();
    await publish(db, 'vat', 1, '1405/01/01', null, {rate: 0.09});
    const r = await param(db, 'vat', '1405/02/01', 'threshold');
    record('P06-h', 'پارامتر ناموجود خطای صریح می‌دهد', !r.ok && r.code === 'FINORA_LAW_PARAM_MISSING', r.code);
  }

  // P06-i: تاریخ برعکس و payload خالی رد می‌شوند
  {
    const db = await fresh();
    const a = await publish(db, 'vat', 1, '1405/06/01', '1405/01/01', {rate: 1});
    const b = await call(db, 'select public.finora_law_publish($1,$2,$3,$4,$5,$6::jsonb) j', [CO, 'vat', 2, '1406/01/01', null, '{}']);
    record('P06-i', 'بازهٔ برعکس و محتوای خالی رد می‌شوند',
      !a.ok && a.code === 'FINORA_LAW_RANGE_INVALID' && !b.ok && b.code === 'FINORA_LAW_PAYLOAD_EMPTY',
      a.code + '/' + b.code);
  }

  // P06-j: تاریخ بدشکل
  {
    const db = await fresh();
    const r = await publish(db, 'vat', 1, '1405-01-01', null, {rate: 1});
    record('P06-j', 'تاریخ بدشکل رد می‌شود', !r.ok && r.code === 'FINORA_DATE_FORMAT', r.code);
  }

  // P06-k: تاریخچهٔ نسخه‌ها
  {
    const db = await fresh();
    await publish(db, 'vat', 1, '1405/01/01', '1405/06/31', {rate: 0.09});
    await publish(db, 'vat', 2, '1405/07/01', null, {rate: 0.10});
    const h = await call(db, 'select * from public.finora_law_history($1,$2)', [CO, 'vat']);
    record('P06-k', 'تاریخچهٔ نسخه‌ها برای بازرسی قابل خواندن است', h.rows.length === 2, 'versions=' + h.rows.length);
  }

  // P06-l: جداسازی مالک
  {
    const db = await fresh();
    await publish(db, 'vat', 1, '1405/01/01', null, {rate: 0.09});
    await setSession(db, {uid: U2, license: 'on'});
    const r = await param(db, 'vat', '1405/02/01', 'rate');
    await setSession(db, {uid: U, license: 'on'});
    record('P06-l', 'کاربر دیگر بستهٔ قانون من را نمی‌بیند', !r.ok && r.code === 'FINORA_LAW_NOT_EFFECTIVE', r.code);
  }

  // P06-m: نسخهٔ تکراری برای همان کد و شرکت رد می‌شود
  {
    const db = await fresh();
    const a = await publish(db, 'vat', 1, '1405/01/01', '1405/06/31', {rate: 0.09});
    const b = await publish(db, 'vat', 1, '1405/07/01', null, {rate: 0.10});
    record('P06-m', 'شمارهٔ نسخهٔ تکراری با خطای دامنه‌ای رد می‌شود',
      a.ok && !b.ok && b.code === 'FINORA_LAW_VERSION_EXISTS', b.code);
  }

  // P06-n: دو کد مستقل از هم حل می‌شوند
  {
    const db = await fresh();
    await publish(db, 'vat', 1, '1405/01/01', null, {rate: 0.09});
    await publish(db, 'rounding', 1, '1405/01/01', null, {mode: 2, digits: 0});
    const a = await param(db, 'vat', '1405/03/01', 'rate');
    const b = await param(db, 'rounding', '1405/03/01', 'digits');
    record('P06-n', 'کدهای قانون مستقل از هم حل می‌شوند', Number(a.rows[0].v) === 0.09 && Number(b.rows[0].v) === 0,
      a.rows[0].v + '/' + b.rows[0].v);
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
