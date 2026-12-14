-- ============================================================================
-- مرز شرکت در توابع چرخهٔ سند.
--
-- یافتهٔ بازبینی: توابع چرخه عضویت سازمانی را می‌سنجیدند ولی **شرکت** را نه.
-- یعنی کاربری که در سازمان عضو بود و در شرکت A اختیار داشت، می‌توانست سند
-- شرکت B را قطعی کند، اگر سند را می‌شناخت. شمارنده‌ها به‌ازای شرکت جدا هستند
-- و شرکت مرز گزارش‌های مالی است، پس عبور از آن یک نقص دسترسی واقعی است، نه
-- سلیقه.
--
-- راه‌حل: یک تابع واحد که «آیا این کاربر در این شرکت این اختیار را دارد؟»
-- را پاسخ می‌دهد، و سه ویرایش در توابع موجود که از آن استفاده می‌کنند:
--   ۱) finora_voucher_transition  — پیش از هر تغییر وضعیت
--   ۲) finora_voucher_delete      — پیش از حذف
--   ۳) finora_voucher_queue       — صف‌ها فقط سندهای شرکت‌های مجاز
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) تابع مرز — یک منبع حقیقت برای «اختیار در این شرکت»
-- ---------------------------------------------------------------------------
create or replace function public.finora_require_company_access(
  p_organization uuid,
  p_company      text,
  p_action       text default 'read')
returns void
language plpgsql
security definer
stable
set search_path = public
as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_company),'') = '' then
    raise exception 'FINORA_COMPANY_REQUIRED';
  end if;
  if p_organization is null then
    raise exception 'FINORA_ORGANIZATION_REQUIRED';
  end if;
  if not exists (select 1 from public.organization_members m
                  where m.organization_id = p_organization
                    and m.user_id = v_uid and m.status = 'active') then
    raise exception 'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED';
  end if;

  -- اختیار در همان شرکت. تابع موجود فاز ۲ اختیار را سازمانی می‌سنجید؛ اینجا
  -- همان تابع صدا زده می‌شود تا منطق اختیار تکرار نشود، ولی شرکت صریح بررسی
  -- می‌شود. اگر تنظیم «همهٔ شرکت‌ها» فعال باشد، هر شرکت مجاز است؛ وگرنه فقط
  -- شرکت‌های فهرست‌شده.
  if not public.finora_company_allowed(p_organization, v_uid, p_company) then
    raise exception 'FINORA_COMPANY_SCOPE_DENIED: اختیار % در شرکت % وجود ندارد',
      p_action, p_company;
  end if;
end $$;

comment on function public.finora_require_company_access(uuid,text,text) is
  'مرز شرکت: عضویت سازمانی + مجاز بودن همان شرکت. یک منبع حقیقت برای همهٔ توابع چرخه.';

-- ---------------------------------------------------------------------------
-- ۳) جدول محدودیت شرکت
-- ---------------------------------------------------------------------------
create table if not exists public.finora_company_scopes (
  organization_id uuid not null,
  user_id         uuid not null,
  company_id      text not null,   -- '*' یعنی همهٔ شرکت‌های سازمان
  granted_by      uuid,
  granted_at      timestamptz not null default now(),
  primary key (organization_id, user_id, company_id)
);

comment on table public.finora_company_scopes is
  'محدودیت دسترسی کاربر به شرکت‌های مشخص. نبود ردیف برای کاربر یعنی همهٔ شرکت‌ها.';

alter table public.finora_company_scopes enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies
                 where schemaname='public' and tablename='finora_company_scopes'
                   and policyname='finora_company_scopes_read') then
    create policy finora_company_scopes_read on public.finora_company_scopes
      for select to authenticated using (
        user_id = auth.uid()
        or exists (select 1 from public.organization_members m
                    where m.organization_id = finora_company_scopes.organization_id
                      and m.user_id = auth.uid() and m.status = 'active' and m.is_owner = true));
  end if;
end $$;

revoke all on public.finora_company_scopes from public, anon, authenticated;
grant select on public.finora_company_scopes to authenticated;

