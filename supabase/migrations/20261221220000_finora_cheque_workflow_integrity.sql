-- Wave zero: keep linked cheque source and voucher ledger atomic across REST sync and workflow RPCs.
-- Candidate-only migration; production remains read-only.
begin;

create or replace function public.finora_guard_linked_cheque_source_mutation()
returns trigger language plpgsql security invoker set search_path=pg_catalog as $fn$
declare
  v_mode text := coalesce(pg_catalog.current_setting('finora.cheque_source_mutation',true),'');
  v_bulk_reopen boolean := current_user in ('postgres','supabase_admin','supabase_migrations_admin')
    and coalesce(pg_catalog.current_setting('finora.voucher_reopen',true),'') like 'bulk:%';
  v_old_link text := coalesce(old.data->>'journalVoucherId','');
  v_new_link text;
  v_allowed text[];
begin
  if tg_op='DELETE' then
    if old.collection='cheques' and v_old_link<>'' then raise exception 'FINORA_CHEQUE_SOURCE_LINKED'; end if;
    return old;
  end if;
  if old.collection<>'cheques' then return new; end if;
  v_new_link:=coalesce(new.data->>'journalVoucherId','');
  if v_old_link='' and v_new_link='' then return new; end if;
  if v_old_link='' and v_new_link<>'' then
    if not exists (
      select 1 from public.records v
       where v.owner_id=old.owner_id and v.organization_id=old.organization_id
         and v.collection='journalVouchers' and v.id=v_new_link
         and v.data->>'sourceType'='cheque_event'
         and v.data->>'sourceId'=old.id||':registration'
         and v.data->>'voucherType'='cheque'
         and v.data->>'companyId'=old.data->>'companyId'
         and coalesce(nullif(v.data->>'totalDebit','')::numeric,0)=coalesce(nullif(old.data->>'amount','')::numeric,0)
         and coalesce(nullif(v.data->>'totalCredit','')::numeric,0)=coalesce(nullif(old.data->>'amount','')::numeric,0)
    ) then raise exception 'FINORA_CHEQUE_VOUCHER_LINK_INVALID'; end if;
    v_allowed:=array['journalVoucherId','accountingStatus','documentStatus','accountingPostedAt','accountingRegisteredAt','accountingRegisteredBy']::text[];
    if (old.data-v_allowed) is distinct from (new.data-v_allowed) then raise exception 'FINORA_CHEQUE_SOURCE_LINKED'; end if;
    return new;
  end if;
  if v_old_link<>v_new_link and v_mode<>'delete' then raise exception 'FINORA_CHEQUE_SOURCE_LINKED'; end if;
  if v_mode='delete' and v_new_link<>'' then raise exception 'FINORA_CHEQUE_SOURCE_LINKED'; end if;
  case
    when v_mode='transition' then v_allowed:=array['status','statusChangedAt']::text[];
    when v_mode='voucher' then v_allowed:=array['accountingStatus','documentStatus','accountingPostedAt']::text[];
    when v_mode='reopen' or v_bulk_reopen then v_allowed:=array['accountingStatus','documentStatus','accountingPostedAt','reopenedAt','reopenedBy']::text[];
    when v_mode='delete' then v_allowed:=array['journalVoucherId','accountingStatus','documentStatus','accountingPostedAt','reopenedAt','reopenedBy']::text[];
    else raise exception 'FINORA_CHEQUE_SOURCE_LINKED';
  end case;
  if (old.data-v_allowed) is distinct from (new.data-v_allowed) then raise exception 'FINORA_CHEQUE_SOURCE_LINKED'; end if;
  return new;
end $fn$;

drop trigger if exists trg_finora_guard_linked_cheque_source_mutation on public.records;
create trigger trg_finora_guard_linked_cheque_source_mutation
before update or delete on public.records
for each row when (old.collection='cheques')
execute function public.finora_guard_linked_cheque_source_mutation();

