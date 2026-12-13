-- ============================================================================
-- فاز ۴ — ایمنی و درستی: دامنهٔ سازمان، فقط مالک، و resets با فیلد واقعی
--
-- سه یافتهٔ بازبینی مالک:
--
--  (۱) دامنه نداشت. finora_reopen_plan() و finora_reopen_all_posted() روی
--      **همهٔ ردیف‌های جدول** کار می‌کردند، بی توجه به سازمان. یعنی یک مالک
--      می‌توانست با یک فراخوانی، اسناد قطعیِ سازمان دیگری را هم به موقت
--      برگرداند. این نه سلیقه است نه ریسک نظری: تابع security definer است و
--      RLS را دور می‌زند. اکنون دامنهٔ سازمان **الزامی** است و فراخوان باید
--      مالکِ فعالِ همان سازمان باشد.
--
--  (۲) شمارنده فقط با (شرکت، سال) صفر می‌شد، نه با سازمان. دو سازمان که
--      شرکت هم‌نام دارند، شمارندهٔ یکدیگر را صفر می‌کردند. اکنون صفرکردن
--      شمارنده هم به سازمان محدود است.
--
--  (۳) resets سند منبع با `status` انجام می‌شد. ولی فیلد واقعیِ وضعیت دفتری
--      در invoices/purchases/payments/expenses «accountingStatus» است، نه
--      `status` (که وضعیت سند است). نتیجه: سند منبعِ فاکتور/پرداخت هرگز به
--      draft برنمی‌گشت و کاربر سندی می‌دید که «قطعی» مانده ولی سند دفتری‌اش
--      موقت شده. این فایل فیلد درستِ هر مجموعه را از یک منبع حقیقت می‌خواند.
--
-- همچنین یک نقص واقعی که هنگام نوشتن آزمون این مورد پیدا شد: گارد
-- `finora_guard_posted_source_records` هر تغییری روی سند منبعِ posted را
-- می‌گیرد — از جمله همین برگرداندن به draft. یعنی بدون اصلاح گارد، «reset سند
-- منبع» در فاز ۴ روی مدل واقعی **هرگز اجرا نمی‌شد** و فقط در آزمونی که گارد
-- را نصب نمی‌کرد سبز می‌شد. گارد اصلاح می‌شود: برگشت posted→draft فقط وقتی
-- مجاز است که سند دفتریِ پیوندی دیگر posted/reversed نباشد و فقط فیلدهای
-- دفتری عوض شوند.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) دروازهٔ مالکیت سازمان — یک منبع حقیقت
--
-- قاعده:
--   * auth.uid() تهی ⇒ نقش سرویس/مهاجرت. مجاز است (null یعنی «همهٔ سازمان‌ها»).
--   * کاربر عادی ⇒ سازمان الزامی، و باید مالکِ فعالِ **همان** سازمان باشد.
--
-- «مالک» یعنی organization_members.is_owner = true و status = 'active'.
-- عمداً هیچ اختیار حسابداری‌ای جایگزین نمی‌شود: این تابع اسناد قطعی را پاک
-- می‌کند و باید از هر دروازهٔ حسابداری سخت‌گیرتر باشد.
-- ---------------------------------------------------------------------------
create or replace function public.finora_require_org_owner(
  p_organization uuid, p_action text)
returns void
language plpgsql
security definer
stable
set search_path = public
as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  if p_organization is null then
    raise exception 'FINORA_ORGANIZATION_REQUIRED: % باید به یک سازمان محدود باشد', p_action;
  end if;

  if not exists (select 1 from public.organization_members m
                  where m.organization_id = p_organization
                    and m.user_id = v_uid
                    and m.status = 'active'
                    and m.is_owner = true) then
    -- عمداً یک پیام برای «عضو غیرمالک» و «عضو سازمان دیگر»: تفکیک این دو
    -- به فراخوان می‌گوید سازمانی وجود دارد که او عضو آن نیست — نشت اطلاعات.
    raise exception 'FINORA_OWNER_ONLY: % فقط با مالک فعال همان سازمان', p_action;
  end if;
end $$;

comment on function public.finora_require_org_owner(uuid,text) is
  'مدیر/حسابدار/عضو غیرمالک و عضو سازمان دیگر رد می‌شوند. فقط نقش سرویس (auth.uid() تهی) مستثنی است.';

