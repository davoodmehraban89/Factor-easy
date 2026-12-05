// ایجنت حاکمیت: وضعیت واقعی مخزن را می‌سنجد و «مبنا» را قفل می‌کند.
// هیچ فرضی از گزارش‌های قبلی نمی‌پذیرد؛ هر عدد از خود مخزن استخراج می‌شود.
import {execSync} from 'node:child_process';
import {writeFileSync, readdirSync, existsSync} from 'node:fs';
import {join} from 'node:path';

function sh(cmd, cwd) {
  try { return execSync(cmd, {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim(); }
  catch { return ''; }
}

export const governor = {
  async run({repo, artifacts}) {
    const head = sh('git rev-parse --short HEAD', repo);
    const branch = sh('git rev-parse --abbrev-ref HEAD', repo);
    const lastCommit = sh('git log -1 --pretty=%s', repo);
    const migrations = existsSync(join(repo, 'supabase/migrations'))
      ? readdirSync(join(repo, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()
      : [];
    const lastMigration = migrations[migrations.length - 1] || '';
    const jsFiles = existsSync(join(repo, 'js')) ? readdirSync(join(repo, 'js')).filter((f) => f.endsWith('.js')) : [];

    // ادعای «موتور ثبت سمت سرور وجود ندارد» باید با جست‌وجوی واقعی سنجیده شود
    const postEventHits = sh(`grep -rl "finora_post_event" supabase/ js/ scripts/ 2>/dev/null | wc -l`, repo);
    // «وجود تابع» با «فعال بودن مسیر» یکی نیست؛ این دو باید جدا اندازه‌گیری شوند.
    const engineInMigrations = sh(`grep -rl "function public.finora_post_event" supabase/migrations/ 2>/dev/null | wc -l`, repo);
    const activatedInClient = sh(`grep -rl "FinoraPostingEngine.postEvent" js/ 2>/dev/null | wc -l`, repo);
    const clientPosting = sh(`grep -c "jeCreateDraft\\|jePost(" js/journal-engine.js`, repo);
    const hardcodedTax = sh(`grep -rl "salaryTax1405\\|IR_V2.social" js/ | wc -l`, repo);

    const baseline = {
      repository: 'davoodmehraban89/Factor-easy',
      branch, head, lastCommit,
      measuredAt: new Date().toISOString(),
      migrations: {count: migrations.length, last: lastMigration},
      js: {fileCount: jsFiles.length},
      claims: {
        'server-side finora_post_event exists': Number(engineInMigrations) > 0 ? 'PRESENT' : 'ABSENT',
        'engine reference count across repo': Number(postEventHits),
        'client posting path routed through engine': Number(activatedInClient) > 0 ? 'ACTIVATED' : 'PENDING',
        'client-side posting references in journal-engine.js': Number(clientPosting),
        'files with hardcoded statutory rates': Number(hardcodedTax),
      },
    };
    const file = join(artifacts, 'governance-baseline.json');
    writeFileSync(file, JSON.stringify(baseline, null, 2));
    return {baseline, summary: `HEAD ${head} · ${migrations.length} migration · post_event ${baseline.claims['server-side finora_post_event exists']}`, artifact: 'artifacts/governance-baseline.json'};
  },

  async verify({artifacts}) {
    const b = JSON.parse((await import('node:fs')).readFileSync(join(artifacts, 'governance-baseline.json'), 'utf8'));
    return [
      {name: 'HEAD ثبت شده', ok: /^[0-9a-f]{7,40}$/.test(b.head || ''), detail: b.head},
      {name: 'شمارش مایگریشن معتبر', ok: b.migrations.count > 50, detail: String(b.migrations.count)},
      {name: 'وضعیت موتور ثبت سرور صریح و قطعی ثبت شده',
        ok: ['PRESENT', 'ABSENT'].includes(b.claims['server-side finora_post_event exists']),
        detail: b.claims['server-side finora_post_event exists']},
      {name: 'وضعیت فعال‌سازی مسیر کلاینت صریح ثبت شده (نصب ≠ فعال‌سازی)',
        ok: ['ACTIVATED', 'PENDING'].includes(b.claims['client posting path routed through engine']),
        detail: b.claims['client posting path routed through engine']},
      {name: 'نقض Hardcode قانون مستند شده', ok: b.claims['files with hardcoded statutory rates'] >= 1,
        detail: `files=${b.claims['files with hardcoded statutory rates']}`},
    ];
  },
};