drop policy if exists finora_cheque_events_transition_insert on public.finora_cheque_events;
create policy finora_cheque_events_transition_insert
  on public.finora_cheque_events
  for insert to authenticated
  with check (
    current_setting('finora.cheque_transition_rpc',true)='on'
    and actor_id=auth.uid()
    and exists (
      select 1 from public.records c
       where c.owner_id=finora_cheque_events.owner_id
         and c.collection='cheques'
         and c.id=finora_cheque_events.cheque_id
         and c.data->>'companyId'=finora_cheque_events.company_id
         and private.can_access_record(c.organization_id,'cheques',c.owner_id,c.data,'edit')
    )
  );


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
  v_rows integer := 0;
  v_source_rows integer := 0;
  v_prev_source_gate text;
  v_fy record; v_zone text; v_local_day date; v_official text; v_issue text; v_grace date;
  v_final_patch jsonb := '{}'::jsonb; v_fiscal_evidence jsonb;
  v_now timestamptz := statement_timestamp();
  v_line_count integer := 0; v_line_debit numeric := 0; v_line_credit numeric := 0;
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
         coalesce(r.data->>'isReversal','false')='true' as is_reversal,
         coalesce(r.data->>'date','') as issue_date,
         coalesce(r.data->>'isAdjustment','false')='true' as is_adjustment,
         coalesce(r.data->>'adjustmentReason','') as adjustment_reason,
         coalesce(r.data->>'adjustmentApprovedBy','') as adjustment_approved_by
    into v_rec
    from public.records r
   where r.collection='journalVouchers' and r.id=p_voucher_id
     and exists (
       select 1 from public.organization_members m
        where m.organization_id=r.organization_id and m.user_id=v_uid and m.status='active')
   for update of r;

  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;

  -- Only manual vouchers, reversals and the cheque-registration wrapper may
  -- use this workflow. A cheque voucher must retain an exact same-tenant source link.
  if (v_rec.source_type='manual' and v_rec.source_id<>'')
     or v_rec.source_type not in ('manual','reversal','cheque_event') then
    raise exception 'FINORA_SOURCE_WORKFLOW_USE_ORIGIN';
  end if;
  if v_rec.source_type='cheque_event' then
    if v_rec.source_id !~ '^[^:]+:registration$'
       or coalesce(v_rec.voucher_type,'')<>'cheque' or v_rec.is_reversal then
      raise exception 'FINORA_CHEQUE_SOURCE_LINK_INVALID';
    end if;
    perform 1 from public.records c
     where c.owner_id=v_rec.row_owner and c.organization_id=v_rec.org
       and c.collection='cheques' and c.id=split_part(v_rec.source_id,':',1)
       and c.data->>'companyId'=v_rec.company
       and c.data->>'journalVoucherId'=p_voucher_id
     for update;
    if not found then raise exception 'FINORA_CHEQUE_SOURCE_LINK_INVALID'; end if;
    if p_action='reverse' then raise exception 'FINORA_SOURCE_WORKFLOW_USE_ORIGIN'; end if;
  end if;

  if (v_rec.source_type='reversal') is distinct from v_rec.is_reversal
     or (v_rec.voucher_type='reversal') is distinct from v_rec.is_reversal
     or (v_rec.is_reversal and v_rec.source_id='') then
    raise exception 'FINORA_REVERSAL_VOUCHER_INVALID';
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
    select coalesce(nullif(c.data->>'timezone',''),nullif(c.data->>'timeZone',''),'Asia/Tehran')
      into v_zone from public.records c where c.organization_id=v_rec.org and c.owner_id=v_rec.row_owner
       and c.collection='companies' and c.id=v_rec.company;
    if not found then raise exception 'FINORA_COMPANY_NOT_FOUND'; end if;
    v_local_day := (v_now at time zone v_zone)::date;
    v_official := public.finora_jalali_date(v_local_day);
    v_issue := v_rec.issue_date;
    if v_rec.fiscal='' or v_issue='' or public.finora_jalali_key(v_issue) is null then raise exception 'FINORA_DATE_OUT_OF_PERIOD'; end if;
    select fy.* into strict v_fy from public.records fy
     where fy.organization_id=v_rec.org and fy.owner_id=v_rec.row_owner and fy.collection='fiscalYears'
       and fy.id=v_rec.fiscal and fy.data->>'companyId'=v_rec.company for share;
    if coalesce(v_fy.data->>'startDate','')='' or coalesce(v_fy.data->>'endDate','')=''
       or public.finora_jalali_key(v_fy.data->>'startDate') is null
       or public.finora_jalali_key(v_fy.data->>'endDate') is null then raise exception 'FINORA_DATE_OUT_OF_PERIOD'; end if;
    if public.finora_jalali_key(v_issue) < public.finora_jalali_key(v_fy.data->>'startDate')
       or public.finora_jalali_key(v_issue) > public.finora_jalali_key(v_fy.data->>'endDate') then
      if v_rec.is_adjustment is distinct from true
         or nullif(btrim(v_rec.adjustment_reason),'') is null
         or v_from<>'reviewed'
         or v_reviewer is null
         or v_reviewer=v_preparer
         or nullif(v_rec.adjustment_approved_by,'') is null
         or v_rec.adjustment_approved_by is distinct from v_reviewer::text then
        raise exception 'FINORA_ADJUSTMENT_APPROVAL_REQUIRED';
      end if;
    end if;
    if public.finora_jalali_key(v_official) > public.finora_jalali_key(v_fy.data->>'endDate') then
      select g.deadline into v_grace from private.finora_company_year_grace g
       where g.organization_id=v_rec.org and g.company_id=v_rec.company and g.fiscal_year_id=v_rec.fiscal
       order by g.decision_id desc limit 1;
      if not found or v_grace is null or v_local_day>v_grace then raise exception 'FINORA_PRIOR_PERIOD_WINDOW_CLOSED'; end if;
      v_official := v_fy.data->>'endDate';
    elsif public.finora_jalali_key(v_official) < public.finora_jalali_key(v_fy.data->>'startDate') then raise exception 'FINORA_DATE_OUT_OF_PERIOD';
    end if;
    if v_fy.data->>'status' is distinct from 'open' then raise exception 'FINORA_FISCAL_YEAR_LOCKED'; end if;
    select count(*)::integer,coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)),0),
           coalesce(sum(coalesce(nullif(l.data->>'credit','')::numeric,0)),0)
      into v_line_count,v_line_debit,v_line_credit from public.records l
     where l.organization_id=v_rec.org and l.owner_id=v_rec.row_owner and l.collection='journalLines'
       and l.data->>'voucherId'=p_voucher_id;
    if v_line_count<2 or v_line_debit<=0 or v_line_debit<>v_line_credit
       or v_line_debit is distinct from nullif((select r.data->>'totalDebit' from public.records r
          where r.organization_id=v_rec.org and r.owner_id=v_rec.row_owner
            and r.collection='journalVouchers' and r.id=p_voucher_id),'')::numeric then
      raise exception 'FINORA_VOUCHER_NOT_BALANCED';
    end if;
    v_final := public.finora_voucher_assign_final_number_for(p_voucher_id,v_rec.org,v_rec.row_owner);
    v_final_patch := jsonb_build_object('date',v_official,'officialDate',v_official,'issueDate',v_issue,
      'originalDate',v_issue,'originalFiscalYearId',v_rec.fiscal,'finalFiscalYearId',v_rec.fiscal,
      'finalNumber',v_final,'postedAt',v_now,'finalizedAt',v_now,'postedBy',v_uid,'finalizedBy',v_uid);
    v_fiscal_evidence := jsonb_build_object('issueDate',v_issue,'officialDate',v_official,
      'fiscalYearId',v_rec.fiscal,'finalizedAt',v_now,'finalNumber',v_final,'preparer',v_preparer,
      'reviewer',v_reviewer,'finalizer',v_uid,'companyId',v_rec.company,'organizationId',v_rec.org);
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
       'adjustmentApprovedBy',case when p_action='review' and v_rec.is_adjustment
         and nullif(btrim(v_rec.adjustment_reason),'') is not null then v_uid::text
         else coalesce(nullif(v_rec.adjustment_approved_by,''),'') end,
       'statusReason',coalesce(p_reason,''),
       'statusChangedAt',v_now::text)
       || v_final_patch
   where collection='journalVouchers' and id=p_voucher_id
     and owner_id=v_rec.row_owner and organization_id=v_rec.org;
  get diagnostics v_rows=row_count;
  if v_rows<>1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;

  insert into public.finora_voucher_events
    (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id,fiscal_evidence)
  values (v_rec.row_owner,v_rec.company,p_voucher_id,v_from,v_to,p_action,
          nullif(btrim(coalesce(p_reason,'')),''),v_uid,
          case when p_action='finalize' then v_fiscal_evidence else null end);

  return jsonb_build_object('ok',true,'from',v_from,'to',v_to,'finalNumber',coalesce(v_final,''));