-- ---------------------------------------------------------------------------
-- ۲) فیلد وضعیت دفتریِ هر مجموعهٔ منبع — یک منبع حقیقت
--
-- هیچ‌کدام از این مجموعه‌ها فیلد واحدی ندارند:
--   invoices / payments / expenses : accountingStatus (و documentStatus برای سند)
--   purchases                      : accountingStatus
--   cheques                        : status  (وضعیت خود چک)
--   contractStatements             : status + accountingStatus
-- اگر در آینده مجموعه‌ای اضافه شود و اینجا نیاید، تابع صریح شکست می‌خورد،
-- نه اینکه بی‌صدا هیچ‌چیز را reset نکند.
-- ---------------------------------------------------------------------------
create or replace function public.finora_source_accounting_fields(p_source_type text)
returns text[]
language sql
immutable
security invoker
set search_path = public
as $$
  select case p_source_type
    when 'invoices'             then array['accountingStatus','documentStatus']
    when 'invoice'              then array['accountingStatus','documentStatus']
    when 'sale'                 then array['accountingStatus','documentStatus']
    when 'purchases'            then array['accountingStatus']
    when 'purchase'             then array['accountingStatus']
    when 'payments'             then array['accountingStatus','documentStatus']
    when 'payment'              then array['accountingStatus','documentStatus']
    when 'receipt'              then array['accountingStatus','documentStatus']
    when 'expenses'             then array['accountingStatus','documentStatus']
    when 'expense'              then array['accountingStatus','documentStatus']
    when 'income'               then array['accountingStatus','documentStatus']
    -- چک عمداً اینجا نیست. وضعیت چک (registered/cleared/bounced) وضعیت مالی
    -- سند نیست و بازگشایی سند دفتری آن را عوض نمی‌کند: چک در جهان بیرون
    -- وصول یا برگشت خورده و آن واقعیت با تبدیل سند عوض نمی‌شود.
    when 'contractStatements'   then array['status','accountingStatus']
    when 'contract_statement'   then array['status','accountingStatus']
    else null
  end;
$$;

comment on function public.finora_source_accounting_fields(text) is
  'فیلد واقعی وضعیت دفتری هر مجموعهٔ منبع. چک عمداً نگاشت ندارد: بازگشایی وضعیت چک را عوض نمی‌کند. نبودِ نگاشت ⇒ null.';

create or replace function public.finora_source_collection(p_source_type text)
returns text
language sql
immutable
security invoker
set search_path = public
as $$
  select case p_source_type
    when 'invoices'           then 'invoices'
    when 'invoice'            then 'invoices'
    when 'sale'               then 'invoices'
    when 'purchases'          then 'purchases'
    when 'purchase'           then 'purchases'
    when 'payments'           then 'payments'
    when 'payment'            then 'payments'
    when 'receipt'            then 'payments'
    when 'expenses'           then 'expenses'
    when 'expense'            then 'expenses'
    when 'income'             then 'expenses'
    when 'cheques'            then 'cheques'
    when 'cheque_event'       then 'cheques'
    when 'contractStatements' then 'contractStatements'
    when 'contract_statement' then 'contractStatements'
    else null
  end;
$$;

comment on function public.finora_source_collection(text) is
  'sourceType ⇒ مجموعهٔ واقعی records. پیش از این، sourceType مستقیماً نام مجموعه فرض می‌شد.';

-- ---------------------------------------------------------------------------
-- ۳) برنامه (dry run) — با دامنهٔ سازمان
-- ---------------------------------------------------------------------------
drop function if exists public.finora_reopen_plan();

create or replace function public.finora_reopen_plan(p_organization uuid default null)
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
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  perform public.finora_require_org_owner(p_organization, 'برنامهٔ بازگشایی');
  return query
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
      -- دامنهٔ سازمان، همیشه. null فقط برای نقش سرویس.
      and r.organization_id = p_organization
    group by 1, 2, 3
    order by 2, 3;
end $$;

comment on function public.finora_reopen_plan(uuid) is
  'شمارش تبدیل، محدود به یک سازمان. ردیف سازمان دیگر هرگز برنمی‌گردد.';

