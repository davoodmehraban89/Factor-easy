-- ============================================================================
-- فاز ۵ — حذف مستقیم با snapshot کامل، reset سند منبع، و سازمان صریح
--
-- سه یافتهٔ بازبینی مالک:
--
--  (۱) حذف مستقیم سند را پاک می‌کرد و از آن فقط یک رویداد می‌ماند با
--      from_status/to_status. یعنی پس از حذف، هیچ‌کس نمی‌توانست بگوید سند چه
--      بود: کدام آرتیکل‌ها، چه مبالغی، چه ابعادی، چه شماره‌ای. در سیستم
--      حسابداری «حذف با ممیزی» یعنی داده باید در ممیزی بماند، وگرنه حذف
--      بی‌ردپا است با یک برچسب. اکنون snapshot کامل (سند + آرتیکل‌ها + ابعاد +
--      شماره‌ها) در reason ممیزی نوشته می‌شود — جدول events ستون metadata ندارد.
--
--  (۲) حذف، سند منبع پیوندی را دست نمی‌زد: فاکتور «قطعی» می‌ماند با ارجاع به
--      سندی که دیگر وجود ندارد. اکنون مثل بازگشایی، سند منبع با فیلد واقعی
--      وضعیت دفتری به draft برمی‌گردد.
--
--  (۳) finora_test_mode_set سازمان را از «اولین عضویت مالکِ کاربر» حدس می‌زد.
--      برای کاربری که مالک دو سازمان است، این یعنی روشن‌کردن حالت آزمون در
--      سازمان اشتباه — بی‌آنکه کسی بفهمد. اکنون سازمان ورودی صریح و اجباری است
--      و مالکیتِ **همان** سازمان سنجیده می‌شود.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) رویدادهای ممیزی: عمل تازه «snapshot»
--    اگر جدول نبود (نصب ناقص) این بلوک بی‌اثر است و در زمان درج صریح خطا می‌دهد.
-- ---------------------------------------------------------------------------
do $$ begin
  if to_regclass('public.finora_voucher_events') is not null then
    alter table public.finora_voucher_events
      drop constraint if exists finora_voucher_events_action_check;
    alter table public.finora_voucher_events
      add constraint finora_voucher_events_action_check check (action in
        ('submit','review','reject','finalize','reverse','return_to_draft','delete','reopen','snapshot'));
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- ۲) سازندهٔ snapshot — یک منبع حقیقت، هم برای حذف و هم برای بازگشت به موقت.
--
-- خروجی: jsonb با کلیدهای voucher / lines / numbers.
-- شماره‌ها عمداً جدا آمده‌اند: پس از حذف، تنها جایی که «این سند چه شماره‌ای
-- داشت» می‌مانَد همین است. شمارنده عقب نمی‌رود (قرارداد شماره‌گذاری)، پس
-- دانستن شماره برای بازسازی تاریخچهٔ کاغذی لازم است.
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_snapshot(
  p_voucher_id text, p_organization uuid, p_owner uuid)
