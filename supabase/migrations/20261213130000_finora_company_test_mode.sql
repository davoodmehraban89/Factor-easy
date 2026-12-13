-- ============================================================================
-- فاز ۵ (واقعی) — حالت آزمون سمت سرور، هر شرکت، فقط مالک.
--
-- نسخهٔ قبلی یک پرچم در حافظهٔ مرورگر بود: هر کسی با کنسول مرورگر می‌توانست
-- روشنش کند و هیچ نوشتنی در سرور سنجیده نمی‌شد. یعنی «حالت آزمون» فقط یک
-- برچسب بود، نه یک دروازه.
--
-- این نسخه:
--   * پرچم را در جدول نگه می‌دارد، به‌ازای (سازمان، شرکت).
--   * فقط مالک سازمان می‌تواند روشن/خاموش کند. نه مدیر، نه حسابدار.
--   * روشن‌بودنش دو عمل پرخطر را **مجاز** می‌کند: بازگشت سند قطعی به موقت و
--     حذف مستقیم سند. هر دو با دلیل اجباری و ممیزی.
--   * خاموش‌بودنش همان دو عمل را **رد** می‌کند. این مهم‌ترین بخش است: آزمون
--     باید ثابت کند که در حالت خاموش کارها رد می‌شوند، نه فقط در حالت روشن
--     کار می‌کنند.
--
-- چرا این دو عمل؟ چون هر دو «تاریخ مالی را پاک می‌کنند». بازگشت قطعی و حذف
-- مستقیم چیزهایی هستند که در یک سیستم حسابداری نباید اتفاقی باشند.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) جدول پرچم — یک ردیف per (سازمان، شرکت)
-- ---------------------------------------------------------------------------
create table if not exists public.finora_company_test_mode (
  organization_id uuid not null,
  company_id      text not null,
  enabled         boolean not null default false,
  -- خاموش به‌صورت پیش‌فرض؛ حتی ردیف موجود هم می‌تواند خاموش باشد.
  enabled_by      uuid,
  enabled_at      timestamptz,
  disabled_by     uuid,
  disabled_at     timestamptz,
  note            text,
  primary key (organization_id, company_id)
);

comment on table public.finora_company_test_mode is
  'حالت آزمون هر شرکت. پیش‌فرض خاموش. فقط مالک سازمان روشن/خاموش می‌کند.';

alter table public.finora_company_test_mode enable row level security;

-- خواندن برای همهٔ اعضای سازمان (که بدانند داده آزمایشی است)، نوشتن هرگز
-- مستقیم — فقط از راه تابع زیر.
do $$ begin
  if not exists (select 1 from pg_policies
                 where schemaname='public' and tablename='finora_company_test_mode'
                   and policyname='finora_test_mode_member_read') then
    create policy finora_test_mode_member_read on public.finora_company_test_mode
      for select to authenticated using (
        exists (select 1 from public.organization_members m
                 where m.organization_id = finora_company_test_mode.organization_id
                   and m.user_id = auth.uid() and m.status = 'active'));
  end if;
end $$;

revoke all on public.finora_company_test_mode from public, anon, authenticated;
grant select on public.finora_company_test_mode to authenticated;

