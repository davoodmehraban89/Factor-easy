-- Wave zero: transactionally release only the latest final number on an authorized reopen.
-- The immutable trigger remains invoker-security and permits only this exact actor+voucher transition.
begin;

create or replace function public.finora_guard_posted_journal()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  old_status text := old.data->>'status';
  new_status text;
  v_actor text := coalesce(auth.uid()::text,'');
  v_reopen_gate text := coalesce(current_setting('finora.voucher_reopen_authorized',true),'');
  v_reopen_mutable text[] := array[
    'status','finalNumber','postedAt','postedBy','reviewedBy','finalizedBy',
    'finalizedAt','officialDate','adjustmentApprovedBy','statusReason','date',
    'returnedToDraftAt','returnedToDraftBy','statusChangedAt'
  ];
begin
  if old.collection <> 'journalVouchers' or old_status not in ('posted','reversed') then
    return case when tg_op='DELETE' then old else new end;
  end if;
  if tg_op='DELETE' then raise exception 'posted/reversed journal voucher is immutable'; end if;
  new_status := new.data->>'status';
  if old_status='posted' and new_status='reversed'
     and (old.data - array['status','reversalVoucherId','reversedAt']) =
         (new.data - array['status','reversalVoucherId','reversedAt'])
     and coalesce(new.data->>'reversalVoucherId','') <> '' then
    return new;
  end if;
  if old_status='posted' and new_status='draft'
     and v_actor<>''
     and v_reopen_gate=old.id||':'||v_actor
     and new.data->>'returnedToDraftBy'=v_actor
     and coalesce(new.data->>'returnedToDraftAt','')<>''
     and (old.data - v_reopen_mutable) = (new.data - v_reopen_mutable) then
    return new;
  end if;
  if new.data = old.data then return new; end if;
  raise exception 'posted/reversed journal voucher is immutable';
end $$;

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
  v_final_number integer;
  v_counter integer;
  v_counter_rows integer := 0;
  v_prev_reopen_gate text;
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
         coalesce(r.data->>'fiscalYearId','') fiscal,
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
  if coalesce(v_rec.fiscal,'')='' then raise exception 'FINORA_FISCAL_YEAR_REQUIRED'; end if;
  if coalesce(v_rec.issue_date,'')='' then raise exception 'FINORA_VOUCHER_ISSUE_DATE_REQUIRED'; end if;
  if coalesce(v_rec.final_number,'') !~ '^[0-9]+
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
    'releasedFinalNumber',v_final_number,'counterAfter',v_final_number-1,
    'sourceReset',v_source_reset,'snapshotBytes',length(v_snapshot::text));
end $$;
 then raise exception 'FINORA_FINAL_NUMBER_INVALID'; end if;
  v_final_number:=v_rec.final_number::integer;
  if v_final_number<1 then raise exception 'FINORA_FINAL_NUMBER_INVALID'; end if;

  -- Counters are keyed by owner/company/year, not organization. Fail closed
  -- if that key is shared across tenants rather than decrementing another tenant's sequence.
  if exists (
    select 1 from public.records other
     where other.collection='journalVouchers'
       and other.owner_id=v_rec.row_owner
       and other.organization_id<>v_rec.org
       and other.data->>'companyId'=v_rec.company
       and other.data->>'fiscalYearId'=v_rec.fiscal
  ) then
    raise exception 'FINORA_COUNTER_SCOPE_AMBIGUOUS';
  end if;

  -- Same row lock as finalization: no concurrent finalizer can allocate the
  -- released number between the latest-number check and counter decrement.
  select c.last_value into v_counter
    from public.finora_voucher_counters c
   where c.owner_id=v_rec.row_owner and c.company_id=v_rec.company
     and c.fiscal_year=v_rec.fiscal and c.kind='final'
   for update;
  if not found then raise exception 'FINORA_FINAL_COUNTER_MISSING'; end if;
  if v_counter<>v_final_number then raise exception 'FINORA_FINAL_NUMBER_NOT_LATEST'; end if;
  if exists (
    select 1 from public.records later
     where later.collection='journalVouchers'
       and later.owner_id=v_rec.row_owner and later.organization_id=v_rec.org
       and later.id<>p_voucher_id
       and later.data->>'companyId'=v_rec.company
       and later.data->>'fiscalYearId'=v_rec.fiscal
       and later.data->>'status' in ('posted','reversed')
       and case when coalesce(later.data->>'finalNumber','') ~ '^[0-9]+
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

                then (later.data->>'finalNumber')::integer else 0 end > v_final_number
  ) then
    raise exception 'FINORA_FINAL_NUMBER_NOT_LATEST';
  end if;

  -- Lock and validate a cheque source before changing either side of the link.
  if v_rec.source_type='cheque_event' then
    perform 1 from public.records c
     where c.owner_id=v_rec.row_owner and c.organization_id=v_rec.org
       and c.collection='cheques'
       and c.id=regexp_replace(v_rec.source_id, ':[^:]+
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
, '')
       and c.data->>'companyId'=v_rec.company
       and c.data->>'journalVoucherId'=p_voucher_id
     for update;
    if not found then raise exception 'FINORA_CHEQUE_SOURCE_LINK_INVALID'; end if;
  end if;

  update public.finora_voucher_counters
     set last_value=v_final_number-1
   where owner_id=v_rec.row_owner and company_id=v_rec.company
     and fiscal_year=v_rec.fiscal and kind='final'
     and last_value=v_final_number;
  get diagnostics v_counter_rows=row_count;
  if v_counter_rows<>1 then raise exception 'FINORA_FINAL_COUNTER_RACE'; end if;

  v_snapshot := public.finora_voucher_snapshot(p_voucher_id,v_rec.org,v_rec.row_owner);

  v_prev_reopen_gate:=current_setting('finora.voucher_reopen_authorized',true);
  perform set_config('finora.voucher_reopen_authorized',p_voucher_id||':'||v_uid::text,true);
  update public.records
     set data=(data-'finalNumber'-'postedAt'-'postedBy'-'reviewedBy'-'finalizedBy'
               -'finalizedAt'-'officialDate'-'adjustmentApprovedBy'-'statusReason')
       || jsonb_build_object('status','draft','date',v_rec.issue_date,
          'returnedToDraftAt',now(),'returnedToDraftBy',v_uid,'statusChangedAt',now())
   where collection='journalVouchers' and id=p_voucher_id
     and owner_id=v_rec.row_owner and organization_id=v_rec.org;
  perform set_config('finora.voucher_reopen_authorized',coalesce(v_prev_reopen_gate,''),true);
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


comment on function public.finora_guard_posted_journal() is
  'Immutable posted journal guard; allows only actor- and voucher-bound reopen authorized by finora_voucher_return_to_draft.';
comment on function public.finora_voucher_return_to_draft(text,text) is
  'Owner-only test-mode reopen; locks final counter, permits only LIFO release, restores issue date, preserves ref/draft numbers and audit.';

commit;
