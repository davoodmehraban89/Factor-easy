-- ============================================================================
-- FINORA — سخت‌سازی گردش سروری اسناد
--
-- گیت‌های این Migration:
-- ۱) serialize انتقال/برگشت/حذف با قفل ردیف؛ جلوگیری از دو برگشت هم‌زمان.
-- ۲) فقط سند دستی و سند برگشت وارد گردش عمومی می‌شود؛ سندهای منبع از RPC
--    اختصاصی همان ماژول عبور می‌کنند تا وضعیت منبع و دفتر از هم جدا نشود.
-- ۳) draft → posted فقط برای سند برگشت؛ برای سند عادی باید ابتدا submit شود.
-- ۴) RPC ساخت سند برگشت و helper اختیار، فراخوانی مستقیم authenticated ندارند.
-- ۵) صف فقط برای عضو فعال همان سازمان قابل مشاهده است.
-- ۶) حذف عادی فقط سند دستیِ پیش از قطعی‌سازی، با دلیل و snapshot کامل است.
--
-- Candidate only. This migration is not authorized for Production application.
-- ============================================================================

-- این دو helper فقط از داخل دروازه‌های SECURITY DEFINER فراخوانی می‌شوند.
-- grant قبلی به authenticated امکان ساخت برگشت بدون SoD/مجوز/ممیزی را می‌داد.
revoke all on function public.finora_post_reversal_event(text,text) from public, anon, authenticated;
revoke all on function public.finora_voucher_has_any(uuid,uuid,text,text[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- ۱) دروازهٔ گردش: قفل ردیف، مرز سازمان، و نوع سند
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_transition(
  p_voucher_id text,
  p_action     text,
  p_reason     text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := auth.uid();
  v_rec       record;
  v_from      text;
  v_to        text;
  v_caps      text[];
  v_preparer  uuid;
  v_reviewer  uuid;
  v_req_rev   boolean;
  v_req_sep   boolean;
  v_final     text;
  v_reversal  text;
  v_matches   integer := 0;
  v_rows      integer := 0;
  v_source_rows integer := 0;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if p_action not in ('submit','review','reject','finalize','reverse','return_to_draft') then
    raise exception 'FINORA_OPERATION_INVALID: %', p_action;
  end if;
  if p_action='reverse' and coalesce(btrim(p_reason),'')='' then
    raise exception 'FINORA_REVERSAL_REASON_REQUIRED';
  end if;
  if p_action in ('reject','return_to_draft')
     and coalesce(btrim(p_reason),'')='' then
    raise exception 'FINORA_REASON_REQUIRED';
  end if;

  -- شناسهٔ سند در records به‌تنهایی کلید سراسری نیست؛ ردیف قابل‌دسترسی باید
  -- دقیقاً یکی باشد. اگر شناسه در دو سازمان عضو مشترک تکرار شده باشد، مبهم است.
  select count(*)::integer into v_matches
    from public.records r
   where r.collection='journalVouchers' and r.id=p_voucher_id
     and exists (
       select 1 from public.organization_members m
        where m.organization_id=r.organization_id and m.user_id=v_uid and m.status='active');
  if v_matches=0 then
    if exists(select 1 from public.records r where r.collection='journalVouchers' and r.id=p_voucher_id) then
      raise exception 'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED';
    end if;
    raise exception 'FINORA_VOUCHER_NOT_FOUND';
  end if;
  if v_matches>1 then raise exception 'FINORA_VOUCHER_ID_AMBIGUOUS'; end if;

  select r.organization_id as org,
         r.owner_id as row_owner,
         coalesce(r.data->>'companyId','') as company,
         coalesce(r.data->>'fiscalYearId','') as fiscal,
         coalesce(r.data->>'status','') as status,
         nullif(r.data->>'createdBy','')::uuid as created_by,
         nullif(r.data->>'reviewedBy','')::uuid as reviewed_by,
         coalesce(r.data->>'sourceType','manual') as source_type,
         coalesce(r.data->>'sourceId','') as source_id,
         coalesce(r.data->>'voucherType','') as voucher_type,
         coalesce(r.data->>'isReversal','false')='true' as is_reversal
    into v_rec
    from public.records r
   where r.collection='journalVouchers' and r.id=p_voucher_id
     and exists (
       select 1 from public.organization_members m
        where m.organization_id=r.organization_id and m.user_id=v_uid and m.status='active')
   for update of r;

  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;
  if private.organization_has_module_entitlement(v_rec.org,'accounting',true) is distinct from true then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:active_license';
  end if;

  if (v_rec.source_type='reversal') is distinct from v_rec.is_reversal
     or (v_rec.voucher_type='reversal') is distinct from v_rec.is_reversal
     or (v_rec.is_reversal and v_rec.source_id='') then
    raise exception 'FINORA_REVERSAL_VOUCHER_INVALID';
  end if;

  -- منابع عملیاتی فقط وقتی از صف گردش دفتر عبور می‌کنند که قراردادشان صریحاً
  -- سند موقتِ ثبت چک باشد؛ سایر رخدادهای چک و منابع فروش/خرید/خزانه در دروازهٔ خود می‌مانند.
  if not (
       (v_rec.source_type='manual' and v_rec.source_id='')
    or (v_rec.source_type='reversal' and v_rec.is_reversal)
    or (v_rec.source_type='cheque_event' and v_rec.voucher_type='cheque'
        and v_rec.source_id like '%:registration' and not v_rec.is_reversal)
  ) then
    raise exception 'FINORA_SOURCE_WORKFLOW_USE_ORIGIN';
  end if;
  if v_rec.source_type='cheque_event' and not exists (
    select 1 from public.records c
     where c.owner_id=v_rec.row_owner and c.organization_id=v_rec.org
       and c.collection='cheques'
       and c.id=split_part(v_rec.source_id,':',1)
       and coalesce(c.data->>'companyId','')=v_rec.company
       and c.data->>'journalVoucherId'=p_voucher_id
  ) then
    raise exception 'FINORA_CHEQUE_SOURCE_LINK_INVALID';
  end if;
  if p_action='reverse' and v_rec.source_type='cheque_event' then
    raise exception 'FINORA_SOURCE_WORKFLOW_USE_ORIGIN: برگشت چک از گردش وضعیت خود چک انجام می‌شود';
  end if;

  v_from := v_rec.status;
  v_to := case p_action
            when 'submit' then 'submitted'
            when 'review' then 'reviewed'
            when 'reject' then 'rejected'
            when 'finalize' then 'posted'
            when 'reverse' then 'reversed'
            when 'return_to_draft' then 'draft'
          end;
  v_caps := public.finora_voucher_action_capabilities(p_action);

  v_req_rev := public.finora_voucher_workflow_setting(v_rec.org,v_rec.company,'requireReview');
  v_req_sep := public.finora_voucher_workflow_setting(v_rec.org,v_rec.company,'requireSeparateFinalizer');
  v_preparer := coalesce(v_rec.created_by,v_rec.row_owner);
  v_reviewer := v_rec.reviewed_by;

  if not public.finora_voucher_transition_allowed(v_from,v_to) then
    raise exception 'FINORA_VOUCHER_TRANSITION_INVALID: % → %',v_from,v_to;
  end if;

  -- گراف SQL یک استثنای draft→posted برای برگشت دارد؛ این استثنا نباید
  -- به سند عادی تبدیل به مسیر پرش از submit شود.
  if p_action='finalize' and v_from='draft' and not v_rec.is_reversal then
    raise exception 'FINORA_VOUCHER_TRANSITION_INVALID: draft → posted فقط برای سند برگشت';
  end if;
  if p_action='reverse' and v_rec.is_reversal then
    raise exception 'FINORA_REVERSAL_NOT_REVERSIBLE';
  end if;

  -- ترتیب عمدی: ابتدا SoD، سپس اختیار.
  if p_action in ('review','reject') and v_req_rev
     and v_preparer is not null and v_uid=v_preparer then
    raise exception 'FINORA_SOD_SELF_APPROVAL: بازبین نمی‌تواند تهیه‌کنندهٔ همان سند باشد';
  end if;
  if p_action in ('finalize','reverse') and v_req_sep
     and v_preparer is not null and v_uid=v_preparer then
    raise exception 'FINORA_SOD_SELF_APPROVAL: قطعی‌کننده نمی‌تواند تهیه‌کنندهٔ همان سند باشد';
  end if;

  if not public.finora_voucher_has_any(v_rec.org,v_uid,'accounting',v_caps) then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:%',array_to_string(v_caps,'|');
  end if;

  if p_action='finalize' then
    if v_req_rev and v_from<>'reviewed' then
      raise exception 'FINORA_VOUCHER_REVIEW_REQUIRED: قطعی‌سازی فقط پس از بازبینی';
    end if;
    if v_reviewer is not null and v_reviewer=v_uid then
      raise exception 'FINORA_SOD_SELF_APPROVAL: قطعی‌کننده نمی‌تواند همان بازبین باشد';
    end if;
    v_final := public.finora_voucher_assign_final_number_for(p_voucher_id,v_rec.org,v_rec.row_owner);
  end if;

  if p_action='return_to_draft' then
    if v_preparer is not null and v_uid<>v_preparer
       and not public.finora_voucher_has_any(v_rec.org,v_uid,'accounting',array['configure','finalize']) then
      raise exception 'FINORA_SOD_RETURN_FORBIDDEN: فقط تهیه‌کننده یا مدیر مالی';
    end if;
  end if;

  if p_action='reverse' then
    v_reversal := public.finora_post_reversal_event(p_voucher_id,v_rec.org,v_rec.row_owner,p_reason);
    update public.records
       set data=data||jsonb_build_object(
         'status','reversed','reversalVoucherId',v_reversal,
         'reversedAt',now()::text,'statusChangedAt',now()::text)
     where collection='journalVouchers' and id=p_voucher_id
       and owner_id=v_rec.row_owner and organization_id=v_rec.org;
    get diagnostics v_rows=row_count;
    if v_rows<>1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;

    insert into public.finora_voucher_events
      (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id)
    values (v_rec.row_owner,v_rec.company,p_voucher_id,v_from,'reversed','reverse',btrim(p_reason),v_uid);
    return jsonb_build_object('ok',true,'from',v_from,'to','reversed','reversalVoucherId',v_reversal);
  end if;

  update public.records
     set data=data||jsonb_build_object(
       'status',v_to,
       'reviewedBy',case when p_action='review' then v_uid::text
                        else coalesce(v_rec.reviewed_by::text,'') end,
       'finalizedBy',case when p_action='finalize' then v_uid::text else null end,
       'statusReason',coalesce(p_reason,''),
       'statusChangedAt',now()::text)
   where collection='journalVouchers' and id=p_voucher_id
     and owner_id=v_rec.row_owner and organization_id=v_rec.org;
  get diagnostics v_rows=row_count;
  if v_rows<>1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;

  if v_rec.source_type='cheque_event' then
    update public.records c
       set data=(c.data-'accountingPostedAt')||jsonb_build_object(
         'journalVoucherId',p_voucher_id,
         'accountingStatus',case when p_action='finalize' then 'posted' else 'draft' end,
         'documentStatus',case when p_action='finalize' then 'posted' else 'draft' end)
         ||case when p_action='finalize' then jsonb_build_object('accountingPostedAt',now()::text)
                else '{}'::jsonb end
     where c.owner_id=v_rec.row_owner and c.organization_id=v_rec.org
       and c.collection='cheques' and c.id=split_part(v_rec.source_id,':',1)
       and coalesce(c.data->>'companyId','')=v_rec.company
       and c.data->>'journalVoucherId'=p_voucher_id;
    get diagnostics v_source_rows=row_count;
    if v_source_rows<>1 then raise exception 'FINORA_CHEQUE_SOURCE_LINK_INVALID'; end if;
  end if;

  insert into public.finora_voucher_events
    (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id)
  values (v_rec.row_owner,v_rec.company,p_voucher_id,v_from,v_to,p_action,
          nullif(btrim(coalesce(p_reason,'')),''),v_uid);

  return jsonb_build_object('ok',true,'from',v_from,'to',v_to,'finalNumber',coalesce(v_final,''));
end $$;

comment on function public.finora_voucher_transition(text,text,text) is
  'دروازهٔ گردش سروری با قفل ردیف، SoD، مرز سازمان، نوع سند و جلوگیری از پرش draft→posted.';

-- ---------------------------------------------------------------------------
-- ۱.۵) سازندهٔ برگشت: منبع و نوع سند باید صریحاً reversal باشند.
-- نسخهٔ قبلی نوع/منبع سند اصل را کپی می‌کرد؛ UI آن را مثل سند دستی نشان می‌داد.
-- ---------------------------------------------------------------------------
create or replace function public.finora_post_reversal_event(p_voucher_id text,p_organization uuid,p_owner uuid,p_reason text)
returns text
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_uid uuid := auth.uid();
  v_orig record;
  v_new text;
  v_draft text;
  v_count integer := 0;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_reason),'')='' then raise exception 'FINORA_REVERSAL_REASON_REQUIRED'; end if;

  select r.* into v_orig
    from public.records r
   where r.collection='journalVouchers' and r.id=p_voucher_id
     and r.organization_id=p_organization and r.owner_id=p_owner
   for update of r;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND: %',p_voucher_id; end if;
  if v_orig.organization_id is null or not exists (
    select 1 from public.organization_members m
     where m.organization_id=v_orig.organization_id and m.user_id=v_uid and m.status='active') then
    raise exception 'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED';
  end if;
  if coalesce(v_orig.data->>'status','')<>'posted' then
    raise exception 'FINORA_ONLY_POSTED_REVERSIBLE: %',coalesce(v_orig.data->>'status','');
  end if;
  if coalesce(v_orig.data->>'isReversal','false')='true'
     or coalesce(v_orig.data->>'reversalVoucherId','')<>'' then
    raise exception 'FINORA_ALREADY_REVERSED';
  end if;

  select count(*)::integer into v_count
    from public.records l
   where l.owner_id=v_orig.owner_id and l.organization_id=v_orig.organization_id
     and l.collection='journalLines' and l.data->>'voucherId'=p_voucher_id;
  if v_count=0 then raise exception 'FINORA_VOUCHER_HAS_NO_LINES: %',p_voucher_id; end if;

  v_new := 'JVR' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20));
  v_draft := public.finora_voucher_next_number_internal(v_orig.owner_id,
    coalesce(v_orig.data->>'companyId',''),coalesce(v_orig.data->>'fiscalYearId',''),'draft')::text;
  insert into public.records(owner_id,organization_id,collection,id,data)
  values(v_orig.owner_id,v_orig.organization_id,'journalVouchers',v_new,
    (v_orig.data
      - 'finalNumber' - 'postedAt' - 'postedBy' - 'reviewedBy' - 'finalizedBy'
      - 'reversalVoucherId' - 'reversedAt' - 'reversalOf' - 'isReversal'
      - 'refNumber' - 'draftNumber' - 'number' - 'statusReason' - 'statusChangedAt')
    || jsonb_build_object(
      'id',v_new,
      'refNumber',public.finora_voucher_next_number_internal(v_orig.owner_id,
        coalesce(v_orig.data->>'companyId',''),'','ref')::text,
      'draftNumber',v_draft,
      'number',v_draft,
      'status','draft',
      'voucherType','reversal',
      'sourceType','reversal',
      'sourceId',p_voucher_id,
      'sourceVersion',1,
      'isReversal',true,
      'reversalOf',p_voucher_id,
      'description','برگشت سند '||coalesce(v_orig.data->>'number','')||' — '||btrim(p_reason),
      'createdAt',now(),
      'createdBy',v_uid,
      'totalDebit',coalesce(nullif(v_orig.data->>'totalCredit','')::numeric,0),
      'totalCredit',coalesce(nullif(v_orig.data->>'totalDebit','')::numeric,0)));

  insert into public.records(owner_id,organization_id,collection,id,data)
  select v_orig.owner_id,v_orig.organization_id,'journalLines',
         'JLR'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)),
         jsonb_build_object(
           'companyId',coalesce(l.data->>'companyId',''),
           'voucherId',v_new,'lineNo',l.data->>'lineNo','accountId',l.data->>'accountId',
           'debit',coalesce(nullif(l.data->>'credit','')::numeric,0),
           'credit',coalesce(nullif(l.data->>'debit','')::numeric,0),
           'description','برگشت: '||coalesce(l.data->>'description',''))
    from public.records l
   where l.owner_id=v_orig.owner_id and l.organization_id=v_orig.organization_id
     and l.collection='journalLines' and l.data->>'voucherId'=p_voucher_id;

  insert into public.records(owner_id,organization_id,collection,id,data)
  select v_orig.owner_id,v_orig.organization_id,'journalLineDimensions',
         'JLD'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)),
         jsonb_build_object(
           'companyId',coalesce(d.data->>'companyId',''),
           'voucherId',v_new,'journalLineId',nl.id,
           'dimensionTypeId',d.data->>'dimensionTypeId',
           'dimensionValueId',d.data->>'dimensionValueId')
    from public.records d
    join public.records ol on ol.owner_id=v_orig.owner_id
      and ol.organization_id=v_orig.organization_id
      and ol.collection='journalLines' and ol.id=d.data->>'journalLineId'
      and ol.data->>'voucherId'=p_voucher_id
    join public.records nl on nl.owner_id=v_orig.owner_id
      and nl.organization_id=v_orig.organization_id
      and nl.collection='journalLines' and nl.data->>'voucherId'=v_new
      and nl.data->>'lineNo'=ol.data->>'lineNo'
   where d.owner_id=v_orig.owner_id and d.organization_id=v_orig.organization_id
     and d.collection='journalLineDimensions';

  return v_new;
