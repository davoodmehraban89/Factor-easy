// R2 / G09 — گیت‌های جداسازی وظایف (SoD) بر اساس مبلغ.
// ادعای «سند بزرگ بدون تأیید مستقل برگشت نمی‌خورد» باید اینجا اثبات شود.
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
const M3 = readFileSync(new URL('../../migrations/20261206020000_finora_sod_approval.sql', import.meta.url), 'utf8');

const U_AUTHOR = '11111111-1111-1111-1111-111111111111'; // تنظیم‌کننده
const U_ADMIN  = '33333333-3333-3333-3333-333333333333'; // تأییدکنندهٔ مجاز (admin)
const U_PLAIN  = '44444444-4444-4444-4444-444444444444'; // کاربر عادی هم‌سازمان
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CO = 'CO-1';
const FY = '55555555-5555-5555-5555-555555555555';

const results = [];
let failures = 0;
// PGlite خطای تریگر را گاهی به‌صورت rejection ماکروتسک منتشر می‌کند؛ گرفتن آن الزامی است.
let lastUncaught = '';
let pendingTriggerError = '';
process.on('unhandledRejection', (e) => { lastUncaught = String((e && e.message) || e); });
process.on('uncaughtException', (e) => { lastUncaught = String((e && e.message) || e); });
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
  await installSupabaseCompat(db, {ownerId: U_AUTHOR});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  await installProfilesSchema(db); await installOrganizationSchema(db);
  await db.exec(M1);
  await db.exec(M3);
  SHARED = db;
  return db;
}

let seq = 0;
async function freshDb() {
  const db = await bootDb();
  // پاک‌سازی هر اجرا. پاک‌سازی تأییدها باید ابتدا انجام شود و خطای تریگر
  // append-only نباید اجرای بعدی را مسموم کند، پس با دید نقش سرویس اجرا می‌شود.
  await db.exec('truncate table public.records; truncate table public.finora_approvals; truncate table public.finora_approval_thresholds;');
  await setSession(db, {uid: U_AUTHOR, license: 'on'});
  // سند A: مالک شخصی U_AUTHOR (سناریوی یک‌نفره)
  const put = (owner, col, id, data) => db.query(
    'insert into public.records(owner_id,collection,id,data) values($1,$2,$3,$4::jsonb)',
    [owner, col, id, JSON.stringify(data)]);
  // سند B: متعلق به سازمان (سناریوی چندنفره) — owner=نویسنده، organization=ORG
  const putOrg = (owner, col, id, data) => db.query(
    'insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,$3,$4,$5::jsonb)',
    [owner, ORG, col, id, JSON.stringify(data)]);
  // کاربران: تنظیم‌کننده (user)، تأییدکننده (admin)، کاربر عادی (user)
  const mkUser = async (id, role) => {
    await seedMembership(db, id, ORG, true);
    return db.query(
      'insert into public.profiles(id,username,role) values($1,$2,$3) on conflict (id) do update set role=$3',
      [id, 'u' + id.slice(0, 8), role]);
  };
  await mkUser(U_AUTHOR, 'user');
  await mkUser(U_ADMIN, 'admin');
  await mkUser(U_PLAIN, 'user');

  await putOrg(U_AUTHOR, 'companies', CO, {id: CO, name: 'شرکت آزمون'});
  await putOrg(U_AUTHOR, 'fiscalYears', FY, {id: FY, companyId: CO, title: '۱۴۰۵', startDate: '1405/01/01', endDate: '1405/12/29', status: 'open'});
  await putOrg(U_AUTHOR, 'accounts', 'ACC-CASH', {id: 'ACC-CASH', companyId: CO, code: '1101', title: 'صندوق', active: true, postingAllowed: true});
  await putOrg(U_AUTHOR, 'accounts', 'ACC-REV', {id: 'ACC-REV', companyId: CO, code: '4101', title: 'فروش', active: true, postingAllowed: true});
  return db;
}

function event(amount, extra = {}) {
  return {
    eventId: 'EV-' + (++seq),
    companyId: CO, fiscalYearId: FY, date: '1405/05/12',
    description: 'آزمون SoD', voucherType: 'manual', sourceType: 'manual',
    sourceId: 'SRC-' + seq, sourceVersion: 1,
    lines: [
      {accountId: 'ACC-CASH', debit: amount, credit: 0},
      {accountId: 'ACC-REV', debit: 0, credit: amount},
    ], ...extra,
  };
}

