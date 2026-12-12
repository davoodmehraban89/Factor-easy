-- ============================================================================
-- فاز ۱ — شماره‌گذاری سند: عطف، موقت، قطعی
--
-- ⚠️ اعمال‌نشده روی Supabase عملیاتی — فقط در PGlite/آزمون اجرا می‌شود.
-- اجرای واقعی با مالک است و پیش از آن Phase 4 (بازگرداندن به موقت) لازم است.
--
-- مشکلی که حل می‌کند (یافتهٔ b، تأییدشده):
--   finora_ledger_next_number با `max(number)+1` کار می‌کند. سند حذف‌شده شماره‌اش
--   را برمی‌گرداند، پس شمارهٔ مصرف‌شده دوباره صادر می‌شود — در حسابداری ممنوع.
--   تنها یک فیلد `number` وجود دارد؛ عطف/موقت/قطعی نداریم.
--
-- قرارداد تازه (تصمیم مالک، ثبت‌شده در PROJECT_STATE):
--   * عطف (refNumber): یک شمارندهٔ پیوسته به‌ازای شرکت، در همهٔ سال‌های مالی.
--   * موقت (draftNumber) و قطعی (finalNumber): به‌ازای شرکت و سال مالی.
--   * شمارنده در جدول جدا با قفل ردیف اتمیک. هرگز max+1.
--   * شمارهٔ مصرف‌شده «سوزانده» می‌شود: حذف سند، شمارنده را عقب نمی‌برد.
--   * `number` قدیمی برای سازگاری می‌ماند تا مهاجرت کامل شود.
--
-- این مهاجرت هیچ دادهٔ موجودی را تغییر نمی‌دهد؛ backfill در فایل جدا و idempotent
-- است (20261212130000_finora_voucher_number_backfill.sql).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) جدول شمارنده — یک ردیف per (owner, company[, fiscal year], kind)
-- ---------------------------------------------------------------------------
create table if not exists public.finora_voucher_counters (
  owner_id     uuid  not null,
  company_id   text  not null,
  -- برای عطف، سال مالی خالی است (پیوسته در سال‌ها)
  fiscal_year  text  not null default '',
  kind         text  not null check (kind in ('ref','draft','final')),
  last_value   integer not null default 0 check (last_value >= 0),
  updated_at   timestamptz not null default now(),
  primary key (owner_id, company_id, fiscal_year, kind)
);

comment on table public.finora_voucher_counters is
  'شمارندهٔ اتمیک شماره‌های سند. فقط از راه توابع زیر افزایش می‌یابد؛ حذف سند شمارنده را عقب نمی‌برد.';

alter table public.finora_voucher_counters enable row level security;

do $$ begin
  -- مالک فقط شمارندهٔ خودش را می‌بیند
  if not exists (select 1 from pg_policies
                 where schemaname='public' and tablename='finora_voucher_counters'
                   and policyname='finora_voucher_counters_owner_read') then
    create policy finora_voucher_counters_owner_read on public.finora_voucher_counters
      for select to authenticated using (owner_id = auth.uid());
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- ۲) تابع اتمیک گرفتن شماره بعدی — قفل ردیف + upsert
--    خروجی: عدد صحیح بعدی. هیچ‌گاه max+1 روی خود اسناد.
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_next_number(
  p_owner    uuid,
  p_company  text,
  p_fiscal   text,
  p_kind     text)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_fy   text;
  v_next integer;
begin
  if auth.uid() is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if p_company is null or p_company = '' then raise exception 'FINORA_COMPANY_REQUIRED'; end if;
  if p_kind not in ('ref','draft','final') then raise exception 'FINORA_VOUCHER_NUMBER_KIND_INVALID: %', p_kind; end if;
  if p_owner <> auth.uid() then raise exception 'FINORA_OWNER_MISMATCH'; end if;

  -- عطف پیوسته در سال‌های مالی است، پس کلید سال ندارد.
  v_fy := case when p_kind = 'ref' then '' else coalesce(p_fiscal, '') end;
  if p_kind <> 'ref' and v_fy = '' then raise exception 'FINORA_FISCAL_YEAR_REQUIRED'; end if;

  -- ردیف را بساز (اگر نیست)، سپس قفلش کن؛ upsert + returning قفلِ ردیف را می‌دهد
  -- و دو نشست هم‌زمان نمی‌توانند یک شماره بگیرند.
  insert into public.finora_voucher_counters as c (owner_id, company_id, fiscal_year, kind, last_value)
  values (p_owner, p_company, v_fy, p_kind, 0)
  on conflict (owner_id, company_id, fiscal_year, kind) do nothing;

  update public.finora_voucher_counters c
     set last_value = c.last_value + 1,
         updated_at = now()
   where c.owner_id = p_owner and c.company_id = p_company
     and c.fiscal_year = v_fy and c.kind = p_kind
  returning c.last_value into v_next;

  return v_next;