end $fn$;

revoke all on function public.finora_post_reversal_event(text,uuid,uuid,text) from public, anon, authenticated;

comment on function public.finora_post_reversal_event(text,uuid,uuid,text) is
  'دروازهٔ داخلیِ ساخت برگشت؛ sourceType/voucherType=reversal و آرتیکل/ابعاد tenant-scoped.';

-- شمارهٔ قطعی باید با owner و organization همان ردیف تخصیص یابد؛
-- helper قدیمیِ تک‌آرگومانی برای جلوگیری از انتخاب ردیف هم‌شناسه در tenant دیگر
-- از مسیر محصول فراخوانی نمی‌شود.
create or replace function public.finora_voucher_assign_final_number_for(
  p_voucher_id text,p_organization uuid,p_owner uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_company text;
  v_fiscal text;
  v_existing text;
  v_next integer;
  v_rows integer := 0;
begin
  select coalesce(r.data->>'companyId',''),
         coalesce(r.data->>'fiscalYearId',''),
         coalesce(r.data->>'finalNumber','')
    into v_company,v_fiscal,v_existing
    from public.records r
   where r.collection='journalVouchers' and r.id=p_voucher_id
     and r.organization_id=p_organization and r.owner_id=p_owner
   for update of r;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;
  if v_existing<>'' then return v_existing; end if;

  v_next := public.finora_voucher_next_number_internal(p_owner,v_company,v_fiscal,'final');
  update public.records
     set data=data||jsonb_build_object('finalNumber',v_next::text)
   where collection='journalVouchers' and id=p_voucher_id
     and organization_id=p_organization and owner_id=p_owner;
  get diagnostics v_rows=row_count;
  if v_rows<>1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;
  return v_next::text;
end $fn$;

revoke all on function public.finora_voucher_assign_final_number_for(text,uuid,uuid)
  from public, anon, authenticated;

comment on function public.finora_voucher_assign_final_number_for(text,uuid,uuid) is
  'تخصیص شمارهٔ قطعی با قفل و دامنهٔ صریح owner/organization.';

-- ---------------------------------------------------------------------------
-- ۲) صف گردش: سازمان فعال صریح است؛ عضویت در سازمان دیگر، دامنه را گسترش نمی‌دهد.
-- ---------------------------------------------------------------------------
drop function if exists public.finora_voucher_queue(uuid,text,text);
create or replace function public.finora_voucher_queue(
  p_organization uuid,p_owner uuid,p_company text,p_queue text)