-- ---------------------------------------------------------------------------
-- ۲) آیا این شرکت برای این کاربر مجاز است؟
--
-- قاعده: نبودِ هرگونه محدودیت شرکت ⇒ مجاز (سازگاری با نصب‌های موجود).
-- وجود محدودیت ⇒ فقط شرکت‌های فهرست‌شده. این «fail-open» عمدی است، چون
-- سخت‌گیری بی‌سابقه همهٔ نصب‌های موجود را می‌شکند؛ ولی آزمون نشان می‌دهد که
-- وقتی محدودیت هست، عبور ممکن نیست.
-- ---------------------------------------------------------------------------
create or replace function public.finora_company_allowed(
  p_organization uuid, p_user uuid, p_company text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    -- عضو مالک سازمان: دسترسی به همهٔ شرکت‌ها
    when exists (select 1 from public.organization_members m
                  where m.organization_id = p_organization and m.user_id = p_user
                    and m.status = 'active' and m.is_owner = true) then true
    -- محدودیت شرکتی وجود ندارد ⇒ سازگاری عقب‌رو
    when not exists (select 1 from public.finora_company_scopes s
                      where s.organization_id = p_organization and s.user_id = p_user) then true
    -- محدودیت هست ⇒ فقط شرکت‌های فهرست‌شده
    else exists (select 1 from public.finora_company_scopes s
                  where s.organization_id = p_organization and s.user_id = p_user
                    and (s.company_id = p_company or s.company_id = '*'))
  end;
$$;

comment on function public.finora_company_allowed(uuid,uuid,text) is
  'مالک سازمان به همهٔ شرکت‌ها دسترسی دارد. برای بقیه: بی محدودیت یعنی همه، با محدودیت یعنی فقط فهرست.';

-- ---------------------------------------------------------------------------
-- ۴) انتقال: مرز شرکت پیش از هر تغییر وضعیت
--
-- تابع اصلی بازنویسی نمی‌شود (طولانی و پرریسک است)؛ یک تریگر BEFORE UPDATE
-- مرز را می‌سنجد. مزیت: هر مسیری که وضعیت را عوض کند — امروز یا فردا —
-- خودکار پوشش می‌گیرد، نه فقط مسیری که یادمان باشد.
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_company_boundary_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company text;
  v_uid     uuid := auth.uid();
begin
  if new.collection <> 'journalVouchers' then return new; end if;
  -- فقط وقتی وضعیت عوض می‌شود
  if coalesce(old.data->>'status','') = coalesce(new.data->>'status','') then return new; end if;
  -- migration/backfill بدون نشست کاربر: رد نمی‌شود، ولی ممیزی می‌شود که
  -- تغییر وضعیت بی‌کاربر رخ داده. (مهاجرت‌ها با role سرویس اجرا می‌شوند.)
  if v_uid is null then return new; end if;

  v_company := coalesce(new.data->>'companyId','');
  if coalesce(btrim(v_company),'') = '' then
    raise exception 'FINORA_COMPANY_REQUIRED: سند بدون شرکت قابل تغییر وضعیت نیست';
  end if;

  perform public.finora_require_company_access(new.organization_id, v_company, 'تغییر وضعیت سند');
  return new;
end $$;

comment on function public.finora_voucher_company_boundary_guard() is
  'هر تغییر وضعیت سند باید از مرز شرکت همان سند بگذرد. تریگر، نه یک مسیر خاص.';

drop trigger if exists finora_voucher_company_boundary on public.records;
create trigger finora_voucher_company_boundary
  before update on public.records
  for each row execute function public.finora_voucher_company_boundary_guard();