-- ---------------------------------------------------------------------------
-- ۲) خواندن وضعیت — برای دروازه‌ها و برای بنر
-- ---------------------------------------------------------------------------
create or replace function public.finora_test_mode_enabled(
  p_organization uuid, p_company text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select coalesce((select t.enabled from public.finora_company_test_mode t
                    where t.organization_id = p_organization
                      and t.company_id = p_company), false);
$$;

comment on function public.finora_test_mode_enabled(uuid,text) is
  'حالت آزمون این شرکت روشن است؟ نبودِ ردیف یعنی خاموش.';

-- ---------------------------------------------------------------------------
-- ۳) روشن/خاموش — فقط مالک سازمان
--
-- «مالک» یعنی organization_members.is_owner = true و status='active'.
-- عمداً هیچ اختیار حسابداری‌ای جایگزین آن نمی‌شود: حتی حسابداری با
-- accounting:configure نمی‌تواند دادهٔ آزمایشی روی دفتر واقعی روشن کند.
-- خاموش‌کردن هم فقط مالک می‌تواند — وگرنه یک کاربر می‌تواند دروازه‌ای را که
-- خودش را محدود می‌کند خاموش کند.
-- ---------------------------------------------------------------------------
create or replace function public.finora_test_mode_set(
  p_company  text,
  p_enabled  boolean,
  p_note     text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_was boolean;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_company),'') = '' then
    raise exception 'FINORA_COMPANY_REQUIRED';
  end if;

  -- سازمان از عضویت فعال خودِ کاربر گرفته می‌شود، نه از ورودی: وگرنه کاربر
  -- می‌توانست برای سازمانی که عضو نیست پرچم بگذارد.
  select m.organization_id into v_org
    from public.organization_members m
   where m.user_id = v_uid and m.status = 'active' and m.is_owner = true
   order by m.organization_id
   limit 1;

  if not found then
    raise exception 'FINORA_OWNER_ONLY: حالت آزمون فقط با مالک سازمان روشن یا خاموش می‌شود';
  end if;

  select t.enabled into v_was from public.finora_company_test_mode t
   where t.organization_id = v_org and t.company_id = p_company;

  insert into public.finora_company_test_mode as t
    (organization_id, company_id, enabled, enabled_by, enabled_at,
     disabled_by, disabled_at, note)
  values (v_org, p_company, coalesce(p_enabled,false),
          case when p_enabled then v_uid end,
          case when p_enabled then now() end,
          case when not p_enabled then v_uid end,
          case when not p_enabled then now() end,
          nullif(btrim(coalesce(p_note,'')),''))
  on conflict (organization_id, company_id) do update
    set enabled     = excluded.enabled,
        note        = coalesce(excluded.note, t.note),
        enabled_by  = case when excluded.enabled then v_uid else t.enabled_by end,
        enabled_at  = case when excluded.enabled then now() else t.enabled_at end,
        disabled_by = case when excluded.enabled then t.disabled_by else v_uid end,
        disabled_at = case when excluded.enabled then t.disabled_at else now() end;

  return jsonb_build_object('ok', true, 'companyId', p_company,
    'was', coalesce(v_was,false), 'enabled', coalesce(p_enabled,false),
    'organizationId', v_org);
end $$;

comment on function public.finora_test_mode_set(text,boolean,text) is
  'روشن/خاموش‌کردن حالت آزمون یک شرکت. فقط مالک سازمان.';

-- ---------------------------------------------------------------------------
-- ۴) دروازه — تابعی که هر عمل پرخطر صدا می‌زند
-- ---------------------------------------------------------------------------
create or replace function public.finora_require_test_mode(
  p_organization uuid, p_company text, p_action text)
returns void
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if not public.finora_test_mode_enabled(p_organization, p_company) then
    raise exception 'FINORA_TEST_MODE_REQUIRED: % فقط در حالت آزمون همان شرکت مجاز است', p_action;
  end if;
end $$;

comment on function public.finora_require_test_mode(uuid,text,text) is
  'عمل پرخطر را مجاز می‌کند فقط وقتی حالت آزمون همان شرکت روشن است.';

-- ---------------------------------------------------------------------------
-- ۵) بازگشت قطعی به موقت — فقط با حالت آزمون، با دلیل و ممیزی
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_return_to_draft(
  p_voucher_id text,
  p_reason     text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_rec  record;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_reason),'') = '' then
    raise exception 'FINORA_REASON_REQUIRED: بازگشت قطعی به موقت دلیل می‌خواهد';
  end if;

  select r.organization_id org, r.owner_id row_owner,
         coalesce(r.data->>'companyId','') company,
         coalesce(r.data->>'status','') status
    into v_rec
  from public.records r
   where r.collection = 'journalVouchers' and r.id = p_voucher_id;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;

  if v_rec.org is null or not exists (
       select 1 from public.organization_members m
        where m.organization_id = v_rec.org and m.user_id = v_uid
          and m.status = 'active') then
    raise exception 'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED';
  end if;

  -- دروازهٔ حالت آزمون، پیش از هر بررسی دیگر: اگر حالت آزمون خاموش است،
  -- پیام باید همان باشد، نه پیامی دربارهٔ وضعیت سند.
  perform public.finora_require_test_mode(v_rec.org, v_rec.company, 'بازگشت سند قطعی به موقت');

  if v_rec.status <> 'posted' then
    raise exception 'FINORA_VOUCHER_TRANSITION_INVALID: فقط سند قطعی به موقت برمی‌گردد (وضعیت %)', v_rec.status;
  end if;

  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, 'posted', 'draft',
          'return_to_draft', btrim(p_reason), v_uid);

  update public.records
     set data = (data - 'finalNumber' - 'postedAt' - 'postedBy' - 'reviewedBy' - 'finalizedBy')
                || jsonb_build_object('status','draft','returnedToDraftAt',now(),
                                      'returnedToDraftBy',v_uid,'statusChangedAt',now())
   where collection = 'journalVouchers' and id = p_voucher_id;

  return jsonb_build_object('ok', true, 'voucherId', p_voucher_id, 'to', 'draft');