end $$;

comment on function public.finora_voucher_next_number(uuid,text,text,text) is
  'شمارهٔ بعدی سند: عطف پیوسته در سال‌ها، موقت/قطعی به‌ازای سال مالی. اتمیک، بدون max+1.';

-- ---------------------------------------------------------------------------
-- ۳) تنظیم شمارنده هنگام backfill — هرگز عقب نمی‌رود (greatest)
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_counter_set(
  p_owner   uuid,
  p_company text,
  p_fiscal  text,
  p_kind    text,
  p_value   integer)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare v_fy text; v_out integer;
begin
  if auth.uid() is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if p_owner <> auth.uid() then raise exception 'FINORA_OWNER_MISMATCH'; end if;
  if p_kind not in ('ref','draft','final') then raise exception 'FINORA_VOUCHER_NUMBER_KIND_INVALID: %', p_kind; end if;
  v_fy := case when p_kind = 'ref' then '' else coalesce(p_fiscal, '') end;

  insert into public.finora_voucher_counters as c (owner_id, company_id, fiscal_year, kind, last_value)
  values (p_owner, p_company, v_fy, p_kind, greatest(coalesce(p_value,0), 0))
  on conflict (owner_id, company_id, fiscal_year, kind)
  do update set last_value = greatest(c.last_value, excluded.last_value), updated_at = now()
  returning c.last_value into v_out;

  return v_out;
end $$;

-- ---------------------------------------------------------------------------
-- ۴) نمایهٔ یکتا روی عطف — هر شرکت، هر سال: عطف تکراری ممکن نباشد.
--    (records یک جدول JSONB است؛ نمایهٔ یکتای جزئی روی data->>'refNumber')
-- ---------------------------------------------------------------------------
create unique index if not exists finora_vouchers_ref_unique
  on public.records ((data->>'companyId'), (data->>'refNumber'))
  where collection = 'journalVouchers'
    and coalesce(data->>'refNumber','') <> '';

-- موقت یکتا در (شرکت، سال مالی)
create unique index if not exists finora_vouchers_draft_unique
  on public.records ((data->>'companyId'), (data->>'fiscalYearId'), (data->>'draftNumber'))
  where collection = 'journalVouchers'
    and coalesce(data->>'draftNumber','') <> '';

-- قطعی یکتا در (شرکت، سال مالی)
create unique index if not exists finora_vouchers_final_unique
  on public.records ((data->>'companyId'), (data->>'fiscalYearId'), (data->>'finalNumber'))
  where collection = 'journalVouchers'
    and coalesce(data->>'finalNumber','') <> '';

-- ---------------------------------------------------------------------------
-- ۵) تخصیص سه شماره به یک سند موقت تازه (یک‌جا، اتمیک، idempotent)
--    اگر سند از قبل شماره داشته باشد، همان را برمی‌گرداند (idempotent).
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_assign_numbers(p_voucher_id text)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_rec record;
  v_ref integer; v_draft integer;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select r.owner_id, coalesce(r.data->>'companyId','') as company,
         coalesce(r.data->>'fiscalYearId','') as fiscal,
         coalesce(r.data->>'refNumber','') as ref_no,
         coalesce(r.data->>'draftNumber','') as draft_no
    into v_rec
  from public.records r
  where r.collection = 'journalVouchers' and r.id = p_voucher_id and r.owner_id = v_uid;

  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;
  if v_rec.company = '' then raise exception 'FINORA_COMPANY_REQUIRED'; end if;

  -- idempotent: اگر هر دو شماره موجودند، دوباره صادر نکن
  if v_rec.ref_no <> '' and v_rec.draft_no <> '' then
    return jsonb_build_object('refNumber', v_rec.ref_no, 'draftNumber', v_rec.draft_no, 'reused', true);
  end if;

  if v_rec.ref_no = '' then
    v_ref := public.finora_voucher_next_number(v_uid, v_rec.company, v_rec.fiscal, 'ref');
  else
    v_ref := v_rec.ref_no::integer;
  end if;

  if v_rec.draft_no = '' then
    v_draft := public.finora_voucher_next_number(v_uid, v_rec.company, v_rec.fiscal, 'draft');
  else
    v_draft := v_rec.draft_no::integer;
  end if;

  update public.records
     set data = data || jsonb_build_object('refNumber', v_ref::text, 'draftNumber', v_draft::text)
   where collection = 'journalVouchers' and id = p_voucher_id and owner_id = v_uid;

  return jsonb_build_object('refNumber', v_ref::text, 'draftNumber', v_draft::text, 'reused', false);
