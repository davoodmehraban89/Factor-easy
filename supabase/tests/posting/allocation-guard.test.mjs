// R2 / G08 — گیت‌های تضمین سروری تخصیص دریافت/پرداخت به فاکتور.
// هر ادعای «ماندهٔ فاکتور محافظت می‌شود» باید اینجا اثبات شود، وگرنه وجود ندارد.
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {installSupabaseCompat, installRecordsSchema, installExistingRepoGuards, setSession} from './pgcompat.mjs';

const MIGRATION = readFileSync(new URL('../../migrations/20261206010000_finora_payment_allocation_guard.sql', import.meta.url), 'utf8');
const OWNER = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
const CO = 'CO-1';
const INV = 'INV-1';
const PUR = 'PUR-1';

const results = [];
let failures = 0;
function record(id, title, ok, code = '') {
  results.push({id, title, ok, code});
  if (!ok) failures++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + id + '  ' + title + (code ? '  [' + code + ']' : ''));
}

let SHARED = null;
async function bootDb() {
  if (SHARED) return SHARED;
  const db = new PGlite();
  await installSupabaseCompat(db, {ownerId: OWNER});
  await installRecordsSchema(db);
  // تریگرهای موجود مخزن (قفل سند قطعی/شماره) — تا تداخل با آن‌ها هم دیده شود
  await installExistingRepoGuards(db);
  // مهاجرت‌های R1 و R2 با ترتیب واقعی
  await db.exec(readFileSync(new URL('../../migrations/20261206000000_finora_atomic_posting_engine.sql', import.meta.url), 'utf8'));
  await db.exec(MIGRATION);
  SHARED = db;
  return db;
}

async function freshDb() {
  const db = await bootDb();
  await db.exec('truncate table public.records');
  await setSession(db, {uid: OWNER, license: 'on'});
  const put = (col, id, data) => db.query(
    'insert into public.records(owner_id,collection,id,data) values($1,$2,$3,$4::jsonb)',
    [OWNER, col, id, JSON.stringify(data)]);
  await put('companies', CO, {id: CO, name: 'شرکت آزمون'});
  await put('invoices', INV, {id: INV, companyId: CO, contactId: 'CT-1', grandTotal: 1000000, status: 'posted'});
  await put('purchases', PUR, {id: PUR, companyId: CO, supplierId: 'SP-1', grandTotal: 500000, status: 'posted'});
  return db;
}

async function pay(db, id, invType, invId, amount, extra = {}) {
  try {
    await db.query(
      "insert into public.records(owner_id,collection,id,data) values($1,'payments',$2,$3::jsonb)",
      [OWNER, id, JSON.stringify({id, companyId: CO, direction: invType === 'sale' ? 'inbound' : 'outbound', invoiceType: invType, invoiceId: invId, amount, ...extra})]);
    return {ok: true};
  } catch (e) {
    const m = String(e.message || e);
    return {ok: false, code: (m.match(/FINORA_[A-Z_]+/) || [''])[0], message: m.slice(0, 160)};
  }
}