returns jsonb
language sql
security invoker
stable
set search_path = public
as $
  select jsonb_build_object(
    'voucher', coalesce((
      select jsonb_build_object(
        'id', v.id,
        'companyId', coalesce(v.data->>'companyId',''),
        'fiscalYearId', coalesce(v.data->>'fiscalYearId',''),
        'status', coalesce(v.data->>'status',''),
        'voucherType', coalesce(v.data->>'voucherType',''),
        'date', coalesce(v.data->>'date',''),
        'description', coalesce(v.data->>'description',''),
        'sourceType', coalesce(v.data->>'sourceType',''),
        'sourceId', coalesce(v.data->>'sourceId',''),
        'totalDebit', coalesce(nullif(v.data->>'totalDebit','')::numeric, 0),
        'totalCredit', coalesce(nullif(v.data->>'totalCredit','')::numeric, 0))
      from public.records v
      where v.collection='journalVouchers' and v.id = p_voucher_id
        and v.organization_id = p_organization and v.owner_id = p_owner), '{}'::jsonb),
    'numbers', coalesce((
      select jsonb_build_object(
        'refNumber', coalesce(v.data->>'refNumber',''),
        'draftNumber', coalesce(v.data->>'draftNumber',''),
        'finalNumber', coalesce(v.data->>'finalNumber',''),
        'number', coalesce(v.data->>'number',''))
      from public.records v
      where v.collection='journalVouchers' and v.id = p_voucher_id
        and v.organization_id = p_organization and v.owner_id = p_owner), '{}'::jsonb),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', l.id,
               'lineNo', coalesce(nullif(l.data->>'lineNo','')::int, 0),
               'accountId', coalesce(l.data->>'accountId',''),
               'accountCode', coalesce(a.data->>'code',''),
               'debit', coalesce(nullif(l.data->>'debit','')::numeric, 0),
               'credit', coalesce(nullif(l.data->>'credit','')::numeric, 0),
               'description', coalesce(l.data->>'description',''),
               -- ابعاد هر آرتیکل جداگانه، نه یک آرایهٔ صاف: پس از حذف باید
               -- بدانیم کدام بُعد روی کدام سطر بود.
               'dimensions', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'dimensionTypeId', d.data->>'dimensionTypeId',
                          'dimensionValueId', d.data->>'dimensionValueId')
                        order by d.id)
                   from public.records d
                  where d.collection='journalLineDimensions' and d.owner_id=l.owner_id
                    and d.organization_id=l.organization_id
                    and d.data->>'journalLineId' = l.id), '[]'::jsonb))
             order by coalesce(nullif(l.data->>'lineNo','')::int, 0), l.id)
      from public.records l
      left join public.records a
        on a.owner_id = l.owner_id and a.organization_id=l.organization_id
       and a.collection='accounts' and a.id = l.data->>'accountId'
      where l.collection='journalLines' and l.data->>'voucherId' = p_voucher_id
        and l.organization_id=p_organization and l.owner_id=p_owner), '[]'::jsonb),
    'capturedAt', to_jsonb(now())
  );
$$;

comment on function public.finora_voucher_snapshot(text,uuid,uuid) is
  'عکس کامل سند: سند، شماره‌ها، آرتیکل‌ها با کد حساب، و ابعاد هر سطر. برای ممیزیِ حذف و بازگشت.';

-- ---------------------------------------------------------------------------
-- ۳) reset سند منبع — مشترک بین حذف و بازگشت به موقت
--    فیلد واقعی وضعیت دفتری از finora_source_accounting_fields خوانده می‌شود،
--    نه `status`. برای مجموعه‌های بی‌نگاشت، صریح شکست می‌خورد.
-- ---------------------------------------------------------------------------
create or replace function public.finora_reset_linked_source(
  p_source_type text, p_source_id text, p_organization uuid, p_actor uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_fields     text[];
  v_collection text;
  v_source_id  text;
  v_rows       integer := 0;
begin
  if coalesce(btrim(p_source_id),'') = '' or coalesce(btrim(p_source_type),'') = '' then
    return false;
  end if;

  v_collection := public.finora_source_collection(p_source_type);
  -- رویداد ثبت چک منبعی با وضعیت بیرونی است؛ status آن هرگز تغییر نمی‌کند،
  -- اما accountingStatus سند دفتریِ پیوندی باید هنگام بازگشت به موقت reset شود.
  if p_source_type in ('cheque_event','cheques') then
    v_source_id := case when p_source_type='cheque_event'
      then regexp_replace(p_source_id, ':[^:]+
    -- سند دفتری از منبعی می‌آید که در نگاشت نیست. بی‌صدا رد نمی‌شود: یعنی
    -- نگاشت ناقص است و باید دیده شود.
    raise exception 'FINORA_SOURCE_TYPE_UNMAPPED: %', p_source_type;
  end if;

  update public.records
     set data = data
          || jsonb_build_object('reopenedAt', now(), 'reopenedBy', p_actor)
          || (select coalesce(jsonb_object_agg(f, 'draft'), '{}'::jsonb)
                from unnest(v_fields) f)
   where collection = v_collection
     and id = p_source_id
     and (p_organization is null or organization_id = p_organization);

  get diagnostics v_rows = row_count;
  return v_rows > 0;
end $$;

comment on function public.finora_reset_linked_source(text,text,uuid,uuid) is
  'سند منبع پیوندی را با فیلد واقعی وضعیت دفتری به draft برمی‌گرداند. مشترک بین حذف و بازگشت.';

-- ---------------------------------------------------------------------------
-- ۴) حالت آزمون — سازمان صریح و مالکیت همان سازمان
-- ---------------------------------------------------------------------------
drop function if exists public.finora_test_mode_set(text,boolean,text);

create or replace function public.finora_test_mode_set(
  p_organization uuid,
  p_company      text,
  p_enabled      boolean,
  p_note         text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_was boolean;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_company),'') = '' then
    raise exception 'FINORA_COMPANY_REQUIRED';
  end if;
  if p_organization is null then
    raise exception 'FINORA_ORGANIZATION_REQUIRED: حالت آزمون باید برای یک سازمان مشخص روشن شود';
  end if;

  -- مالکیتِ **همان** سازمان. پیش‌تر «اولین عضویت مالک» انتخاب می‌شد، یعنی
  -- برای مالک دو سازمان، پرچم ممکن بود در سازمان اشتباه بنشیند.
  perform public.finora_require_org_owner(p_organization, 'تغییر حالت آزمون');

  -- شرکت باید واقعاً به همین سازمان تعلق داشته باشد؛ وگرنه پرچمی برای شرکت
  -- سازمان دیگر ساخته می‌شود و دروازه هرگز روشن نمی‌شود — خطای خاموش.
  if not exists (select 1 from public.records r
                  where r.collection = 'companies'
                    and r.id = p_company
                    and r.organization_id = p_organization) then
    raise exception 'FINORA_COMPANY_NOT_IN_ORGANIZATION: %', p_company;
  end if;

  select t.enabled into v_was from public.finora_company_test_mode t
   where t.organization_id = p_organization and t.company_id = p_company;

  insert into public.finora_company_test_mode as t
    (organization_id, company_id, enabled, enabled_by, enabled_at,
     disabled_by, disabled_at, note)
  values (p_organization, p_company, coalesce(p_enabled,false),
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
    'organizationId', p_organization);