end $$;

       or v_rec.voucher_type<>'cheque' or v_rec.is_reversal then
      raise exception 'FINORA_CHEQUE_SOURCE_LINK_INVALID';
    end if;
    perform 1 from public.records c
     where c.owner_id=v_rec.row_owner and c.organization_id=v_rec.org
       and c.collection='cheques' and c.id=split_part(v_rec.source_id,':',1)
       and c.data->>'companyId'=v_rec.company
       and c.data->>'journalVoucherId'=p_voucher_id
     for update;
    if not found then raise exception 'FINORA_CHEQUE_SOURCE_LINK_INVALID'; end if;
    if p_action='reverse' then raise exception 'FINORA_SOURCE_WORKFLOW_USE_ORIGIN'; end if;
  end if;
  if (v_rec.source_type='reversal') is distinct from v_rec.is_reversal
     or (v_rec.voucher_type='reversal') is distinct from v_rec.is_reversal
     or (v_rec.is_reversal and v_rec.source_id='') then
    raise exception 'FINORA_REVERSAL_VOUCHER_INVALID';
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
    select coalesce(nullif(c.data->>'timezone',''),nullif(c.data->>'timeZone',''),'Asia/Tehran')
      into v_zone from public.records c where c.organization_id=v_rec.org and c.owner_id=v_rec.row_owner
       and c.collection='companies' and c.id=v_rec.company;
    if not found then raise exception 'FINORA_COMPANY_NOT_FOUND'; end if;
    v_local_day := (v_now at time zone v_zone)::date;
    v_official := public.finora_jalali_date(v_local_day);
    v_issue := v_rec.issue_date;
    if v_rec.fiscal='' or v_issue='' or public.finora_jalali_key(v_issue) is null then raise exception 'FINORA_DATE_OUT_OF_PERIOD'; end if;
    select fy.* into strict v_fy from public.records fy
     where fy.organization_id=v_rec.org and fy.owner_id=v_rec.row_owner and fy.collection='fiscalYears'
       and fy.id=v_rec.fiscal and fy.data->>'companyId'=v_rec.company for share;
    if coalesce(v_fy.data->>'startDate','')='' or coalesce(v_fy.data->>'endDate','')=''
       or public.finora_jalali_key(v_fy.data->>'startDate') is null
       or public.finora_jalali_key(v_fy.data->>'endDate') is null then raise exception 'FINORA_DATE_OUT_OF_PERIOD'; end if;
    if public.finora_jalali_key(v_issue) < public.finora_jalali_key(v_fy.data->>'startDate')
       or public.finora_jalali_key(v_issue) > public.finora_jalali_key(v_fy.data->>'endDate') then
      if v_rec.is_adjustment is distinct from true
         or nullif(btrim(v_rec.adjustment_reason),'') is null
         or v_from<>'reviewed'
         or v_reviewer is null
         or v_reviewer=v_preparer
         or nullif(v_rec.adjustment_approved_by,'') is null
         or v_rec.adjustment_approved_by is distinct from v_reviewer::text then
        raise exception 'FINORA_ADJUSTMENT_APPROVAL_REQUIRED';
      end if;
    end if;
    if public.finora_jalali_key(v_official) > public.finora_jalali_key(v_fy.data->>'endDate') then
      select g.deadline into v_grace from private.finora_company_year_grace g
       where g.organization_id=v_rec.org and g.company_id=v_rec.company and g.fiscal_year_id=v_rec.fiscal
       order by g.decision_id desc limit 1;
      if not found or v_grace is null or v_local_day>v_grace then raise exception 'FINORA_PRIOR_PERIOD_WINDOW_CLOSED'; end if;
      v_official := v_fy.data->>'endDate';
    elsif public.finora_jalali_key(v_official) < public.finora_jalali_key(v_fy.data->>'startDate') then raise exception 'FINORA_DATE_OUT_OF_PERIOD';
    end if;
    if v_fy.data->>'status' is distinct from 'open' then raise exception 'FINORA_FISCAL_YEAR_LOCKED'; end if;
    select count(*)::integer,coalesce(sum(coalesce(nullif(l.data->>'debit','')::numeric,0)),0),
           coalesce(sum(coalesce(nullif(l.data->>'credit','')::numeric,0)),0)
      into v_line_count,v_line_debit,v_line_credit from public.records l
     where l.organization_id=v_rec.org and l.owner_id=v_rec.row_owner and l.collection='journalLines'
       and l.data->>'voucherId'=p_voucher_id;
    if v_line_count<2 or v_line_debit<=0 or v_line_debit<>v_line_credit
       or v_line_debit is distinct from nullif((select r.data->>'totalDebit' from public.records r
          where r.organization_id=v_rec.org and r.owner_id=v_rec.row_owner
            and r.collection='journalVouchers' and r.id=p_voucher_id),'')::numeric then
      raise exception 'FINORA_VOUCHER_NOT_BALANCED';
    end if;
    v_final := public.finora_voucher_assign_final_number_for(p_voucher_id,v_rec.org,v_rec.row_owner);
    v_final_patch := jsonb_build_object('date',v_official,'officialDate',v_official,'issueDate',v_issue,
      'originalDate',v_issue,'originalFiscalYearId',v_rec.fiscal,'finalFiscalYearId',v_rec.fiscal,
      'finalNumber',v_final,'postedAt',v_now,'finalizedAt',v_now,'postedBy',v_uid,'finalizedBy',v_uid);
    v_fiscal_evidence := jsonb_build_object('issueDate',v_issue,'officialDate',v_official,
      'fiscalYearId',v_rec.fiscal,'finalizedAt',v_now,'finalNumber',v_final,'preparer',v_preparer,
      'reviewer',v_reviewer,'finalizer',v_uid,'companyId',v_rec.company,'organizationId',v_rec.org);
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

    if v_rec.source_type='cheque_event' then
     v_prev_source_gate:=pg_catalog.current_setting('finora.cheque_source_mutation',true);
     perform pg_catalog.set_config('finora.cheque_source_mutation','voucher',true);
     update public.records c
        set data=(c.data-'accountingPostedAt')||jsonb_build_object(
          'accountingStatus',case when v_to in ('posted','reversed') then 'posted' else 'draft' end,
          'documentStatus',case when v_to in ('posted','reversed') then 'posted' else 'draft' end)
          ||case when v_to in ('posted','reversed') then jsonb_build_object(
              'accountingPostedAt',coalesce((select r.data->>'postedAt' from public.records r
                where r.owner_id=v_rec.row_owner and r.organization_id=v_rec.org
                  and r.collection='journalVouchers' and r.id=p_voucher_id),v_now::text))
            else '{}'::jsonb end
      where c.owner_id=v_rec.row_owner and c.organization_id=v_rec.org
        and c.collection='cheques' and c.id=split_part(v_rec.source_id,':',1)
        and c.data->>'companyId'=v_rec.company
        and c.data->>'journalVoucherId'=p_voucher_id;
     get diagnostics v_source_rows=row_count;
     perform pg_catalog.set_config('finora.cheque_source_mutation',coalesce(v_prev_source_gate,''),true);
     if v_source_rows<>1 then raise exception 'FINORA_CHEQUE_SOURCE_LINK_INVALID'; end if;
   end if;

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
       'adjustmentApprovedBy',case when p_action='review' and v_rec.is_adjustment
         and nullif(btrim(v_rec.adjustment_reason),'') is not null then v_uid::text
         else coalesce(nullif(v_rec.adjustment_approved_by,''),'') end,
       'statusReason',coalesce(p_reason,''),
       'statusChangedAt',v_now::text)
       || v_final_patch
   where collection='journalVouchers' and id=p_voucher_id
     and owner_id=v_rec.row_owner and organization_id=v_rec.org;
  get diagnostics v_rows=row_count;
  if v_rows<>1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;

  insert into public.finora_voucher_events
    (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id,fiscal_evidence)
  values (v_rec.row_owner,v_rec.company,p_voucher_id,v_from,v_to,p_action,
          nullif(btrim(coalesce(p_reason,'')),''),v_uid,
          case when p_action='finalize' then v_fiscal_evidence else null end);

  return jsonb_build_object('ok',true,'from',v_from,'to',v_to,'finalNumber',coalesce(v_final,''));