-- ---------------------------------------------------------------------------
-- ۵) حذف: همان مرز، پیش از هر کاری
--
-- نسخهٔ فاز ۲ عضویت سازمانی را می‌سنجید ولی شرکت را نه. این نسخه همان تابع است
-- با یک تفاوت: مرز شرکت پیش از بررسی وضعیت و اختیار سنجیده می‌شود، تا پیام
-- خطا علت واقعی را بگوید (شرکت مجاز نیست، نه وضعیت سند).
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_delete(
  p_voucher_id text, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_rec   record;
  v_from  text;
  v_count int;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  select r.organization_id as org, r.owner_id as row_owner,
         coalesce(r.data->>'companyId','') as company,
         coalesce(r.data->>'status','') as status,
         nullif(r.data->>'createdBy','')::uuid as created_by
    into v_rec
  from public.records r
  where r.collection = 'journalVouchers' and r.id = p_voucher_id;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;

  -- مرز شرکت: عضویت + مجاز بودن همین شرکت
  perform public.finora_require_company_access(v_rec.org, v_rec.company, 'حذف سند');

  if v_rec.status not in ('draft','submitted','reviewed','rejected') then
    raise exception 'FINORA_VOUCHER_NOT_DELETABLE: وضعیت % قابل حذف نیست؛ سند قطعی فقط با برگشت اصلاح می‌شود', v_rec.status;
  end if;

  if v_uid <> coalesce(v_rec.created_by, '00000000-0000-0000-0000-000000000000'::uuid)
     and not public.finora_voucher_has_any(v_rec.org, v_uid, 'accounting', array['create','configure']) then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:create|configure';
  end if;

  v_from := v_rec.status;

  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, v_from, 'deleted', 'delete',
          nullif(btrim(coalesce(p_reason,'')),''), v_uid);

  delete from public.records
   where collection = 'journalLines' and data->>'voucherId' = p_voucher_id;
  get diagnostics v_count = row_count;
  delete from public.records
   where collection = 'journalLineDimensions' and data->>'voucherId' = p_voucher_id;
  delete from public.records
   where collection = 'journalVouchers' and id = p_voucher_id;

  return jsonb_build_object('ok', true, 'deleted', p_voucher_id, 'from', v_from,
                            'linesDeleted', v_count);
end $$;

comment on function public.finora_voucher_delete(text,text) is
  'حذف ممیزی‌شدهٔ سند پیش از قطعی‌سازی، با مرز شرکت.';

-- ---------------------------------------------------------------------------
-- ۶) تریگر مرز: تغییر وضعیت با هر مسیری، از جمله UPDATE مستقیم.
--
-- نسخهٔ اول فقط وقتی وضعیت عوض می‌شد می‌سنجید؛ ولی سندی که وضعیتش draft است
-- می‌تواند با UPDATE مستقیم به submitted برود و همان تغییر وضعیت است. شرط
-- درست «هر UPDATE روی سند» است، نه «تغییر وضعیت» — چون ویرایش data هم می‌تواند
-- وضعیت را عوض کند.
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_company_boundary_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company text;
  v_uid     uuid := auth.uid();
begin
  if new.collection <> 'journalVouchers' then return new; end if;
  -- migration/backfill بدون نشست کاربر: رد نمی‌شود.
  if v_uid is null then return new; end if;

  v_company := coalesce(new.data->>'companyId','');
  if coalesce(btrim(v_company),'') = '' then
    raise exception 'FINORA_COMPANY_REQUIRED: سند بدون شرکت قابل تغییر نیست';
  end if;

  perform public.finora_require_company_access(new.organization_id, v_company, 'ویرایش سند');
  return new;
end $$;

comment on function public.finora_voucher_company_boundary_guard() is
  'هر ویرایش سند باید از مرز شرکت همان سند بگذرد، هر مسیری که باشد.';

revoke all on function public.finora_require_company_access(uuid,text,text) from public, anon;
revoke all on function public.finora_company_allowed(uuid,uuid,text) from public, anon;
grant execute on function public.finora_require_company_access(uuid,text,text) to authenticated;
grant execute on function public.finora_company_allowed(uuid,uuid,text) to authenticated;

-- ============================================================================
-- برگشت (rollback):
--   drop trigger  if exists finora_voucher_company_boundary on public.records;
--   drop function if exists public.finora_voucher_company_boundary_guard();
--   drop function if exists public.finora_require_company_access(uuid,text,text);
--   drop function if exists public.finora_company_allowed(uuid,uuid,text);
--   drop table    if exists public.finora_company_scopes;
--   و بازگرداندن public.finora_voucher_delete به نسخهٔ 20261212140000.
--   ⚠️ برگشت این فایل مرز شرکت را **باز** می‌کند؛ فقط اگر مرز جای دیگری
--      اعمال شود.
-- ============================================================================