end $$;

comment on function public.finora_test_mode_set(uuid,text,boolean,text) is
  'روشن/خاموش حالت آزمون یک شرکتِ یک سازمان مشخص. فقط مالک فعال همان سازمان.';

-- ---------------------------------------------------------------------------
-- ۵) بازگشت قطعی به موقت — snapshot در ممیزی، reset سند منبع، محدود به سازمان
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
  v_uid     uuid := auth.uid();
  v_rec     record;
  v_snapshot jsonb;
  v_source_reset boolean := false;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_reason),'') = '' then
    raise exception 'FINORA_REASON_REQUIRED: بازگشت قطعی به موقت دلیل می‌خواهد';
  end if;

  select r.organization_id org, r.owner_id row_owner,
         coalesce(r.data->>'companyId','') company,
         coalesce(r.data->>'status','') status,
         coalesce(r.data->>'sourceType','') source_type,
         coalesce(r.data->>'sourceId','') source_id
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

  perform public.finora_require_test_mode(v_rec.org, v_rec.company, 'بازگشت سند قطعی به موقت');

  if v_rec.status <> 'posted' then
    raise exception 'FINORA_VOUCHER_TRANSITION_INVALID: فقط سند قطعی به موقت برمی‌گردد (وضعیت %)', v_rec.status;
  end if;

  -- snapshot پیش از تغییر: پس از بازگشت، شمارهٔ قطعی پاک می‌شود و دیگر
  -- نمی‌توانستیم بگوییم این سند چه بود.
  v_snapshot := public.finora_voucher_snapshot(p_voucher_id, v_rec.org, v_rec.row_owner);

  update public.records
     set data = (data - 'finalNumber' - 'postedAt' - 'postedBy' - 'reviewedBy' - 'finalizedBy')
                || jsonb_build_object('status','draft','returnedToDraftAt',now(),
                                      'returnedToDraftBy',v_uid,'statusChangedAt',now())
   where collection = 'journalVouchers' and id = p_voucher_id;

  -- سند منبع: مثل بازگشایی، با فیلد واقعی وضعیت دفتری.
  v_source_reset := public.finora_reset_linked_source(
                      v_rec.source_type, v_rec.source_id, v_rec.org, v_uid);

  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, 'posted', 'draft',
          'return_to_draft', btrim(p_reason), v_uid);

  -- رویداد دوم: snapshot. جدا نگه داشته می‌شود تا reason رویداد وضعیت
  -- خوانا بمانَد و snapshot قابل جست‌وجو باشد.
  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, 'posted', 'draft', 'snapshot',
          v_snapshot::text, v_uid);

  return jsonb_build_object('ok', true, 'voucherId', p_voucher_id, 'to', 'draft',
    'sourceReset', v_source_reset, 'snapshotBytes', length(v_snapshot::text));
end $$;

