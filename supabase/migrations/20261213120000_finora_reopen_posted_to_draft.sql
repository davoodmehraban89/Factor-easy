-- ============================================================================
-- فاز ۴ (واقعی) — تبدیل یک‌بارهٔ اسناد قطعی به موقت، سمت سرور، روی مدل records
--
-- چرا این نسخه با نسخهٔ قبلی فرق دارد:
--   نسخهٔ قبلی یک آرایهٔ JSON را در حافظه دستکاری می‌کرد. روی دادهٔ واقعی هیچ
--   کاری نمی‌کرد: نه شمارندهٔ سرور را می‌دانست، نه عطف/موقت را، نه بازگشایی
--   از بالاترین شماره را. یعنی ابزاری بود که فقط در آزمون خودش درست بود.
--
-- تصمیم مالک (۱۳ دسامبر):
--   بازگشایی از بالاترین شمارهٔ قطعی به عقب، در همان شرکت و سال مالی.
--   دلیل: اگر شمارهٔ ۲ باز شود و شمارهٔ ۳ قطعی بماند، یا توالی می‌شکند یا
--   باید شمارهٔ ۳ عوض شود که تاریخچهٔ قطعی را جابه‌جا می‌کند. از آخر به اول
--   هر سند فقط «آخرین» را می‌بیند و هیچ شماره‌ای جابه‌جا نمی‌شود.
--
-- پیش‌فرض dry_run=true است. هیچ نوشتنی بی p_dry_run=false انجام نمی‌شود.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۰) پیش‌شرط: شماره‌گذاری باید نصب باشد.
--    بدون نمایه‌های یکتا و شمارنده، تبدیل می‌تواند دو سند را هم‌شماره کند.
--    شکست صریح بهتر از شکست خاموش است.
-- ---------------------------------------------------------------------------
create or replace function public.finora_assert_numbering_installed()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if to_regclass('public.finora_voucher_counters') is null then
    raise exception 'FINORA_NUMBERING_MIGRATION_REQUIRED: جدول شمارندهٔ سند نصب نیست';
  end if;
  if to_regprocedure('public.finora_voucher_next_number_internal(uuid,text,text,text)') is null then
    raise exception 'FINORA_NUMBERING_MIGRATION_REQUIRED: تابع شماره‌گذاری نصب نیست';
  end if;
  if not exists (select 1 from pg_indexes
                 where schemaname='public' and indexname='finora_vouchers_final_unique') then
    raise exception 'FINORA_NUMBERING_MIGRATION_REQUIRED: نمایهٔ یکتای شمارهٔ قطعی نصب نیست';
  end if;
end $$;

comment on function public.finora_assert_numbering_installed() is
  'نبود شماره‌گذاری را صریح اعلام می‌کند. تبدیل بدون آن اجرا نمی‌شود.';

-- ---------------------------------------------------------------------------
-- ۰.۵) عمل «reopen» باید در مجموعهٔ بستهٔ رویدادها مجاز باشد.
--      فاز ۲ هفت عمل را مجاز کرده بود و «بازگشایی قطعی» در آن نبود؛ بدون این،
--      ثبت ممیزیِ تبدیل در سطح CHECK می‌شکست و کل تراکنش برمی‌گشت.
-- ---------------------------------------------------------------------------
-- جدول ممیزی خودِ چرخه در مهاجرت فاز ۲ ساخته می‌شود. این مهاجرت نباید به
-- ترتیب نصب وابسته باشد; اگر جدول نبود، در زمان درج رویداد صریح خطا می‌دهد و
-- تراکنش برمی‌گردد. پس شرطی برخورد می‌کنیم.
do $$ begin
  if to_regclass('public.finora_voucher_events') is not null then
    alter table public.finora_voucher_events
      drop constraint if exists finora_voucher_events_action_check;
    alter table public.finora_voucher_events
      add constraint finora_voucher_events_action_check check (action in
        ('submit','review','reject','finalize','reverse','return_to_draft','delete','reopen'));
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- ۱) شمارش برنامه‌ریزی‌شده — dry run.
--    به‌ازای هر (شرکت، سال مالی): کل، قطعی، برگشتی، سند برگشت، قابل تبدیل.
-- ---------------------------------------------------------------------------
create or replace function public.finora_reopen_plan()
returns table (
  organization_id uuid,
  company_id      text,
  fiscal_year_id  text,
  total           integer,
  posted          integer,
  reversed        integer,
  reversal        integer,
  eligible        integer,
  highest_final   integer,
  lowest_final    integer)
language sql
security definer
stable
set search_path = public
as $$
  select
    r.organization_id,
    coalesce(r.data->>'companyId','')     as company_id,
    coalesce(r.data->>'fiscalYearId','')  as fiscal_year_id,
    count(*)::int,
    count(*) filter (where r.data->>'status' = 'posted')::int,
    count(*) filter (where r.data->>'status' = 'reversed')::int,
    count(*) filter (where coalesce(r.data->>'isReversal','false') = 'true')::int,
    count(*) filter (where r.data->>'status' in ('posted','reversed'))::int,
    coalesce(max(nullif(r.data->>'finalNumber','')::int), 0)::int,
    coalesce(min(nullif(r.data->>'finalNumber','')::int), 0)::int
  from public.records r
  where r.collection = 'journalVouchers'
  group by 1, 2, 3
  order by 2, 3;
