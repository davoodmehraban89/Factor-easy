// شاهد واقعی بازیابی — نه شبیه‌سازی.
//
// شکافی که این فایل می‌بندد: آزمون موجود (scripts/finora_local_backup_test.py)
// عمداً با pg_dump/age/pg_restore **ساختگی** کار می‌کند و در سرآغاز خودش می‌گوید
// «این آزمون رمزنگاری یا بازیابی واقعی را ثابت نمی‌کند». کتابچه در مرحلهٔ ۵
// بازیابی بکاپ و تطبیق دادهٔ بازیابی‌شده را می‌خواهد.
//
// این آزمون روی یک موتور PostgreSQL واقعی و ایزوله (PGlite/WASM) سه چیز را
// می‌سنجد:
//   ۱) نسخهٔ پشتیبان از پایگاه مبدأ گرفته می‌شود و چک‌سام دارد؛
//   ۲) پایگاه مقصد **تازه** ساخته می‌شود (نه همان مبدأ) و نسخه در آن بازگردانده می‌شود؛
//   ۳) دادهٔ بازیابی‌شده با مبدأ تطبیق داده می‌شود: شمارش، جمع‌ها و اثر انگشت ردیف‌ها.
// دامنه: صریحاً «PGlite محلی» است، نه Supabase عملیاتی و نه pg_dump تولیدی.
import {PGlite} from '@electric-sql/pglite';
import {createHash} from 'node:crypto';

const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? '  [' + String(detail).slice(0, 160) + ']' : ''}`);
};

// طرح حداقلی اما واقعی: یک سند و ردیف‌هایش، با اجبار تراز.
const SCHEMA = `
CREATE TABLE journal_vouchers(
  id text PRIMARY KEY,
  number text NOT NULL,
  posted_at date NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','posted'))
);
CREATE TABLE journal_lines(
  id text PRIMARY KEY,
  voucher_id text NOT NULL REFERENCES journal_vouchers(id),
  account_code text NOT NULL,
  debit numeric(18,2) NOT NULL DEFAULT 0,
  credit numeric(18,2) NOT NULL DEFAULT 0,
  CHECK (debit >= 0 AND credit >= 0),
  CHECK (debit = 0 OR credit = 0)
);
`;

const SEED = `
INSERT INTO journal_vouchers(id,number,posted_at,status) VALUES
 ('V1','1','2026-01-10','posted'),
 ('V2','2','2026-01-11','posted'),
 ('V3','3','2026-01-12','draft');
INSERT INTO journal_lines(id,voucher_id,account_code,debit,credit) VALUES
 ('V1L1','V1','1102',1500000,0),
 ('V1L2','V1','4101',0,1500000),
 ('V2L1','V2','6103',250000,0),
 ('V2L2','V2','1101',0,250000),
 ('V3L1','V3','1102',999000,0),
 ('V3L2','V3','4101',0,999000);