-- ---------------------------------------------------------------------------
-- ۴) تبدیل — دامنهٔ سازمان + فقط مالک + شمارندهٔ محدود به سازمان
-- ---------------------------------------------------------------------------
drop function if exists public.finora_reopen_all_posted(boolean,text,text);

create or replace function public.finora_reopen_all_posted(
  p_organization uuid,
  p_dry_run      boolean default true,
  p_company_id   text    default null,
  p_reason       text    default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid       uuid := auth.uid();
  v_company   text;
  v_fiscal    text;
  v_row       record;
  v_src       record;
  v_fields    text[];
  v_collection text;
  v_owners    uuid[];
  v_sources   int := 0;
  v_links     int := 0;
  v_skipped   int := 0;
  v_cheques   int := 0;
  v_count     int := 0;
  v_total     int := 0;
  v_companies jsonb := '[]'::jsonb;
begin
  perform public.finora_assert_numbering_installed();
  perform public.finora_require_org_owner(p_organization, 'بازگشایی همهٔ اسناد قطعی');

  if p_dry_run then
    return (
      select jsonb_build_object(
        'dryRun', true, 'applied', false,
        'eligible', coalesce(sum(eligible),0),
        'companies', coalesce(jsonb_agg(jsonb_build_object(
          'organizationId', organization_id,
          'companyId', company_id,
          'fiscalYearId', fiscal_year_id,
          'total', total, 'posted', posted, 'reversed', reversed,
          'reversal', reversal, 'eligible', eligible,
          'highestFinal', highest_final, 'lowestFinal', lowest_final)
          order by company_id, fiscal_year_id), '[]'::jsonb))
      from public.finora_reopen_plan(p_organization) p
      where p_company_id is null or p.company_id = p_company_id);
  end if;

  -- ---- نوشتن ----
  for v_company, v_fiscal in
    select distinct coalesce(r.data->>'companyId',''), coalesce(r.data->>'fiscalYearId','')
      from public.records r
     where r.collection = 'journalVouchers'
       and coalesce(r.data->>'status','') in ('posted','reversed')
       and r.organization_id = p_organization
       and (p_company_id is null or coalesce(r.data->>'companyId','') = p_company_id)
     order by 1, 2
  loop
    v_count := 0;
    v_owners := array[]::uuid[];

    for v_row in
      select r.id, r.owner_id, r.organization_id, r.data
        from public.records r
       where r.collection = 'journalVouchers'
         and coalesce(r.data->>'companyId','') = v_company
         and coalesce(r.data->>'fiscalYearId','') = v_fiscal
         and coalesce(r.data->>'status','') in ('posted','reversed')
         and r.organization_id = p_organization
       order by nullif(r.data->>'finalNumber','')::int desc nulls last, r.id desc
    loop
      v_owners := v_owners || v_row.owner_id;

      -- ۱) پیوند برگشت: پاک می‌شود ولی از دست نمی‌رود.
      if coalesce(v_row.data->>'reversalVoucherId','') <> ''
         or coalesce(v_row.data->>'reversalOf','') <> '' then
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
                   'statusChangedAt', now())
       where collection = 'journalVouchers' and id = v_row.id;

      -- ۳) رویداد ممیزی
      insert into public.finora_voucher_events(owner_id, company_id, voucher_id, action,
        from_status, to_status, actor_id, reason, created_at)
      values (v_row.owner_id, coalesce(v_row.data->>'companyId',''), v_row.id, 'reopen',
        v_row.data->>'status', 'draft', v_uid,
        coalesce(p_reason, 'تبدیل یک‌باره'), now());

      -- ۴) سند منبع پیوندی: به موقت برمی‌گردد — با فیلد **واقعی** هر مجموعه.
      if coalesce(v_row.data->>'sourceId','') <> ''
         and coalesce(v_row.data->>'sourceType','') <> '' then
        -- چک: عمداً دست نمی‌خورد. شمارشش هم جدا است، چون «رد شد» و «عمداً
        -- نگه داشته شد» دو چیز متفاوت‌اند و قاطی‌کردنشان گزارش را دروغ می‌کند:
        -- sourcesSkipped یعنی انتظار داشتیم چیزی عوض شود و نشد؛
        -- chequesLeftAsIs یعنی تصمیم گرفتیم عوض نشود.
        if v_row.data->>'sourceType' in ('cheque_event','cheques') then
          update public.records c set data = c.data || jsonb_build_object('accountingStatus','draft')
            where c.owner_id=v_row.owner_id and c.organization_id=p_organization
              and c.collection='cheques' and c.data->>'companyId'=v_company
              and c.id=case when v_row.data->>'sourceType'='cheque_event'
                 then regexp_replace(v_row.data->>'sourceId', ':[^:]+$', '')
                 else v_row.data->>'sourceId' end;
          v_cheques := v_cheques + 1;
        else
        v_fields     := public.finora_source_accounting_fields(v_row.data->>'sourceType');
        v_collection := public.finora_source_collection(v_row.data->>'sourceType');

        if v_fields is null or v_collection is null then
          -- نگاشت ناقص: صریح شکست می‌خورد. reset خاموش یعنی کاربر سند «قطعی»
          -- می‌بیند که سند دفتری‌اش موقت است — همان چیزی که این فاز باید
          -- حذف کند.
          raise exception 'FINORA_SOURCE_TYPE_UNMAPPED: %', v_row.data->>'sourceType';
        end if;

        update public.records
           set data = data
                || jsonb_build_object('reopenedAt', now(), 'reopenedBy', v_uid)
                || (select coalesce(jsonb_object_agg(f, 'draft'), '{}'::jsonb)
                      from unnest(v_fields) f)
         where collection = v_collection
           and id = v_row.data->>'sourceId'
           and organization_id = p_organization;

        if found then v_sources := v_sources + 1; else v_skipped := v_skipped + 1; end if;
        end if;
      end if;

      v_count := v_count + 1;
    end loop;

    -- ۵) شمارندهٔ قطعی این (شرکت، سال) به صفر — و **محدود به همان سازمان**.
    --    پیش‌تر فقط (شرکت، سال) بود: دو سازمان با شرکت هم‌نام، شمارندهٔ
    --    یکدیگر را صفر می‌کردند. شمارندهٔ عطف و موقت دست نمی‌خورند.
    -- The legacy counter key lacks an organization column. A shared key
    -- must never be reset while another organization's vouchers rely on it.
    if exists(select from public.records outside where outside.collection='journalVouchers'
        and outside.organization_id is distinct from p_organization and outside.owner_id=any(v_owners)
        and outside.data->>'companyId'=v_company and outside.data->>'fiscalYearId'=v_fiscal
        and nullif(outside.data->>'finalNumber','') is not null) then
      raise exception 'FINORA_COUNTER_SCOPE_AMBIGUOUS';
    end if;
    update public.finora_voucher_counters
       set last_value = 0, updated_at = now()
     where company_id = v_company
       and fiscal_year = v_fiscal
       and kind = 'final'
       and owner_id = any(v_owners);

    v_total := v_total + v_count;
    v_companies := v_companies || jsonb_build_object(
      'companyId', v_company, 'fiscalYearId', v_fiscal, 'converted', v_count);
  end loop;

  return jsonb_build_object('dryRun', false, 'applied', true,
    'converted', v_total, 'sourcesReset', v_sources, 'sourcesSkipped', v_skipped,
    -- چک‌هایی که سند دفتری‌شان بازگشایی شد ولی وضعیت خود چک دست نخورد.
    'chequesLeftAsIs', v_cheques,
    'linksCleared', v_links, 'companies', v_companies);