end $$;


create or replace function public.finora_cheque_transition(
  p_cheque_id text,p_to_status text,p_reason text default null)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare
  v_uid uuid:=auth.uid();
  v_owner uuid;
  v_org uuid;
  v_company text;
  v_from text;
  v_dir text;
  v_amount numeric;
  v_data jsonb;
  v_matches integer:=0;
  v_required_reason boolean;
  v_prev_event_gate text;
  v_prev_source_gate text;
  v_rows integer:=0;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if coalesce(btrim(p_to_status),'')='' then raise exception 'FINORA_CHEQUE_STATUS_REQUIRED'; end if;

  select count(*)::integer into v_matches from public.records c
   where c.collection='cheques' and c.id=p_cheque_id
     and exists(select 1 from public.organization_members m
       where m.organization_id=c.organization_id and m.user_id=v_uid and m.status='active');
  if v_matches=0 then raise exception 'FINORA_CHEQUE_NOT_FOUND: %',p_cheque_id; end if;
  if v_matches>1 then raise exception 'FINORA_CHEQUE_ID_AMBIGUOUS'; end if;

  -- Check edit capability before SELECT FOR UPDATE so read-only members receive
  -- the domain authorization error rather than a low-level table-lock error.
  select c.owner_id,c.organization_id,c.data
    into v_owner,v_org,v_data
    from public.records c
   where c.collection='cheques' and c.id=p_cheque_id
     and exists(select 1 from public.organization_members m
       where m.organization_id=c.organization_id and m.user_id=v_uid and m.status='active');
  if not found then raise exception 'FINORA_CHEQUE_NOT_FOUND: %',p_cheque_id; end if;
  if not private.can_access_record(v_org,'cheques',v_owner,v_data,'edit') then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:edit';
  end if;

  select c.owner_id,c.organization_id,coalesce(c.data->>'companyId',''),
         coalesce(c.data->>'status',''),coalesce(c.data->>'direction',''),
         coalesce(nullif(c.data->>'amount','')::numeric,0),c.data
    into v_owner,v_org,v_company,v_from,v_dir,v_amount,v_data
    from public.records c
   where c.collection='cheques' and c.id=p_cheque_id
     and exists(select 1 from public.organization_members m
       where m.organization_id=c.organization_id and m.user_id=v_uid and m.status='active')
   for update;
  if not found then raise exception 'FINORA_CHEQUE_NOT_FOUND: %',p_cheque_id; end if;
  if not private.can_access_record(v_org,'cheques',v_owner,v_data,'edit') then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:edit';
  end if;
  if public.finora_cheque_terminal(v_from) then raise exception 'FINORA_CHEQUE_TERMINAL_STATE: %',v_from; end if;
  if v_from=p_to_status then raise exception 'FINORA_CHEQUE_NO_TRANSITION: % → %',v_from,p_to_status; end if;
  if not public.finora_cheque_transition_allowed(v_from,p_to_status,v_dir) then
    raise exception 'FINORA_CHEQUE_TRANSITION_INVALID: % → %',v_from,p_to_status;
  end if;
  v_required_reason:=p_to_status in ('bounced','cancelled','returned','redeposited');
  if v_required_reason and coalesce(btrim(p_reason),'')='' then
    raise exception 'FINORA_CHEQUE_REASON_REQUIRED: %',p_to_status;
  end if;

  v_prev_event_gate:=current_setting('finora.cheque_transition_rpc',true);
  perform set_config('finora.cheque_transition_rpc','on',true);
  insert into public.finora_cheque_events(owner_id,company_id,cheque_id,from_status,to_status,amount,reason,actor_id)
  values(v_owner,v_company,p_cheque_id,v_from,p_to_status,v_amount,nullif(btrim(coalesce(p_reason,'')),''),v_uid);
  perform set_config('finora.cheque_transition_rpc',coalesce(v_prev_event_gate,''),true);

  v_prev_source_gate:=current_setting('finora.cheque_source_mutation',true);
  perform set_config('finora.cheque_source_mutation','transition',true);
  update public.records r set data=r.data||jsonb_build_object('status',p_to_status,'statusChangedAt',now())
   where r.owner_id=v_owner and r.organization_id=v_org and r.collection='cheques' and r.id=p_cheque_id;
  get diagnostics v_rows=row_count;
  perform set_config('finora.cheque_source_mutation',coalesce(v_prev_source_gate,''),true);
  if v_rows<>1 then raise exception 'FINORA_CHEQUE_VERSION_CONFLICT'; end if;

  return jsonb_build_object('ok',true,'chequeId',p_cheque_id,'from',v_from,'to',p_to_status,'amount',v_amount);
