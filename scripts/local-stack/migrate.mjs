// اجرای همهٔ مهاجرت‌های واقعی مخزن روی پایگاه‌دادهٔ آزمایشی محلی.
// مراحل: نقش‌های پایهٔ Supabase → اسکیماها/کمک‌تابع‌های storage → GoTrue → مهاجرت‌های محصول.
import pg from 'pg';
import fs from 'node:fs';
const ROOT = process.argv[2] || '/home/user/stack';
const REPO = process.argv[3] || process.cwd();
const PORT = Number(process.env.FINORA_LOCAL_PG_PORT || 5433);
const PHASE = process.argv[4] || 'base';   // base | product
const c = new pg.Client({host: '127.0.0.1', port: PORT, user: 'postgres', database: 'postgres'});
await c.connect();
const q = s => c.query(s);

await q(`do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin noinherit bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname='authenticator') then create role authenticator login password 'postgres' noinherit; end if;
end $$;`);
await q(`grant anon, authenticated, service_role to authenticator;`);
await q(`create schema if not exists auth; create schema if not exists private;
         create schema if not exists extensions; create schema if not exists storage;`);
await q(`create extension if not exists pgcrypto with schema extensions;`);
await q(`grant usage on schema auth, private, extensions, storage, public to anon, authenticated, service_role;
         grant all on all tables in schema storage to anon, authenticated, service_role;
         grant all on all functions in schema extensions to anon, authenticated, service_role;`);
// storage.buckets/objects و کمک‌تابع‌های آن در Supabase میزبانی‌شده موجودند؛ اینجا حداقلی ساخته می‌شوند
await q(`create table if not exists storage.buckets(id text primary key, name text not null, owner uuid, owner_id text,
  public boolean default false, avif_autodetection boolean default false, file_size_limit bigint,
  allowed_mime_types text[], type text default 'STANDARD', created_at timestamptz default now(), updated_at timestamptz default now());
create table if not exists storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text,
  owner uuid, owner_id text, metadata jsonb, path_tokens text[], version text, user_metadata jsonb,
  created_at timestamptz default now(), updated_at timestamptz default now(), last_accessed_at timestamptz);
create or replace function storage.foldername(name text) returns text[] language plpgsql as $$
declare _p text[]; begin select string_to_array(name,'/') into _p; return _p[1:array_length(_p,1)-1]; end $$;
create or replace function storage.filename(name text) returns text language plpgsql as $$
declare _p text[]; begin select string_to_array(name,'/') into _p; return _p[array_length(_p,1)]; end $$;
grant all on all tables in schema storage to anon, authenticated, service_role;
grant execute on all functions in schema storage to anon, authenticated, service_role;`);
await q(`create table if not exists local_migration_log(name text primary key, at timestamptz default now())`);

if (PHASE === 'product') {
  // مهاجرت‌های واقعی محصول، به ترتیب نام فایل، هرکدام در یک تراکنش.
  const dir = REPO + '/supabase/migrations';
  const done = new Set((await q('select name from local_migration_log')).rows.map(r => r.name));
  let ok = 0; const failed = [];
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    try {
      await q('begin');
      await q(fs.readFileSync(dir + '/' + f, 'utf8'));
      await q('commit');
      await q('insert into local_migration_log(name) values($1) on conflict do nothing', [f]);
      ok++;
    } catch (e) {
      await q('rollback');
      failed.push([f, String(e.message).slice(0, 120)]);
    }
  }
  console.log('مهاجرت‌های محصول: ' + ok + ' اجرا شد' + (failed.length ? ' | ناموفق: ' + failed.length : ''));
  for (const f of failed) console.log('  FAILED', f[0], '::', f[1]);
  if (failed.length) process.exitCode = 1;
}
await c.end();
if (PHASE !== 'product') console.log('نقش‌ها و اسکیماهای پایه آماده شد');