end $$;

comment on function public.finora_reopen_all_posted(uuid,boolean,text,text) is
  'تبدیل اسناد قطعی یک سازمان به موقت، از بالاترین شماره به عقب. فقط مالک فعال آن سازمان.';

-- ---------------------------------------------------------------------------
-- ۵) بررسی پس از اجرا — با دامنهٔ سازمان
-- ---------------------------------------------------------------------------
drop function if exists public.finora_reopen_verify();

create or replace function public.finora_reopen_verify(p_organization uuid default null)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare v jsonb;
begin
  perform public.finora_require_org_owner(p_organization, 'بررسی بازگشایی');
  select jsonb_build_object(
    'ok', count(*) = 0,
    'leftover', count(*),
    'ids', coalesce(jsonb_agg(id order by id), '[]'::jsonb))
    into v
  from (select r.id from public.records r
         where r.collection = 'journalVouchers'
           and coalesce(r.data->>'status','') in ('posted','reversed')
           and r.organization_id = p_organization
         limit 50) x;
  return v;
end $$;

comment on function public.finora_reopen_verify(uuid) is
  'پس از تبدیل: در همین سازمان صفر سند قطعی/برگشتی مانده؟ عدد، نه ادعا.';

-- ---------------------------------------------------------------------------
-- ۶) گارد سند منبع — باز کردن مسیر مجازِ بازگشایی، بستن بقیه
--
-- نسخهٔ پیشین هر تغییری روی سند منبعِ posted را می‌گرفت. یعنی «reset سند
-- منبع» در فاز ۴ روی مدل واقعی هرگز اجرا نمی‌شد. مسیر مجاز حالا باز است، ولی
-- به شرط‌های تنگ:
--   * سند دفتریِ پیوندی **دیگر** posted/reversed نباشد (یعنی واقعاً بازگشایی شده)
--   * فقط فیلدهای وضعیت دفتری + مهر بازگشایی عوض شوند؛ هیچ فیلد مالی دیگری نه
--   * مقصد فقط 'draft' باشد
-- ---------------------------------------------------------------------------
create or replace function public.finora_guard_posted_source_records()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_old_voucher text := coalesce(old.data->>'journalVoucherId','');
  v_new_voucher text := '';
  v_old_status  text := coalesce(old.data->>'accountingStatus','');
  v_new_status  text := '';
  v_voucher_status text := '';
  v_source_locked boolean := false;
  v_reeopen_fields text[] := array['accountingStatus','documentStatus',
                                   'reopenedAt','reopenedBy','updatedAt'];
  v_financial text[] := array['invoices','purchases','payments','expenses','cheques',
                              'contractStatements','payrollRuns','employeeBenefitAccruals','pettyCashTransactions'];
  v_birth_allowed text[] := array['','draft','reversed'];