end $$;

comment on function public.finora_voucher_return_to_draft(text,text) is
  'سند قطعی را موقت می‌کند. فقط در حالت آزمون همان شرکت، با دلیل و ممیزی.';

-- ---------------------------------------------------------------------------
-- ۶) حذف مستقیم — فقط با حالت آزمون
--
-- finora_voucher_delete در فاز ۲ برای حذف پیش از قطعی‌سازی است و دست نمی‌خورد.
-- این تابع جداگانه است چون معنایش متفاوت است: حذف سندی که قطعی شده.
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_direct_delete(
  p_voucher_id text,
  p_reason     text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_rec   record;
  v_lines int;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_reason),'') = '' then
    raise exception 'FINORA_REASON_REQUIRED: حذف مستقیم دلیل می‌خواهد';
  end if;

  select r.organization_id org, r.owner_id row_owner,
         coalesce(r.data->>'companyId','') company,
         coalesce(r.data->>'status','') status
    into v_rec
  from public.records r
   where r.collection = 'journalVouchers' and r.id = p_voucher_id;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;

  if v_rec.org is null or not exists (
       select 1 from public.organization_members m
        where m.organization_id = v_rec.org and m.user_id = v_uid
          and m.status = 'active') then
    raise exception 'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED';
  end if;

  perform public.finora_require_test_mode(v_rec.org, v_rec.company, 'حذف مستقیم سند');

  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, v_rec.status, 'deleted',
          'delete', btrim(p_reason), v_uid);

  delete from public.records
   where collection = 'journalLines' and data->>'voucherId' = p_voucher_id;
  get diagnostics v_lines = row_count;
  delete from public.records
   where collection = 'journalLineDimensions' and data->>'voucherId' = p_voucher_id;
  delete from public.records
   where collection = 'journalVouchers' and id = p_voucher_id;

  return jsonb_build_object('ok', true, 'deleted', p_voucher_id,
                            'from', v_rec.status, 'linesDeleted', v_lines);
end $$;

comment on function public.finora_voucher_direct_delete(text,text) is
  'حذف سند در حالت آزمون، با دلیل و ممیزی. بیرون از حالت آزمون رد می‌شود.';

revoke all on function public.finora_test_mode_set(text,boolean,text) from public, anon;
revoke all on function public.finora_voucher_return_to_draft(text,text) from public, anon;
revoke all on function public.finora_voucher_direct_delete(text,text) from public, anon;
revoke all on function public.finora_test_mode_enabled(uuid,text) from public, anon;
revoke all on function public.finora_require_test_mode(uuid,text,text) from public, anon;
grant execute on function public.finora_test_mode_set(text,boolean,text) to authenticated;
grant execute on function public.finora_voucher_return_to_draft(text,text) to authenticated;
grant execute on function public.finora_voucher_direct_delete(text,text) to authenticated;
grant execute on function public.finora_test_mode_enabled(uuid,text) to authenticated;

-- ============================================================================
-- برگشت (rollback):
--   drop function if exists public.finora_require_test_mode(uuid,text,text);
--   drop function if exists public.finora_voucher_direct_delete(text,text);
--   drop function if exists public.finora_voucher_return_to_draft(text,text);
--   drop function if exists public.finora_test_mode_set(text,boolean,text);
--   drop function if exists public.finora_test_mode_enabled(uuid,text);
--   drop table    if exists public.finora_company_test_mode;
--   توجه: اگر مهاجرتهای بعدی این توابع را بازنویسی کرده‌اند (۱۳۱۸۰۰۰۰)، برگشت
--   باید از آخر به اول باشد، نه این فایل به‌تنهایی.
-- ============================================================================