end $$;

-- ---------------------------------------------------------------------------
-- ۶) صدور شمارهٔ قطعی — فقط در لحظهٔ قطعی‌سازی (فاز ۲ آن را صدا می‌زند)
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_assign_final_number(p_voucher_id text)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_rec record; v_final integer;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select coalesce(r.data->>'companyId','') as company,
         coalesce(r.data->>'fiscalYearId','') as fiscal,
         coalesce(r.data->>'finalNumber','') as final_no
    into v_rec
  from public.records r
  where r.collection='journalVouchers' and r.id = p_voucher_id and r.owner_id = v_uid;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;

  if v_rec.final_no <> '' then return v_rec.final_no; end if;  -- idempotent

  v_final := public.finora_voucher_next_number(v_uid, v_rec.company, v_rec.fiscal, 'final');

  update public.records
     set data = data || jsonb_build_object('finalNumber', v_final::text)
   where collection='journalVouchers' and id = p_voucher_id and owner_id = v_uid;

  return v_final::text;
end $$;

-- ---------------------------------------------------------------------------
-- ۷) حذف سند موقت با snapshot ممیزی — شماره‌ها می‌سوزند و برنمی‌گردند
-- ---------------------------------------------------------------------------
create table if not exists public.finora_voucher_deletions (
  id           bigserial primary key,
  owner_id     uuid not null,
  company_id   text not null,
  voucher_id   text not null,
  ref_number   text,
  draft_number text,
  final_number text,
  snapshot     jsonb not null,   -- کل سند و آرتیکل‌ها، پیش از حذف
  reason       text,
  deleted_by   uuid not null,
  deleted_at   timestamptz not null default now()
);

comment on table public.finora_voucher_deletions is
  'ممیزی append-only حذف سند موقت. سه شماره حفظ می‌شود تا «سوخته» بمانند.';

alter table public.finora_voucher_deletions enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public'
                 and tablename='finora_voucher_deletions' and policyname='finora_voucher_deletions_owner_read') then
    create policy finora_voucher_deletions_owner_read on public.finora_voucher_deletions
      for select to authenticated using (owner_id = auth.uid());
  end if;
end $$;

create or replace function public.finora_voucher_delete_draft(p_voucher_id text, p_reason text default null)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_rec record; v_snapshot jsonb;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select r.owner_id, coalesce(r.data->>'companyId','') as company,
         coalesce(r.data->>'status','') as status, r.data
    into v_rec
  from public.records r
  where r.collection='journalVouchers' and r.id = p_voucher_id and r.owner_id = v_uid;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;

  -- فقط سند موقت حذف می‌شود؛ posted تغییرناپذیر است (R09)
  if v_rec.status <> 'draft' then
    raise exception 'FINORA_VOUCHER_NOT_DRAFT: %', v_rec.status;
  end if;

  select jsonb_build_object(
           'voucher', v_rec.data,
           'lines', coalesce((select jsonb_agg(l.data) from public.records l
                               where l.collection='journalLines' and l.owner_id = v_uid
                                 and l.data->>'voucherId' = p_voucher_id), '[]'::jsonb))
    into v_snapshot;

  insert into public.finora_voucher_deletions
    (owner_id, company_id, voucher_id, ref_number, draft_number, final_number,
     snapshot, reason, deleted_by)
  values (v_uid, v_rec.company, p_voucher_id,
          nullif(v_rec.data->>'refNumber',''), nullif(v_rec.data->>'draftNumber',''),
          nullif(v_rec.data->>'finalNumber',''), v_snapshot, p_reason, v_uid);

  delete from public.records
   where owner_id = v_uid and collection='journalLines' and data->>'voucherId' = p_voucher_id;
  delete from public.records
   where owner_id = v_uid and collection='journalVouchers' and id = p_voucher_id;

  -- شمارنده دست‌نخورده می‌ماند ⇒ شمارهٔ مصرف‌شده دوباره صادر نمی‌شود.
  return jsonb_build_object('ok', true, 'deleted', p_voucher_id,
                            'refNumber', v_rec.data->>'refNumber',
                            'draftNumber', v_rec.data->>'draftNumber');
end $$;