$$;

comment on function public.finora_reopen_plan() is
  'شمارش تبدیل به‌ازای شرکت و سال مالی، بدون هیچ نوشتن. پیش‌فرض ابزار.';

-- ---------------------------------------------------------------------------
-- ۲) تبدیل — از بالاترین شمارهٔ قطعی به عقب.
--
-- برای هر سند:
--   * status → draft
--   * finalNumber پاک می‌شود (سند موقت نباید شمارهٔ قطعی داشته باشد)
--   * postedAt/postedBy/reviewedBy/finalizedBy پاک می‌شوند
--   * refNumber و draftNumber می‌مانند (ردیابی سند و پیوند منبع)
--   * پیوند برگشت دوطرفه پاک می‌شود ولی **در ممیزی ثبت می‌شود**
--   * سند منبع پیوندی به موقت برمی‌گردد
--   * در finora_voucher_events یک رویداد reopen ثبت می‌شود
--
-- ترتیب: finalNumber نزولی در هر (شرکت، سال مالی). اسناد بی‌شمارهٔ قطعی
-- (مثلاً sent back) بعد از همه می‌آیند.
-- ---------------------------------------------------------------------------
create or replace function public.finora_reopen_all_posted(
  p_dry_run    boolean default true,
  p_company_id text    default null,
  p_reason     text    default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_company  text;
  v_fiscal   text;
  v_row      record;
  v_sources  int := 0;
  v_links    int := 0;
  v_count    int := 0;
  v_total    int := 0;
  v_companies jsonb := '[]'::jsonb;
  v_group    jsonb;
begin
  perform public.finora_assert_numbering_installed();

  if p_dry_run then
    -- dry run: همان کوئری، بدون هیچ نوشتنی. یک select، صفر تغییر.
    for v_row in
      select * from public.finora_reopen_plan()
       where p_company_id is null or company_id = p_company_id
       order by company_id, fiscal_year_id
    loop
      v_companies := v_companies || jsonb_build_object(
        'companyId', v_row.company_id,
        'fiscalYearId', v_row.fiscal_year_id,
        'total', v_row.total,
        'posted', v_row.posted,
        'reversed', v_row.reversed,
        'reversal', v_row.reversal,
        'eligible', v_row.eligible,
        'highestFinal', v_row.highest_final,
        'lowestFinal', v_row.lowest_final);
      v_total := v_total + v_row.eligible;
    end loop;
    return jsonb_build_object('dryRun', true, 'applied', false,
      'eligible', v_total, 'companies', v_companies);
  end if;

  -- ---- نوشتن ----
  for v_company, v_fiscal in
    select distinct coalesce(data->>'companyId',''), coalesce(data->>'fiscalYearId','')
      from public.records
     where collection = 'journalVouchers'
       and coalesce(data->>'status','') in ('posted','reversed')
       and (p_company_id is null or coalesce(data->>'companyId','') = p_company_id)
     order by 1, 2
  loop
    v_count := 0;

    -- از بالاترین شمارهٔ قطعی به عقب. nulls last: اسناد بی‌شماره در پایان.
    for v_row in
      select r.id, r.owner_id, r.data
        from public.records r
       where r.collection = 'journalVouchers'
         and coalesce(r.data->>'companyId','') = v_company
         and coalesce(r.data->>'fiscalYearId','') = v_fiscal
         and coalesce(r.data->>'status','') in ('posted','reversed')
       order by nullif(r.data->>'finalNumber','')::int desc nulls last, r.id desc
    loop
      -- ۱) پیوند برگشت: پاک می‌شود ولی از دست نمی‌رود.
      if coalesce(v_row.data->>'reversalVoucherId','') <> ''
         or coalesce(v_row.data->>'reversalOf','') <> '' then
        -- پیوندهای پاک‌شده در reason ثبت می‌شوند (جدول ستون metadata ندارد) تا
        -- پس از تبدیل معلوم باشد کدام سند به کدام سند وصل بود.
        insert into public.finora_voucher_events(owner_id, company_id, voucher_id, action,
          from_status, to_status, actor_id, reason, created_at)
        values (v_row.owner_id, coalesce(v_row.data->>'companyId',''), v_row.id, 'reopen',
          v_row.data->>'status', 'draft', v_uid,
          coalesce(p_reason, 'تبدیل یک‌باره')
            || ' | پیوند پاک‌شده: reversalVoucherId=' || coalesce(v_row.data->>'reversalVoucherId','—')
            || ' reversalOf=' || coalesce(v_row.data->>'reversalOf','—'),
          now());
        v_links := v_links + 1;
      end if;

      -- ۲) خود سند
      update public.records
         set data = (data
              - 'finalNumber' - 'postedAt' - 'postedBy' - 'reviewedBy' - 'finalizedBy'
              - 'reversalVoucherId' - 'reversedAt' - 'reversalOf' - 'correctionReversalId')
              || jsonb_build_object(
                   'status', 'draft',
                   'reopenedAt', now(),
                   'reopenedBy', v_uid,
                   -- عطف و موقت عمداً حفظ می‌شوند: ردیابی سند و پیوند منبع
                   'statusChangedAt', now())
       where collection = 'journalVouchers' and id = v_row.id;

      -- ۳) رویداد ممیزی
      insert into public.finora_voucher_events(owner_id, company_id, voucher_id, action,
        from_status, to_status, actor_id, reason, created_at)
      values (v_row.owner_id, coalesce(v_row.data->>'companyId',''), v_row.id, 'reopen',
        v_row.data->>'status', 'draft', v_uid,
        coalesce(p_reason, 'تبدیل یک‌باره'), now());

      -- ۴) سند منبع پیوندی: به موقت برمی‌گردد
      if coalesce(v_row.data->>'sourceId','') <> '' and coalesce(v_row.data->>'sourceType','') <> '' then
        update public.records
           set data = data || jsonb_build_object('status', 'draft',
                    'accountingStatus', 'draft', 'reopenedAt', now())
         where collection = (case v_row.data->>'sourceType'
                               when 'contract_statement' then 'contractStatements'
                               when 'cheque_event' then 'cheques'
                               else v_row.data->>'sourceType' end)
           and id = v_row.data->>'sourceId'
           and coalesce(data->>'status','') in ('posted','reversed');
        v_sources := v_sources + 1;
      end if;

      v_count := v_count + 1;
    end loop;

    -- ۵) شمارندهٔ قطعی این (شرکت، سال) به صفر: اسناد قطعی‌ای نمانده‌اند.
    --    شمارندهٔ عطف و موقت دست نمی‌خورند — شماره‌های مصرف‌شده محفوظ می‌مانند.
    update public.finora_voucher_counters
       set last_value = 0, updated_at = now()
     where company_id = v_company and fiscal_year = v_fiscal and kind = 'final';

    v_total := v_total + v_count;
    v_companies := v_companies || jsonb_build_object(
      'companyId', v_company, 'fiscalYearId', v_fiscal, 'converted', v_count);
  end loop;

  return jsonb_build_object('dryRun', false, 'applied', true,
    'converted', v_total, 'sourcesReset', v_sources, 'linksCleared', v_links,
    'companies', v_companies);