returns table(voucher_id text,status text,total_debit numeric,created_by uuid,
              submitted_at text,reviewed_by uuid,date text,description text)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id,
         r.data->>'status',
         coalesce(nullif(r.data->>'totalDebit','')::numeric,0),
         nullif(r.data->>'createdBy','')::uuid,
         r.data->>'statusChangedAt',
         nullif(r.data->>'reviewedBy','')::uuid,
         r.data->>'date',
         r.data->>'description'
    from public.records r
   where r.collection='journalVouchers'
     and r.organization_id=p_organization
     and r.owner_id=p_owner
     and coalesce(r.data->>'companyId','')=p_company
     -- SECURITY DEFINER bypasses records RLS; reapply the explicit company
     -- boundary here so a member scoped to company B cannot read company A.
     and coalesce(btrim(p_company),'')<>''
     and public.finora_company_allowed(p_organization,auth.uid(),p_company)
     and ((coalesce(r.data->>'sourceType','manual')='manual' and coalesce(r.data->>'sourceId','')='')
       or coalesce(r.data->>'sourceType','')='reversal'
       or (r.data->>'sourceType'='cheque_event' and r.data->>'voucherType'='cheque'
           and coalesce(r.data->>'sourceId','') like '%:registration'))
     and exists (
       select 1 from public.organization_members m
        where m.organization_id=p_organization and m.user_id=auth.uid() and m.status='active')
     and case p_queue
       when 'review' then public.finora_voucher_has_any(
         r.organization_id,auth.uid(),'accounting',array['read','review','approve'])
       when 'finalize' then public.finora_voucher_has_any(
         r.organization_id,auth.uid(),'accounting',array['read','finalize','configure'])
       when 'drafts' then public.finora_voucher_has_any(
         r.organization_id,auth.uid(),'accounting',array['read','create','configure'])
       else false
     end
     and (
       (p_queue='review' and r.data->>'status'='submitted')
       or (p_queue='finalize' and r.data->>'status'='reviewed')
       or (p_queue='drafts' and r.data->>'status'='draft'))
   order by coalesce(r.data->>'statusChangedAt',r.data->>'createdAt','') asc;
$$;

comment on function public.finora_voucher_queue(uuid,uuid,text,text) is
  'صف گردش اسناد دستی/برگشت و ثبت چک، محدود به سازمان صریح، عضو فعال همان سازمان و شرکت.';

-- ---------------------------------------------------------------------------
-- ۳) حذف عادی: فقط سند دستیِ پیش از قطعی‌سازی، با snapshot کامل
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_delete(
  p_voucher_id text,p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_rec record;
  v_matches integer := 0;
  v_snapshot jsonb;
  v_lines integer := 0;
  v_dims integer := 0;
  v_rows integer := 0;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_reason),'')='' then raise exception 'FINORA_REASON_REQUIRED'; end if;

  select count(*)::integer into v_matches
    from public.records r
   where r.collection='journalVouchers' and r.id=p_voucher_id
     and exists (
       select 1 from public.organization_members m
        where m.organization_id=r.organization_id and m.user_id=v_uid and m.status='active');
  if v_matches=0 then
    if exists(select 1 from public.records r where r.collection='journalVouchers' and r.id=p_voucher_id) then
      raise exception 'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED';
    end if;
    raise exception 'FINORA_VOUCHER_NOT_FOUND';
  end if;
  if v_matches>1 then raise exception 'FINORA_VOUCHER_ID_AMBIGUOUS'; end if;

  select r.organization_id as org,r.owner_id as row_owner,
         coalesce(r.data->>'companyId','') as company,
         coalesce(r.data->>'status','') as status,
         nullif(r.data->>'createdBy','')::uuid as created_by,
         coalesce(r.data->>'sourceType','manual') as source_type,
         coalesce(r.data->>'sourceId','') as source_id
    into v_rec
    from public.records r
   where r.collection='journalVouchers' and r.id=p_voucher_id
     and exists (
       select 1 from public.organization_members m
        where m.organization_id=r.organization_id and m.user_id=v_uid and m.status='active')
   for update of r;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;

  -- SECURITY DEFINER bypasses records RLS and DELETE has no company-boundary
  -- UPDATE trigger; enforce the same company scope explicitly before snapshot
  -- or any destructive write.
  perform public.finora_require_company_access(v_rec.org,v_rec.company,'حذف سند');
  if private.organization_has_module_entitlement(v_rec.org,'accounting',true) is distinct from true then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:active_license';
  end if;

  if v_rec.status<>'draft' then
    raise exception 'FINORA_VOUCHER_DELETE_DRAFT_ONLY: فقط پیش‌نویس دستی حذف می‌شود؛ سند ارسال/بازبینی‌شده باید از گردش رسمی عبور کند (وضعیت %)',v_rec.status;
  end if;
  if v_rec.source_type<>'manual' or v_rec.source_id<>'' then
    raise exception 'FINORA_SOURCE_DELETE_USE_ORIGIN';
  end if;
  if v_uid<>coalesce(v_rec.created_by,'00000000-0000-0000-0000-000000000000'::uuid)
     and not public.finora_voucher_has_any(v_rec.org,v_uid,'accounting',array['create','configure']) then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:create|configure';
  end if;

  v_snapshot := public.finora_voucher_snapshot(p_voucher_id,v_rec.org,v_rec.row_owner);

  insert into public.finora_voucher_events
    (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id)
  values (v_rec.row_owner,v_rec.company,p_voucher_id,v_rec.status,'deleted','delete',btrim(p_reason),v_uid);

  insert into public.finora_voucher_events
    (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id)
  values (v_rec.row_owner,v_rec.company,p_voucher_id,v_rec.status,'deleted','snapshot',
          v_snapshot::text,v_uid);

  delete from public.records d
   where d.owner_id=v_rec.row_owner and d.organization_id=v_rec.org
     and d.collection='journalLineDimensions'
     and d.data->>'journalLineId' in (
       select l.id from public.records l
        where l.owner_id=v_rec.row_owner and l.organization_id=v_rec.org
          and l.collection='journalLines' and l.data->>'voucherId'=p_voucher_id);
  get diagnostics v_dims=row_count;

  delete from public.records l
   where l.owner_id=v_rec.row_owner and l.organization_id=v_rec.org
     and l.collection='journalLines' and l.data->>'voucherId'=p_voucher_id;
  get diagnostics v_lines=row_count;

  delete from public.records v
   where v.owner_id=v_rec.row_owner and v.organization_id=v_rec.org
     and v.collection='journalVouchers' and v.id=p_voucher_id;
  get diagnostics v_rows=row_count;
  if v_rows<>1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;

  return jsonb_build_object('ok',true,'deleted',p_voucher_id,'from',v_rec.status,
    'linesDeleted',v_lines,'dimensionsDeleted',v_dims,'snapshotBytes',length(v_snapshot::text));
end $$;

comment on function public.finora_voucher_delete(text,text) is
  'حذف ممیزی‌شدهٔ سند دستی پیش از قطعی‌سازی؛ snapshot کامل، قفل ردیف و حذف tenant-scoped.';

-- ---------------------------------------------------------------------------
-- ۴) بازگشایی آزمایشی: قفل ردیف و update محدود به همان مالک/سازمان
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_return_to_draft(
  p_voucher_id text,p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_rec record;
  v_matches integer := 0;
  v_snapshot jsonb;
  v_source_reset boolean := false;
  v_rows integer := 0;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_reason),'')='' then
    raise exception 'FINORA_REASON_REQUIRED: بازگشت قطعی به موقت دلیل می‌خواهد';
  end if;

  select count(*)::integer into v_matches
    from public.records r
   where r.collection='journalVouchers' and r.id=p_voucher_id
     and exists (
       select 1 from public.organization_members m
        where m.organization_id=r.organization_id and m.user_id=v_uid and m.status='active');
  if v_matches=0 then
    if exists(select 1 from public.records r where r.collection='journalVouchers' and r.id=p_voucher_id) then
      raise exception 'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED';
    end if;
    raise exception 'FINORA_VOUCHER_NOT_FOUND';
  end if;
  if v_matches>1 then raise exception 'FINORA_VOUCHER_ID_AMBIGUOUS'; end if;

  select r.organization_id org,r.owner_id row_owner,
         coalesce(r.data->>'companyId','') company,
         coalesce(r.data->>'status','') status,
         coalesce(r.data->>'sourceType','') source_type,
         coalesce(r.data->>'sourceId','') source_id
    into v_rec
    from public.records r
   where r.collection='journalVouchers' and r.id=p_voucher_id
     and exists (
       select 1 from public.organization_members m
        where m.organization_id=r.organization_id and m.user_id=v_uid and m.status='active')
   for update of r;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;
  if private.organization_has_module_entitlement(v_rec.org,'accounting',true) is distinct from true then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:active_license';
  end if;

  if not public.finora_voucher_has_any(v_rec.org,v_uid,'accounting',array['configure','finalize']) then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:configure|finalize';
  end if;
  perform public.finora_require_org_owner(v_rec.org,'بازگشایی سند قطعی به موقت');
  perform public.finora_require_test_mode(v_rec.org,v_rec.company,'بازگشت سند قطعی به موقت');
  if v_rec.status<>'posted' then
    raise exception 'FINORA_VOUCHER_TRANSITION_INVALID: فقط سند قطعی به موقت برمی‌گردد (وضعیت %)',v_rec.status;
  end if;
  if v_rec.source_type='reversal' then
    raise exception 'FINORA_REVERSAL_REQUIRES_ORG_REOPEN: سند برگشت باید همراه سند اصل و در بازگشایی سازمانی برگردد';
  end if;

  v_snapshot := public.finora_voucher_snapshot(p_voucher_id,v_rec.org,v_rec.row_owner);

  update public.records
     set data=(data-'finalNumber'-'postedAt'-'postedBy'-'reviewedBy'-'finalizedBy')
       || jsonb_build_object('status','draft','returnedToDraftAt',now(),
          'returnedToDraftBy',v_uid,'statusChangedAt',now())
   where collection='journalVouchers' and id=p_voucher_id
     and owner_id=v_rec.row_owner and organization_id=v_rec.org;
  get diagnostics v_rows=row_count;
  if v_rows<>1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;

  if coalesce(v_rec.source_id,'')<>'' and coalesce(v_rec.source_type,'')<>'' then
    v_source_reset := public.finora_reset_linked_source(v_rec.source_type,v_rec.source_id,v_rec.org,v_rec.row_owner,v_rec.company,v_uid);
    if not v_source_reset then raise exception 'FINORA_SOURCE_RESET_NOT_CONFIRMED'; end if;
  end if;

  insert into public.finora_voucher_events
    (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id)
  values (v_rec.row_owner,v_rec.company,p_voucher_id,'posted','draft','return_to_draft',btrim(p_reason),v_uid);

  insert into public.finora_voucher_events
    (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id)
  values (v_rec.row_owner,v_rec.company,p_voucher_id,'posted','draft','snapshot',v_snapshot::text,v_uid);

  return jsonb_build_object('ok',true,'voucherId',p_voucher_id,'to','draft',
    'sourceReset',v_source_reset,'snapshotBytes',length(v_snapshot::text));
