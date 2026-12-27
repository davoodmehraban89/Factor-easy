-- 20261222020000_finora_reverse_transition_guard.sql
-- Candidate-only: permit the official reversal RPC through posted-journal
-- immutability without weakening direct SQL protections.
create or replace function public.finora_guard_posted_journal()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog
as $fn$
declare
  old_status text := old.data->>'status';
  new_status text;
  v_trusted_reopen boolean := current_user in ('postgres','supabase_admin','supabase_migrations_admin')
    and coalesce(pg_catalog.current_setting('finora.voucher_reopen',true),'') =
      'bulk:'||old.organization_id::text||':'||coalesce(auth.uid()::text,'');
  v_trusted_reverse boolean := current_user in ('postgres','supabase_admin','supabase_migrations_admin')
    and coalesce(pg_catalog.current_setting('finora.voucher_reverse_authorized',true),'') =
      old.id||':'||old.organization_id::text||':'||coalesce(auth.uid()::text,'');
  v_actor text := coalesce(auth.uid()::text,'');
  v_actor_reopen boolean := current_user in ('postgres','supabase_admin','supabase_migrations_admin')
    and coalesce(pg_catalog.current_setting('finora.voucher_reopen_authorized',true),'')
    = old.id||':'||coalesce(auth.uid()::text,'');
  v_reopen_keys text[] := array[
    'status','finalNumber','postedAt','postedBy','reviewedBy','finalizedBy',
    'finalizedAt','officialDate','adjustmentApprovedBy','statusReason','date',
    'returnedToDraftAt','returnedToDraftBy','reopenedAt','reopenedBy','statusChangedAt',
    'reversalVoucherId','reversedAt','reversalOf','correctionReversalId'
  ]::text[];
begin
  if tg_op='DELETE' then
    if old.collection='journalVouchers' and old_status in ('posted','reversed') then
      raise exception 'posted/reversed journal voucher is immutable';
    end if;
    return old;
  end if;
  if old.collection <> 'journalVouchers' or old_status not in ('posted','reversed') then
    return new;
  end if;

  new_status := new.data->>'status';
  -- A posted voucher may become reversed only through the SECURITY DEFINER
  -- transition gateway. The GUC binds the exact voucher, organization and JWT actor;
  -- the matching reversal draft must already exist in the same tenant and fiscal scope.
  if old_status='posted' and new_status='reversed'
     and v_trusted_reverse
     and (old.data - array['status','reversalVoucherId','reversedAt','statusChangedAt']) is not distinct from
         (new.data - array['status','reversalVoucherId','reversedAt','statusChangedAt'])
     and coalesce(new.data->>'reversalVoucherId','')<>''
     and coalesce(new.data->>'reversedAt','')<>''
     and coalesce(new.data->>'statusChangedAt','')<>''
     and exists (
       select 1
         from public.records rev
        where rev.collection='journalVouchers'
          and rev.id=new.data->>'reversalVoucherId'
          and rev.organization_id=old.organization_id
          and rev.owner_id=old.owner_id
          and coalesce(rev.data->>'companyId','')=coalesce(old.data->>'companyId','')
          and coalesce(rev.data->>'fiscalYearId','')=coalesce(old.data->>'fiscalYearId','')
          and rev.data->>'status'='draft'
          and rev.data->>'voucherType'='reversal'
          and rev.data->>'sourceType'='reversal'
          and rev.data->>'sourceId'=old.id
          and rev.data->>'reversalOf'=old.id
          and rev.data->>'isReversal'='true'
     ) then
    return new;
  end if;

  -- Bulk reopen remains restricted to trusted SECURITY DEFINER owner workflows.
  -- Single reopen is bound to the exact voucher and JWT actor, not a generic GUC.
  if new_status='draft'
     and nullif(old.data->>'finalNumber','') is not null
     and nullif(new.data->>'finalNumber','') is null
     and (old.data - v_reopen_keys) is not distinct from (new.data - v_reopen_keys)
     and (
       v_trusted_reopen
       or (
         v_actor_reopen
         and v_actor<>''
         and new.data->>'returnedToDraftBy'=v_actor
         and coalesce(new.data->>'returnedToDraftAt','')<>''
       )
     ) then
    return new;
  end if;

  if new.data = old.data then return new; end if;
  raise exception 'posted/reversed journal voucher is immutable';
end
$fn$;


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
    -- The linked-cheque guard accepts this narrow mutation only from the trusted
    -- server workflow. A client-settable GUC is ignored by the trigger.
    v_prev_cheque_gate := pg_catalog.current_setting('finora.cheque_source_mutation',true);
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
  v_prev_reverse text;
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
  if private.organization_has_module_entitlement(v_rec.org,'accounting',true) is distinct from true then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:active_license';
  end if;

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
    -- Bind the immutable-record exception to this exact transition. The separate
    -- cheque_source_mutation gate remains independent and untouched.
    v_prev_reverse := pg_catalog.current_setting('finora.voucher_reverse_authorized',true);
    perform pg_catalog.set_config(
      'finora.voucher_reverse_authorized',
      p_voucher_id||':'||v_rec.org::text||':'||v_uid::text,
      true);

    v_reversal := public.finora_post_reversal_event(p_voucher_id,v_rec.org,v_rec.row_owner,p_reason);
    update public.records
       set data=data||jsonb_build_object(
         'status','reversed','reversalVoucherId',v_reversal,
         'reversedAt',now()::text,'statusChangedAt',now()::text)
     where collection='journalVouchers' and id=p_voucher_id
       and owner_id=v_rec.row_owner and organization_id=v_rec.org;
    get diagnostics v_rows=row_count;
    perform pg_catalog.set_config(
      'finora.voucher_reverse_authorized',coalesce(v_prev_reverse,''),true);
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
    (owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id,fiscal_evidence)
  values (v_rec.row_owner,v_rec.company,p_voucher_id,v_from,v_to,p_action,
          nullif(btrim(coalesce(p_reason,'')),''),v_uid,
          case when p_action='finalize' then v_fiscal_evidence else null end);

  return jsonb_build_object('ok',true,'from',v_from,'to',v_to,'finalNumber',coalesce(v_final,''));
end $$;

comment on function public.finora_guard_posted_journal() is
  'Posted/reversed voucher immutability; posted-to-reversed is allowed only for a trusted, voucher/org/actor-bound server transition with a matching tenant-scoped reversal draft.';

comment on function public.finora_voucher_transition(text,text,text) is
  'دروازهٔ گردش سروری با قفل ردیف، SoD، مرز سازمان، گیت مستقل منبع چک و استثنای برگشتِ مقید به voucher/org/actor.';
