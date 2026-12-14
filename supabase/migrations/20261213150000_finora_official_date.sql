-- ============================================================================
-- تاریخ رسمی سند = روز قطعی‌سازی. تاریخ صدور در ممیزی می‌ماند.
--
-- تصمیم مالک (۱۳ دسامبر ۲۰۲۶): دفتر رسمی سند را در روز قطعی‌سازی نشان می‌دهد.
-- در نمونهٔ صدور یکم و قطعی‌سازی پانزدهم آذر، سند در پانزدهم دیده می‌شود.
--
-- خطرهایی که این تصمیم می‌آورد و اینجا مهار می‌شوند:
--
--   ۱) **عبور از دورهٔ بسته.** اگر سند در آذر صادر شده و در دی قطعی شود،
--      تاریخ دی است. اگر دی بسته یا قفل باشد، سند نمی‌تواند قطعی شود —
--      وگرنه عددی به دفتری اضافه می‌شود که بسته شده. این همان چیزی است که
--      بدون محافظ، تصمیم «تاریخ رسمی = روز قطعی‌سازی» را خطرناک می‌کند.
--
--   ۲) **جابه‌جایی سال مالی.** سند در اسفند صادر و در فروردین قطعی شود ⇒
--      سال مالی عوض می‌شود. این ممکن است درست باشد (دفتر سال جدید) یا
--      فاجعه (سند فروش سال قبل در سال جدید). اینجا انتخاب صریح می‌شود:
--      تاریخ رسمی همان روز قطعی‌سازی است، ولی اگر سال مالیِ آن روز با
--      سال مالیِ سند یکی نباشد، قطعی‌سازی **رد** می‌شود مگر با تأیید صریح.
--
--   ۳) **اختلاف تاریخ‌ها در گزارش.** گزارشی که فقط یک تاریخ نشان دهد،
--      تاریخ صدور را پنهان می‌کند و کاربر نمی‌فهمد چرا سند در جای غیرمنتظره
--      است. پس هر دو تاریخ ذخیره و در گزارش‌ها هر دو نمایش داده می‌شوند.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) ستون‌های تاریخ — داخل data، بدون تغییر ساختار جدول records
--    officialDate     : روز قطعی‌سازی (تاریخ رسمی دفتر)
--    issueDate        : تاریخ صدور اصلی (فقط برای ردیابی و حسابرسی)
--    date             : همان تاریخ رسمی، تا گزارش‌های موجود بدون تغییر کار کنند
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- ۲) تبدیل تاریخ جلالی به عددی قابل مقایسه — «1405/09/15» ⇒ 14050915
-- ---------------------------------------------------------------------------
create or replace function public.finora_jalali_key(p_date text)
returns integer
language sql
immutable
as $$
  select case
    when p_date ~ '^\d{4}/\d{1,2}/\d{1,2}$' then
      (split_part(p_date,'/',1)::int * 10000
       + split_part(p_date,'/',2)::int * 100
       + split_part(p_date,'/',3)::int)
    else null
  end;
$$;

comment on function public.finora_jalali_key(text) is
  'تاریخ جلالی «YYYY/MM/DD» را به عدد مقایسه‌پذیر تبدیل می‌کند؛ ورودی نامعتبر ⇒ null.';

-- ---------------------------------------------------------------------------
-- ۳) آیا دورهٔ این تاریخ باز است؟
--
-- دورهٔ بسته = سال مالی با status='locked' که تاریخ در بازهٔ آن است،
-- یا سال مالیِ قفل‌شدهٔ خودِ سند. خروجی: باز/بسته + دلیل.
-- ---------------------------------------------------------------------------
create or replace function public.finora_period_status(
  p_owner uuid, p_fiscal text, p_date text)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_key  integer := public.finora_jalali_key(p_date);
  v_fy   record;