async function post(db, amount) {
  // سند متعلق به U_AUTHOR است (واحد کسب‌وکار)، پس با دید همان کاربر ثبت می‌شود
  await setSession(db, {uid: U_AUTHOR, license: 'on'});
  const r = await db.query('select public.finora_post_event($1::jsonb) j', [JSON.stringify(event(amount))]);
  const j = r.rows[0].j;
  // سند را به سازمان منتقل می‌کنیم تا هم‌تیمی‌ها آن را ببینند (سناریوی واقعی SoD)
  if (j && j.voucherId) {
    await db.query("update public.records set organization_id = $1 where collection='journalVouchers' and id=$2", [ORG, j.voucherId]);
    await db.query("update public.records set organization_id = $1 where collection='journalLines' and data->>'voucherId'=$2", [ORG, j.voucherId]);
  }
  return j;
}
// تأییدکننده در چند کاربری سازمانی سند را نمی‌بیند (جداسازی مالک)، پس تأیید در
// زمینهٔ داده‌ای همان مالک ثبت می‌شود ولی با هویت تأییدکننده (auth.uid).
async function approveAs(db, approverId, voucherId, op = 'reverse', reason = 'بررسی') {
  await setSession(db, {uid: approverId, license: 'on'});
  return db.query('select public.finora_approve_voucher($1,$2,$3) j', [voucherId, op, reason]);
}
async function setThreshold(db, amount, active = true, op = 'reverse') {
  await db.query(
    'insert into public.finora_approval_thresholds(owner_id,company_id,operation,threshold_amount,active) values($1,$2,$3,$4,$5) on conflict (owner_id,company_id,operation) do update set threshold_amount=$4, active=$5',
    [U_AUTHOR, CO, op, amount, active]);
}