comment on function public.finora_voucher_return_to_draft(text,text) is
  'بازگشت قطعی به موقت با snapshot کامل در ممیزی و reset سند منبع. فقط در حالت آزمون.';

-- ---------------------------------------------------------------------------
-- ۶) حذف مستقیم — snapshot کامل + reset سند منبع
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
  v_uid     uuid := auth.uid();
  v_rec     record;
  v_snapshot jsonb;
  v_lines   int;
  v_dims    int;
  v_source_reset boolean := false;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_reason),'') = '' then
    raise exception 'FINORA_REASON_REQUIRED: حذف مستقیم دلیل می‌خواهد';
  end if;

  select r.organization_id org, r.owner_id row_owner,
         coalesce(r.data->>'companyId','') company,
         coalesce(r.data->>'status','') status,
         coalesce(r.data->>'sourceType','') source_type,
         coalesce(r.data->>'sourceId','') source_id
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

  -- snapshot پیش از هر حذفی. اگر این خط نباشد، حذف بی‌ردپا است.
  v_snapshot := public.finora_voucher_snapshot(p_voucher_id, v_rec.org, v_rec.row_owner);

  v_source_reset := public.finora_reset_linked_source(
                      v_rec.source_type, v_rec.source_id, v_rec.org, v_uid);

  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, v_rec.status, 'deleted',
          'delete', btrim(p_reason), v_uid);

  -- رویداد snapshot — پیش از حذف، تا اگر حذف شکست بخورد هم snapshot مانده باشد
  -- (کل تراکنش برمی‌گردد، پس در عمل هر دو با هم می‌مانند یا با هم نمی‌مانند).
  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, v_rec.status, 'deleted',
          'snapshot', v_snapshot::text, v_uid);

  delete from public.records
   where collection = 'journalLineDimensions' and data->>'voucherId' = p_voucher_id;
  get diagnostics v_dims = row_count;

  delete from public.records
   where collection = 'journalLines' and data->>'voucherId' = p_voucher_id;
  get diagnostics v_lines = row_count;

  delete from public.records
   where collection = 'journalVouchers' and id = p_voucher_id;

  return jsonb_build_object('ok', true, 'deleted', p_voucher_id,
    'from', v_rec.status, 'linesDeleted', v_lines, 'dimensionsDeleted', v_dims,
    'sourceReset', v_source_reset, 'snapshotBytes', length(v_snapshot::text));
end $$;

comment on function public.finora_voucher_direct_delete(text,text) is
  'حذف سند در حالت آزمون: snapshot کامل در ممیزی، reset سند منبع، دلیل اجباری. بیرون از حالت آزمون رد می‌شود.';

revoke all on function public.finora_test_mode_set(uuid,text,boolean,text) from public, anon;
revoke all on function public.finora_voucher_snapshot(text,uuid,uuid) from public, anon, authenticated;
revoke all on function public.finora_reset_linked_source(text,text,uuid,uuid) from public, anon;
revoke all on function public.finora_voucher_return_to_draft(text,text) from public, anon;
revoke all on function public.finora_voucher_direct_delete(text,text) from public, anon;
grant execute on function public.finora_test_mode_set(uuid,text,boolean,text) to authenticated;
grant execute on function public.finora_voucher_snapshot(text,uuid,uuid) to service_role;
grant execute on function public.finora_voucher_return_to_draft(text,text) to authenticated;
grant execute on function public.finora_voucher_direct_delete(text,text) to authenticated;

-- برگشت (rollback):
--   دوباره اعمال 20261213130000_finora_company_test_mode.sql (امضای سه‌آرگومانی و بدون snapshot).
, '') else p_source_id end;
    update public.records
       set data = data || jsonb_build_object('accountingStatus','draft',
          'reopenedAt',now(),'reopenedBy',p_actor)
     where collection='cheques' and id=v_source_id
       and organization_id=p_organization;
    get diagnostics v_rows = row_count;
    return v_rows > 0;
  end if;
  v_fields := public.finora_source_accounting_fields(p_source_type);

  if v_fields is null or v_collection is null then
    -- سند دفتری از منبعی می‌آید که در نگاشت نیست. بی‌صدا رد نمی‌شود: یعنی
    -- نگاشت ناقص است و باید دیده شود.
    raise exception 'FINORA_SOURCE_TYPE_UNMAPPED: %', p_source_type;
  end if;

  update public.records
     set data = data
          || jsonb_build_object('reopenedAt', now(), 'reopenedBy', p_actor)
          || (select coalesce(jsonb_object_agg(f, 'draft'), '{}'::jsonb)
                from unnest(v_fields) f)
   where collection = v_collection
     and id = p_source_id
     and (p_organization is null or organization_id = p_organization);

  get diagnostics v_found = row_count;
  return v_found;