end $$;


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
       set data = (data-'accountingPostedAt') || jsonb_build_object('accountingStatus','draft','documentStatus','draft',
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
  v_counter integer;
  v_max_final integer;
  v_counter_rows integer := 0;
  v_prev_reopen text;
  v_prev_cheque_gate text;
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
         coalesce(r.data->>'fiscalYearId','') fiscal_year,
         coalesce(r.data->>'finalNumber','') final_number,
         coalesce(nullif(r.data->>'issueDate',''),nullif(r.data->>'originalDate',''),nullif(r.data->>'date','')) issue_date,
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
  if coalesce(v_rec.company,'')='' or coalesce(v_rec.fiscal_year,'')='' then
    raise exception 'FINORA_FINAL_NUMBER_SCOPE_REQUIRED';
  end if;
  if coalesce(v_rec.issue_date,'')='' then raise exception 'FINORA_VOUCHER_ISSUE_DATE_REQUIRED'; end if;
  if coalesce(v_rec.final_number,'') !~ '^[0-9]+$' then
    raise exception 'FINORA_FINAL_NUMBER_INVALID';
  end if;

  -- Same counter row as finalization: lock, inspect the tail, then decrement.
  select c.last_value into v_counter
    from public.finora_voucher_counters c
   where c.owner_id=v_rec.row_owner and c.company_id=v_rec.company
     and c.fiscal_year=v_rec.fiscal_year and c.kind='final'
   for update;
  if not found then raise exception 'FINORA_FINAL_NUMBER_COUNTER_MISSING'; end if;

  if exists (
    select 1 from public.records outside
     where outside.collection='journalVouchers'
       and outside.organization_id is distinct from v_rec.org
       and outside.owner_id=v_rec.row_owner
       and outside.data->>'companyId'=v_rec.company
       and outside.data->>'fiscalYearId'=v_rec.fiscal_year
       and nullif(outside.data->>'finalNumber','') is not null
  ) then
    raise exception 'FINORA_COUNTER_SCOPE_AMBIGUOUS';
  end if;

  select max((r.data->>'finalNumber')::integer) into v_max_final
    from public.records r
   where r.collection='journalVouchers'
     and r.organization_id=v_rec.org and r.owner_id=v_rec.row_owner
     and r.data->>'companyId'=v_rec.company
     and r.data->>'fiscalYearId'=v_rec.fiscal_year
     and r.data->>'status' in ('posted','reversed')
     and coalesce(r.data->>'finalNumber','') ~ '^[0-9]+$';

  if v_counter is null or v_max_final is null
     or v_counter<>v_max_final or v_rec.final_number::integer<>v_counter then
    raise exception 'FINORA_FINAL_NUMBER_NOT_LATEST';
  end if;

  -- Lock and validate a cheque source before changing either side of the link.
  if v_rec.source_type='cheque_event' then
    perform 1 from public.records c
     where c.owner_id=v_rec.row_owner and c.organization_id=v_rec.org
       and c.collection='cheques'
       and c.id=regexp_replace(v_rec.source_id, ':[^:]+$', '')
       and c.data->>'companyId'=v_rec.company
       and c.data->>'journalVoucherId'=p_voucher_id
     for update;
    if not found then raise exception 'FINORA_CHEQUE_SOURCE_LINK_INVALID'; end if;
  end if;

  v_snapshot := public.finora_voucher_snapshot(p_voucher_id,v_rec.org,v_rec.row_owner);

  update public.finora_voucher_counters
     set last_value=v_counter-1,updated_at=now()
   where owner_id=v_rec.row_owner and company_id=v_rec.company
     and fiscal_year=v_rec.fiscal_year and kind='final' and last_value=v_counter;
  get diagnostics v_counter_rows=row_count;
  if v_counter_rows<>1 then raise exception 'FINORA_COUNTER_VERSION_CONFLICT'; end if;

  v_prev_reopen := pg_catalog.current_setting('finora.voucher_reopen_authorized',true);
  perform pg_catalog.set_config('finora.voucher_reopen_authorized',p_voucher_id||':'||v_uid::text,true);

  update public.records
     set data=(data-'finalNumber'-'postedAt'-'postedBy'-'reviewedBy'-'finalizedBy'
               -'finalizedAt'-'officialDate'-'adjustmentApprovedBy'-'statusReason'-'date')
       || jsonb_build_object('status','draft','date',v_rec.issue_date,
          'returnedToDraftAt',now(),'returnedToDraftBy',v_uid,'statusChangedAt',now())
   where collection='journalVouchers' and id=p_voucher_id
     and owner_id=v_rec.row_owner and organization_id=v_rec.org;
  get diagnostics v_rows=row_count;
  if v_rows<>1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;
  perform pg_catalog.set_config('finora.voucher_reopen_authorized',coalesce(v_prev_reopen,''),true);

  if coalesce(v_rec.source_id,'')<>'' and coalesce(v_rec.source_type,'')<>'' then
    v_prev_cheque_gate:=pg_catalog.current_setting('finora.cheque_source_mutation',true);
    perform pg_catalog.set_config('finora.cheque_source_mutation','reopen',true);
    v_source_reset := public.finora_reset_linked_source(v_rec.source_type,v_rec.source_id,v_rec.org,v_rec.row_owner,v_rec.company,v_uid);
    perform pg_catalog.set_config('finora.cheque_source_mutation',coalesce(v_prev_cheque_gate,''),true);
    if not v_source_reset then raise exception 'FINORA_SOURCE_RESET_NOT_CONFIRMED'; end if;
  end if;

  insert into public.finora_voucher_events
    (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id)
  values (v_rec.row_owner,v_rec.company,p_voucher_id,'posted','draft','return_to_draft',btrim(p_reason),v_uid);

  insert into public.finora_voucher_events
    (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id)
  values (v_rec.row_owner,v_rec.company,p_voucher_id,'posted','draft','snapshot',v_snapshot::text,v_uid);

  return jsonb_build_object('ok',true,'voucherId',p_voucher_id,'to','draft',
    'releasedFinalNumber',v_rec.final_number::integer,'counterAfter',v_rec.final_number::integer-1,
    'sourceReset',v_source_reset,'snapshotBytes',length(v_snapshot::text));
end $$;


comment on function public.finora_guard_posted_journal() is
  'Immutable posted journal guard; bulk reopen remains trusted-owner only and single reopen is bound to the exact voucher and JWT actor.';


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
  v_prev_cheque_gate text;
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

  if not public.finora_voucher_has_any(v_rec.org,v_uid,'accounting',array['configure','finalize']) then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:configure|finalize';
  end if;
  perform public.finora_require_org_owner(v_rec.org,'حذف مستقیم سند آزمایشی');
  perform public.finora_require_test_mode(v_rec.org,v_rec.company,'حذف مستقیم سند');
  if v_rec.status<>'draft' then
    raise exception 'FINORA_VOUCHER_MUST_BE_DRAFT: ابتدا سند باید به draft بازگردد';
  end if;
  v_snapshot := public.finora_voucher_snapshot(p_voucher_id,v_rec.org,v_rec.row_owner);

  if v_rec.source_type='cheque_event' then
    v_prev_cheque_gate:=pg_catalog.current_setting('finora.cheque_source_mutation',true);
    perform pg_catalog.set_config('finora.cheque_source_mutation','delete',true);
  end if;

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
  if v_rec.source_type='cheque_event' then
    perform pg_catalog.set_config('finora.cheque_source_mutation',coalesce(v_prev_cheque_gate,''),true);
  end if;

  return jsonb_build_object('ok',true,'deleted',p_voucher_id,'from',v_rec.status,
    'linesDeleted',v_lines,'dimensionsDeleted',v_dims,'sourceReset',v_source_reset,
    'snapshotBytes',length(v_snapshot::text));
end $fn$;


commit;