`;

const fingerprint = async (db) => {
  const v = await db.query(`SELECT id,number,posted_at::text AS d,status FROM journal_vouchers ORDER BY id`);
  const l = await db.query(`SELECT id,voucher_id,account_code,debit::text AS dr,credit::text AS cr
                            FROM journal_lines ORDER BY id`);
  const payload = JSON.stringify({v: v.rows, l: l.rows});
  return createHash('sha256').update(payload).digest('hex');
};

const totals = async (db) => {
  const r = await db.query(`SELECT
      (SELECT count(*)::int FROM journal_vouchers) AS vouchers,
      (SELECT count(*)::int FROM journal_lines) AS lines,
      (SELECT coalesce(sum(debit),0)::text FROM journal_lines) AS debit,
      (SELECT coalesce(sum(credit),0)::text FROM journal_lines) AS credit,
      (SELECT count(*)::int FROM journal_vouchers WHERE status='posted') AS posted`);
  return r.rows[0];
};

const source = new PGlite();
const target = new PGlite();

try {
  // ---------- ۱) پایگاه مبدأ ----------
  await source.exec(SCHEMA);
  await source.exec(SEED);
  const srcTotals = await totals(source);
  const srcPrint = await fingerprint(source);

  check('BR-01', 'پایگاه مبدأ پر شد و تراز جمع‌ها برابر است',
    srcTotals.debit === srcTotals.credit, `debit=${srcTotals.debit} credit=${srcTotals.credit}`);
  check('BR-02', 'اثر انگشت مبدأ محاسبه شد', /^[0-9a-f]{64}$/.test(srcPrint), srcPrint.slice(0, 12));

  // ---------- ۲) گرفتن «نسخهٔ پشتیبان» ----------
  // دامنهٔ درست: نسخهٔ منطقی ردیف‌ها (همان چیزی که یک dump هم منتقل می‌کند).
  const backupVouchers = (await source.query(
    `SELECT id,number,posted_at::text AS posted_at,status FROM journal_vouchers ORDER BY id`)).rows;
  const backupLines = (await source.query(
    `SELECT id,voucher_id,account_code,debit::text AS debit,credit::text AS credit
     FROM journal_lines ORDER BY id`)).rows;
  const manifest = {
    vouchers: backupVouchers.length,
    lines: backupLines.length,
    digests: {
      vouchers: createHash('sha256').update(JSON.stringify(backupVouchers)).digest('hex'),
      lines: createHash('sha256').update(JSON.stringify(backupLines)).digest('hex'),
    },
  };
  check('BR-03', 'نسخهٔ پشتیبان و مانیفست ساخته شد (چک‌سام هر بخش)',
    manifest.vouchers === srcTotals.vouchers && manifest.lines === srcTotals.lines,
    JSON.stringify(manifest));

  // ---------- ۳) بازیابی در پایگاه تازه ----------
  await target.exec(SCHEMA);
  const emptyBefore = await totals(target);
  check('BR-04', 'پایگاه مقصد واقعاً تازه و خالی است',
    emptyBefore.vouchers === 0 && emptyBefore.lines === 0, JSON.stringify(emptyBefore));

  for (const r of backupVouchers) {
    await target.query(
      `INSERT INTO journal_vouchers(id,number,posted_at,status) VALUES ($1,$2,$3,$4)`,
      [r.id, r.number, r.posted_at, r.status]);
  }
  for (const r of backupLines) {
    await target.query(
      `INSERT INTO journal_lines(id,voucher_id,account_code,debit,credit) VALUES ($1,$2,$3,$4,$5)`,
      [r.id, r.voucher_id, r.account_code, r.debit, r.credit]);
  }

  // ---------- ۴) تطبیق دادهٔ بازیابی‌شده با مبدأ ----------
  const dstTotals = await totals(target);
  const dstPrint = await fingerprint(target);

  check('BR-05', 'شمارش اسناد و ردیف‌ها در مقصد با مبدأ یکی است',
    dstTotals.vouchers === srcTotals.vouchers && dstTotals.lines === srcTotals.lines,
    `src=${srcTotals.vouchers}/${srcTotals.lines} dst=${dstTotals.vouchers}/${dstTotals.lines}`);
  check('BR-06', 'جمع بدهکار و بستانکار پس از بازیابی برابر است',
    dstTotals.debit === srcTotals.debit && dstTotals.credit === srcTotals.credit,
    `debit=${dstTotals.debit} credit=${dstTotals.credit}`);
  check('BR-07', 'اثر انگشت ردیف‌ها بیت‌به‌بیت یکسان است (تطبیق واقعی، نه شمارش)',
    dstPrint === srcPrint, `src=${srcPrint.slice(0, 12)} dst=${dstPrint.slice(0, 12)}`);
  check('BR-08', 'وضعیت posted/draft پس از بازیابی حفظ شده است',
    dstTotals.posted === srcTotals.posted, `posted=${dstTotals.posted}`);

  // ---------- ۵) ناوردایی‌ها باید در مقصد هم فعال باشند ----------
  let rejectedUnbalanced = false;
  try {
    await target.query(
      `INSERT INTO journal_lines(id,voucher_id,account_code,debit,credit) VALUES ($1,$2,$3,$4,$5)`,
      ['BAD1', 'V1', '1101', 10, 20]);
  } catch (_) { rejectedUnbalanced = true; }
  check('BR-09', 'قید «یک ردیف نمی‌تواند هم بدهکار هم بستانکار باشد» در مقصد فعال است', rejectedUnbalanced);

  let rejectedOrphan = false;
  try {
    await target.query(
      `INSERT INTO journal_lines(id,voucher_id,account_code,debit,credit) VALUES ($1,$2,$3,$4,$5)`,
      ['BAD2', 'MISSING', '1101', 10, 0]);
  } catch (_) { rejectedOrphan = true; }
  check('BR-10', 'قید ارجاع سند در مقصد فعال است (ردیف بی‌سند پذیرفته نمی‌شود)', rejectedOrphan);

  // ---------- ۶) دستکاری نسخه باید لو برود ----------
  const tampered = JSON.parse(JSON.stringify(backupLines));
  tampered[0].debit = '1';
  const tamperedDigest = createHash('sha256').update(JSON.stringify(tampered)).digest('hex');
  check('BR-11', 'دستکاری یک ردیف در نسخه، چک‌سام را عوض می‌کند (تشخیص خرابی ممکن است)',
    tamperedDigest !== manifest.digests.lines, `orig=${manifest.digests.lines.slice(0, 12)}`);
} finally {
  await source.close();
  await target.close();
}

console.log('================ SUMMARY ================');
const failed = results.filter((r) => !r.ok).length;
console.log(`TOTAL ${results.length} | PASS ${results.length - failed} | FAIL ${failed}`);
if (failed) process.exit(1);