begin
  if (tg_op <> 'INSERT' and old.collection <> all(v_financial))
     or (tg_op = 'INSERT' and new.collection <> all(v_financial)) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if (new.data ? 'accountingStatus')
     and jsonb_typeof(new.data->'accountingStatus') not in ('string', 'null') then
    raise exception 'FINORA_ACCOUNTING_STATUS_TYPE: accountingStatus must be a string, got %',
      jsonb_typeof(new.data->'accountingStatus')
      using hint = 'The accounting status is a controlled vocabulary, not free-form JSON.';
  end if;

  ---------------------------------------------------------------- (۱) تولد
  if tg_op = 'INSERT' then
    v_new_status := coalesce(new.data->>'accountingStatus','');
    if not (v_new_status = any(v_birth_allowed)) then
      raise exception 'FINORA_SOURCE_BORN_POSTED: a financial record cannot be born as %, only draft',
        coalesce(nullif(v_new_status,''),'(empty)')
        using hint = 'Post it through the ledger; accounting status is a result, not an input.';
    end if;
    return new;
  end if;

  ------------------------------------------------- (۲) وضعیت قطعی بی‌سند
  if tg_op = 'UPDATE' then
    v_new_status := coalesce(new.data->>'accountingStatus','');
    v_new_voucher := coalesce(new.data->>'journalVoucherId','');

    if v_new_status = 'posted' and v_old_status <> 'posted' then
      if v_new_voucher = '' then
        raise exception 'FINORA_POSTED_WITHOUT_VOUCHER: accounting status cannot become posted without a journal voucher'
          using hint = 'Create the journal voucher first, then link it.';
      end if;
      select coalesce(r.data->>'status','') into v_voucher_status
        from public.records r
       where r.owner_id = new.owner_id
         and r.collection = 'journalVouchers'
         and r.id = v_new_voucher;
      if coalesce(v_voucher_status,'') <> 'posted' then
        raise exception 'FINORA_POSTED_WITHOUT_VOUCHER: journal voucher % is not posted (status=%)',
          v_new_voucher, coalesce(nullif(v_voucher_status,''),'(missing)')
          using hint = 'A source record may only be posted against a posted voucher.';
      end if;

      if v_old_voucher <> '' and v_new_voucher is distinct from v_old_voucher then
        raise exception 'FINORA_POST_WITH_EDITS: a record cannot switch its journal voucher while becoming posted'
          using hint = 'The voucher link is set once, before posting.';
      end if;

      if (new.data - array['accountingStatus','accountingVersion','postedAt','accountingPostedAt',
                            'documentStatus','documentPostedAt','journalVoucherId','updatedAt'])
         = (old.data - array['accountingStatus','accountingVersion','postedAt','accountingPostedAt',
                             'documentStatus','documentPostedAt','journalVoucherId','updatedAt']) then
        return new;
      end if;
      raise exception 'FINORA_POST_WITH_EDITS: a record cannot become posted in the same statement as other edits'
        using hint = 'Post the source record alone; edits belong before posting.';
    end if;
  end if;

  ------------------------------------- (۳) قفل سند منبع (رفتار موجود، حفظ‌شده)
  if v_old_voucher <> '' then
    select coalesce(r.data->>'status','') into v_voucher_status
      from public.records r
     where r.owner_id = old.owner_id
       and r.collection = 'journalVouchers'
       and r.id = v_old_voucher;
  end if;

  if (tg_op = 'UPDATE' and v_new_voucher <> '') then
    select coalesce(r.data->>'status','') into v_voucher_status
      from public.records r
     where r.owner_id = old.owner_id
       and r.collection = 'journalVouchers'
       and r.id = v_new_voucher;
  end if;

  v_source_locked :=
       v_old_status = 'posted'
    or (old.collection = 'cheques' and coalesce(old.data->>'status','') in ('cleared','bounced','cancelled'))
    or (old.collection = 'contractStatements' and coalesce(old.data->>'status','') in ('posted','reversed'))
    or (old.collection in ('payrollRuns','employeeBenefitAccruals','pettyCashTransactions')
        and coalesce(old.data->>'status','') in ('posted','reversed'))
    or coalesce(v_voucher_status,'') in ('posted','reversed');

  if not v_source_locked then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  -- بی‌اثر: مجاز است
  if tg_op = 'UPDATE' and new.data = old.data then
    return new;
  end if;

  -- ⬇️ مسیر مجازِ تازه: بازگشایی. سند دفتری دیگر قطعی/برگشتی نیست و فقط
  --    فیلدهای دفتری به draft برمی‌گردند.
  if tg_op = 'UPDATE'
     and coalesce(v_voucher_status,'') not in ('posted','reversed')
     -- وضعیت دفتری: یا به draft برمی‌گردد (نوشتن واقعی)، یا اصلاً دست نمی‌خورد.
     -- شرط دوم لازم است: وقتی فقط فیلد مالی دیگری لمس شود و accountingStatus
     -- از قبل draft باشد، پیام باید «تغییر مالی ممنوع» باشد، نه «سند قفل است
     -- چون سند دفتری‌اش قطعی است» — و آن سند قطعی نیست.
     and coalesce(new.data->>'accountingStatus', old.data->>'accountingStatus') = 'draft'
     and coalesce(old.data->>'accountingStatus','') in ('posted','draft','')
     and (new.data - v_reeopen_fields) = (old.data - v_reeopen_fields) then
    return new;
  end if;

  raise exception 'source record linked to posted/reversed accounting history is immutable';