begin
  if v_key is null then
    return jsonb_build_object('open', false, 'reason', 'FINORA_DATE_FORMAT',
      'detail', 'تاریخ رسمی نامعتبر است: ' || coalesce(p_date,'—'));
  end if;

  -- ۱) سال مالی خود سند
  select r.data into v_fy from public.records r
   where r.owner_id = p_owner and r.collection = 'fiscalYears' and r.id = p_fiscal;
  if found and coalesce(v_fy.data->>'status','open') = 'locked' then
    return jsonb_build_object('open', false, 'reason', 'FINORA_PERIOD_LOCKED',
      'detail', 'سال مالی سند قفل است');
  end if;

  -- ۲) هر سال مالی قفل‌شدهٔ دیگری که این تاریخ در بازه‌اش می‌افتد
  select r.data into v_fy from public.records r
   where r.owner_id = p_owner and r.collection = 'fiscalYears'
     and coalesce(r.data->>'status','open') = 'locked'
     and coalesce(r.data->>'startDate','') <> ''
     and coalesce(r.data->>'endDate','') <> ''
     and v_key between public.finora_jalali_key(r.data->>'startDate')
                  and public.finora_jalali_key(r.data->>'endDate')
   limit 1;
  if found then
    return jsonb_build_object('open', false, 'reason', 'FINORA_PERIOD_LOCKED',
      'detail', 'تاریخ ' || p_date || ' در دورهٔ قفل‌شدهٔ '
                || coalesce(v_fy.data->>'title', v_fy.data->>'name', 'سال مالی') || ' است');
  end if;

  return jsonb_build_object('open', true, 'reason', null, 'detail', null);
end $$;

comment on function public.finora_period_status(uuid,text,text) is
  'آیا این تاریخ در دورهٔ قفل‌شده‌ای می‌افتد؟ برای تاریخ رسمی قطعی‌سازی.';

-- ---------------------------------------------------------------------------
-- ۴) گرفتن تاریخ رسمی و اعتبارسنجی — یک نقطهٔ واحد
--
-- p_allow_cross_fiscal : اگر سال مالیِ روز قطعی‌سازی با سال مالی سند یکی نباشد،
--                        به‌طور پیش‌فرض رد می‌شود. تأیید صریح لازم است.
-- ---------------------------------------------------------------------------
create or replace function public.finora_official_date_for(
  p_owner uuid,
  p_fiscal text,
  p_issue_date text,
  p_today text,
  p_allow_cross_fiscal boolean default false)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status jsonb;
begin
  if coalesce(btrim(p_today),'') = '' then
    raise exception 'FINORA_DATE_REQUIRED: تاریخ قطعی‌سازی لازم است';
  end if;
  if public.finora_jalali_key(p_today) is null then
    raise exception 'FINORA_DATE_FORMAT: تاریخ قطعی‌سازی نامعتبر است (%)', p_today;
  end if;

  v_status := public.finora_period_status(p_owner, p_fiscal, p_today);
  if not (v_status->>'open')::boolean then
    raise exception '%: %', v_status->>'reason', v_status->>'detail';
  end if;

  -- جابه‌جایی سال مالی: تاریخ صدور و تاریخ قطعی‌سازی در دو سال مالی مختلف.
  -- اگر بدون تأیید صریح باشد، رد می‌شود؛ نه چون همیشه غلط است، چون باید
  -- آگاهانه باشد.
  if coalesce(p_issue_date,'') <> ''
     and not p_allow_cross_fiscal
     and public.finora_jalali_key(p_issue_date) is not null
     and split_part(p_issue_date,'/',1) <> split_part(p_today,'/',1) then
    raise exception 'FINORA_CROSS_FISCAL_YEAR: تاریخ صدور % و تاریخ قطعی‌سازی % در دو سال مالی مختلف‌اند؛ برای عبور، تأیید صریح لازم است',
      p_issue_date, p_today;
  end if;

  return p_today;
end $$;

comment on function public.finora_official_date_for(uuid,text,text,text,boolean) is
  'تاریخ رسمی = روز قطعی‌سازی، با محافظ دورهٔ بسته و جابه‌جایی سال مالی.';

-- ---------------------------------------------------------------------------
-- ۵) تریگر: در لحظهٔ قطعی‌سازی، تاریخ رسمی ست می‌شود
--
-- چرا تریگر و نه ویرایش تابع انتقال: هر مسیری که سند را posted کند باید همین
-- رفتار را داشته باشد. تریگر مسیر نمی‌شناسد؛ وضعیت می‌شناسد.
-- ---------------------------------------------------------------------------
create or replace function public.finora_official_date_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_today    text;
  v_issue    text;
  v_official text;
  v_fiscal   text;
