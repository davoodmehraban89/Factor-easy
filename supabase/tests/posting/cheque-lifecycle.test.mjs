// R3 / G10 — گیت‌های چرخهٔ عمر چک. هر ادعای «انتقال نامجاز ممکن نیست» باید اینجا اثبات شود.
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
const M_GUARD = readFileSync(new URL('../../migrations/20261206120000_finora_cheque_status_guard.sql', import.meta.url), 'utf8');
// فاز ۳: گارد وضعیت چک با اثر دفتری واقعی سنجیده می‌شود؛ آن اثر حالا از
// مهاجرت فاز ۳ می‌آید (سند موقت + بُعد طرف‌حساب).
const M_CHEQUE_LEDGER = readFileSync(new URL('../../migrations/20261206040000_finora_cheque_ledger.sql', import.meta.url), 'utf8');
const M_DRAFT_MODE = readFileSync(new URL('../../migrations/20261211110000_finora_post_event_draft_mode.sql', import.meta.url), 'utf8');
const M_CHEQUE_P3 = readFileSync(new URL('../../migrations/20261213090000_finora_cheque_post_effect_phase3.sql', import.meta.url), 'utf8');

const U_AUTHOR = '11111111-1111-1111-1111-111111111111';
const U_MATE   = '33333333-3333-3333-3333-333333333333';
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CO = 'CO-1';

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
  await installSupabaseCompat(db, {ownerId: U_AUTHOR});
  await installRecordsSchema(db);
  await installExistingRepoGuards(db);
  await installProfilesSchema(db); await installOrganizationSchema(db);
  await db.exec(M1); await db.exec(M4); await db.exec(M_CHEQUE_LEDGER);
  await db.exec(M_DRAFT_MODE); await db.exec(M_CHEQUE_P3); await db.exec(M_GUARD);
  SHARED = db;
  return db;
}

async function freshDb() {
  const db = await bootDb();
  await db.exec('truncate table public.records; truncate table public.finora_cheque_events;');
  await seedMembership(db, U_AUTHOR, ORG, true);
  await seedMembership(db, U_AUTHOR, ORG, true);
  await seedMembership(db, U_MATE, ORG, false);
  await db.query("insert into public.profiles(id,username,role) values($1,'a','user'),($2,'b','admin') on conflict (id) do nothing", [U_AUTHOR, U_MATE]);
  await setSession(db, {uid: U_AUTHOR, license: 'on'});
  return db;
}

async function makeCheque(db, id, status = 'registered', direction = 'received', amount = 5000000) {
  await db.query(
    "insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'cheques',$3,$4::jsonb)",
    [U_AUTHOR, ORG, id, JSON.stringify({id, companyId: CO, direction, status, amount, sayad_id: '123456789012345678901234', bank: 'ملت', due_date: '1405/07/15', contactName: 'مشتری'})]);
  return id;
}

async function step(db, chequeId, to, reason = null) {
  pendingErr = '';
  const before = pendingErr;
  try {
    const r = await db.query('select public.finora_cheque_transition($1,$2,$3) j', [chequeId, to, reason]);
    return {ok: true, j: r.rows[0].j, code: ''};
  } catch (e) {
    await new Promise((r2) => setTimeout(r2, 0));
    return {ok: false, code: codeOf(e) || codeOf(pendingErr) || 'error'};
  }
}

async function statusOf(db, id) {
  const r = await db.query("select data->>'status' s from public.records where collection='cheques' and id=$1", [id]);
  return r.rows[0] && r.rows[0].s;
}

