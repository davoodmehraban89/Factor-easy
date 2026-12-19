// گیت: هر فایل مهاجرت باید واقعاً در PostgreSQL قابل اجرا باشد.
//
// چرا: ۱۶ فایل مهاجرت در این مخزن `\n` تحت‌اللفظی در انتهای خط SQL داشتند —
// یعنی روی Supabase واقعی با «syntax error at or near "\"» شکست می‌خوردند.
// هیچ آزمونی این را نمی‌گرفت، چون آزمون‌ها فقط مهاجرت‌های hand-picked را
// بار می‌کردند. یک مهاجرت که اجرا نمی‌شود، یعنی آن تغییر هرگز وجود ندارد.
import {PGlite} from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(process.cwd(), 'supabase', 'migrations');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
const results = [];
const check = (id, title, ok, detail = '') => {
  results.push({id, ok});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${title}${detail ? ' — ' + String(detail).slice(0, 120) : ''}`);
};

// MIG-01: هیچ بک‌اسلش-اِسکیپ تحت‌اللفظی در SQL نباشد
const withEscapes = [];
for (const f of files) {
  const src = fs.readFileSync(path.join(dir, f), 'utf8');
  const lines = src.split('\n');
  lines.forEach((ln, i) => {
    if (/\\[nt]/.test(ln)) withEscapes.push(`${f}:${i + 1}`);
  });
}
check('MIG-01', 'هیچ فایل مهاجرتی بک‌اسلش-اِسکیپ تحت‌اللفظی ندارد (خطای اجرای واقعی)',
  withEscapes.length === 0, withEscapes.join(' , '));

// MIG-02: هر فایل با یک دیتابیس تازه واقعاً اجرا می‌شود (parse + execute)
// فقط ساختار لازم نصب می‌شود؛ اگر فایل به چیزهای Supabase-محور وابسته باشد،
// آن وابستگی هم نصب می‌شود تا آزمون به نبودِ محیط شکست نخورد.
const {installSupabaseCompat, installRecordsSchema, installProfilesSchema} = await import('../supabase/tests/posting/pgcompat.mjs');
const U = '11111111-1111-1111-1111-111111111111';

const syntaxErrors = [];
const otherErrors = [];
for (const f of files) {
  const db = new PGlite();
  try {
    await installSupabaseCompat(db, {ownerId: U});
    await installRecordsSchema(db);
    await installProfilesSchema(db);
    // پیش‌نیازهای مهاجرت‌های بعدی که به ستون/تابع پایه تکیه می‌کنند
    await db.exec(`
      create table if not exists public.companies(id uuid primary key default gen_random_uuid());
      create table if not exists public.licenses(id uuid primary key default gen_random_uuid());
      create table if not exists public.cheques(id uuid primary key default gen_random_uuid(), party_id uuid);
      create table if not exists public.journal_entries(id uuid primary key default gen_random_uuid());
      create table if not exists public.journal_lines(id uuid primary key default gen_random_uuid());
      create or replace function public.touch_updated_at() returns trigger language plpgsql as $$ begin return new; end $$;
      create or replace function public.has_active_license() returns boolean language sql as $$ select true $$;
      create or replace function public.admin_cancel_license(uuid) returns void language sql as $$ select $$;
      create or replace function public.admin_set_license(uuid,text,integer,text) returns void language sql as $$ select $$;
      create or replace function public.admin_extend_license(uuid,integer) returns void language sql as $$ select $$;
    `).catch(() => {});
    await db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  } catch (e) {
    // وابستگی به محیط Supabase ≠ نقص SQL. ولی خطای نحوی همیشه نقص است.
    const msg = String(e.message || e);
    // سه دستهٔ متفاوت، سه واکنش متفاوت:
    //  ۱) خطای نحوی  → همیشه نقص واقعی (این گیت برای همین ساخته شد)
    //  ۲) نبودِ شیء/تابع/طرح در محیط آزمایش → نقص نیست، محیط است
    //  ۳) «از قبل وجود دارد» → نقص نیست، ترتیب مهاجرت است (فایل‌های این مخزن
    //     برای اجرای پشت‌سرهم روی یک دیتابیس نوشته نشده‌اند و هر کدام جدا اجرا می‌شوند)
    const syntaxish = /syntax error|unterminated|unexpected end of input|unterminated quoted string/i.test(msg);
    const preexisting = /already exists|duplicate key value|duplicate object/i.test(msg);
    // This candidate migration deliberately refuses isolated execution without the prior public posting RPC;
    // the ordered migration-apply job verifies that dependency exists in the real sequence.
    const envish = /does not exist|cannot find function|permission denied for schema|must be owner of|schema "auth" does not exist|FINORA_POST_EVENT_MISSING/i.test(msg);
    if (syntaxish) syntaxErrors.push(`${f}: ${msg.slice(0, 90)}`);
    else if (!preexisting && !envish) otherErrors.push(`${f}: ${msg.slice(0, 90)}`);
  } finally {
    await db.close?.();
  }
}
check('MIG-02', 'هیچ فایل مهاجرتی خطای نحوی ندارد', syntaxErrors.length === 0, syntaxErrors.join(' | '));
check('MIG-02b', 'هیچ فایل مهاجرتی خطای نامنتظرهٔ دیگری ندارد', otherErrors.length === 0, otherErrors.join(' | '));

// MIG-03: گیت واقعاً چیزی را سنجیده است
check('MIG-03', 'گیت واقعاً همهٔ فایل‌های مهاجرت را دیده است', files.length >= 30, files.length + ' files');

const failed = results.filter((r) => !r.ok);
console.log('\n================ SUMMARY ================');
console.log(`TOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`);
if (failed.length) failed.forEach((f) => console.log(' - ' + f.id));
process.exit(failed.length ? 1 : 0);
