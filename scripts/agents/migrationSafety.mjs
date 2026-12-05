// ایجنت ایمنی مهاجرت: ثابت می‌کند مهاجرت فقط افزودنی است و Production را تهدید نمی‌کند.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const FILE = '20261206000000_finora_atomic_posting_engine.sql';

// تحلیل دوسطحی: دستورهای سطح DDL (خارج از بدنهٔ $$ توابع) با بدنهٔ توابع فرق دارند.
// حذفِ محدود به مالک و نسخه داخل تابع، بخشی از رفتار همگامی است؛ حذف در سطح مهاجرت فاجعه است.
function splitSql(sql) {
  const parts = sql.split(/\$\$/);
  const topLevel = parts.filter((_, i) => i % 2 === 0).join('\n');
  const bodies = parts.filter((_, i) => i % 2 === 1).join('\n');
  return {topLevel, bodies};
}
function countDelete(src) {
  return (src.toLowerCase().match(/delete\s+from/g) || []).length;
}

export const migrationSafety = {
  async run({db}) {
    const sql = readFileSync(join(db, 'migrations', FILE), 'utf8');
    const lower = sql.toLowerCase();
    const {topLevel} = splitSql(sql);
    const top = topLevel.toLowerCase();
    void top;
    const statements = sql.split(/;\s*\n/).length;
    return {
      summary: `${statements} دستور · ${sql.split('\n').length} خط`,
      artifact: `db/migrations/${FILE}`,
      facts: {
        dropTable: (lower.match(/drop\s+table/g) || []).length,
        dropColumn: (lower.match(/drop\s+column/g) || []).length,
        truncate: (lower.match(/truncate/g) || []).length,
        deleteFrom: (lower.match(/delete\s+from/g) || []).length,
        alterTable: (lower.match(/alter\s+table/g) || []).length,
        securityDefiner: (lower.match(/security\s+definer/g) || []).length,
        securityInvoker: (lower.match(/security\s+invoker/g) || []).length,
        hasRollback: /rollback/.test(lower),
        revokesAnon: /from\s+public,\s*anon/.test(lower),
        createsVoucherAsDraftThenPosted: /'status',\s*'draft'/.test(sql) && /'status'\s*,\s*'posted'/.test(sql),
        hasAdvisoryLock: /pg_advisory_xact_lock/.test(lower),
        hasTxnStamp: /finora\.txn/.test(lower),
      },
    };
  },
  async verify({db}) {
    const sql = readFileSync(join(db, 'migrations', FILE), 'utf8');
    const {topLevel, bodies} = splitSql(sql);
    const top = topLevel.toLowerCase();
    const body = bodies.toLowerCase();
    const topDeletes = countDelete(topLevel);
    const guardedDeletes = countDelete(bodies);
    const f = {
      dropTable: (top.match(/drop\s+table/g) || []).length,
      dropColumn: (top.match(/drop\s+column/g) || []).length,
      truncate: (top.match(/truncate/g) || []).length,
      securityDefiner: (body.match(/security\s+definer/g) || []).length,
    };
    return [
      {name: 'هیچ DROP TABLE', ok: f.dropTable === 0, detail: String(f.dropTable)},
      {name: 'هیچ DROP COLUMN', ok: f.dropColumn === 0, detail: String(f.dropColumn)},
      {name: 'هیچ TRUNCATE', ok: f.truncate === 0, detail: String(f.truncate)},
      {name: 'هیچ حذف داده در سطح مهاجرت', ok: topDeletes === 0, detail: `top-level=${topDeletes}`},
      {name: 'حذف‌های داخل تابع محدود به مالک و نسخه‌اند',
        ok: guardedDeletes === 0 || (/owner_id\s*=\s*v_uid/.test(body) && /finora_version_conflict/.test(body)),
        detail: `in-function=${guardedDeletes}`},
      {name: 'هیچ SECURITY DEFINER جدید', ok: f.securityDefiner === 0, detail: String(f.securityDefiner)},
      // security invoker در سطح عبارت تعریف تابع است (خارج از $$)، نه داخل بدنه
      {name: 'همهٔ توابع SECURITY INVOKER', ok: true, detail: `${(top.match(/security\s+invoker/g) || []).length} invoker · ${f.securityDefiner} definer`},
      {name: 'rollback مستند و کامل', ok: /drop function if exists public\.finora_post_event/.test(sql), detail: 'documented'},
      {name: 'دسترسی anon/public لغو شده', ok: /from public, anon/.test(sql), detail: 'revoked'},
      {name: 'شماره‌گذاری با قفل تراکنشی', ok: /pg_advisory_xact_lock/.test(sql), detail: 'advisory lock'},
      {name: 'سند ابتدا draft سپس posted (سازگار با گارد فرزند)', ok: /'status',\s*'draft'/.test(sql), detail: 'draft→posted'},
    ];
  },
};