end $$;

comment on function public.finora_voucher_return_to_draft(text,text) is
  'بازگشایی آزمایشی فقط توسط مالک فعال؛ سند برگشت فقط در بازگشایی سازمانی همراه سند اصل.';

-- ---------------------------------------------------------------------------
-- ۵) حذف مستقیمِ حالت آزمون: همان snapshot/reset، اما با قفل و tenant scope
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_direct_delete(
  p_voucher_id text,p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_uid uuid := auth.uid();
  v_rec record;
  v_matches integer := 0;
  v_snapshot jsonb;
  v_lines integer := 0;
  v_dims integer := 0;
  v_source_reset boolean := false;
  v_rows integer := 0;
  v_source_rows integer := 0;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_reason),'')='' then raise exception 'FINORA_REASON_REQUIRED'; end if;

  select count(*)::integer into v_matches
    from public.records r
   where r.collection='journalVouchers' and r.id=p_voucher_id
     and exists (
       select 1 from public.organization_members m
        where m.organization_id=r.organization_id and m.user_id=v_uid and m.status='active');
  if v_matches=0 then
    if exists(select 1 from public.records r where r.collection='journalVouchers' and r.id=p_voucher_id) then
      raise exception 'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED';
    end if;
    raise exception 'FINORA_VOUCHER_NOT_FOUND';
  end if;
  if v_matches>1 then raise exception 'FINORA_VOUCHER_ID_AMBIGUOUS'; end if;

  select r.organization_id org,r.owner_id row_owner,
         coalesce(r.data->>'companyId','') company,
         coalesce(r.data->>'status','') status,
         coalesce(r.data->>'sourceType','') source_type,
         coalesce(r.data->>'sourceId','') source_id
    into v_rec
    from public.records r
   where r.collection='journalVouchers' and r.id=p_voucher_id
     and exists (
       select 1 from public.organization_members m
        where m.organization_id=r.organization_id and m.user_id=v_uid and m.status='active')
   for update of r;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;
  if private.organization_has_module_entitlement(v_rec.org,'accounting',true) is distinct from true then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:active_license';
  end if;

  if not public.finora_voucher_has_any(v_rec.org,v_uid,'accounting',array['configure','finalize']) then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:configure|finalize';
  end if;
  perform public.finora_require_org_owner(v_rec.org,'حذف مستقیم سند آزمایشی');
  perform public.finora_require_test_mode(v_rec.org,v_rec.company,'حذف مستقیم سند');
  if v_rec.status<>'draft' then
    raise exception 'FINORA_VOUCHER_MUST_BE_DRAFT: ابتدا سند باید به draft بازگردد';
  end if;
  v_snapshot := public.finora_voucher_snapshot(p_voucher_id,v_rec.org,v_rec.row_owner);

  if coalesce(v_rec.source_id,'')<>'' and coalesce(v_rec.source_type,'')<>'' then
    if v_rec.source_type='reversal' then
      if not exists (
        select 1 from public.records original
         where original.collection='journalVouchers' and original.id=v_rec.source_id
           and original.organization_id=v_rec.org and original.owner_id=v_rec.row_owner
           and original.data->>'status'='draft'
           and coalesce(original.data->>'reversalVoucherId','')=''
      ) then
        raise exception 'FINORA_REVERSAL_ORIGINAL_NOT_REOPENED: ابتدا بازگشایی سازمانی را اجرا کنید';
      end if;
      v_source_reset := true;
    else
      v_source_reset := public.finora_reset_linked_source(v_rec.source_type,v_rec.source_id,v_rec.org,v_rec.row_owner,v_rec.company,v_uid);
      if not v_source_reset then raise exception 'FINORA_SOURCE_RESET_NOT_CONFIRMED'; end if;
    end if;
  end if;

  insert into public.finora_voucher_events
    (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id)
  values (v_rec.row_owner,v_rec.company,p_voucher_id,v_rec.status,'deleted','delete',btrim(p_reason),v_uid);

  insert into public.finora_voucher_events
    (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id)
  values (v_rec.row_owner,v_rec.company,p_voucher_id,v_rec.status,'deleted','snapshot',v_snapshot::text,v_uid);

  delete from public.records d
   where d.owner_id=v_rec.row_owner and d.organization_id=v_rec.org
     and d.collection='journalLineDimensions'
     and d.data->>'journalLineId' in (
       select l.id from public.records l
        where l.owner_id=v_rec.row_owner and l.organization_id=v_rec.org
          and l.collection='journalLines' and l.data->>'voucherId'=p_voucher_id);
  get diagnostics v_dims=row_count;

  delete from public.records l
   where l.owner_id=v_rec.row_owner and l.organization_id=v_rec.org
     and l.collection='journalLines' and l.data->>'voucherId'=p_voucher_id;
  get diagnostics v_lines=row_count;

  delete from public.records v
   where v.owner_id=v_rec.row_owner and v.organization_id=v_rec.org
     and v.collection='journalVouchers' and v.id=p_voucher_id;
  get diagnostics v_rows=row_count;
  if v_rows<>1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;

  if v_rec.source_type='cheque_event' and v_rec.source_id like '%:registration' then
    update public.records c
       set data=(c.data-'journalVoucherId'-'accountingPostedAt')
         ||jsonb_build_object('accountingStatus','draft','documentStatus','draft')
     where c.owner_id=v_rec.row_owner and c.organization_id=v_rec.org
       and c.collection='cheques' and c.id=split_part(v_rec.source_id,':',1)
       and c.data->>'journalVoucherId'=p_voucher_id
       and coalesce(c.data->>'companyId','')=v_rec.company;
    get diagnostics v_source_rows=row_count;
    if v_source_rows<>1 then raise exception 'FINORA_CHEQUE_SOURCE_LINK_INVALID'; end if;
  end if;

  return jsonb_build_object('ok',true,'deleted',p_voucher_id,'from',v_rec.status,
    'linesDeleted',v_lines,'dimensionsDeleted',v_dims,'sourceReset',v_source_reset,
    'snapshotBytes',length(v_snapshot::text));
end $fn$;

comment on function public.finora_voucher_direct_delete(text,text) is
  'حذف مستقیم در حالت آزمون با قفل ردیف، reset تأییدشدهٔ منبع و حذف tenant-scoped.';

-- ---------------------------------------------------------------------------
-- ۶) SECURITY DEFINER helper chain: every object is schema-qualified and
-- search_path is empty, including the owner/test-mode/source-reset helpers.
-- ---------------------------------------------------------------------------
create or replace function public.finora_assert_numbering_installed()
returns void
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if pg_catalog.to_regclass('public.finora_voucher_counters') is null then
    raise exception 'FINORA_NUMBERING_MIGRATION_REQUIRED: جدول شمارندهٔ سند نصب نیست';
  end if;
  if pg_catalog.to_regprocedure('public.finora_voucher_next_number_internal(uuid,text,text,text)') is null then
    raise exception 'FINORA_NUMBERING_MIGRATION_REQUIRED: تابع شماره‌گذاری نصب نیست';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_indexes
     where schemaname='public' and indexname='finora_vouchers_final_unique'
  ) then
    raise exception 'FINORA_NUMBERING_MIGRATION_REQUIRED: نمایهٔ یکتای شمارهٔ قطعی نصب نیست';
  end if;
end
$fn$;

comment on function public.finora_assert_numbering_installed() is
  'پیش‌شرط شماره‌گذاری با search_path خالی و نام‌گذاری schema-qualified.';
-- Internal assertion helper: callable only by its SECURITY DEFINER owner chain.
revoke all on function public.finora_assert_numbering_installed() from public, anon, authenticated, service_role;
-- Existing company-boundary trigger is not an RPC; retain trigger execution only.
revoke all on function public.finora_voucher_company_boundary_guard() from public, anon, authenticated, service_role;
-- The company-scope helpers use schema-qualified objects; pin their definer search_path.
alter function public.finora_require_company_access(uuid,text,text) set search_path = '';
alter function public.finora_company_allowed(uuid,uuid,text) set search_path = '';
alter function public.finora_voucher_company_boundary_guard() set search_path = '';
-- company_allowed accepts an arbitrary user id and is only an internal helper for require_company_access.
revoke all on function public.finora_company_allowed(uuid,uuid,text) from public, anon, authenticated, service_role;

create or replace function public.finora_require_org_owner(
  p_organization uuid, p_action text)
returns void
language plpgsql
security definer
stable
set search_path = ''
as $fn$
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
end $fn$;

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
set search_path = ''
as $fn$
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
end $fn$;

create or replace function public.finora_reopen_verify(p_organization uuid default null)
returns jsonb
language plpgsql
security definer
stable
set search_path = ''
as $fn$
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
end $fn$;

create or replace function public.finora_test_mode_enabled(
  p_organization uuid, p_company text)
returns boolean
language sql
security definer
stable
set search_path = ''
as $fn$
  select coalesce((select t.enabled from public.finora_company_test_mode t
                    where t.organization_id = p_organization
                      and t.company_id = p_company), false);
$fn$;

create or replace function public.finora_require_test_mode(
  p_organization uuid, p_company text, p_action text)