end $$;

comment on function public.finora_reopen_all_posted(boolean,text,text) is
  'تبدیل همهٔ اسناد قطعی/برگشتی به موقت، از بالاترین شمارهٔ قطعی به عقب. dry_run پیش‌فرض.';

-- ---------------------------------------------------------------------------
-- ۳) بررسی پس از اجرا — هیچ posted/reversed نباید بماند.
-- ---------------------------------------------------------------------------
create or replace function public.finora_reopen_verify()
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select jsonb_build_object(
    'ok', count(*) = 0,
    'leftover', count(*),
    'ids', coalesce(jsonb_agg(id order by id) filter (where true), '[]'::jsonb))
  from (select r.id from public.records r
         where r.collection = 'journalVouchers'
           and coalesce(r.data->>'status','') in ('posted','reversed')
         limit 50) x;
$$;

comment on function public.finora_reopen_verify() is
  'پس از تبدیل: صفر سند قطعی/برگشتی باقی مانده؟ عدد، نه ادعا.';

revoke all on function public.finora_reopen_all_posted(boolean,text,text) from public, anon;
revoke all on function public.finora_reopen_plan() from public, anon;
revoke all on function public.finora_reopen_verify() from public, anon;
grant execute on function public.finora_reopen_all_posted(boolean,text,text) to authenticated;
grant execute on function public.finora_reopen_plan() to authenticated;
grant execute on function public.finora_reopen_verify() to authenticated;

-- ============================================================================
-- برگشت (rollback):
--   drop function if exists public.finora_reopen_verify(uuid);
--   drop function if exists public.finora_reopen_all_posted(uuid,boolean,text,text);
--   drop function if exists public.finora_reopen_plan(uuid);
--   drop function if exists public.finora_assert_numbering_installed();
--   ⚠️ برگشت این فایل **داده را برنمی‌گرداند**: اسنادی که بازگشایی شده‌اند موقت
--      می‌مانند. بازسازی شمارهٔ قطعی از ممیزی (رویدادهای reopen) ممکن است، ولی
--      کار دستی است و نباید خودکار شود — شماره‌ای که دوباره صادر شود دیگر همان
--      شمارهٔ کاغذی قبلی نیست.
--   توابع نسخهٔ ۱۳۱۷۰۰۰۰۰۰ امضاهای تازه‌اند؛ اگر آن هم نصب شده، اول آن برگردد.
-- ============================================================================