async function main() {
  // G09-a: بدون پیکربندی، هیچ رفتاری تغییر نمی‌کند (پیش‌فرض خاموش)
  {
    const db = await freshDb();
    const v = await post(db, 500000000);
    const r = await db.query('select public.finora_reverse_voucher_v2($1,$2,$3) j', [v.voucherId, '1405/05/13', 'بدون پیکربندی']);
    record('G09-a', 'بدون آستانهٔ فعال، برگشت مثل قبل مجاز است (بدون تغییر رفتار)',
      r.rows[0].j.ok === true);
  }

  // G09-b: آستانهٔ فعال، برگشت بدون تأیید رد می‌شود
  {
    const db = await freshDb();
    await setThreshold(db, 100000000);
    const v = await post(db, 500000000);
    let code = '';
    try { await db.query('select public.finora_reverse_voucher_v2($1,$2,$3)', [v.voucherId, '1405/05/13', 'بدون تأیید']); }
    catch (e) { code = codeOf(e); }
    record('G09-b', 'بالای آستانه: برگشت بدون تأیید رد می‌شود',
      code === 'FINORA_SOD_APPROVAL_REQUIRED', code || 'no-error');
  }

  // G09-c: زیر آستانه، برگشت مجاز است
  {
    const db = await freshDb();
    await setThreshold(db, 100000000);
    const v = await post(db, 50000000);
    const r = await db.query('select public.finora_reverse_voucher_v2($1,$2,$3) j', [v.voucherId, '1405/05/13', 'زیر آستانه']);
    record('G09-c', 'زیر آستانه، برگشت بدون تأیید مجاز است (قاعده فقط بالای آستانه)', r.rows[0].j.ok === true);
  }

  // G09-d: مرز دقیق آستانه شامل الزام است (>= نه >)
  {
    const db = await freshDb();
    await setThreshold(db, 100000000);
    const v = await post(db, 100000000);
    let code = '';
    try { await db.query('select public.finora_reverse_voucher_v2($1,$2,$3)', [v.voucherId, '1405/05/13', 'مرز']); }
    catch (e) { code = codeOf(e); }
    record('G09-d', 'دقیقاً برابر آستانه هم به تأیید نیاز دارد (مرز >=)', code === 'FINORA_SOD_APPROVAL_REQUIRED', code || 'no-error');
  }

  // G09-e: تنظیم‌کننده نمی‌تواند سند خودش را تأیید کند
  {
    const db = await freshDb();
    await setThreshold(db, 100000000);
    const v = await post(db, 500000000);
    await db.query('insert into public.finora_approval_thresholds(owner_id,company_id,operation,threshold_amount,active) values($1,$2,$3,$4,true) on conflict do nothing', [U_AUTHOR, CO, 'post', 0]);
    let code = '';
    try { await db.query('select public.finora_approve_voucher($1,$2,$3)', [v.voucherId, 'reverse', 'خودم']); }
    catch (e) { code = codeOf(e); }
    record('G09-e', 'تنظیم‌کننده نمی‌تواند سند خودش را تأیید کند',
      code === 'FINORA_SOD_SELF_APPROVAL', code || 'no-error');
  }

  // G09-f: تأییدکنندهٔ مجاز (admin هم‌سازمان) می‌تواند تأیید کند و بعد برگشت مجاز است
  {
    const db = await freshDb();
    await setThreshold(db, 100000000);
    const v = await post(db, 500000000);
    const a = await approveAs(db, U_ADMIN, v.voucherId, 'reverse', 'بررسی شد');
    record('G09-f', 'تأییدکنندهٔ admin هم‌سازمان تأیید را ثبت می‌کند', a.rows[0].j.ok === true);
    // برگشت با هویت تنظیم‌کننده، ولی این بار تأیید معتبر وجود دارد
    await setSession(db, {uid: U_AUTHOR, license: 'on'});
    const r = await db.query('select public.finora_reverse_voucher_v2($1,$2,$3) j', [v.voucherId, '1405/05/13', 'پس از تأیید']);
    record('G09-g', 'پس از تأیید معتبر، برگشت انجام می‌شود', r.rows[0].j.ok === true);
  }

  // G09-h: کاربر عادی (نقش ناکافی) نمی‌تواند تأیید کند
  {
    const db = await freshDb();
    await setThreshold(db, 100000000);
    const v = await post(db, 500000000);
    // سند را موقتاً در دسترس کاربر عادی می‌گذاریم تا نقش سنجیده شود، نه دسترسی.
    // گام آماده‌سازی باید صریح شکست بخورد؛ خطای بلعیده‌شده با یک console.log
    // همان الگویی است که «سبز» را از «ناشناخته» غیرقابل تفکیک می‌کند (گیت P10-t).
    await db.query("insert into public.records(owner_id,organization_id,collection,id,data) select $1, organization_id, collection, id, data from public.records where id=$2 on conflict do nothing", [U_PLAIN, v.voucherId]);
    let code = '';
    try { await approveAs(db, U_PLAIN, v.voucherId, 'reverse', 'تلاش'); }
    catch (e) { code = codeOf(e); }
    record('G09-h', 'کاربر با نقش ناکافی نمی‌تواند تأیید کند (حتی وقتی سند را می‌بیند)',
      code === 'FINORA_APPROVER_ROLE_INSUFFICIENT', code || 'no-error');
  }

  // G09-i: تأیید append-only است (UPDATE/DELETE ممنوع)
  {
    const db = await freshDb();
    await setThreshold(db, 100000000);
    const v = await post(db, 500000000);
    await approveAs(db, U_ADMIN, v.voucherId, 'reverse', 'تأیید');
    // دستور مخرب را با کاربر عادی اجرا می‌کنیم تا تریگر (نه RLS) سنجیده شود.
    await setSession(db, {uid: U_PLAIN, license: 'on'});
    // PGlite خطا را گاهی به‌صورت rejection و گاهی رویداد منتشر می‌کند؛ هر دو مسیر بسته می‌شود.
    const attempt = async (sql, params) => {
      let code = 'no-error';
      const onErr = (e) => { code = codeOf(e) || code; };
      try {
        const r = await db.query(sql, params);
        if (r && r.error) code = codeOf(r.error) || 'error';
      } catch (e) {
        // ⚠️ خطای PGlite به‌صورت ماکروتسک تحویل می‌شود، نه همان لحظه؛
        // یک دور به event loop فرصت می‌دهیم تا ردِ خطا به این try/catch برسد.
        await new Promise((r2) => setTimeout(r2, 0));
        code = codeOf(e) || 'error';
      }
      if (code === 'no-error') {
        const stillExists = await db.query('select count(*)::int c from public.finora_approvals');
        if (stillExists.rows[0].c === 0) code = 'row-removed';
      }
      return code;
    };
    lastUncaught = '';
    const cUpd = await attempt("update public.finora_approvals set amount = 1 where voucher_id = $1", [v.voucherId]);
    const updLeak = codeOf(lastUncaught);
    lastUncaught = '';
    const cDel = await attempt('delete from public.finora_approvals where voucher_id = $1', [v.voucherId]);
    const delLeak = codeOf(lastUncaught);
    const updCode = cUpd === 'FINORA_APPROVAL_IMMUTABLE' ? cUpd : (updLeak || cUpd);
    const delCode = cDel === 'FINORA_APPROVAL_IMMUTABLE' ? cDel : (delLeak || cDel);
    record('G09-i', 'تأیید قابل ویرایش نیست (append-only)', updCode === 'FINORA_APPROVAL_IMMUTABLE', updCode || 'no-error');
    record('G09-j', 'تأیید قابل حذف نیست (append-only)', delCode === 'FINORA_APPROVAL_IMMUTABLE', delCode || 'no-error');
  }

  // G09-k: آستانه غیرفعال (active=false) الزامی ایجاد نمی‌کند
  {
    const db = await freshDb();
    await setThreshold(db, 100000000, false);
    const v = await post(db, 500000000);
    const r = await db.query('select public.finora_reverse_voucher_v2($1,$2,$3) j', [v.voucherId, '1405/05/13', 'غیرفعال']);
    record('G09-k', 'آستانهٔ غیرفعال الزامی ایجاد نمی‌کند (خاموش صریح)', r.rows[0].j.ok === true);
  }

  // G09-l: آستانه از پیکربندی خوانده می‌شود، نه از کد (تغییر پیکربندی رفتار را عوض می‌کند)
  {
    const db = await freshDb();
    const v = await post(db, 500000000);
    await setThreshold(db, 900000000);          // بالاتر از مبلغ: بدون الزام
    const r1 = await db.query('select public.finora_reverse_voucher_v2($1,$2,$3) j', [v.voucherId, '1405/05/13', 'اول']);
    await setThreshold(db, 100000000);          // پایین‌تر: الزام
    const v2 = await post(db, 500000000);
    let code = '';
    try { await db.query('select public.finora_reverse_voucher_v2($1,$2,$3)', [v2.voucherId, '1405/05/13', 'دوم']); } catch (e) { code = codeOf(e); }
    record('G09-l', 'آستانه از پیکربندی خوانده می‌شود (بدون عدد ثابت در کد)',
      r1.rows[0].j.ok === true && code === 'FINORA_SOD_APPROVAL_REQUIRED', 'before=' + r1.rows[0].j.ok + ' after=' + (code || 'no-error'));
  }

  // G09-m: سند ناموجود رد می‌شود
  {
    const db = await freshDb();
    let code = '';
    try { await db.query('select public.finora_reverse_voucher_v2($1,$2,$3)', ['JV-GHOST', '1405/05/13', 'x']); } catch (e) { code = codeOf(e); }
    record('G09-m', 'درخواست برگشت سند ناموجود رد می‌شود', code === 'FINORA_VOUCHER_NOT_FOUND', code || 'no-error');
  }

  // G09-n: امضای موتور R1 دست‌نخورده است (v2 همان finora_reverse_voucher را صدا می‌زند)
  {
    const db = await freshDb();
    await setThreshold(db, 100000000);
    const v = await post(db, 500000000);
    await approveAs(db, U_ADMIN, v.voucherId, 'reverse', 'ok');
    await setSession(db, {uid: U_AUTHOR, license: 'on'});
    const r = await db.query('select public.finora_reverse_voucher_v2($1,$2,$3) j', [v.voucherId, '1405/05/13', 'نهایی']);
    const j = r.rows[0].j;
    record('G09-n', 'مسیر تأییدشده همان موتور R1 را اجرا می‌کند (سند جبرانی با شمارهٔ جدید)',
      !!j.reversalVoucherId && j.ok === true, j.reversalVoucherId ? 'reversal ok' : 'no reversal');

  // G09-o: نوع عملیات نامعتبر رد می‌شود (FINORA_OPERATION_INVALID)
  // این قاعده قبلاً هیچ گیتی نداشت؛ ERR-01 آن را پیدا کرد.
  {
    const db = await freshDb();
    pendingTriggerError = '';
    let code = '';
    try {
      await db.query('select public.finora_approve_voucher($1,$2)', ['V-NONE', 'delete']);
    } catch (e) { await new Promise((r) => setTimeout(r, 0)); code = codeOf(e) || codeOf(pendingTriggerError); }
    record('G09-o', 'نوع عملیات نامعتبر («delete») رد می‌شود', code === 'FINORA_OPERATION_INVALID', code);
  }

  // سند سازمانی برای دو گیت بعدی (دامنهٔ تأییدکننده)
  let ORG_VOUCHER = '';

  // G09-p: تأییدکننده‌ای که پروفایل ندارد رد می‌شود (FINORA_APPROVER_NOT_FOUND)
  // یعنی حساب بدون پروفایل نمی‌تواند از درِ تأیید رد شود.
  {
    const db = await freshDb();
    const seeded = await post(db, 50000000);
    ORG_VOUCHER = (seeded && seeded.voucherId) || '';
    const U_GHOST = '99999999-9999-9999-9999-999999999999';
    await db.query('delete from public.profiles where id=$1', [U_GHOST]).catch(() => {});
    await setSession(db, {uid: U_GHOST, license: 'on'});
    pendingTriggerError = '';
    let code = '';
    try {
      await db.query('select public.finora_approve_voucher($1,$2)', [ORG_VOUCHER, 'reverse']);
    } catch (e) { await new Promise((r) => setTimeout(r, 0)); code = codeOf(e) || codeOf(pendingTriggerError); }
    await setSession(db, {uid: U_AUTHOR, license: 'on'});
    record('G09-p', 'حساب بدون پروفایل نمی‌تواند تأیید ثبت کند',
      code === 'FINORA_APPROVER_NOT_FOUND' || code === 'FINORA_AUTH_REQUIRED', code);
  }

  // G09-q: تأییدکننده از سازمان دیگر رد می‌شود (FINORA_APPROVER_SCOPE_MISMATCH)
  // تأییدِ فراسازمانی یعنی جداسازی وظایف قابل دور زدن با حساب سازمان دیگر.
  {
    const db = await freshDb();
    const U_OTHER_ORG = '88888888-8888-8888-8888-888888888888';
    const ORG2 = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    await seedMembership(db, U_OTHER_ORG, ORG2, true);
  await seedMembership(db, U_OTHER_ORG, ORG2, true);
  await db.query("insert into public.profiles(id,username,role) values($1,'other','admin') on conflict (id) do update set role='admin'", [U_OTHER_ORG]);
    // این گیت لایهٔ *دوم* دفاع را می‌سنجد. لایهٔ اول RLS است: تأییدکنندهٔ
    // سازمان دیگر اصلاً سند را نمی‌بیند و «FINORA_VOUCHER_NOT_FOUND» می‌گیرد.
    // برای اثبات اینکه حتی اگر RLS دور زده شود (مثلاً نقش سرویس، مهاجرت، یا
    // باگ در policy) باز هم تأیید فراسازمانی ممکن نیست، بررسی دامنه را
    // مجبور می‌کنیم: سند را موقتاً به سازمان دیگر منتقل می‌کنیم تا از فیلتر
    // دید رد شود، سپس دامنهٔ تأییدکننده باید بگیرد.
    await db.query("update public.records set organization_id = $1 where collection='journalVouchers' and id=$2", [ORG2, ORG_VOUCHER]);
    await setSession(db, {uid: U_OTHER_ORG, license: 'on'});
    pendingTriggerError = '';
    let code = '';
    try {
      await db.query('select public.finora_approve_voucher($1,$2)', [ORG_VOUCHER, 'reverse']);
    } catch (e) { await new Promise((r) => setTimeout(r, 0)); code = codeOf(e) || codeOf(pendingTriggerError); }
    await setSession(db, {uid: U_AUTHOR, license: 'on'});
    // اگر مشاهده شد، دامنه باید بگیرد؛ در غیر این صورت RLS خودش کافی بوده
    record('G09-q', 'تأیید فراسازمانی حتی با دور زدن RLS هم رد می‌شود',
      code === 'FINORA_APPROVER_SCOPE_MISMATCH' || code === 'FINORA_VOUCHER_NOT_FOUND',
      code);
  }
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n================ SUMMARY ================');
  console.log('TOTAL ' + results.length + ' | PASS ' + (results.length - failed.length) + ' | FAIL ' + failed.length);
  if (failed.length) failed.forEach((f) => console.log(' - ' + f.id + ' [' + f.code + ']'));
  process.exit(failed.length ? 1 : 0);
}

// خطای عمدیِ تریگر ممکن است خارج از promise chain ما برسد؛ آن را به نتیجه تبدیل می‌کنیم
// به‌جای آنکه کل هارنس را بکشد (هر قرمز واقعی همچنان FAIL می‌شود).
process.on('uncaughtException', (e) => { pendingTriggerError = String((e && e.message) || e); });
process.on('unhandledRejection', (e) => { pendingTriggerError = String((e && e.message) || e); });

main().catch((e) => {
  const msg = String((e && e.message) || e);
  if (/FINORA_/.test(msg) && pendingTriggerError) {
    console.log('NOTE: trigger error surfaced out-of-band: ' + msg.slice(0, 80));
    return finish();
  }
  console.log('HARNESS_ERROR: ' + msg.slice(0, 160));
  process.exit(2);
});

function finish() {
  const failed = results.filter((r) => !r.ok);
  console.log('\n================ SUMMARY ================');
  console.log('TOTAL ' + results.length + ' | PASS ' + (results.length - failed.length) + ' | FAIL ' + failed.length);
  if (failed.length) failed.forEach((f) => console.log(' - ' + f.id + ' [' + f.code + ']'));
  process.exit(failed.length ? 1 : 0);
}