returns void
language plpgsql
security definer
stable
set search_path = ''
as $fn$
begin
  if not public.finora_test_mode_enabled(p_organization, p_company) then
    raise exception 'FINORA_TEST_MODE_REQUIRED: % فقط در حالت آزمون همان شرکت مجاز است', p_action;
  end if;
end $fn$;

create or replace function public.finora_test_mode_set(
  p_organization uuid,
  p_company      text,
  p_enabled      boolean,
  p_note         text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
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
  if p_enabled is null then
    raise exception 'FINORA_OPERATION_INVALID: enabled must be boolean';
  end if;
  -- Enabling test mode can unlock destructive maintenance RPCs; disabling it
  -- remains available after expiry so an owner can close the test window.
  if p_enabled and private.organization_has_module_entitlement(p_organization,'accounting',true) is distinct from true then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:active_license';
  end if;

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
end $fn$;

create or replace function public.finora_reset_linked_source(
  p_source_type text, p_source_id text, p_organization uuid, p_source_owner uuid, p_source_company text, p_actor uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $fn$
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
      then regexp_replace(p_source_id, ':[^:]+$', '') else p_source_id end;
    update public.records
       set data = data || jsonb_build_object('accountingStatus','draft','documentStatus','draft',
          'reopenedAt',now(),'reopenedBy',p_actor)
     where collection='cheques' and id=v_source_id
       and organization_id=p_organization and owner_id=p_source_owner
       and coalesce(data->>'companyId','')=coalesce(p_source_company,'');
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
     and organization_id = p_organization
     and owner_id = p_source_owner
     and coalesce(data->>'companyId','') = coalesce(p_source_company,'');

  get diagnostics v_rows = row_count;
  return v_rows > 0;
end $fn$;

revoke all on function public.finora_reset_linked_source(text,text,uuid,uuid,text,uuid)
  from public, anon, authenticated;
revoke all on function public.finora_reset_linked_source(text,text,uuid,uuid)
  from public, anon, authenticated;

comment on function public.finora_reset_linked_source(text,text,uuid,uuid,text,uuid) is
  'بازنشانی منبع فقط در همان سازمان و با مالک دقیق ردیف سند؛ helper داخلی بدون EXECUTE عمومی.';

-- ---------------------------------------------------------------------------
-- ۶) بازگشایی گروهی: فقط سازمان/مالک ردیف؛ reversal منبع عملیاتی نیست.
-- ---------------------------------------------------------------------------
create or replace function public.finora_reopen_all_posted(
  p_organization uuid,
  p_dry_run      boolean default true,
  p_company_id   text    default null,
  p_reason       text    default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid        uuid := auth.uid();
  v_company    text;
  v_fiscal     text;
  v_row        record;
  v_fields     text[];
  v_collection text;
  v_owners     uuid[];
  v_sources    int := 0;
  v_links      int := 0;
  v_skipped    int := 0;
  v_cheques    int := 0;
  v_count      int := 0;
  v_total      int := 0;
  v_rows       int := 0;
  v_companies  jsonb := '[]'::jsonb;
begin
  perform public.finora_assert_numbering_installed();
  perform public.finora_require_org_owner(p_organization, 'بازگشایی همهٔ اسناد قطعی');
  if p_dry_run is null then
    raise exception 'FINORA_OPERATION_INVALID: dry_run must be boolean';
  end if;
  if not p_dry_run
     and private.organization_has_module_entitlement(p_organization,'accounting',true) is distinct from true then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:active_license';
  end if;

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

      update public.records
         set data = (data
              - 'finalNumber' - 'postedAt' - 'postedBy' - 'reviewedBy' - 'finalizedBy'
              - 'reversalVoucherId' - 'reversedAt' - 'reversalOf' - 'correctionReversalId')
              || jsonb_build_object(
                   'status', 'draft',
                   'reopenedAt', now(),
                   'reopenedBy', v_uid,
                   'statusChangedAt', now())
       where collection = 'journalVouchers' and id = v_row.id
         and organization_id = v_row.organization_id and owner_id = v_row.owner_id;
      get diagnostics v_rows = row_count;
      if v_rows <> 1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;

      insert into public.finora_voucher_events(owner_id, company_id, voucher_id, action,
        from_status, to_status, actor_id, reason, created_at)
      values (v_row.owner_id, coalesce(v_row.data->>'companyId',''), v_row.id, 'reopen',
        v_row.data->>'status', 'draft', v_uid, coalesce(p_reason, 'تبدیل یک‌باره'), now());

      if coalesce(v_row.data->>'sourceId','') <> ''
         and coalesce(v_row.data->>'sourceType','') <> '' then
        -- A reversal voucher points to another journal voucher, not an operational source.
        -- Its original and reversal rows are both reopened in this same organization loop.
        if v_row.data->>'sourceType' = 'reversal' then
          null;
        elsif v_row.data->>'sourceType' in ('cheque_event','cheques') then
          update public.records c
             set data = c.data || jsonb_build_object('accountingStatus','draft','documentStatus','draft')
           where c.owner_id = v_row.owner_id
             and c.organization_id = p_organization
             and c.collection = 'cheques'
             and c.data->>'companyId' = v_company
             and c.id = case
               when v_row.data->>'sourceType' = 'cheque_event'
                 then regexp_replace(v_row.data->>'sourceId', ':[^:]+$', '')
               else v_row.data->>'sourceId'
             end;
          get diagnostics v_rows = row_count;
          if v_rows = 1 then v_cheques := v_cheques + 1;
          else v_skipped := v_skipped + 1; end if;
        else
          v_fields := public.finora_source_accounting_fields(v_row.data->>'sourceType');
          v_collection := public.finora_source_collection(v_row.data->>'sourceType');

          if v_fields is null or v_collection is null then
            raise exception 'FINORA_SOURCE_TYPE_UNMAPPED: %', v_row.data->>'sourceType';
          end if;

          update public.records
             set data = data
                  || jsonb_build_object('reopenedAt', now(), 'reopenedBy', v_uid)
                  || (select coalesce(jsonb_object_agg(f, 'draft'), '{}'::jsonb)
                        from unnest(v_fields) f)
           where collection = v_collection
             and id = v_row.data->>'sourceId'
             and organization_id = p_organization
             and owner_id = v_row.owner_id
             and coalesce(data->>'companyId','') = v_company;
          get diagnostics v_rows = row_count;
          if v_rows = 1 then
            v_sources := v_sources + 1;
          elsif v_rows = 0 then
            v_skipped := v_skipped + 1;
          else
            raise exception 'FINORA_SOURCE_NOT_FOUND_OR_AMBIGUOUS';
          end if;
        end if;
      end if;

      v_count := v_count + 1;
    end loop;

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
    'chequesLeftAsIs', v_cheques, 'linksCleared', v_links, 'companies', v_companies);
end $$;

comment on function public.finora_reopen_all_posted(uuid,boolean,text,text) is
  'بازگشایی سازمان‌محور؛ فقط مالک فعال؛ UPDATE محدود به سازمان و مالک ردیف؛ reversal بدون reset منبع عملیاتی.';


-- ACL نهایی: RPCهای محصول برای authenticated؛ helperهای privileged داخلی.
revoke all on function public.finora_voucher_transition(text,text,text) from public, anon;
grant execute on function public.finora_voucher_transition(text,text,text) to authenticated;
revoke all on function public.finora_voucher_queue(uuid,uuid,text,text) from public, anon;
grant execute on function public.finora_voucher_queue(uuid,uuid,text,text) to authenticated;
revoke all on function public.finora_voucher_delete(text,text) from public, anon;
grant execute on function public.finora_voucher_delete(text,text) to authenticated;
revoke all on function public.finora_voucher_return_to_draft(text,text) from public, anon;
grant execute on function public.finora_voucher_return_to_draft(text,text) to authenticated;
revoke all on function public.finora_voucher_direct_delete(text,text) from public, anon;
grant execute on function public.finora_voucher_direct_delete(text,text) to authenticated;

-- rollback is executable via supabase/rollback/20261216210000_finora_voucher_workflow_hardening.rollback.sql.


-- ---------------------------------------------------------------------------
-- ۸) finora_post_event remains SECURITY INVOKER, but posted mode is callable
--    only from source-validated RPCs. Draft mode remains available for editors.
--    Remove postedAt/postedBy from draft INSERT; they are written only at posting.
-- ---------------------------------------------------------------------------
-- The row trigger cannot reliably identify an outer RPC from inside a nested
-- UPDATE. Run only the final draft->posted write in this narrow SECURITY DEFINER
-- helper; it revalidates tenant, source, balance and server-issued posting metadata.
create or replace function private.finora_post_event_finalize(
  p_voucher_id text,
  p_owner uuid,
  p_txn text,
  p_total_debit numeric,
  p_total_credit numeric
) returns void
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_org uuid;
  v_data jsonb;
  v_source_data jsonb;
  v_source_collection text;
  v_source_type text;
  v_source_id text;
  v_company text;
  v_fiscal text;
  v_matches integer := 0;
  v_line_count integer := 0;
  v_line_debit numeric := 0;
  v_line_credit numeric := 0;
  v_source_amount numeric;
  v_rows integer := 0;