begin
  if new.collection <> 'journalVouchers' then return new; end if;
  if coalesce(new.data->>'status','') <> 'posted' then return new; end if;
  if coalesce(old.data->>'status','') = 'posted' then
    -- ویرایش سند قطعی‌شده تاریخ رسمی را جابه‌جا نمی‌کند
    return new;
  end if;
  -- migration/backfill
  if v_uid is null then return new; end if;

  v_issue  := coalesce(new.data->>'issueDate', old.data->>'date', new.data->>'date', '');
  v_fiscal := coalesce(new.data->>'fiscalYearId','');
  -- روز قطعی‌سازی از ورودی می‌آید (کلاینت تاریخ جلالی امروز را می‌فرستد)؛
  -- اگر نبود، تاریخ سند می‌ماند — نه تاریخ میلادی سیستم که با جلالی قاطی شود.
  v_official := coalesce(nullif(new.data->>'finalizedOn',''), v_issue);

  v_official := public.finora_official_date_for(
    new.owner_id, v_fiscal, v_issue, v_official,
    coalesce(new.data->>'allowCrossFiscal','false') = 'true');

  -- تاریخ رسمی، تاریخ صدور، و date برای سازگاری گزارش‌های موجود.
  -- date تغییر می‌کند — این همان تصمیم مالک است — ولی issueDate هرگز پاک
  -- نمی‌شود، پس تاریخچهٔ صدور گم نمی‌شود.
  new.data := (new.data - 'finalizedOn' - 'allowCrossFiscal')
    || jsonb_build_object(
         'date', v_official,
         'officialDate', v_official,
         'issueDate', v_issue,
         'dateShiftReason', case when v_issue <> v_official
                                 then 'تاریخ رسمی = روز قطعی‌سازی؛ تاریخ صدور حفظ شد'
                                 else null end);
  return new;
end $$;

comment on function public.finora_official_date_guard() is
  'هنگام قطعی‌سازی: تاریخ رسمی = روز قطعی‌سازی، تاریخ صدور حفظ می‌شود.';

-- ترتیب صریح: مرز شرکت پیش از تاریخ رسمی. PostgreSQL تریگرهای BEFORE را
-- به ترتیب نام الفبایی اجرا می‌کند؛ `finora_official_date` پیش از
-- `finora_voucher_company_boundary` می‌آید، پس نام را طوری می‌گذاریم که
-- مرز شرکت **اول** باشد. وگرنه تاریخ رسمی روی سندی نوشته می‌شد که همان
-- لحظه رد خواهد شد — بی‌اثر، ولی گیج‌کننده در لاگ.
drop trigger if exists zz_finora_official_date on public.records;
drop trigger if exists finora_official_date on public.records;
create trigger zz_finora_official_date
  before update on public.records
  for each row execute function public.finora_official_date_guard();

-- ---------------------------------------------------------------------------
-- ۶) نمای گزارش — هر دو تاریخ، برای هر سندی که اختلاف دارد
-- ---------------------------------------------------------------------------
create or replace view public.finora_voucher_date_report as
select
  r.id                                     as voucher_id,
  r.owner_id,
  r.organization_id,
  coalesce(r.data->>'companyId','')        as company_id,
  coalesce(r.data->>'finalNumber','')      as final_number,
  coalesce(r.data->>'status','')           as status,
  coalesce(r.data->>'issueDate', r.data->>'date','') as issue_date,
  coalesce(r.data->>'officialDate', r.data->>'date','') as official_date,
  case when coalesce(r.data->>'issueDate','') <> ''
        and coalesce(r.data->>'issueDate','') <> coalesce(r.data->>'officialDate','')
       then true else false end            as dates_differ,
  case when coalesce(r.data->>'issueDate','') <> ''
        and coalesce(r.data->>'issueDate','') <> coalesce(r.data->>'officialDate','')
       then coalesce(r.data->>'issueDate','') || ' → ' || coalesce(r.data->>'officialDate','')
       else coalesce(r.data->>'officialDate', r.data->>'date','') end as date_display
from public.records r
where r.collection = 'journalVouchers';

comment on view public.finora_voucher_date_report is
  'تاریخ صدور و تاریخ رسمی، هر دو. dates_differ برای پرچم‌زدن در گزارش.';

revoke all on function public.finora_jalali_key(text) from public, anon;
revoke all on function public.finora_period_status(uuid,text,text) from public, anon;
revoke all on function public.finora_official_date_for(uuid,text,text,text,boolean) from public, anon;
grant execute on function public.finora_period_status(uuid,text,text) to authenticated;
grant execute on function public.finora_official_date_for(uuid,text,text,text,boolean) to authenticated;

-- ============================================================================
-- برگشت (rollback):
--   drop view     if exists public.finora_voucher_date_report;
--   drop function if exists public.finora_official_date_for(uuid,text,text,text,boolean);
--   drop function if exists public.finora_period_status(uuid,text,text);
--   drop function if exists public.finora_jalali_key(text);
--   توجه: سندهایی که با تاریخ رسمی ثبت شده‌اند، تاریخشان عوض نمی‌شود؛ برگشت
--   فقط دروازه‌ها را برمی‌دارد. تاریخ صدور در ممیزی مانده است.
-- ============================================================================
