-- ============================================================================
-- Harness آزمونِ «مهاجرت غیرقابل‌اجرا وجود ندارد».
--
-- این فایل فقط امکاناتی را می‌سازد که Supabase در محیط واقعی فراهم می‌کند و در
-- PostgreSQL خالی وجود ندارد: اسکیمای auth، اسکیمای storage، افزونه pgcrypto و
-- نقش‌های anon/authenticated/service_role. هیچ منطق دامنه‌ای اینجا ساخته نمی‌شود؛
-- بنابراین موفقیت مهاجرت‌ها به این فایل وابسته نیست، فقط به آنچه Supabase دارد.
-- ============================================================================
-- در Supabase، pgcrypto در اسکیمای extensions نصب می‌شود و توابع با پیشوند
-- extensions. صدا زده می‌شوند؛ همان چیدمان اینجا بازسازی می‌شود.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
do $$ begin create role supabase_admin nologin; exception when duplicate_object then null; end $$;
do $$ begin create role supabase_auth_admin nologin; exception when duplicate_object then null; end $$;

create schema if not exists auth;
-- Supabase نقش‌های کلاینت را با grant واقعی روی اسکیمای public می‌سازد؛ بدون
-- این، آزمون رفتاری با نقش authenticated به «permission denied for schema
-- public» می‌خورد و RLS سنجیده نمی‌شود.
grant usage on schema public to anon, authenticated, service_role;
-- در Supabase، توابع auth.* برای نقش authenticated قابل صدا زدن‌اند؛ همهٔ
-- سیاست‌ها و RPCهای ما به auth.uid() وابسته‌اند.
grant usage on schema auth to anon, authenticated, service_role;
create schema if not exists private;
create schema if not exists storage;
create schema if not exists extensions;

-- auth.users: در Supabase واقعی جدول است؛ مهاجرت‌های ما فقط به آن FK می‌دهند.
create table if not exists auth.users(
  id uuid primary key,
  email text,
  phone text,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- auth.uid()/auth.jwt(): در Supabase از ادعاهای JWT خوانده می‌شوند.
create or replace function auth.uid() returns uuid
language sql stable set search_path = ''
as $$ select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
  nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid $$;

create or replace function auth.jwt() returns jsonb
language sql stable set search_path = ''
as $$ select coalesce(nullif(current_setting('request.jwt.claim.jwt', true), '')::jsonb,
  nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;

-- storage.buckets/storage.objects: حداقلِ سازگار با سیاست‌های bucket اختصاصات اداری.
create table if not exists storage.buckets(
  id text primary key,
  name text not null,
  public boolean not null default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz not null default now()
);
-- ستون‌های storage.objects در Supabase: نام مسیر، مالک متنی و تفکیک پوشه با
-- storage.foldername(). مهاجرت‌های ما همهٔ این‌ها را واقعاً استفاده می‌کنند.
create table if not exists storage.objects(
  id uuid primary key default gen_random_uuid(),
  bucket_id text not null references storage.buckets(id) on delete cascade,
  name text not null,
  owner_id text,
  created_at timestamptz not null default now()
);

create or replace function storage.foldername(name text) returns text[]
language sql immutable as $$ select string_to_array($1, '/') $$;
alter table storage.objects enable row level security;