begin
  if auth.uid() is distinct from p_owner then
    raise exception 'FINORA_AUTH_REQUIRED';
  end if;
  if coalesce(btrim(p_voucher_id),'')='' or coalesce(btrim(p_txn),'')='' then
    raise exception 'FINORA_POSTING_CONTEXT_REQUIRED';
  end if;
  if p_total_debit is null or p_total_credit is null
     or p_total_debit<=0 or p_total_debit<>p_total_credit then
    raise exception 'FINORA_VOUCHER_NOT_BALANCED';
  end if;
  if nullif(current_setting('finora.txn',true),'') is distinct from p_txn then
    raise exception 'FINORA_POSTING_CONTEXT_MISMATCH';
  end if;

  select count(*)::integer into v_matches
    from public.records r
   where r.owner_id=p_owner and r.collection='journalVouchers' and r.id=p_voucher_id;
  if v_matches<>1 then
    raise exception 'FINORA_VOUCHER_NOT_FOUND_OR_AMBIGUOUS';
  end if;

  select r.organization_id,r.data
    into v_org,v_data
    from public.records r
   where r.owner_id=p_owner and r.collection='journalVouchers' and r.id=p_voucher_id
   for update of r;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;
  if private.organization_has_module_entitlement(v_org,'accounting',true) is distinct from true then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:active_license';
  end if;
  if coalesce(v_data->>'status','')<>'draft' then
    raise exception 'FINORA_VOUCHER_TRANSITION_INVALID';
  end if;
  if v_data->>'postingEngine'<>'finora_post_event/v1'
     or coalesce(v_data->>'postingMode','')<>'posted'
     or v_data->>'postingTxnId'<>p_txn then
    raise exception 'FINORA_POSTING_CONTEXT_MISMATCH';
  end if;
  if public.finora_try_numeric(v_data->>'totalDebit') is distinct from p_total_debit
     or public.finora_try_numeric(v_data->>'totalCredit') is distinct from p_total_credit
     or nullif(v_data->>'postedAt','') is not null
     or nullif(v_data->>'postedBy','') is not null then
    raise exception 'FINORA_POSTING_CONTEXT_MISMATCH';
  end if;

  v_source_type := coalesce(nullif(v_data->>'sourceType',''),'');
  v_source_id := coalesce(nullif(v_data->>'sourceId',''),'');
  v_company := coalesce(v_data->>'companyId','');
  v_fiscal := coalesce(v_data->>'fiscalYearId','');
  if v_source_type in ('','manual','reversal') or v_source_id='' then
    raise exception 'FINORA_POST_SOURCE_EVENT_REQUIRED';
  end if;

  v_source_collection := coalesce(
    nullif(v_data->>'sourceCollection',''),
    case v_source_type
      when 'sale' then 'invoices'
      when 'invoices' then 'invoices'
      when 'purchase' then 'purchases'
      when 'purchases' then 'purchases'
      when 'receipt' then 'payments'
      when 'payment' then 'payments'
      when 'payments' then 'payments'
      when 'expense' then 'expenses'
      when 'expenses' then 'expenses'
      when 'income' then 'payments'
      else null
    end
  );
  if v_source_collection is null or v_source_collection not in ('invoices','purchases','payments','expenses') then
    raise exception 'FINORA_SOURCE_COLLECTION_INVALID';
  end if;
  if not (
    (v_source_collection='invoices' and v_source_type in ('sale','invoices'))
    or (v_source_collection='purchases' and v_source_type in ('purchase','purchases'))
    or (v_source_collection='payments' and v_source_type in ('receipt','payment','payments','income'))
    or (v_source_collection='expenses' and v_source_type in ('expense','expenses','income'))
  ) then
    raise exception 'FINORA_SOURCE_TYPE_COLLECTION_MISMATCH';
  end if;

  if not exists (
    select 1 from public.organization_members m
     where m.organization_id=v_org and m.user_id=p_owner and m.status='active'
  ) then
    raise exception 'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED';
  end if;
  if v_company='' or not exists (
    select 1 from public.records c
     where c.organization_id=v_org and c.owner_id=p_owner
       and c.collection='companies' and c.id=v_company
  ) then
    raise exception 'FINORA_COMPANY_NOT_FOUND';
  end if;
  if v_fiscal='' or not exists (
    select 1 from public.records fy
     where fy.organization_id=v_org and fy.owner_id=p_owner
       and fy.collection='fiscalYears' and fy.id=v_fiscal
  ) then
    raise exception 'FINORA_FISCAL_YEAR_NOT_FOUND';
  end if;

  select count(*)::integer into v_matches
    from public.records r
   where r.organization_id=v_org and r.owner_id=p_owner
     and r.collection=v_source_collection and r.id=v_source_id;
  if v_matches<>1 then
    raise exception 'FINORA_SOURCE_NOT_FOUND_OR_AMBIGUOUS';
  end if;
  select r.data into v_source_data
    from public.records r
   where r.organization_id=v_org and r.owner_id=p_owner
     and r.collection=v_source_collection and r.id=v_source_id
   for update of r;
  if coalesce(v_source_data->>'companyId','')<>v_company then
    raise exception 'FINORA_SOURCE_COMPANY_MISMATCH';
  end if;
  if coalesce(v_source_data->>'deletedAt','')<>''
     or coalesce((v_source_data->>'deleted')::boolean,false) then
    raise exception 'FINORA_SOURCE_DELETED';
  end if;
  if coalesce(v_source_data->>'documentStatus','') in ('deleted','cancelled','canceled','void') then
    raise exception 'FINORA_SOURCE_NOT_POSTABLE';
  end if;
  if coalesce(v_source_data->>'journalVoucherId','') not in ('',p_voucher_id) then
    raise exception 'FINORA_SOURCE_ALREADY_LINKED';
  end if;
  if coalesce(v_source_data->>'accountingStatus','') not in ('','draft') then
    raise exception 'FINORA_SOURCE_NOT_DRAFT';
  end if;
  v_source_amount := public.finora_try_numeric(coalesce(
    nullif(v_source_data->>'grandTotal',''),
    nullif(v_source_data->>'amount',''),
    nullif(v_source_data->>'total','')
  ));
  if v_source_amount is null or v_source_amount<>p_total_debit then
    raise exception 'FINORA_SOURCE_AMOUNT_MISMATCH';
  end if;

  select count(*)::integer,
         coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)),0),
         coalesce(sum(coalesce(nullif(l.data->>'credit','')::numeric,0)),0)
    into v_line_count,v_line_debit,v_line_credit
    from public.records l
   where l.organization_id=v_org and l.owner_id=p_owner
     and l.collection='journalLines' and l.data->>'voucherId'=p_voucher_id;
  if v_line_count<2 or v_line_debit<>p_total_debit
     or v_line_credit<>p_total_credit or v_line_debit<>v_line_credit then
    raise exception 'FINORA_VOUCHER_LINES_NOT_BALANCED';
  end if;

  update public.records
     set data=data||jsonb_build_object(
       'status','posted','postedAt',now(),'postedBy',p_owner,
       'totalDebit',p_total_debit,'totalCredit',p_total_credit)
   where organization_id=v_org and owner_id=p_owner
     and collection='journalVouchers' and id=p_voucher_id
     and data->>'status'='draft' and data->>'postingTxnId'=p_txn;
  get diagnostics v_rows=row_count;
  if v_rows<>1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;
end
$fn$;

revoke all on function private.finora_post_event_finalize(text,uuid,text,numeric,numeric)
  from public, anon;
grant execute on function private.finora_post_event_finalize(text,uuid,text,numeric,numeric)
  to authenticated;

comment on function private.finora_post_event_finalize(text,uuid,text,numeric,numeric) is
  'Final server-only draft-to-posted update after source, tenant, posting transaction and balanced lines are revalidated.';

do $migration$
declare
  v_def text;
  v_original text;
  v_guard text := chr(10) ||
    '  if v_mode = ''posted''' || chr(10) ||
    '     and (v_source_type = ''manual''' || chr(10) ||
    '       or (position(''finora_post_source_event'' in lower(coalesce(current_query(),''''))) = 0' || chr(10) ||
    '         and position(''finora_post_sale'' in lower(coalesce(current_query(),''''))) = 0)) then' || chr(10) ||
    '    raise exception ''%'' , public.finora_ledger_error(''FINORA_POST_SOURCE_EVENT_REQUIRED'') using errcode=''42501'';' || chr(10) ||
    '  end if;';