revoke all on function public.finora_voucher_next_number(uuid,text,text,text) from public, anon;
revoke all on function public.finora_voucher_counter_set(uuid,text,text,text,integer) from public, anon;
revoke all on function public.finora_voucher_assign_numbers(text) from public, anon;
revoke all on function public.finora_voucher_assign_final_number(text) from public, anon;
revoke all on function public.finora_voucher_delete_draft(text,text) from public, anon;

grant execute on function public.finora_voucher_assign_numbers(text) to authenticated;
grant execute on function public.finora_voucher_assign_final_number(text) to authenticated;
grant execute on function public.finora_voucher_delete_draft(text,text) to authenticated;
grant execute on function public.finora_voucher_counter_set(uuid,text,text,text,integer) to authenticated;

-- ============================================================================
-- ---------------------------------------------------------------------------
-- شمارندهٔ داخلی: بدون بررسی auth.uid()
-- چرا لازم است: توابع security definer با هویت مالک تابع اجرا می‌شوند، پس
-- auth.uid() دیگر کاربر واقعی نیست و بررسی مالکیت در مسیر قطعی‌سازی می‌شکست
-- (FINORA_OWNER_MISMATCH). این نسخه بدون بررسی هویت است و فقط از توابع
-- definer صدا زده می‌شود؛ اجرای مستقیم برای کاربر بسته است.
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_next_number_internal(
  p_owner uuid, p_company text, p_fiscal text, p_kind text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_scope text := case p_kind when 'ref' then 'company' else 'year' end;
  v_year  text := case p_kind when 'ref' then '' else coalesce(p_fiscal,'') end;
  v_next  integer;
begin
  insert into public.finora_voucher_counters(owner_id, company_id, fiscal_year, kind, last_value)
  values (p_owner, p_company, v_year, p_kind, 0)
  on conflict (owner_id, company_id, fiscal_year, kind) do nothing;

  update public.finora_voucher_counters
     set last_value = last_value + 1, updated_at = now()
   where owner_id = p_owner and company_id = p_company
     and fiscal_year = v_year and kind = p_kind
  returning last_value into v_next;

  return v_next;
end $$;

revoke all on function public.finora_voucher_next_number_internal(uuid,text,text,text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- نسخهٔ امن برای دروازهٔ گردش (فاز ۲)
-- finora_voucher_transition با security definer اجرا می‌شود و ممکن است کاربرِ
-- قطعی‌کننده مالک ردیف سند نباشد. این نسخه مالک ردیف را از خود سند می‌خواند،
-- ولی همان قرارداد شماره‌گذاری را دارد. اجرای مستقیم برای کاربر عادی بسته است.
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_assign_final_number_for(p_voucher_id text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_company text;
  v_fiscal text;
  v_existing text;
  v_next integer;
begin
  select r.owner_id,
         coalesce(r.data->>'companyId',''),
         coalesce(r.data->>'fiscalYearId',''),
         coalesce(r.data->>'finalNumber','')
    into v_owner, v_company, v_fiscal, v_existing
  from public.records r
  where r.collection = 'journalVouchers' and r.id = p_voucher_id;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;
  if v_existing <> '' then return v_existing; end if;

  v_next := public.finora_voucher_next_number_internal(v_owner, v_company, v_fiscal, 'final');

  update public.records
     set data = data || jsonb_build_object('finalNumber', v_next::text)
   where collection = 'journalVouchers' and id = p_voucher_id and owner_id = v_owner;

  return v_next::text;
end $$;

revoke all on function public.finora_voucher_assign_final_number_for(text) from public, anon, authenticated;

-- برگشت (rollback) — به ترتیب معکوس:
--   drop function if exists public.finora_voucher_delete_draft(text,text);
--   drop table    if exists public.finora_voucher_deletions;
--   drop function if exists public.finora_voucher_assign_final_number_for(text);
--   drop function if exists public.finora_voucher_next_number_internal(uuid,text,text,text);
--   drop function if exists public.finora_voucher_assign_final_number(text);
--   drop function if exists public.finora_voucher_assign_numbers(text);
--   drop index    if exists public.finora_vouchers_final_unique;
--   drop index    if exists public.finora_vouchers_draft_unique;
--   drop index    if exists public.finora_vouchers_ref_unique;
--   drop function if exists public.finora_voucher_counter_set(uuid,text,text,text,integer);
--   drop function if exists public.finora_voucher_next_number(uuid,text,text,text);
--   drop table    if exists public.finora_voucher_counters;
-- هیچ دادهٔ سندی در این rollback تغییر نمی‌کند؛ فیلدهای data دست‌نخورده می‌مانند.
-- ============================================================================