async function main() {
  // G08-a: تخصیص کامل مجاز است
  {
    const db = await freshDb();
    const r = await pay(db, 'PAY-1', 'sale', INV, 1000000);
    record('G08-a', 'تخصیص کامل (۱۰۰٪) فاکتور پذیرفته می‌شود', r.ok, r.code || '');
  }

  // G08-b: تخصیص بیش از مانده رد می‌شود — همان شکافی که در مرورگر باز بود
  {
    const db = await freshDb();
    await pay(db, 'PAY-1', 'sale', INV, 600000);
    const r = await pay(db, 'PAY-2', 'sale', INV, 600000);
    record('G08-b', 'تخصیص مجموع بیش از ماندهٔ فاکتور رد می‌شود',
      !r.ok && r.code === 'FINORA_ALLOCATION_EXCEEDS_INVOICE', r.code || 'no-error');
  }

  // G08-c: دقیقاً پر کردن مانده در دو مرحله مجاز است (مرز)
  {
    const db = await freshDb();
    await pay(db, 'PAY-1', 'sale', INV, 400000);
    const r = await pay(db, 'PAY-2', 'sale', INV, 600000);
    record('G08-c', 'پر کردن دقیقاً تا سقف مانده مجاز است (مرز ۱۰۰٪)', r.ok, r.code || '');
  }

  // G08-d: یک ریال بیشتر رد می‌شود (مرز سخت)
  {
    const db = await freshDb();
    await pay(db, 'PAY-1', 'sale', INV, 999999);
    const r = await pay(db, 'PAY-2', 'sale', INV, 2);
    record('G08-d', 'یک واحد بیش از مانده رد می‌شود (مرز سخت، نه تقریبی)',
      !r.ok && r.code === 'FINORA_ALLOCATION_EXCEEDS_INVOICE', r.code || 'no-error');
  }

  // G08-e: سند برگشت‌شده فضای تخصیص را آزاد می‌کند
  {
    const db = await freshDb();
    await pay(db, 'PAY-1', 'sale', INV, 1000000);
    await db.query("update public.records set data = data || '{\"status\":\"reversed\",\"reversedAt\":\"1405/05/12\"}'::jsonb where collection='payments' and id='PAY-1'");
    const r = await pay(db, 'PAY-2', 'sale', INV, 1000000);
    record('G08-e', 'برگشت سند، فضای تخصیص را آزاد می‌کند (مانده دوباره کامل)', r.ok, r.code || '');
  }

  // G08-f: حذف فیزیکی سند پرداخت ممنوع است (فصل ۱۴)
  {
    const db = await freshDb();
    await pay(db, 'PAY-1', 'sale', INV, 500000);
    let code = '';
    try {
      await db.query("delete from public.records where collection='payments' and id='PAY-1'");
    } catch (e) { code = (String(e.message || e).match(/FINORA_[A-Z_]+/) || [''])[0]; }
    record('G08-f', 'حذف فیزیکی سند پرداخت رد می‌شود؛ اصلاح با برگشت', code === 'FINORA_ALLOCATION_DELETE_FORBIDDEN', code || 'no-error');
  }

  // G08-g: فاکتور ناموجود رد می‌شود (نه تخصیص روی سند خیالی)
  {
    const db = await freshDb();
    const r = await pay(db, 'PAY-1', 'sale', 'INV-GHOST', 1000);
    record('G08-g', 'تخصیص به فاکتور ناموجود رد می‌شود', !r.ok && r.code === 'FINORA_INVOICE_NOT_FOUND', r.code || 'no-error');
  }

  // G08-h: نوع سند نامعتبر رد می‌شود
  {
    const db = await freshDb();
    const r = await pay(db, 'PAY-1', 'expense', INV, 1000);
    record('G08-h', 'نوع فاکتور نامعتبر رد می‌شود', !r.ok && r.code === 'FINORA_INVOICE_TYPE_INVALID', r.code || 'no-error');
  }

  // G08-i: مبلغ منفی تخصیص رد می‌شود
  {
    const db = await freshDb();
    const r = await pay(db, 'PAY-1', 'sale', INV, 100, {allocatedAmount: -5});
    record('G08-i', 'تخصیص منفی رد می‌شود', !r.ok && r.code === 'FINORA_ALLOCATION_NEGATIVE', r.code || 'no-error');
  }

  // G08-j: خرید و فروش جدا شمرده می‌شوند (نشت بین دو فاکتور رخ نمی‌دهد)
  {
    const db = await freshDb();
    await pay(db, 'PAY-1', 'sale', INV, 1000000);
    const r = await pay(db, 'PAY-2', 'purchase', PUR, 500000);
    record('G08-j', 'ماندهٔ فروش و خرید جدا محاسبه می‌شوند', r.ok, r.code || '');
    const r2 = await pay(db, 'PAY-3', 'purchase', PUR, 1);
    record('G08-k', 'سقف خرید نیز مستقل اعمال می‌شود', !r2.ok && r2.code === 'FINORA_ALLOCATION_EXCEEDS_INVOICE', r2.code || 'no-error');
  }

  // G08-l: ویرایش همان سند، ماندهٔ خودش را دوباره مصرف نمی‌کند
  {
    const db = await freshDb();
    await pay(db, 'PAY-1', 'sale', INV, 700000);
    let code = '';
    try {
      await db.query("update public.records set data = data || '{\"amount\":800000}'::jsonb where collection='payments' and id='PAY-1'");
    } catch (e) { code = (String(e.message || e).match(/FINORA_[A-Z_]+/) || [''])[0]; }
    record('G08-l', 'ویرایش همان سند تا سقف مجاز است (خودش را دو بار نمی‌شمارد)', code === '', code);
  }

  // G08-m: ویرایشی که از سقف بگذرد رد می‌شود
  {
    const db = await freshDb();
    await pay(db, 'PAY-1', 'sale', INV, 700000);
    await pay(db, 'PAY-2', 'sale', INV, 200000);
    let code = '';
    try {
      await db.query("update public.records set data = data || '{\"amount\":900000}'::jsonb where collection='payments' and id='PAY-1'");
    } catch (e) { code = (String(e.message || e).match(/FINORA_[A-Z_]+/) || [''])[0]; }
    record('G08-m', 'ویرایشی که مجموع را از سقف بگذراند رد می‌شود', code === 'FINORA_ALLOCATION_EXCEEDS_INVOICE', code || 'no-error');
  }

  // G08-n: هیچ سند تخصیص‌یافته‌ای نباید از سقف گذشته باشد (گیت بازرسی)
  {
    const db = await freshDb();
    await pay(db, 'PAY-1', 'sale', INV, 1000000);
    const bad = await db.query("select * from public.finora_payment_allocation_consistency($1)", [OWNER]);
    record('G08-n', 'گیت بازرسی: پس از تخصیص درست، هیچ تخلفی گزارش نمی‌شود', bad.rows.length === 0, bad.rows.length + ' rows');
  }

  // G08-o: جداسازی مالک — تخصیص یک مالک روی فاکتور مالک دیگر رد می‌شود
  {
    const db = await freshDb();
    await setSession(db, {uid: OTHER, license: 'on'});
    let code = '';
    try {
      await db.query("insert into public.records(owner_id,collection,id,data) values($1,'payments','PAY-X',$2::jsonb)",
        [OTHER, JSON.stringify({id: 'PAY-X', companyId: CO, direction: 'inbound', invoiceType: 'sale', invoiceId: INV, amount: 1000})]);
    } catch (e) { code = (String(e.message || e).match(/FINORA_[A-Z_]+/) || [''])[0]; }
    record('G08-o', 'تخصیص به فاکتور مالک دیگر ممکن نیست', code === 'FINORA_INVOICE_NOT_FOUND', code || 'no-error');
  }

  // G08-p: سند بدون تخصیص (invoiceId خالی) دست‌نخورده می‌ماند — بدون تغییر رفتار
  {
    const db = await freshDb();
    let code = '';
    try {
      await db.query("insert into public.records(owner_id,collection,id,data) values($1,'payments','PAY-FREE',$2::jsonb)",
        [OWNER, JSON.stringify({id: 'PAY-FREE', companyId: CO, direction: 'inbound', amount: 5000})]);
    } catch (e) { code = String(e.message || e).slice(0, 80); }
    record('G08-p', 'سند پرداخت بدون تخصیص مثل قبل پذیرفته می‌شود (بدون تغییر رفتار)', code === '', code);
  }

  // G08-q: دو نوشتن هم‌زمان نباید هر دو مانده را «کافی» ببینند (اثبات قفل)
  {
    const db = await freshDb();
    const a = pay(db, 'PAY-A', 'sale', INV, 600000);
    const b = pay(db, 'PAY-B', 'sale', INV, 600000);
    const [ra, rb] = await Promise.all([a, b]);
    const okCount = [ra, rb].filter((r) => r.ok).length;
    const blocked = [ra, rb].filter((r) => !r.ok && r.code === 'FINORA_ALLOCATION_EXCEEDS_INVOICE').length;
    // ⚠️ PGlite تک‌رشته است: این آزمون ترتیب منطقی را می‌سنجد، نه قفل واقعی.
    // اثبات قفل به Postgres چنداتصالی نیاز دارد (gate G08-t).
    record('G08-q', 'ترتیب منطقی: از دو تخصیص ۶۰٪ فقط یکی پذیرفته می‌شود (قفل واقعی: G08-t)',
      okCount === 1 && blocked === 1, 'ok=' + okCount + ' blocked=' + blocked);

    const total = await db.query(
      "select coalesce(sum(coalesce(nullif(data->>'allocatedAmount','')::numeric, nullif(data->>'amount','')::numeric,0)),0)::text t from public.records where collection='payments'");
    record('G08-r', 'جمع تخصیص پس از هم‌زمانی از ماندهٔ فاکتور عبور نمی‌کند',
      Number(total.rows[0].t) <= 1000000, total.rows[0].t);
  }

  // G08-u: RPC مرجع — کلاینت نباید مانده را حدس بزند
  {
    const db = await freshDb();
    await pay(db, 'PAY-1', 'sale', INV, 400000);
    const t = await db.query("select public.finora_allocation_totals('sale',$1) j", [INV]);
    const j = t.rows[0].j;
    record('G08-u', 'RPC مرجع: سقف/تخصیص/مانده دقیق برمی‌گردد',
      j.ok === true && Number(j.settleable) === 1000000 && Number(j.allocated) === 400000 && Number(j.remaining) === 600000,
      'settleable=' + j.settleable + ' allocated=' + j.allocated + ' remaining=' + j.remaining);
    const full = await db.query("select public.finora_allocation_totals('sale',$1) j", [INV]);
    record('G08-v', 'RPC مرجع وضعیت «تسویه کامل» را اعلام می‌کند', full.rows[0].j.fullySettled === false);
  }

  // G08-t: اثبات وجود قفل در متن مهاجرت (جایگزین صادقانهٔ آزمون چنداتصالی)
  {
    const hasLock = /pg_advisory_xact_lock\s*\(/.test(MIGRATION);
    const lockKeyed = /hashtextextended\('finora:alloc\|'/.test(MIGRATION);
    record('G08-t', 'قفل advisory تراکنشی روی کلید فاکتور وجود دارد (پیش‌شرط هم‌زمانی واقعی)',
      hasLock && lockKeyed, 'lock=' + hasLock + ' keyed=' + lockKeyed);
  }

  // G08-s: سقف واقعاً از دادهٔ سند خوانده می‌شود، نه یک عدد ثابت
  {
    const db = await freshDb();
    await db.query("update public.records set data = data || '{\"grandTotal\":250000}'::jsonb where collection='invoices' and id=$1", [INV]);
    const r1 = await pay(db, 'PAY-1', 'sale', INV, 250000);
    const r2 = await pay(db, 'PAY-2', 'sale', INV, 1);
    record('G08-s', 'سقف از مبلغ خود سند خوانده می‌شود (بدون عدد Hardcode)',
      r1.ok && !r2.ok && r2.code === 'FINORA_ALLOCATION_EXCEEDS_INVOICE', r2.code || 'no-error');
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n================ SUMMARY ================');
  console.log('TOTAL ' + results.length + ' | PASS ' + (results.length - failed.length) + ' | FAIL ' + failed.length);
  if (failed.length) failed.forEach((f) => console.log(' - ' + f.id + ' [' + f.code + ']'));
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.log('HARNESS_ERROR: ' + (e && e.message)); process.exit(2); });