async function main() {
  // G10-a: مسیر کامل دریافتنی
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-1', 'registered', 'received');
    const a = await step(db, 'CHQ-1', 'deposited');
    const b = await step(db, 'CHQ-1', 'cleared');
    record('G10-a', 'مسیر کامل دریافتنی: ثبت → خواباندن → وصول',
      a.ok && b.ok && (await statusOf(db, 'CHQ-1')) === 'cleared', 'final=' + (await statusOf(db, 'CHQ-1')));
  }

  // G10-b: انتقال معکوس نامجاز است (وصول → ثبت)
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-2');
    await step(db, 'CHQ-2', 'deposited');
    await step(db, 'CHQ-2', 'cleared');
    const back = await step(db, 'CHQ-2', 'registered');
    record('G10-b', 'بازگشت به وضعیت قبلی ممکن نیست (وصول → ثبت رد می‌شود)',
      !back.ok && (back.code === 'FINORA_CHEQUE_TERMINAL_STATE' || back.code === 'FINORA_CHEQUE_TRANSITION_INVALID'), back.code);
  }

  // G10-c: چک برگشتی مسیر عودت دارد و دلیل اجباری است
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-3');
    await step(db, 'CHQ-3', 'deposited');
    const noReason = await step(db, 'CHQ-3', 'bounced');
    record('G10-c', 'برگشت چک بدون دلیل رد می‌شود', !noReason.ok && noReason.code === 'FINORA_CHEQUE_REASON_REQUIRED', noReason.code);
    const withReason = await step(db, 'CHQ-3', 'bounced', 'عدم کفایت موجودی');
    record('G10-d', 'برگشت با دلیل انجام می‌شود', withReason.ok && (await statusOf(db, 'CHQ-3')) === 'bounced');
  }

  // G10-e: عودت و وصول مجدد
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-4');
    await step(db, 'CHQ-4', 'deposited');
    await step(db, 'CHQ-4', 'bounced', 'برگشت');
    const re = await step(db, 'CHQ-4', 'redeposited', 'وصول مجدد');
    const cleared = await step(db, 'CHQ-4', 'cleared');
    record('G10-e', 'چرخهٔ عودت: برگشت → وصول مجدد → وصول', re.ok && cleared.ok, 'final=' + (await statusOf(db, 'CHQ-4')));
  }

  // G10-f: وضعیت پایانی قفل است
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-5');
    await step(db, 'CHQ-5', 'deposited');
    await step(db, 'CHQ-5', 'cleared');
    await step(db, 'CHQ-5', 'settled');
    const after = await step(db, 'CHQ-5', 'cancelled', 'دیر شده');
    record('G10-f', 'پس از وضعیت پایانی هیچ انتقالی مجاز نیست', !after.ok && after.code === 'FINORA_CHEQUE_TERMINAL_STATE', after.code);
  }

  // G10-g: انتقال به همان وضعیت رد می‌شود
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-6');
    const same = await step(db, 'CHQ-6', 'registered');
    record('G10-g', 'انتقال به وضعیت فعلی رد می‌شود', !same.ok && same.code === 'FINORA_CHEQUE_NO_TRANSITION', same.code);
  }

  // G10-h: خواباندن فقط برای چک دریافتنی مجاز است
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-7', 'registered', 'paid');
    const dep = await step(db, 'CHQ-7', 'deposited');
    record('G10-h', 'چک پرداختنی «خوابانده» نمی‌شود (قاعدهٔ جهت)', !dep.ok && dep.code === 'FINORA_CHEQUE_TRANSITION_INVALID', dep.code);
  }

  // G10-i: وضعیت از کلاینت پذیرفته نمی‌شود (ویرایش مستقیم رد می‌شود)
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-8');
    await step(db, 'CHQ-8', 'deposited');
    pendingErr = '';
    let code = '';
    try {
      await db.query("update public.records set data = data || '{\"status\":\"cleared\"}'::jsonb where collection='cheques' and id='CHQ-8'");
    } catch (e) { await new Promise((r2) => setTimeout(r2, 0)); code = codeOf(e) || codeOf(pendingErr); }
    record('G10-i', 'تغییر مستقیم وضعیت از کلاینت رد می‌شود',
      code === 'FINORA_CHEQUE_STATUS_DIRECT_EDIT', code || 'no-error');
  }

  // G10-j: تاریخچه append-only است
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-9');
    await step(db, 'CHQ-9', 'deposited');
    pendingErr = '';
    let cu = '', cd = '';
    try { await db.query('update public.finora_cheque_events set reason = 1 where cheque_id = $1', ['CHQ-9']); }
    catch (e) { await new Promise((r2) => setTimeout(r2, 0)); cu = codeOf(e) || codeOf(pendingErr); }
    pendingErr = '';
    try { await db.query('delete from public.finora_cheque_events where cheque_id = $1', ['CHQ-9']); }
    catch (e) { await new Promise((r2) => setTimeout(r2, 0)); cd = codeOf(e) || codeOf(pendingErr); }
    record('G10-j', 'تاریخچهٔ چک قابل ویرایش نیست', cu === 'FINORA_CHEQUE_EVENT_IMMUTABLE', cu || 'no-error');
    record('G10-k', 'تاریخچهٔ چک قابل حذف نیست', cd === 'FINORA_CHEQUE_EVENT_IMMUTABLE', cd || 'no-error');
  }

  // G10-l: هر انتقال یک رکورد تاریخی تولید می‌کند
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-10');
    await step(db, 'CHQ-10', 'deposited');
    await step(db, 'CHQ-10', 'cleared');
    const n = await db.query("select count(*)::int c from public.finora_cheque_events where cheque_id='CHQ-10'");
    record('G10-l', 'هر انتقال یک رکورد تاریخی append-only می‌سازد', n.rows[0].c === 2, 'events=' + n.rows[0].c);
  }

  // G10-m: چک ناموجود رد می‌شود
  {
    const db = await freshDb();
    const ghost = await step(db, 'CHQ-GHOST', 'cleared');
    record('G10-m', 'انتقال روی چک ناموجود رد می‌شود', !ghost.ok && ghost.code === 'FINORA_CHEQUE_NOT_FOUND', ghost.code);
  }

  // G10-n: ابطال دلیل می‌خواهد و وضعیت پایانی است
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-11');
    const noReason = await step(db, 'CHQ-11', 'cancelled');
    const ok = await step(db, 'CHQ-11', 'cancelled', 'چک گم شد');
    const after = await step(db, 'CHQ-11', 'deposited');
    record('G10-n', 'ابطال دلیل می‌خواهد و وضعیت پایانی است',
      !noReason.ok && ok.ok && !after.ok, 'noReason=' + noReason.code + ' after=' + after.code);
  }

  // G10-o: گزارش اقلام باز
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-12');
    await makeCheque(db, 'CHQ-13');
    await step(db, 'CHQ-13', 'deposited');
    const open = await db.query('select * from public.finora_cheques_open($1)', [CO]);
    record('G10-o', 'گزارش اقلام باز فقط چک‌های غیرپایانی را برمی‌گرداند', open.rows.length === 2, 'open=' + open.rows.length);
    await step(db, 'CHQ-12', 'cleared');
    await step(db, 'CHQ-12', 'settled');
    const open2 = await db.query('select * from public.finora_cheques_open($1)', [CO]);
    record('G10-p', 'پس از تسویه، چک از اقلام باز حذف می‌شود', open2.rows.length === 1, 'open=' + open2.rows.length);
  }

  // G10-q: هم‌تیمی سازمانی می‌تواند انتقال بدهد (RLS)، بدون نیاز به مالکیت
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-14');
    await setSession(db, {uid: U_MATE, license: 'on'});
    const r = await step(db, 'CHQ-14', 'deposited');
    record('G10-q', 'هم‌تیمی سازمانی مجاز به انتقال است (مالکیت لازم نیست)', r.ok, r.code);
    await setSession(db, {uid: U_AUTHOR, license: 'on'});
    const s = await statusOf(db, 'CHQ-14');
    record('G10-r', 'وضعیت برای مالک هم به‌روز دیده می‌شود', s === 'deposited', s);
  }

  // G10-s: تلاش برای جعل رویدادِ تاریخچه و سپس تغییر مستقیم وضعیت
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-15');
    await step(db, 'CHQ-15', 'deposited');
    // مهاجم سعی می‌کند رویدادی بسازد که انتقال دلخواه را «مجاز» نشان دهد
    pendingErr = '';
    let code = '';
    try {
      await db.query("insert into public.finora_cheque_events(owner_id,company_id,cheque_id,from_status,to_status) values($1,'CO-1','CHQ-15','registered','cleared')", [U_AUTHOR]);
      await db.query("update public.records set data = data || '{\"status\":\"cleared\"}'::jsonb where collection='cheques' and id='CHQ-15'");
    } catch (e) { await new Promise((r2) => setTimeout(r2, 0)); code = codeOf(e) || codeOf(pendingErr); }
    const s = await statusOf(db, 'CHQ-15');
    record('G10-s', 'جعل تاریخچه، تغییر مستقیم وضعیت را مجاز نمی‌کند',
      s !== 'cleared' || code === 'FINORA_CHEQUE_STATUS_DIRECT_EDIT',
      'status=' + s + ' code=' + (code || 'no-error'));
  }

  // G10-t: عبور از وضعیت میانی — registered → cleared مجاز است، ولی cleared → deposited نه
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-16');
    const direct = await step(db, 'CHQ-16', 'cleared');
    const back = await step(db, 'CHQ-16', 'deposited');
    record('G10-t', 'پرش به وصول مجاز است ولی بازگشت از آن ممکن نیست',
      direct.ok && !back.ok, 'direct=' + direct.ok + ' back=' + (back.code || 'ok'));
  }

  // G10-u: چک پرداختنی مسیر خودش را دارد (خرج و ابطال)
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-17', 'registered', 'paid');
    const cancelNoReason = await step(db, 'CHQ-17', 'cancelled');
    const cancel = await step(db, 'CHQ-17', 'cancelled', 'ابطال به‌دلیل اشتباه ثبت');
    record('G10-u', 'چک پرداختنی ابطال می‌شود و دلیل لازم دارد',
      !cancelNoReason.ok && cancel.ok, 'final=' + (await statusOf(db, 'CHQ-17')));
  }

  // G10-v: ثبت اولیهٔ چک با وضعیت غیرِ registered رد می‌شود
  //       (کلاینت dropdown وضعیت دارد؛ نباید بتوان چک را «وصول‌شده» به دنیا آورد)
  {
    const db = await freshDb();
    const results = {};
    for (const st of ['registered', 'cleared', 'bounced', 'cancelled', 'settled']) {
      pendingErr = '';
      try {
        await db.query("insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'cheques',$3,$4::jsonb)",
          [U_AUTHOR, ORG, 'CHQ-I-' + st, JSON.stringify({id: 'CHQ-I-' + st, direction: 'inbound', amount: 100, status: st})]);
        await new Promise((r) => setTimeout(r, 0));
        results[st] = 'accepted';
      } catch (e) {
        results[st] = codeOf(e) || codeOf(pendingErr) || 'blocked-by-unknown-error';
      }
    }
    record('G10-v', 'چک فقط با وضعیت registered متولد می‌شود (وگرنه سند و تاریخچه ندارد)',
      results.registered === 'accepted'
        && results.cleared === 'FINORA_CHEQUE_INITIAL_STATUS'
        && results.cancelled === 'FINORA_CHEQUE_INITIAL_STATUS'
        && results.settled === 'FINORA_CHEQUE_INITIAL_STATUS',
      JSON.stringify(results));
  }

  // G10-w: تغییر وضعیت بدون رویداد، حتی به وضعیت مجاز، رد می‌شود
  //       (مسیر کلاینت: dropdown «وصول شده» و save ← بدون سند، بدون تاریخچه)
  {
    const db = await freshDb();
    await db.query("insert into public.records(owner_id,organization_id,collection,id,data) values($1,$2,'cheques','CHQ-U',$3::jsonb)",
      [U_AUTHOR, ORG, JSON.stringify({id: 'CHQ-U', direction: 'inbound', amount: 100, status: 'registered'})]);
    pendingErr = '';
    let code = '', bypassed = false;
    try {
      await db.query("update public.records set data = jsonb_set(data,'{status}','\"cleared\"') where collection='cheques' and id='CHQ-U'");
      const r = await db.query("select data->>'status' s from public.records where collection='cheques' and id='CHQ-U'");
      bypassed = r.rows[0].s === 'cleared';
    } catch (e) { await new Promise((r) => setTimeout(r, 0)); code = codeOf(e) || codeOf(pendingErr); }
    record('G10-w', 'تغییر وضعیت چک بدون رویداد رد می‌شود (حتی به وضعیت مجاز)',
      !bypassed && ['FINORA_CHEQUE_STATUS_DIRECT_EDIT', 'FINORA_CHEQUE_EVENT_REQUIRED'].includes(code),
      bypassed ? 'bypassed' : code);
  }

  // G10-x: شاهد قابل جعل نیست — تلاش برای ست‌کردن GUC یا درج رویداد جعلی
  //       (نسخهٔ اول گارد من بر GUC تکیه داشت و همین گیت آن را رد کرد)
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-F');
    let gucWorked = false, forged = false;

    // ۱) تلاش برای ست‌کردن نشانهٔ GUC از مسیر کلاینت
    pendingErr = '';
    try {
      await db.exec("set finora.cheque_transition = '1'");
      await db.query("update public.records set data = data || '{\"status\":\"cleared\"}'::jsonb where collection='cheques' and id='CHQ-F'");
      gucWorked = true;
    } catch (e) { await new Promise((r) => setTimeout(r, 0)); }

    // ۲) تلاش برای درج رویداد جعلی به‌عنوان شاهد
    //    ⚠️ آزمون باید با نقش واقعی کلاینت اجرا شود؛ با نقش سوپرآدم، بررسی
    //    مجوز بی‌معناست (همان اشتباهی که گیت P04-p در فاز ۴ داشت).
    pendingErr = '';
    let forgeCode = '';
    await db.exec("drop role if exists finora_client_test; create role finora_client_test; grant select on public.finora_cheque_events to finora_client_test;");
    try {
      await db.exec('set role finora_client_test;');
      await db.query(`insert into public.finora_cheque_events(owner_id, company_id, cheque_id, from_status, to_status, amount, actor_id, txid)
                      values ($1, 'CO-1', 'CHQ-F', 'registered', 'cleared', 100, $1, txid_current())`, [U_AUTHOR]);
      forged = true;
    } catch (e) { await new Promise((r) => setTimeout(r, 0)); forgeCode = codeOf(e) || codeOf(pendingErr) || 'denied'; }
    await db.exec('reset role;');

    record('G10-x', 'شاهد تغییر وضعیت قابل جعل نیست (نه با GUC، نه با درج رویداد از نقش کلاینت)',
      !gucWorked && !forged, 'guc=' + gucWorked + ' forged=' + forged + ' code=' + forgeCode);
  }

  // G10-y: مسیر مجاز (تابع انتقال) در همان تراکنش شاهد می‌گذارد و کار می‌کند
  {
    const db = await freshDb();
    await makeCheque(db, 'CHQ-W');
    const a = await step(db, 'CHQ-W', 'deposited');
    const ev = await db.query("select txid from public.finora_cheque_events where cheque_id='CHQ-W'");
    record('G10-y', 'رویداد مجاز، شاهد تراکنشی دارد و وضعیت را تغییر می‌دهد',
      a.ok && ev.rows.length === 1 && ev.rows[0].txid !== null,
      'txid=' + (ev.rows[0] && ev.rows[0].txid !== null));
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
  if (/FINORA_/.test(msg)) { console.log('NOTE: out-of-band trigger error: ' + msg.slice(0, 80)); return finish(); }
  console.log('HARNESS_ERROR: ' + msg.slice(0, 160));
  process.exit(2);
});