begin
  select pg_get_functiondef(to_regprocedure('public.finora_post_event(jsonb)')) into v_def;
  if v_def is null then
    raise exception 'FINORA_POST_EVENT_MISSING: expected the draft-mode posting function';
  end if;
  v_original := v_def;
  v_def := regexp_replace(
    v_def,
    E'(if v_mode not in \\(''posted'',''draft''\\) then.*?end if;)',
    E'\\1' || v_guard,
    's'
  );
  if v_def=v_original or position('FINORA_POST_SOURCE_EVENT_REQUIRED' in v_def)=0 then
    raise exception 'FINORA_POST_EVENT_GUARD_PATCH_FAILED: mode gate not found';
  end if;
  v_original := v_def;
  v_def := regexp_replace(
    v_def,
    chr(10) || '[[:space:]]*''postedAt'', now[(][)],' || chr(10) ||
      '[[:space:]]*''postedBy'', v_uid,' || chr(10),
    chr(10),
    'g'
  );
  if v_def=v_original then
    raise exception 'FINORA_POST_EVENT_DRAFT_METADATA_PATCH_FAILED: draft INSERT postedAt/postedBy not found';
  end if;
  v_original := v_def;
  v_def := replace(
    v_def,
    '''sourceType'', v_source_type,' || chr(10) ||
    '    ''sourceId'', v_source_id,' || chr(10) ||
    '    ''sourceVersion'', v_source_version,',
    '''sourceType'', v_source_type,' || chr(10) ||
    '    ''sourceId'', v_source_id,' || chr(10) ||
    '    ''sourceCollection'', nullif(p_event->>''sourceCollection'',''''),' || chr(10) ||
    '    ''sourceVersion'', v_source_version,'
  );
  if v_def=v_original then
    raise exception 'FINORA_POST_EVENT_SOURCE_COLLECTION_PATCH_FAILED: source collection field not found';
  end if;
  v_original := v_def;
  v_def := replace(
    v_def,
    '''postingEngine'', ''finora_post_event/v1'',',
    '''postingEngine'', ''finora_post_event/v1'',' || chr(10) || '    ''postingMode'', v_mode,'
  );
  if v_def=v_original then
    raise exception 'FINORA_POST_EVENT_MODE_PATCH_FAILED: posting mode metadata field not found';
  end if;
  v_original := v_def;
  v_def := regexp_replace(
    v_def,
    E'if v_mode = ''posted'' then[[:space:]]+update public.records.*?where owner_id=v_uid and collection=''journalVouchers'' and id=v_voucher_id;[[:space:]]+end if;',
    'if v_mode = ''posted'' then perform private.finora_post_event_finalize(v_voucher_id, v_uid, v_txn, v_totals.debit, v_totals.credit); end if;',
    's'
  );
  if v_def=v_original or position('private.finora_post_event_finalize' in v_def)=0 then
    raise exception 'FINORA_POST_EVENT_FINALIZER_PATCH_FAILED: direct posted UPDATE was not replaced';
  end if;
  execute v_def;
  if (select prosecdef from pg_proc where oid='public.finora_post_event(jsonb)'::regprocedure) then
    raise exception 'FINORA_POST_EVENT_SECURITY_REGRESSION: SECURITY INVOKER must be preserved';
  end if;
end
$migration$;

-- ---------------------------------------------------------------------------
-- ۹) بستن مسیر عمومی sync برای تغییر/حذف مستقیم گردش اسناد
--     current_user مرز اعتماد است؛ GUC قابل جعل توسط کلاینت نیست.
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_write_guard()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_trusted boolean := current_user in ('postgres','service_role','supabase_admin','supabase_migrations_admin');
  v_query text := lower(coalesce(pg_catalog.current_query(),''));
  v_post_event_rpc boolean := position('finora_post_event' in v_query)>0
    or position('finora_post_source_event' in v_query)>0
    or position('finora_post_sale' in v_query)>0
    or position('finora_cheque_register_draft' in v_query)>0;
  v_uid uuid;
  v_created_by text;
  v_old_status text;
  v_new_status text;
  v_key text;
  v_old_value jsonb;
  v_new_value jsonb;
  v_voucher_id text;
  v_parent_status text;
  v_parent_owner uuid;
begin
  -- آرتیکل و تفصیلی فقط تا زمانی قابل تغییرند که سند والد draft باشد.
  if tg_op='INSERT' and new.collection in ('journalLines','journalLineDimensions') then
    if new.organization_id is null then
      raise exception 'FINORA_VOUCHER_LINE_PARENT_REQUIRED: organization_id is required for ledger lines';
    end if;
    v_voucher_id := nullif(new.data->>'voucherId','');
    if v_voucher_id is null then
      raise exception 'FINORA_VOUCHER_LINE_PARENT_REQUIRED: journal line must reference a voucher';
    end if;
    select coalesce(r.data->>'status',''),r.owner_id
      into v_parent_status,v_parent_owner
      from public.records r
     where r.organization_id=new.organization_id
       and r.collection='journalVouchers' and r.id=v_voucher_id;
    if not found or v_parent_owner is distinct from new.owner_id then
      raise exception 'FINORA_VOUCHER_LINE_PARENT_REQUIRED: parent voucher is missing or belongs to another owner';
    end if;
    if v_parent_status<>'draft' then
      raise exception 'FINORA_VOUCHER_LINES_IMMUTABLE: lines may only be created for a draft voucher';
    end if;
    if new.collection='journalLineDimensions' and (
      nullif(new.data->>'journalLineId','') is null
      or not exists(
        select 1 from public.records l
         where l.organization_id=new.organization_id and l.owner_id=new.owner_id
           and l.collection='journalLines' and l.id=new.data->>'journalLineId'
           and l.data->>'voucherId'=v_voucher_id
      )
    ) then
      raise exception 'FINORA_VOUCHER_LINE_PARENT_REQUIRED: dimension must reference a line in the same voucher';
    end if;
    return new;
  end if;

  if tg_op='INSERT' then
    if new.collection<>'journalVouchers' or v_trusted then
      return new;
    end if;

    v_uid := auth.uid();
    if v_uid is null or new.owner_id is distinct from v_uid then
      raise exception 'FINORA_VOUCHER_CREATOR_MISMATCH: draft owner must match the authenticated actor';
    end if;
    if nullif(new.data->>'status','') is null then
      new.data := new.data || jsonb_build_object('status','draft');
    end if;
    if coalesce(new.data->>'status','draft')<>'draft' then
      raise exception 'FINORA_VOUCHER_INSERT_DRAFT_ONLY: client inserts may create drafts only';
    end if;
    if lower(coalesce(new.data->>'isReversal','false')) in ('true','1','yes')
       or lower(coalesce(new.data->>'voucherType',''))='reversal'
       or lower(coalesce(new.data->>'sourceType',''))='reversal'
       or nullif(new.data->>'reversalOf','') is not null then
      raise exception 'FINORA_REVERSAL_RPC_REQUIRED: reversal drafts must be created by the server reversal RPC';
    end if;
    if (nullif(new.data->>'postingTxnId','') is not null
        or nullif(new.data->>'postingEngine','') is not null
        or nullif(new.data->>'postingMode','') is not null)
       and (not v_post_event_rpc
         or new.data->>'postingEngine'<>'finora_post_event/v1'
         or nullif(new.data->>'postingTxnId','') is null
         or coalesce(new.data->>'postingMode','') not in ('draft','posted')) then
      raise exception 'FINORA_VOUCHER_WORKFLOW_FIELDS_PROTECTED: posting engine metadata is server-managed';
    end if;
    if nullif(new.data->>'reviewedBy','') is not null
       or nullif(new.data->>'finalizedBy','') is not null
       or nullif(new.data->>'postedBy','') is not null
       or nullif(new.data->>'postedAt','') is not null
       or nullif(new.data->>'finalNumber','') is not null
       or nullif(new.data->>'reversalVoucherId','') is not null
       or nullif(new.data->>'reversedAt','') is not null
       or nullif(new.data->>'statusReason','') is not null
       or nullif(new.data->>'statusChangedAt','') is not null
       or nullif(new.data->>'submittedAt','') is not null
       or nullif(new.data->>'reviewedAt','') is not null
       or nullif(new.data->>'finalizedAt','') is not null
       or nullif(new.data->>'returnedToDraftAt','') is not null
       or nullif(new.data->>'returnedToDraftBy','') is not null
       or nullif(new.data->>'reopenedAt','') is not null
       or nullif(new.data->>'reopenedBy','') is not null then
      raise exception 'FINORA_VOUCHER_WORKFLOW_FIELDS_PROTECTED: client cannot seed server-managed workflow fields';
    end if;
    v_created_by := nullif(new.data->>'createdBy','');
    if v_created_by is not null and v_created_by is distinct from v_uid::text then
      raise exception 'FINORA_VOUCHER_CREATOR_MISMATCH: createdBy is server-bound to the authenticated actor';
    end if;
    if v_created_by is null then
      new.data := new.data || jsonb_build_object('createdBy',v_uid::text);
    end if;
    return new;
  end if;

  if tg_op='UPDATE' then
    if old.collection in ('journalLines','journalLineDimensions')
       or new.collection in ('journalLines','journalLineDimensions') then
      if old.collection is distinct from new.collection
         or old.id is distinct from new.id
         or old.owner_id is distinct from new.owner_id
         or old.organization_id is distinct from new.organization_id then
        raise exception 'FINORA_VOUCHER_IDENTITY_IMMUTABLE: line tenant, owner, collection and id cannot change';
      end if;
      if old.data->>'voucherId' is distinct from new.data->>'voucherId'
         or (old.collection='journalLineDimensions'
             and old.data->>'journalLineId' is distinct from new.data->>'journalLineId') then
        raise exception 'FINORA_VOUCHER_LINES_IMMUTABLE: a line cannot be moved to another voucher/line';
      end if;
      if old.organization_id is null then
        raise exception 'FINORA_VOUCHER_LINE_PARENT_REQUIRED: organization_id is required for ledger lines';
      end if;
      v_voucher_id := nullif(old.data->>'voucherId','');
      if v_voucher_id is null then
        raise exception 'FINORA_VOUCHER_LINE_PARENT_REQUIRED: journal line must reference a voucher';
      end if;
      select coalesce(r.data->>'status',''),r.owner_id
        into v_parent_status,v_parent_owner
        from public.records r
       where r.organization_id=old.organization_id
         and r.collection='journalVouchers' and r.id=v_voucher_id;
      if not found or v_parent_owner is distinct from old.owner_id then
        raise exception 'FINORA_VOUCHER_LINE_PARENT_REQUIRED: parent voucher is missing or belongs to another owner';
      end if;
      if v_parent_status<>'draft' then
        raise exception 'FINORA_VOUCHER_LINES_IMMUTABLE: lines of a submitted/reviewed/posted voucher are immutable';
      end if;
      if old.collection='journalLineDimensions' and not exists(
        select 1 from public.records l
         where l.organization_id=old.organization_id and l.owner_id=old.owner_id
           and l.collection='journalLines' and l.id=old.data->>'journalLineId'
           and l.data->>'voucherId'=v_voucher_id
      ) then
        raise exception 'FINORA_VOUCHER_LINE_PARENT_REQUIRED: dimension must reference a line in the same voucher';
      end if;
      return new;
    end if;

    if old.collection<>'journalVouchers' and new.collection<>'journalVouchers' then
      return new;
    end if;
    if old.collection is distinct from new.collection
       or old.id is distinct from new.id
       or old.owner_id is distinct from new.owner_id
       or old.organization_id is distinct from new.organization_id then
      raise exception 'FINORA_VOUCHER_IDENTITY_IMMUTABLE: tenant, owner, collection and id cannot change';
    end if;
    if v_trusted then
      return new;
    end if;
    if auth.uid() is null then
      raise exception 'FINORA_AUTH_REQUIRED: authentication is required to edit a voucher draft';
    end if;
    if new.data is not distinct from old.data then
      return new;
    end if;

    v_old_status := coalesce(old.data->>'status','draft');
    v_new_status := coalesce(new.data->>'status','draft');

    if v_new_status is distinct from v_old_status then
      raise exception 'FINORA_VOUCHER_TRANSITION_RPC_REQUIRED: status changes must use finora_voucher_transition';
    end if;
    if v_old_status in ('submitted','reviewed','rejected','posted','reversed') then
      raise exception 'FINORA_VOUCHER_STATE_IMMUTABLE: non-draft vouchers can only change through the server workflow';
    end if;

    foreach v_key in array array[
      'status','createdBy','reviewedBy','finalizedBy','postedBy','postedAt',
      'finalNumber','reversalVoucherId','reversedAt','statusReason','statusChangedAt',
      'sourceType','sourceId','sourceCollection','voucherType','isReversal','reversalOf',
      'number','draftNumber','refNumber','submittedAt','reviewedAt','finalizedAt',
      'returnedToDraftAt','returnedToDraftBy','reopenedAt','reopenedBy',
      'postingTxnId','postingEngine','postingMode'
    ] loop
      v_old_value := old.data->v_key;
      v_new_value := new.data->v_key;
      if old.data ? v_key then
        if not (new.data ? v_key) or v_new_value='null'::jsonb then
          new.data := jsonb_set(new.data,array[v_key],v_old_value,true);
        elsif v_new_value is distinct from v_old_value then
          raise exception 'FINORA_VOUCHER_WORKFLOW_FIELDS_PROTECTED: workflow and numbering fields are server-managed';
        end if;
      elsif new.data ? v_key and v_new_value<>'null'::jsonb then
        raise exception 'FINORA_VOUCHER_WORKFLOW_FIELDS_PROTECTED: workflow and numbering fields are server-managed';
      end if;
    end loop;
    return new;
  end if;

  if tg_op='DELETE' then
    if old.collection in ('journalLines','journalLineDimensions') then
      if old.organization_id is null then
        raise exception 'FINORA_VOUCHER_LINE_PARENT_REQUIRED: organization_id is required for ledger lines';
      end if;
      v_voucher_id := nullif(old.data->>'voucherId','');
      if v_voucher_id is null then
        raise exception 'FINORA_VOUCHER_LINE_PARENT_REQUIRED: journal line must reference a voucher';
      end if;
      select coalesce(r.data->>'status',''),r.owner_id
        into v_parent_status,v_parent_owner
        from public.records r
       where r.organization_id is not distinct from old.organization_id
         and r.collection='journalVouchers' and r.id=v_voucher_id;
      if not found or v_parent_owner is distinct from old.owner_id then
        raise exception 'FINORA_VOUCHER_LINE_PARENT_REQUIRED: parent voucher is missing or belongs to another owner';
      end if;
      if v_parent_status<>'draft' then
        raise exception 'FINORA_VOUCHER_LINES_IMMUTABLE: lines of a submitted/reviewed/posted voucher are immutable';
      end if;
      if old.collection='journalLineDimensions' and not exists(
        select 1 from public.records l
         where l.organization_id is not distinct from old.organization_id and l.owner_id=old.owner_id
           and l.collection='journalLines' and l.id=old.data->>'journalLineId'
           and l.data->>'voucherId'=v_voucher_id
      ) then
        raise exception 'FINORA_VOUCHER_LINE_PARENT_REQUIRED: dimension must reference a line in the same voucher';
      end if;
      if old.collection='journalLines' and exists(
        select 1 from public.records d
         where d.organization_id=old.organization_id and d.owner_id=old.owner_id
           and d.collection='journalLineDimensions' and d.data->>'journalLineId'=old.id
      ) then
        raise exception 'FINORA_VOUCHER_LINE_PARENT_REQUIRED: remove line dimensions before deleting the line';
      end if;
      return old;
    end if;
    if old.collection<>'journalVouchers' then
      return old;
    end if;
    if not v_trusted then
      raise exception 'FINORA_VOUCHER_DELETE_RPC_REQUIRED: voucher deletion must use the audited server RPC';
    end if;
    if coalesce(old.data->>'status','draft')<>'draft' then
      raise exception 'FINORA_VOUCHER_DELETE_DRAFT_ONLY: only a draft voucher may be deleted';
    end if;
    return old;
  end if;

  return new;
end
$fn$;

comment on function public.finora_voucher_write_guard() is
  'حفاظت گردش سند و آرتیکل‌ها: تغییر وضعیت/حذف سند فقط از RPC ممیزی‌شده و آرتیکل‌ها فقط تا پیش‌نویس؛ sync/REST نمی‌تواند تاریخچهٔ قطعی را تغییر دهد.';

drop trigger if exists trg_finora_voucher_write_guard on public.records;
create trigger trg_finora_voucher_write_guard
  before insert or update or delete on public.records
  for each row execute function public.finora_voucher_write_guard();

revoke all on function public.finora_voucher_write_guard() from public, anon, authenticated;


-- ---------------------------------------------------------------------------
-- ۹) Stock movement concurrency + idempotency payload hardening
-- ---------------------------------------------------------------------------
-- Serialize stock writes per warehouse and make idempotency payload-aware.
-- The unique index alone is insufficient: two concurrent requests can both pass
-- the read-before-insert check and one then leaks a raw 23505 to the caller.
create or replace function public.finora_stock_move(p_payload jsonb)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_wh       text := p_payload->>'warehouseCode';
  v_item     text := p_payload->>'itemCode';
  v_kind     text := p_payload->>'kind';
  v_qty      numeric := nullif(p_payload->>'qty','')::numeric;
  v_cost     numeric := nullif(p_payload->>'unitCost','')::numeric;
  v_date     text := p_payload->>'date';
  v_idem     text := nullif(p_payload->>'idempotencyKey','');
  v_company  text;
  v_existing_id uuid;
  v_existing_company text;
  v_existing_warehouse text;
  v_existing_item text;
  v_existing_kind text;
  v_existing_qty numeric;
  v_existing_cost numeric;
  v_existing_date text;
  v_existing_source_type text;
  v_existing_source_id text;
  v_avail numeric;
  v_id uuid;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  if v_kind is null or v_kind not in ('opening','in','out','adjustment_in','adjustment_out','transfer_in','transfer_out') then
    raise exception 'FINORA_STOCK_KIND_INVALID: %', coalesce(v_kind,'null');
  end if;
  if coalesce(v_qty,0) <= 0 then
    raise exception 'FINORA_STOCK_QTY_INVALID: qty must be positive (direction comes from kind)';
  end if;
  if v_date is null or v_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception 'FINORA_DATE_FORMAT: %', coalesce(v_date,'null');
  end if;
  if v_kind in ('in','opening','adjustment_in','transfer_in') and v_cost is null then
    raise exception 'FINORA_STOCK_COST_REQUIRED: incoming movement needs unitCost';
  end if;

  select company_id into v_company
    from public.finora_warehouses w
   where w.owner_id=v_uid and w.code=v_wh and w.active
   limit 1;
  if v_company is null then
    raise exception 'FINORA_WAREHOUSE_UNKNOWN: %', v_wh;
  end if;

  -- One transaction-level lock serializes availability checks and inserts for
  -- this warehouse. It prevents two different outbound keys from both spending
  -- the same last units. A sale with multiple lines re-enters the same lock.
  perform pg_advisory_xact_lock(hashtextextended(
    'finora_stock|'||v_uid::text||'|'||v_company||'|'||v_wh,0));

  if v_idem is not null then
    select s.id,s.company_id,s.warehouse_code,s.item_code,s.kind,s.qty,s.unit_cost,
           s.v_date,s.source_type,s.source_id
      into v_existing_id,v_existing_company,v_existing_warehouse,v_existing_item,
           v_existing_kind,v_existing_qty,v_existing_cost,v_existing_date,
           v_existing_source_type,v_existing_source_id
      from public.finora_stock_movements s
     where s.owner_id=v_uid and s.idempotency_key=v_idem
     limit 1;
    if found then
      if row(v_existing_company,v_existing_warehouse,v_existing_item,
             v_existing_kind,v_existing_qty,v_existing_cost,v_existing_date,
             v_existing_source_type,v_existing_source_id)
         is distinct from
         row(v_company,v_wh,v_item,v_kind,v_qty,v_cost,v_date,
             p_payload->>'sourceType',p_payload->>'sourceId') then
        raise exception 'FINORA_VERSION_CONFLICT: stock idempotency key reused with a different payload';
      end if;
      return jsonb_build_object('ok',true,'movementId',v_existing_id,'duplicate',true);
    end if;
  end if;

  if v_kind in ('out','adjustment_out','transfer_out') then
    select p.qty into v_avail from public.finora_stock_position(v_wh,v_item) p;
    if coalesce(v_avail,0)<v_qty then
      raise exception 'FINORA_STOCK_INSUFFICIENT: available % requested %',coalesce(v_avail,0),v_qty;
    end if;
  end if;

  insert into public.finora_stock_movements(
    owner_id,company_id,warehouse_code,item_code,kind,qty,unit_cost,v_date,
    source_type,source_id,idempotency_key)
  values(v_uid,v_company,v_wh,v_item,v_kind,v_qty,v_cost,v_date,
         p_payload->>'sourceType',p_payload->>'sourceId',v_idem)
  on conflict do nothing
  returning id into v_id;

  if v_id is null then
    if v_idem is null then
      raise exception 'FINORA_VERSION_CONFLICT: stock movement insert conflicted without an idempotency key';
    end if;
    select s.id,s.company_id,s.warehouse_code,s.item_code,s.kind,s.qty,s.unit_cost,
           s.v_date,s.source_type,s.source_id
      into v_existing_id,v_existing_company,v_existing_warehouse,v_existing_item,
           v_existing_kind,v_existing_qty,v_existing_cost,v_existing_date,
           v_existing_source_type,v_existing_source_id
      from public.finora_stock_movements s
     where s.owner_id=v_uid and s.idempotency_key=v_idem
     limit 1;
    if not found then
      raise exception 'FINORA_VERSION_CONFLICT: stock movement conflict could not be reconciled';
    end if;
    if row(v_existing_company,v_existing_warehouse,v_existing_item,
           v_existing_kind,v_existing_qty,v_existing_cost,v_existing_date,
           v_existing_source_type,v_existing_source_id)
       is distinct from
       row(v_company,v_wh,v_item,v_kind,v_qty,v_cost,v_date,
           p_payload->>'sourceType',p_payload->>'sourceId') then
      raise exception 'FINORA_VERSION_CONFLICT: stock idempotency key reused with a different payload';
    end if;
    return jsonb_build_object('ok',true,'movementId',v_existing_id,'duplicate',true);
  end if;

  return jsonb_build_object(
    'ok',true,'movementId',v_id,'duplicate',false,
    'position',(select jsonb_build_object('qty',p.qty,'avgCost',p.avg_cost,'value',p.value_total)
                  from public.finora_stock_position(v_wh,v_item) p)
  );
end $$;

comment on function public.finora_stock_move(jsonb) is
  'حرکت انبار با قفل تراکنشی سطح انبار، کنترل موجودی بدون race و idempotency وابسته به payload.';