end $$;

comment on function public.finora_reset_linked_source(text,text,uuid,uuid) is
  'سند منبع پیوندی را با فیلد واقعی وضعیت دفتری به draft برمی‌گرداند. مشترک بین حذف و بازگشت.';

-- ---------------------------------------------------------------------------
-- ۴) حالت آزمون — سازمان صریح و مالکیت همان سازمان
-- ---------------------------------------------------------------------------
drop function if exists public.finora_test_mode_set(text,boolean,text);

create or replace function public.finora_test_mode_set(
  p_organization uuid,
  p_company      text,
  p_enabled      boolean,
  p_note         text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_was boolean;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_company),'') = '' then
    raise exception 'FINORA_COMPANY_REQUIRED';
  end if;
  if p_organization is null then
    raise exception 'FINORA_ORGANIZATION_REQUIRED: حالت آزمون باید برای یک سازمان مشخص روشن شود';
  end if;

  -- مالکیتِ **همان** سازمان. پیش‌تر «اولین عضویت مالک» انتخاب می‌شد، یعنی
  -- برای مالک دو سازمان، پرچم ممکن بود در سازمان اشتباه بنشیند.
  perform public.finora_require_org_owner(p_organization, 'تغییر حالت آزمون');

  -- شرکت باید واقعاً به همین سازمان تعلق داشته باشد؛ وگرنه پرچمی برای شرکت
  -- سازمان دیگر ساخته می‌شود و دروازه هرگز روشن نمی‌شود — خطای خاموش.
  if not exists (select 1 from public.records r
                  where r.collection = 'companies'
                    and r.id = p_company
                    and r.organization_id = p_organization) then
    raise exception 'FINORA_COMPANY_NOT_IN_ORGANIZATION: %', p_company;
  end if;

  select t.enabled into v_was from public.finora_company_test_mode t
   where t.organization_id = p_organization and t.company_id = p_company;

  insert into public.finora_company_test_mode as t
    (organization_id, company_id, enabled, enabled_by, enabled_at,
     disabled_by, disabled_at, note)
  values (p_organization, p_company, coalesce(p_enabled,false),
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
    'organizationId', p_organization);
end $$;

comment on function public.finora_test_mode_set(uuid,text,boolean,text) is
  'روشن/خاموش حالت آزمون یک شرکتِ یک سازمان مشخص. فقط مالک فعال همان سازمان.';

-- ---------------------------------------------------------------------------
-- ۵) بازگشت قطعی به موقت — snapshot در ممیزی، reset سند منبع، محدود به سازمان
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
  v_uid     uuid := auth.uid();
  v_rec     record;
  v_snapshot jsonb;
  v_source_reset boolean := false;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_reason),'') = '' then
    raise exception 'FINORA_REASON_REQUIRED: بازگشت قطعی به موقت دلیل می‌خواهد';
  end if;

  select r.organization_id org, r.owner_id row_owner,
         coalesce(r.data->>'companyId','') company,
         coalesce(r.data->>'status','') status,
         coalesce(r.data->>'sourceType','') source_type,
         coalesce(r.data->>'sourceId','') source_id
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

  perform public.finora_require_test_mode(v_rec.org, v_rec.company, 'بازگشت سند قطعی به موقت');

  if v_rec.status <> 'posted' then
    raise exception 'FINORA_VOUCHER_TRANSITION_INVALID: فقط سند قطعی به موقت برمی‌گردد (وضعیت %)', v_rec.status;
  end if;

  -- snapshot پیش از تغییر: پس از بازگشت، شمارهٔ قطعی پاک می‌شود و دیگر
  -- نمی‌توانستیم بگوییم این سند چه بود.
  v_snapshot := public.finora_voucher_snapshot(p_voucher_id, v_rec.org, v_rec.row_owner);

  update public.records
     set data = (data - 'finalNumber' - 'postedAt' - 'postedBy' - 'reviewedBy' - 'finalizedBy')
                || jsonb_build_object('status','draft','returnedToDraftAt',now(),
                                      'returnedToDraftBy',v_uid,'statusChangedAt',now())
   where collection = 'journalVouchers' and id = p_voucher_id;

  -- سند منبع: مثل بازگشایی، با فیلد واقعی وضعیت دفتری.
  v_source_reset := public.finora_reset_linked_source(
                      v_rec.source_type, v_rec.source_id, v_rec.org, v_uid);

  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, 'posted', 'draft',
          'return_to_draft', btrim(p_reason), v_uid);

  -- رویداد دوم: snapshot. جدا نگه داشته می‌شود تا reason رویداد وضعیت
  -- خوانا بمانَد و snapshot قابل جست‌وجو باشد.
  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, 'posted', 'draft', 'snapshot',
          v_snapshot::text, v_uid);

  return jsonb_build_object('ok', true, 'voucherId', p_voucher_id, 'to', 'draft',
    'sourceReset', v_source_reset, 'snapshotBytes', length(v_snapshot::text));