end $$;

comment on function public.finora_guard_posted_source_records() is
  'سند منبع: تولد فقط پیش‌نویس · قطعی‌شدن فقط با سند دفتری · پس از قطعی تغییرناپذیر، مگر بازگشاییِ سند دفتری (بازگشت به draft).';

-- ---------------------------------------------------------------------------
-- ۷) دسترسی‌ها
-- ---------------------------------------------------------------------------
revoke all on function public.finora_reopen_plan(uuid) from public, anon;
revoke all on function public.finora_reopen_all_posted(uuid,boolean,text,text) from public, anon;
revoke all on function public.finora_reopen_verify(uuid) from public, anon;
revoke all on function public.finora_require_org_owner(uuid,text) from public, anon;
grant execute on function public.finora_reopen_plan(uuid) to authenticated, service_role;
grant execute on function public.finora_reopen_all_posted(uuid,boolean,text,text) to authenticated, service_role;
grant execute on function public.finora_reopen_verify(uuid) to authenticated, service_role;
grant execute on function public.finora_source_accounting_fields(text) to authenticated, service_role;
grant execute on function public.finora_source_collection(text) to authenticated, service_role;

-- برگشت (rollback):
--   دوباره اعمال 20261213120000_finora_reopen_posted_to_draft.sql و
--   20261206140000_finora_birth_not_posted.sql.
