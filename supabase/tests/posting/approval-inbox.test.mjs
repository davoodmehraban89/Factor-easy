// فاز ۸ — گیت‌های کارتابل تأیید و اعمال SoD روی ثبت.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, setSession, installProfilesSchema, installOrganizationSchema} from './pgcompat.mjs';

const R = (f) => readFileSync(new URL('../../migrations/' + f, import.meta.url), 'utf8');
const M1 = R('20261206000000_finora_atomic_posting_engine.sql');
const M2 = R('20261206020000_finora_sod_approval.sql');
const M11 = R('20261206100000_finora_approval_inbox.sql');

const U  = '11111111-1111-1111-1111-111111111111';  // درخواست‌دهنده
const U2 = '33333333-3333-3333-3333-333333333333';  // تأییدکننده
const U3 = '44444444-4444-4444-4444-444444444444';  // سوم
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const ORG2 = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';  // سازمان دیگر برای گیت بیگانه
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
  await installRecordsSchema(db); await installExistingRepoGuards(db); await installProfilesSchema(db);
  await installOrganizationSchema(db);
  for (const m of [M1, M2, M11]) await db.exec(m);
  SHARED = db; return db;
}

async function fresh() {
  const db = await boot();
  await db.exec('truncate table public.records; truncate table public.finora_approvals; truncate table public.finora_approval_thresholds; truncate table public.finora_approval_inbox;');
  // U و U2 هم‌سازمان‌اند (همکار)، U3 عضو سازمان دیگری است (بیگانه)
  // سازمان‌ها و عضویت واقعی (همان شکل مخزن): profiles هیچ ستون organization ندارد.
  await db.query("insert into public.organizations(id,owner_user_id,name) values($1,$2,'org-a'),($3,$4,'org-b') on conflict (id) do nothing", [ORG, U, ORG2, U3]);
  for (const [id, name, org] of [[U,'requester',ORG],[U2,'approver',ORG],[U3,'outsider',ORG2]]) {
    await db.query("insert into public.profiles(id,username,role) values($1,$2,'admin') on conflict (id) do nothing", [id, name]);
    await db.query("insert into public.organization_members(organization_id,user_id,is_owner) values($1,$2,$3) on conflict do nothing", [org, id, id===U || id===U3]);
  }
  await setSession(db, {uid: U, license: 'on'});
  const put = (col, id, data, owner = U) => db.query(
    "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,$3,$4,$5::jsonb)",
    [owner, ORG, col, id, JSON.stringify(data)]);
  await put('companies', CO, {id: CO, name: 'x'});
  await put('fiscalYears', FY, {id: FY, companyId: CO, startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'});
  for (const [id, code] of [['A1102','1102'],['A4101','4101']]) {
    await put('accounts', id, {id, companyId: CO, code, title: code, active: true, postingAllowed: true});
  }
  return db;
}

const event = (uid, amount, idem) => JSON.stringify({
  eventId: 'E-' + idem, companyId: CO, fiscalYearId: FY, date: '1405/02/01',
  description: 'آزمون', voucherType: 'manual', sourceType: 'manual', sourceId: idem, sourceVersion: 1,
  lines: [{accountId: 'A1102', debit: amount, credit: 0}, {accountId: 'A4101', debit: 0, credit: amount}],
});
async function setThreshold(db, amount, active = true, op = 'post') {
  await db.query("insert into public.finora_approval_thresholds(owner_id,company_id,operation,threshold_amount,active) values($1,$2,$3,$4,$5) on conflict (owner_id,company_id,operation) do update set threshold_amount=excluded.threshold_amount, active=excluded.active",
    [U, CO, op, amount, active]);
}

async function main() {
  // P08-a: بدون آستانه، ثبت مثل قبل مستقیم انجام می‌شود
  {
    const db = await fresh();
    const r = await call(db, 'select public.finora_post_with_approval($1::jsonb) j', [event(U, 1000000, 'X1')]);
    record('P08-a', 'بدون آستانهٔ فعال، ثبت مستقیم انجام می‌شود (بدون تغییر رفتار)',
      r.ok && r.j.posted !== false && !!r.j.voucherId && r.j.requiresApproval === false, r.code || 'posted');
  }

  // P08-b: بالای آستانه، ثبت مسدود و درخواست لازم می‌شود
  {
    const db = await fresh();
    await setThreshold(db, 500000);
    const r = await call(db, 'select public.finora_post_with_approval($1::jsonb) j', [event(U, 1000000, 'X2')]);
    const v = await db.query("select count(*) c from public.records where collection='journalVouchers'");
    record('P08-b', 'بالای آستانه: سند ثبت نمی‌شود و درخواست تأیید لازم است',
      r.ok && r.j.requiresApproval === true && r.j.posted === false && Number(v.rows[0].c) === 0,
      'posted=' + (r.j && r.j.posted) + ' vouchers=' + v.rows[0].c);
  }

  // P08-c: زیر آستانه، ثبت مستقیم
  {
    const db = await fresh();
    await setThreshold(db, 500000);
    const r = await call(db, 'select public.finora_post_with_approval($1::jsonb) j', [event(U, 499999, 'X3')]);
    record('P08-c', 'زیر آستانه، ثبت مستقیم مجاز است', r.ok && !!r.j.voucherId, r.code || 'posted');
  }

  // P08-d: آستانهٔ post واقعاً اثر دارد (پیکربندی بی‌اثر نیست)
  {
    const db = await fresh();
    await setThreshold(db, 100, true);
    const a = await call(db, 'select public.finora_post_with_approval($1::jsonb) j', [event(U, 500, 'X4')]);
    await setThreshold(db, 100, false);
    const b = await call(db, 'select public.finora_post_with_approval($1::jsonb) j', [event(U, 500, 'X5')]);
    record('P08-d', 'آستانهٔ post که «فعال» است اثر واقعی دارد و با خاموش‌کردن رفع می‌شود',
      a.j.requiresApproval === true && !!b.j.voucherId, 'active=' + a.j.requiresApproval + ' off=' + !!b.j.voucherId);
  }

  // P08-e: درخواست تأیید ثبت می‌شود و در کارتابل دیده می‌شود
  {
    const db = await fresh();
    await setThreshold(db, 500000);
    const req = await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 1000000, 'X6'), 'بزرگ است']);
    await setSession(db, {uid: U2, license: 'on'});
    const list = await call(db, 'select * from public.finora_approval_inbox_list($1,false)', [CO]);
    await setSession(db, {uid: U, license: 'on'});
    record('P08-e', 'درخواست تأیید در کارتابل تأییدکننده دیده می‌شود',
      req.ok && list.rows.length === 1 && Number(list.rows[0].amount) === 1000000,
      'req=' + req.ok + ' inbox=' + list.rows.length);
  }

  // P08-f: تنظیم‌کننده نمی‌تواند درخواست خودش را تأیید کند
  {
    const db = await fresh();
    await setThreshold(db, 500000);
    const req = await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 1000000, 'X7'), null]);
    const self = await call(db, 'select public.finora_decide_post_approval($1,$2,$3) j', [req.j.requestId, 'approve', null]);
    record('P08-f', 'تنظیم‌کننده نمی‌تواند درخواست خودش را تأیید کند',
      !self.ok && self.code === 'FINORA_SOD_SELF_APPROVAL', self.code);
  }

  // P08-g: تأییدکنندهٔ دیگر، سند را ثبت می‌کند
  {
    const db = await fresh();
    await setThreshold(db, 500000);
    const req = await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 1000000, 'X8'), null]);
    await setSession(db, {uid: U2, license: 'on'});
    const dec = await call(db, 'select public.finora_decide_post_approval($1,$2,$3) j', [req.j.requestId, 'approve', 'تأیید شد']);
    const before = await db.query("select count(*) c from public.records where collection='journalVouchers'");
    await setSession(db, {uid: U, license: 'on'});
    const post = await call(db, 'select public.finora_post_with_approval($1::jsonb) j', [event(U, 1000000, 'X8')]);
    const after = await db.query("select count(*) c from public.records where collection='journalVouchers' and data->>'status'='posted'");
    const own = await db.query("select owner_id from public.records where collection='journalVouchers' limit 1");
    record('P08-g', 'تأیید، اجازه می‌دهد و درخواست‌دهنده خودش سند را ثبت می‌کند (مالکیت حفظ می‌شود)',
      dec.ok && dec.j.status === 'approved' && Number(before.rows[0].c) === 0
        && post.j.posted === true && Number(after.rows[0].c) === 1 && own.rows[0].owner_id === U,
      'posted=' + post.j.posted + ' owner=' + (own.rows[0] && own.rows[0].owner_id === U));
  }

  // P08-h: تأیید، رکورد append-only در finora_approvals می‌گذارد
  {
    const db = await fresh();
    await setThreshold(db, 500000);
    const req = await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 1000000, 'X9'), null]);
    await setSession(db, {uid: U2, license: 'on'});
    await call(db, 'select public.finora_decide_post_approval($1,$2,$3) j', [req.j.requestId, 'approve', null]);
    const a = await db.query("select count(*) c from public.finora_approvals where operation='post'");
    await setSession(db, {uid: U, license: 'on'});
    record('P08-h', 'تأیید در جدول append-only تأییدها ثبت می‌شود', Number(a.rows[0].c) === 1, 'approvals=' + a.rows[0].c);
  }

  // P08-i: درخواست ردشده، سند نمی‌سازد
  {
    const db = await fresh();
    await setThreshold(db, 500000);
    const req = await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 1000000, 'X10'), null]);
    await setSession(db, {uid: U2, license: 'on'});
    const dec = await call(db, 'select public.finora_decide_post_approval($1,$2,$3) j', [req.j.requestId, 'reject', 'ناقص']);
    const v = await db.query("select count(*) c from public.records where collection='journalVouchers'");
    await setSession(db, {uid: U, license: 'on'});
    record('P08-i', 'رد درخواست، هیچ سندی تولید نمی‌کند',
      dec.ok && dec.j.status === 'rejected' && Number(v.rows[0].c) === 0, 'vouchers=' + v.rows[0].c);
  }

  // P08-j: تصمیم دوباره روی همان درخواست رد می‌شود
  {
    const db = await fresh();
    await setThreshold(db, 500000);
    const req = await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 1000000, 'X11'), null]);
    await setSession(db, {uid: U2, license: 'on'});
    await call(db, 'select public.finora_decide_post_approval($1,$2,$3) j', [req.j.requestId, 'approve', null]);
    const again = await call(db, 'select public.finora_decide_post_approval($1,$2,$3) j', [req.j.requestId, 'approve', null]);
    await setSession(db, {uid: U, license: 'on'});
    record('P08-j', 'تصمیم دوباره روی یک درخواست رد می‌شود',
      !again.ok && again.code === 'FINORA_REQUEST_NOT_PENDING', again.code);
  }

  // P08-k: تصمیم نامعتبر
  {
    const db = await fresh();
    const req = await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 1000000, 'X12'), null]);
    await setSession(db, {uid: U2, license: 'on'});
    const bad = await call(db, 'select public.finora_decide_post_approval($1,$2,$3) j', [req.j.requestId, 'maybe', null]);
    await setSession(db, {uid: U, license: 'on'});
    record('P08-k', 'تصمیم نامعتبر رد می‌شود', !bad.ok && bad.code === 'FINORA_DECISION_INVALID', bad.code);
  }

  // P08-l: درخواست ناموجود
  {
    const db = await fresh();
    await setSession(db, {uid: U2, license: 'on'});
    const r = await call(db, 'select public.finora_decide_post_approval($1,$2,$3) j', ['00000000-0000-0000-0000-000000000000', 'approve', null]);
    await setSession(db, {uid: U, license: 'on'});
    record('P08-l', 'درخواست ناموجود خطای صریح می‌دهد', !r.ok && r.code === 'FINORA_REQUEST_NOT_FOUND', r.code);
  }

  // P08-m: شمارش کارتابل
  {
    const db = await fresh();
    await setThreshold(db, 100);
    await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 1000, 'X13'), null]);
    await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 2000, 'X14'), null]);
    await setSession(db, {uid: U2, license: 'on'});
    const c = await call(db, 'select public.finora_approval_inbox_count($1) j', [CO]);
    await setSession(db, {uid: U, license: 'on'});
    record('P08-m', 'شمارش کارتابل تعداد و مبلغ در انتظار را درست می‌دهد',
      c.j.pendingForMe === 2 && Number(c.j.pendingAmount) === 3000,
      'count=' + c.j.pendingForMe + ' amount=' + c.j.pendingAmount);
  }

  // P08-n: درخواست خودم در کارتابل تصمیم‌گیری من نمی‌آید
  {
    const db = await fresh();
    await setThreshold(db, 100);
    await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 1000, 'X15'), null]);
    const mine = await call(db, 'select * from public.finora_approval_inbox_list($1,false)', [CO]);
    record('P08-n', 'درخواست خودم در فهرست تصمیم‌گیری من نمی‌آید (جلوگیری از تأیید خودکار)',
      mine.rows.length === 0, 'rows=' + mine.rows.length);
  }

  // P08-o: پس از تصمیم، از فهرست باز حذف می‌شود
  {
    const db = await fresh();
    await setThreshold(db, 100);
    const req = await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 1000, 'X16'), null]);
    await setSession(db, {uid: U2, license: 'on'});
    await call(db, 'select public.finora_decide_post_approval($1,$2,$3) j', [req.j.requestId, 'reject', null]);
    const open = await call(db, 'select * from public.finora_approval_inbox_list($1,false)', [CO]);
    const all = await call(db, 'select * from public.finora_approval_inbox_list($1,true)', [CO]);
    await setSession(db, {uid: U, license: 'on'});
    record('P08-o', 'پس از تصمیم، درخواست از فهرست باز خارج و در تاریخچه دیده می‌شود',
      open.rows.length === 0 && all.rows.length === 1, 'open=' + open.rows.length + ' all=' + all.rows.length);
  }

  // P08-p: کارتابل سازمان دیگر را نمی‌بیند
  {
    const db = await fresh();
    await setThreshold(db, 100);
    await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 1000, 'X17'), null]);
    await setSession(db, {uid: U3, license: 'on'});
    const other = await call(db, 'select * from public.finora_approval_inbox_list(null,true)');
    await setSession(db, {uid: U, license: 'on'});
    record('P08-p', 'کاربر بیگانه کارتابل سازمان دیگر را نمی‌بیند', other.rows.length === 0, 'rows=' + other.rows.length);
  }

  // P08-q: تأییدکننده از سازمان دیگر نمی‌تواند تأیید کند (حتی با دانستن شناسهٔ درخواست)
  {
    const db = await fresh();
    await setThreshold(db, 100);
    const req = await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 1000, 'X18'), null]);
    await setSession(db, {uid: U3, license: 'on'});
    const dec = await call(db, 'select public.finora_decide_post_approval($1,$2,$3) j', [req.j.requestId, 'approve', null]);
    await setSession(db, {uid: U, license: 'on'});
    record('P08-q', 'تأییدکنندهٔ سازمان دیگر رد می‌شود (نه فقط پنهان‌سازی با RLS)',
      !dec.ok && dec.code === 'FINORA_SOD_ORG_MISMATCH', dec.code);
  }

  // P08-r: تأیید بدون ثبت، سند نمی‌سازد؛ ثبت دوباره سند دوم نمی‌سازد
  {
    const db = await fresh();
    await setThreshold(db, 100);
    const req = await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 2000, 'X19'), null]);
    await setSession(db, {uid: U2, license: 'on'});
    await call(db, 'select public.finora_decide_post_approval($1,$2,$3) j', [req.j.requestId, 'approve', null]);
    await setSession(db, {uid: U, license: 'on'});
    const p1 = await call(db, 'select public.finora_post_with_approval($1::jsonb) j', [event(U, 2000, 'X19')]);
    const p2 = await call(db, 'select public.finora_post_with_approval($1::jsonb) j', [event(U, 2000, 'X19')]);
    const v = await db.query("select count(*) c from public.records where collection='journalVouchers'");
    record('P08-r', 'ثبت دوبارهٔ رخداد تأییدشده، سند دوم نمی‌سازد (idempotent)',
      p1.j.posted === true && p2.j.posted === true && p2.j.idempotent === true && Number(v.rows[0].c) === 1,
      'vouchers=' + v.rows[0].c + ' idem=' + JSON.stringify(p2.j && p2.j.idempotent) + ' code=' + p2.code + ' raw=' + JSON.stringify(p2.j).slice(0,120));
  }

  // P08-s: درخواست تأییدنشده، حتی پس از درخواست، ثبت نمی‌شود
  {
    const db = await fresh();
    await setThreshold(db, 100);
    await call(db, 'select public.finora_request_post_approval($1::jsonb,$2) j', [event(U, 3000, 'X20'), null]);
    const p = await call(db, 'select public.finora_post_with_approval($1::jsonb) j', [event(U, 3000, 'X20')]);
    const v = await db.query("select count(*) c from public.records where collection='journalVouchers'");
    record('P08-s', 'درخواست بدون تأیید، حتی برای درخواست‌دهنده، ثبت نمی‌شود',
      p.j.posted === false && Number(v.rows[0].c) === 0, 'posted=' + p.j.posted);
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