end $$;

comment on function public.finora_voucher_return_to_draft(text,text) is
  'بازگشت قطعی به موقت با snapshot کامل در ممیزی و reset سند منبع. فقط در حالت آزمون.';

-- ---------------------------------------------------------------------------
-- ۶) حذف مستقیم — snapshot کامل + reset سند منبع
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
  v_uid     uuid := auth.uid();
  v_rec     record;
  v_snapshot jsonb;
  v_lines   int;
  v_dims    int;
  v_source_reset boolean := false;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_reason),'') = '' then
    raise exception 'FINORA_REASON_REQUIRED: حذف مستقیم دلیل می‌خواهد';
  end if;

  select r.organization_id org, r.owner_id row_owner,
         coalesce(r.data->>'companyId','') company,
         coalesce(r.data->>'status','') status,
         coalesce(r.data->>'sourceType','') source_type,
         coalesce(r.data->>'sourceId','') source_id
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

  -- snapshot پیش از هر حذفی. اگر این خط نباشد، حذف بی‌ردپا است.
  v_snapshot := public.finora_voucher_snapshot(p_voucher_id, v_rec.org, v_rec.row_owner);

  v_source_reset := public.finora_reset_linked_source(
                      v_rec.source_type, v_rec.source_id, v_rec.org, v_uid);

  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, v_rec.status, 'deleted',
          'delete', btrim(p_reason), v_uid);

  -- رویداد snapshot — پیش از حذف، تا اگر حذف شکست بخورد هم snapshot مانده باشد
  -- (کل تراکنش برمی‌گردد، پس در عمل هر دو با هم می‌مانند یا با هم نمی‌مانند).
  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, v_rec.status, 'deleted',
          'snapshot', v_snapshot::text, v_uid);

  delete from public.records
   where collection = 'journalLineDimensions' and data->>'voucherId' = p_voucher_id;
  get diagnostics v_dims = row_count;

  delete from public.records
   where collection = 'journalLines' and data->>'voucherId' = p_voucher_id;
  get diagnostics v_lines = row_count;

  delete from public.records
   where collection = 'journalVouchers' and id = p_voucher_id;

  return jsonb_build_object('ok', true, 'deleted', p_voucher_id,
    'from', v_rec.status, 'linesDeleted', v_lines, 'dimensionsDeleted', v_dims,
    'sourceReset', v_source_reset, 'snapshotBytes', length(v_snapshot::text));
end $$;

comment on function public.finora_voucher_direct_delete(text,text) is
  'حذف سند در حالت آزمون: snapshot کامل در ممیزی، reset سند منبع، دلیل اجباری. بیرون از حالت آزمون رد می‌شود.';

revoke all on function public.finora_test_mode_set(uuid,text,boolean,text) from public, anon;
revoke all on function public.finora_voucher_snapshot(text,uuid,uuid) from public, anon, authenticated;
revoke all on function public.finora_reset_linked_source(text,text,uuid,uuid) from public, anon;
revoke all on function public.finora_voucher_return_to_draft(text,text) from public, anon;
revoke all on function public.finora_voucher_direct_delete(text,text) from public, anon;
grant execute on function public.finora_test_mode_set(uuid,text,boolean,text) to authenticated;
grant execute on function public.finora_voucher_snapshot(text,uuid,uuid) to service_role;
grant execute on function public.finora_voucher_return_to_draft(text,text) to authenticated;
grant execute on function public.finora_voucher_direct_delete(text,text) to authenticated;

-- برگشت (rollback):
--   دوباره اعمال 20261213130000_finora_company_test_mode.sql (امضای سه‌آرگومانی و بدون snapshot).
