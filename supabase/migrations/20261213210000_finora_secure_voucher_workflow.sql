-- Tested in an isolated database. See the matching rollback file.
create table private.finora_workflow_rollback_defs(
  seq bigint generated always as identity primary key,
  ddl text not null
);
revoke all on private.finora_workflow_rollback_defs from public,anon,authenticated;
insert into private.finora_workflow_rollback_defs(ddl)
 select pg_get_functiondef(p.oid) from pg_proc p where p.oid in (
   'public.finora_voucher_guard_born_posted()'::regprocedure,
   'public.finora_voucher_transition(text,text,text)'::regprocedure,
   'public.finora_voucher_queue(uuid,text,text)'::regprocedure,
   'public.finora_post_event(jsonb)'::regprocedure,
   'public.finora_post_source_event(jsonb)'::regprocedure,
   'public.finora_post_sale(jsonb)'::regprocedure,
   'public.finora_finalize_draft_voucher(text,text,text,numeric,numeric,int,text)'::regprocedure,
   'public.finora_reverse_voucher(text,text,text)'::regprocedure,
   'public.finora_reverse_voucher_v2(text,text,text)'::regprocedure);
-- The two original capability CHECKs reject review and finalize on a real installation.
do $$
declare t text; c text;
begin
  foreach t in array array['member_module_permissions','organization_role_permissions'] loop
    select conname into strict c from pg_constraint where conrelid=format('public.%I',t)::regclass
      and contype='c' and pg_get_constraintdef(oid) like '%capabilities <@%';
    execute format('alter table public.%I drop constraint %I',t,c);
    execute format('alter table public.%I add constraint %I check (capabilities <@ array[%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L]::text[])',
      t,c,'read','create','edit','delete','approve','register','refer','archive','configure','review','finalize');
  end loop;
end $$;

-- Absence of an owner decision disables late posting. Keep prior decisions
-- append-only so extending the window records who changed it and why.
create table private.finora_company_year_grace (
  decision_id bigint generated always as identity primary key,
  organization_id uuid not null, company_id text not null, fiscal_year_id text not null,
  deadline date, reason text not null, decided_by uuid not null,
  decided_at timestamptz not null default statement_timestamp()
);
revoke all on private.finora_company_year_grace from public, anon, authenticated;
create function public.finora_set_voucher_grace(p_org uuid,p_company text,p_year text,p_until date,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or not exists(select 1 from public.organization_members
    where organization_id=p_org and user_id=auth.uid() and is_owner and status='active') then
    raise exception 'FINORA_OWNER_ONLY';
  end if;
  if nullif(btrim(p_reason),'') is null then raise exception 'FINORA_REASON_REQUIRED'; end if;
  if not exists(select 1 from public.records where organization_id=p_org and collection='fiscalYears'
    and id=p_year and data->>'companyId'=p_company) then raise exception 'FINORA_DATE_OUT_OF_PERIOD'; end if;
  insert into private.finora_company_year_grace(organization_id,company_id,fiscal_year_id,deadline,reason,decided_by)
    values(p_org,p_company,p_year,p_until,p_reason,auth.uid());
end $$;
revoke all on function public.finora_set_voucher_grace(uuid,text,text,date,text) from public, anon;
grant execute on function public.finora_set_voucher_grace(uuid,text,text,date,text) to authenticated;
alter table public.finora_voucher_events add column if not exists fiscal_evidence jsonb;
-- Supersedes the provisional client-supplied date in the companion PR.
drop trigger if exists zz_finora_official_date on public.records;

-- Gregorian civil date to Solar Hijri. Break years are from Borkowski's model.
create function public.finora_jalali_date(p_day date) returns text
language plpgsql immutable strict set search_path='' as $$
declare
  gy int:=extract(year from p_day); jy int; jp int;
  jm int; jump int; leapj int:=-14; n int; march int; k int; m int; d int;
begin
  loop
  jy:=gy-621; jp:=-61; leapj:=-14;
  if jy<1 or jy>3176 then raise exception 'FINORA_DATE_FORMAT'; end if;
  foreach jm in array array[9,38,199,426,686,756,818,1111,1181,1210,1635,2060,2097,2192,2262,2324,2394,2456,3178] loop
    jump:=jm-jp;
    exit when jy<jm;
    leapj:=leapj+(jump/33)*8+(jump%33)/4;
    jp:=jm;
  end loop;
  n:=jy-jp;
  leapj:=leapj+(n/33)*8+((n%33)+3)/4;
  if jump%33=4 and jump-n=4 then leapj:=leapj+1; end if;
  march:=20+leapj-(gy/4-((gy/100+1)*3)/4-150);
  k:=p_day-make_date(gy,3,march);
  exit when k>=0;
  gy:=gy-1;
  end loop;
  if k<186 then m:=1+k/31; d:=1+k%31; else k:=k-186; m:=7+k/30; d:=1+k%30; end if;
  return lpad(jy::text,4,'0')||'/'||lpad(m::text,2,'0')||'/'||lpad(d::text,2,'0');
end $$;

create function private.finora_workflow_access(r public.records, cap text) returns boolean
language sql stable set search_path='' as $$
  select auth.uid() is not null and private.organization_has_module_entitlement(r.organization_id,'accounting',true)
     and private.record_in_member_scope(r.organization_id,'accounting',r.owner_id,r.data,cap)
     and private.record_confidentiality_allowed(r.organization_id,'accounting',r.data)
$$;

-- No client can authorize a status change by supplying a JSON flag or setting a GUC.
-- The transaction-local key is valid only while executing as the RPC's database owner.
create or replace function public.finora_voucher_guard_born_posted() returns trigger
language plpgsql set search_path='' as $$
declare expected text;
begin
  if new.collection<>'journalVouchers' then return new; end if;
  if tg_op='INSERT' then
    if new.data->>'status' is distinct from 'draft' then raise exception 'FINORA_VOUCHER_BORN_POSTED'; end if;
    if auth.uid() is not null then
      new.data:=new.data||jsonb_build_object('createdBy',auth.uid());
    end if;
    return new;
  end if;
  if old.data->>'status' in ('submitted','reviewed','rejected') and new.data->>'status'=old.data->>'status'
     and new.data is distinct from old.data then raise exception 'FINORA_VOUCHER_RETURN_FOR_EDIT'; end if;
  if old.data->>'status' is distinct from new.data->>'status'
     or (old.data->>'createdBy',old.data->>'reviewedBy',old.data->>'finalizedBy')
        is distinct from (new.data->>'createdBy',new.data->>'reviewedBy',new.data->>'finalizedBy') then
    expected:=new.owner_id::text||'/'||new.id||'/'||(new.data->>'status');
    if current_user<>pg_get_userbyid((select proowner from pg_proc where oid='public.finora_voucher_transition(text,text,text)'::regprocedure))
       or current_setting('finora.voucher_transition_key',true) is distinct from expected then
      raise exception 'FINORA_VOUCHER_TRANSITION_INVALID';
    end if;
  end if;
  return new;
end $$;
create trigger finora_voucher_transition_guard before update on public.records
 for each row execute function public.finora_voucher_guard_born_posted();

alter table public.finora_approval_inbox drop constraint finora_approval_inbox_operation_check;
alter table public.finora_approval_inbox add constraint finora_approval_inbox_operation_check
  check(operation in ('post','reverse','voucher_review','voucher_finalize'));
-- Protect the workflow entries from being decided through the legacy amount-approval API.
create function private.finora_workflow_inbox_guard() returns trigger language plpgsql set search_path='' as $$
begin
  if new.operation in ('voucher_review','voucher_finalize') and
     (current_user<>pg_get_userbyid((select proowner from pg_proc where oid='public.finora_voucher_transition(text,text,text)'::regprocedure))
       or current_setting('finora.voucher_inbox_key',true) is distinct from new.owner_id::text||'/'||new.voucher_id) then
    raise exception 'FINORA_VOUCHER_TRANSITION_INVALID';
  end if;
  return new;
end $$;
create trigger finora_workflow_inbox_guard before insert or update on public.finora_approval_inbox
  for each row execute function private.finora_workflow_inbox_guard();

create or replace function public.finora_voucher_transition(p_voucher_id text,p_action text,p_reason text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v public.records; fy public.records; source_fy public.records; uid uuid:=auth.uid(); preparer uuid; reviewer uuid;
  st text; dest text; cap text; k text; ik text; before_key text:=current_setting('finora.voucher_transition_key',true);
  before_inbox text:=current_setting('finora.voucher_inbox_key',true);
  official text; zone text; now_at timestamptz:=statement_timestamp(); modified jsonb:='{}';
  company text; result_data jsonb; rv text; l public.records; new_line text; n int; dr numeric; cr numeric;
begin
  if uid is null or not public.has_active_license() then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if p_action is null or p_action not in ('submit','review','reject','finalize','reverse','return_to_draft') then raise exception 'FINORA_OPERATION_INVALID'; end if;
  -- ID is unique only within an owner; ambiguity fails closed, also for multi-org users.
  begin
    select r.* into strict v from public.records r where r.collection='journalVouchers' and r.id=p_voucher_id
      and private.finora_workflow_access(r,'read') for update;
  exception when no_data_found then raise exception 'FINORA_VOUCHER_NOT_FOUND';
            when too_many_rows then raise exception 'FINORA_VOUCHER_SCOPE_AMBIGUOUS';
  end;
  st:=v.data->>'status'; company:=v.data->>'companyId';
  preparer:=coalesce(nullif(v.data->>'createdBy','')::uuid,v.owner_id);
  reviewer:=nullif(v.data->>'reviewedBy','')::uuid;
  cap:=case p_action when 'submit' then 'create' when 'return_to_draft' then 'edit'
       when 'review' then 'review' when 'reject' then case st when 'submitted' then 'review' else 'finalize' end else 'finalize' end;
  if not private.finora_workflow_access(v,cap) then raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:%',cap; end if;
  dest:=case
    when p_action='submit' and st='draft' then 'submitted'
    when p_action='review' and st='submitted' then 'reviewed'
    when p_action='reject' and st in ('submitted','reviewed') then 'rejected'
    when p_action='return_to_draft' and st in ('rejected','submitted','reviewed') then 'draft'
    when p_action='finalize' and st='reviewed' then 'posted'
    when p_action='reverse' and st='posted' then 'reversed' end;
  if dest is null then raise exception 'FINORA_VOUCHER_TRANSITION_INVALID'; end if;
  if p_action in ('submit','return_to_draft') and uid<>preparer then raise exception 'FINORA_SOD_RETURN_FORBIDDEN'; end if;
  if p_action in ('review','reject','finalize') and (uid=preparer or
     (st='reviewed' and (reviewer is null or reviewer=uid or reviewer=preparer))) then
    raise exception 'FINORA_SOD_SELF_APPROVAL';
  end if;
  if p_action in ('reject','reverse') and nullif(btrim(p_reason),'') is null then raise exception 'FINORA_REASON_REQUIRED'; end if;
  if p_action in ('finalize','reverse') then
    select coalesce(nullif(r.data->>'timezone',''),nullif(r.data->>'timeZone',''),'Asia/Tehran') into zone
      from public.records r where r.owner_id=v.owner_id and r.organization_id=v.organization_id and r.collection='companies' and r.id=company;
    official:=public.finora_jalali_date((now_at at time zone coalesce(zone,'Asia/Tehran'))::date);
    if p_action='finalize' then
      select r.* into strict fy from public.records r where r.owner_id=v.owner_id and r.organization_id=v.organization_id
        and r.collection='fiscalYears' and r.data->>'companyId'=company and r.id=v.data->>'fiscalYearId' for share;
      if nullif(fy.data->>'endDate','') is null then raise exception 'FINORA_DATE_OUT_OF_PERIOD'; end if;
      if nullif(v.data->>'date','') is null or not (v.data->>'date' between fy.data->>'startDate' and fy.data->>'endDate') then
        if v.data->>'isAdjustment' is distinct from 'true'
           or nullif(btrim(v.data->>'adjustmentReason'),'') is null
           or v.data->>'adjustmentApprovedBy' is distinct from reviewer::text then
          raise exception 'FINORA_ADJUSTMENT_APPROVAL_REQUIRED';
        end if;
      end if;
      if official > fy.data->>'endDate' then
        if not coalesce((select (now_at at time zone coalesce(zone,'Asia/Tehran'))::date <= g.deadline
          from private.finora_company_year_grace g where g.organization_id=v.organization_id
          and g.company_id=company and g.fiscal_year_id=fy.id order by g.decision_id desc limit 1),false)
        then raise exception 'FINORA_PRIOR_PERIOD_WINDOW_CLOSED'; end if;
        official:=fy.data->>'endDate';
      elsif official < fy.data->>'startDate' then raise exception 'FINORA_DATE_OUT_OF_PERIOD';
      end if;
    end if;
    select r.* into strict fy from public.records r where r.owner_id=v.owner_id and r.organization_id=v.organization_id
      and r.collection='fiscalYears' and r.data->>'companyId'=company and official between r.data->>'startDate' and r.data->>'endDate' for share;
    if fy.data->>'status' is distinct from 'open' then raise exception 'FINORA_FISCAL_YEAR_LOCKED'; end if;
    select count(*),sum((r.data->>'debit')::numeric),sum((r.data->>'credit')::numeric) into n,dr,cr from public.records r
      where r.owner_id=v.owner_id and r.organization_id=v.organization_id and r.collection='journalLines' and r.data->>'voucherId'=v.id;
    if n<2 or coalesce(dr,0)<=0 or cr is distinct from dr or dr is distinct from (v.data->>'totalDebit')::numeric
       or cr is distinct from (v.data->>'totalCredit')::numeric then raise exception 'FINORA_UNBALANCED'; end if;
  end if;
  ik:=v.owner_id::text||'/'||v.id;
  perform set_config('finora.voucher_inbox_key',ik,true);
  if p_action in ('review','reject','finalize','return_to_draft') then
    update public.finora_approval_inbox set status=case when p_action='reject' then 'rejected' when p_action='return_to_draft' then 'withdrawn' else 'approved' end,
      decided_by=uid,decided_at=now_at,decision_note=p_reason
      where owner_id=v.owner_id and company_id=company and voucher_id=v.id and operation in ('voucher_review','voucher_finalize') and status='pending';
  end if;
  if p_action in ('submit','review') then
    insert into public.finora_approval_inbox(owner_id,company_id,organization_id,voucher_id,operation,amount,payload,requested_by,request_note,event_key)
      values(v.owner_id,company,v.organization_id,v.id,case p_action when 'submit' then 'voucher_review' else 'voucher_finalize' end,
        coalesce((v.data->>'totalDebit')::numeric,0),jsonb_build_object('voucherId',v.id),uid,p_reason,'voucher/'||gen_random_uuid());
  end if;
  if p_action='review' and public.finora_sod_required(v.owner_id,company,'post',(v.data->>'totalDebit')::numeric) then
    insert into public.finora_approvals(owner_id,company_id,voucher_id,operation,approved_by,requested_by,amount,reason)
      values(v.owner_id,company,v.id,'post',uid,preparer,(v.data->>'totalDebit')::numeric,p_reason)
      on conflict(owner_id,voucher_id,operation) do nothing;
  end if;
  if p_action='finalize' then
    if public.finora_sod_required(v.owner_id,company,'post',dr) and not public.finora_has_valid_approval(v.owner_id,v.id,'post') then
      raise exception 'FINORA_SOD_APPROVAL_REQUIRED';
    end if;
    modified:=jsonb_build_object('finalNumber',public.finora_voucher_next_number_internal(v.owner_id,company,fy.id,'final')::text,'issueDate',v.data->>'date','officialDate',official,'originalDate',v.data->>'date','originalFiscalYearId',v.data->>'fiscalYearId',
      'date',official,'fiscalYearId',fy.id,'finalFiscalYearId',fy.id,'postedAt',now_at,'postedBy',uid,'finalizedBy',uid);
  elsif p_action='review' then modified:=jsonb_build_object('reviewedBy',uid,'adjustmentApprovedBy',case when v.data->>'isAdjustment'='true' and nullif(btrim(v.data->>'adjustmentReason'),'') is not null then uid end);
  elsif p_action='return_to_draft' then modified:=jsonb_build_object('reviewedBy',null);
  elsif p_action='reverse' then
    perform public.finora_sod_gate_reversal(v.owner_id,v.id);
    rv:='JVR'||replace(gen_random_uuid()::text,'-','');
    insert into public.records(owner_id,organization_id,collection,id,data) values(v.owner_id,v.organization_id,'journalVouchers',rv,
      (v.data-array['number','refNumber','draftNumber','finalNumber','reversedAt','reviewedBy','postedBy','postedAt','finalizedBy','reversalVoucherId','eventId','finalFiscalYearId'])
       ||jsonb_build_object('id',rv,'sourceType','reversal','sourceId',v.id,'sourceVersion',1,'voucherType','reversal','status','draft','isReversal',true,
        'description','برگشت سند '||coalesce(v.data->>'number','')||' — '||p_reason,'reversalOf',v.id,'createdBy',uid,'createdAt',now_at,
        'date',official,'fiscalYearId',fy.id,'originalDate',official,'originalFiscalYearId',fy.id,'totalDebit',cr,'totalCredit',dr));
    for l in select r.* from public.records r where r.owner_id=v.owner_id and r.organization_id=v.organization_id and r.collection='journalLines' and r.data->>'voucherId'=v.id loop
      new_line:='JLR'||replace(gen_random_uuid()::text,'-','');
      insert into public.records(owner_id,organization_id,collection,id,data) values(v.owner_id,v.organization_id,'journalLines',new_line,
        l.data||jsonb_build_object('id',new_line,'voucherId',rv,'debit',l.data->'credit','credit',l.data->'debit'));
      insert into public.records(owner_id,organization_id,collection,id,data)
        select v.owner_id,v.organization_id,'journalLineDimensions',x.id,(d.data-'id')||jsonb_build_object('id',x.id,'voucherId',rv,'journalLineId',new_line)
        from public.records d cross join lateral (select 'JDR'||replace(gen_random_uuid()::text,'-','')||left(d.id,1) id) x
        where d.owner_id=v.owner_id and d.organization_id=v.organization_id and d.collection='journalLineDimensions' and d.data->>'journalLineId'=l.id;
    end loop;
    perform set_config('finora.voucher_transition_key',v.owner_id::text||'/'||rv||'/posted',true);
    update public.records set data=data||jsonb_build_object('status','posted','finalizedBy',uid,'postedBy',uid,'finalFiscalYearId',fy.id,'postedAt',now_at)
      where owner_id=v.owner_id and collection='journalVouchers' and id=rv;
    modified:=jsonb_build_object('reversalVoucherId',rv,'reversedAt',now_at);
  end if;
  k:=ik||'/'||dest;
  perform set_config('finora.voucher_transition_key',k,true);
  if p_action<>'reverse' then modified:=modified||jsonb_build_object('statusReason',coalesce(p_reason,''),'statusChangedAt',now_at); end if;
  update public.records set data=data||modified||jsonb_build_object('status',dest)
    where owner_id=v.owner_id and organization_id=v.organization_id and collection='journalVouchers' and id=v.id returning data into result_data;
  if p_action='finalize' then
    update public.records set data=data||jsonb_build_object('accountingStatus','posted','accountingPostedAt',now_at)
     where owner_id=v.owner_id and organization_id=v.organization_id and collection in ('invoices','purchases','cheques','payments','expenses')
      and data->>'journalVoucherId'=v.id and data->>'companyId'=company;
  end if;
  insert into public.finora_voucher_events(owner_id,company_id,voucher_id,from_status,to_status,action,reason,actor_id,fiscal_evidence)
     values(v.owner_id,company,v.id,st,dest,p_action,p_reason,uid,case when p_action='finalize' then jsonb_build_object('issueDate',v.data->>'date','officialDate',official,'finalizedAt',now_at,'finalNumber',result_data->>'finalNumber','preparer',preparer,'reviewer',reviewer,'finalizer',uid) end);
  perform set_config('finora.voucher_transition_key',coalesce(before_key,''),true);
  perform set_config('finora.voucher_inbox_key',coalesce(before_inbox,''),true);
  return jsonb_build_object('ok',true,'voucherId',v.id,'from',st,'to',dest,'finalNumber',result_data->>'finalNumber','voucher',result_data,'reversalVoucherId',rv);
end $$;

create or replace function public.finora_voucher_queue(p_owner uuid,p_company text,p_queue text)
returns table(voucher_id text,status text,total_debit numeric,created_by uuid,submitted_at text,reviewed_by uuid,date text,description text)
language sql stable security definer set search_path='' as $$
  select r.id,r.data->>'status',(r.data->>'totalDebit')::numeric,nullif(r.data->>'createdBy','')::uuid,
    r.data->>'statusChangedAt',nullif(r.data->>'reviewedBy','')::uuid,r.data->>'date',r.data->>'description'
  from public.records r where public.has_active_license() and r.collection='journalVouchers' and (p_owner is null or r.owner_id=p_owner)
    and r.data->>'companyId'=p_company and private.finora_workflow_access(r,'read')
    and private.finora_workflow_access(r,case p_queue when 'review' then 'review' when 'finalize' then 'finalize' when 'drafts' then 'create' end)
    and ((p_queue='review' and r.data->>'status'='submitted' and auth.uid()<>coalesce(nullif(r.data->>'createdBy','')::uuid,r.owner_id))
      or (p_queue='finalize' and r.data->>'status'='reviewed' and auth.uid()<>coalesce(nullif(r.data->>'createdBy','')::uuid,r.owner_id)
        and auth.uid()<>nullif(r.data->>'reviewedBy','')::uuid) or (p_queue='drafts' and r.data->>'status'='draft'))
  order by r.data->>'statusChangedAt',r.id
$$;
revoke all on function public.finora_post_reversal_event(text,text) from public,anon,authenticated;
revoke all on function public.finora_voucher_queue(uuid,text,text) from public,anon;
grant execute on function public.finora_voucher_queue(uuid,text,text) to authenticated;

create or replace function public.finora_post_event(p_event jsonb)
returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_company text := coalesce(p_event->>'companyId','');
  v_fy text := coalesce(p_event->>'fiscalYearId','');
  v_date text := coalesce(p_event->>'date','');
  v_source_type text := coalesce(nullif(p_event->>'sourceType',''), 'manual');
  v_source_id text := coalesce(p_event->>'sourceId','');
  v_source_version int := coalesce(nullif(p_event->>'sourceVersion','')::int, 1);
  v_voucher_type text := coalesce(nullif(p_event->>'voucherType',''), v_source_type);
  v_event_id text := coalesce(p_event->>'eventId','');
  v_number text;
  v_lines jsonb := coalesce(p_event->'lines','[]'::jsonb);
  v_totals record;
  v_voucher_id text;
  v_txn text := coalesce(nullif(current_setting('finora.txn', true),''), gen_random_uuid()::text);
  v_existing record;
  v_lock bigint;
  v_lineno int := 0;
  v_line record;
  v_dims jsonb;
  v_dir_kind text := coalesce(nullif(p_event->>'postingKind',''), nullif(p_event->>'voucherType',''), '');
  v_dir_debit text := '';
  v_dir_credit text := '';
  v_dir_profile record;
  v_mode text := 'draft';
begin
  -- 4.1 پیش‌شرط‌ها
  if v_uid is null then
    raise exception '%', public.finora_ledger_error('FINORA_AUTH_REQUIRED') using errcode='42501';
  end if;
  if not public.has_active_license() then
    raise exception '%', public.finora_ledger_error('FINORA_LICENSE_REQUIRED') using errcode='42501';
  end if;
  perform set_config('finora.txn', v_txn, true);

  if coalesce(nullif(p_event->>'mode',''),'draft') not in ('posted','draft') then
    raise exception '%', public.finora_ledger_error('FINORA_MODE_INVALID', v_mode) using errcode='22023';
  end if;
  if v_company = '' then
    raise exception '%', public.finora_ledger_error('FINORA_COMPANY_REQUIRED') using errcode='22023';
  end if;
  if v_fy = '' then
    raise exception '%', public.finora_ledger_error('FINORA_FISCAL_YEAR_REQUIRED') using errcode='22023';
  end if;
  if v_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception '%', public.finora_ledger_error('FINORA_DATE_FORMAT', v_date) using errcode='22023';
  end if;

  if not exists (
    select 1 from public.records r
    where r.owner_id=v_uid and r.collection='companies' and r.id=v_company
  ) then
    raise exception '%', public.finora_ledger_error('FINORA_COMPANY_NOT_FOUND', v_company) using errcode='22023';
  end if;

  -- 4.2 سال مالی: وجود، باز بودن، و قرار گرفتن تاریخ در بازه
  select r.data into v_existing
  from public.records r
  where r.owner_id=v_uid and r.collection='fiscalYears' and r.id=v_fy;
  if not found then
    raise exception '%', public.finora_ledger_error('FINORA_FISCAL_YEAR_NOT_FOUND', v_fy) using errcode='22023';
  end if;
  if coalesce(v_existing.data->>'status','open') = 'locked' then
    raise exception '%', public.finora_ledger_error('FINORA_PERIOD_LOCKED', v_fy) using errcode='22023';
  end if;
  if coalesce(v_existing.data->>'startDate','') <> '' and v_date < (v_existing.data->>'startDate') then
    raise exception '%', public.finora_ledger_error('FINORA_DATE_OUT_OF_PERIOD', v_date) using errcode='22023';
  end if;
  if coalesce(v_existing.data->>'endDate','') <> '' and v_date > (v_existing.data->>'endDate') then
    raise exception '%', public.finora_ledger_error('FINORA_DATE_OUT_OF_PERIOD', v_date) using errcode='22023';
  end if;

  -- 4.3 idempotency سطح منبع: قفل + بازخوانی (کلید یکتا هم لایهٔ دوم است)
  if v_source_id <> '' then
    v_lock := hashtextextended(v_uid::text||'|'||v_company||'|'||v_source_type||'|'||v_source_id||'|'||v_source_version::text, 0);
    perform pg_advisory_xact_lock(v_lock);

    select r.id, r.data into v_existing
    from public.records r
    where r.owner_id=v_uid and r.collection='journalVouchers'
      and r.data->>'status' in ('draft','submitted','reviewed','rejected','posted','reversed')
      and coalesce(r.data->>'sourceType','')=v_source_type
      and coalesce(r.data->>'sourceId','')=v_source_id
      and coalesce(nullif(r.data->>'sourceVersion','')::int,1)=v_source_version
    limit 1;
    if found then
      return jsonb_build_object(
        'ok', true, 'idempotent', true,
        'voucherId', v_existing.id,
        'number', v_existing.data->>'number',
        'status', v_existing.data->>'status',
        'debit', (v_existing.data->>'totalDebit')::numeric,
        'credit', (v_existing.data->>'totalCredit')::numeric,
        'sourceType', v_source_type, 'sourceId', v_source_id, 'sourceVersion', v_source_version,
        'txnId', v_txn);
    end if;
  end if;

  -- 4.3ب — F03: جهت بدهکار/بستانکار طبق پروفایل ثبت خودکار، **پیش از هر نوشتن**.
  -- نقص اثبات‌شده: مسیر فروش (`finora_post_sale`) در نهایت به همین تابع می‌رسد و
  -- این تابع هیچ سنجش جهتی نداشت؛ پس فروش با جهت معکوس پروفایل قطعی می‌شد
  -- (سند با اثر معکوس در دفتر). گارد در پایین‌ترین لایه گذاشته می‌شود تا هر
  -- مسیری که به `finora_post_event` می‌رسد، همین قاعده را داشته باشد.
  -- اگر پروفایلی تعریف نشده باشد، رفتار قبلی حفظ می‌شود (بدون تغییر دامنه).
  if v_dir_kind <> '' then
    select * into v_dir_profile
    from public.records r
    where r.owner_id = v_uid and r.collection = 'postingProfiles'
      and coalesce(r.data->>'companyId','') = v_company
      and coalesce(r.data->>'kind','') = v_dir_kind
      and coalesce((r.data->>'active')::boolean, true)
    limit 1;
    if found then
      v_dir_debit  := coalesce(v_dir_profile.data->>'debitAccountId','');
      v_dir_credit := coalesce(v_dir_profile.data->>'creditAccountId','');
      if v_dir_debit <> '' and v_dir_credit <> '' then
        if exists (
          select 1 from jsonb_array_elements(
            case when jsonb_typeof(v_lines) = 'array' then v_lines else '[]'::jsonb end) x
           where (coalesce(x->>'accountId','') = v_dir_debit  and coalesce(public.finora_try_numeric(x->>'credit'),0) > 0)
              or (coalesce(x->>'accountId','') = v_dir_credit and coalesce(public.finora_try_numeric(x->>'debit'),0)  > 0)
        ) then
          raise exception '%', public.finora_ledger_error('FINORA_POSTING_DIRECTION_MISMATCH',
            v_dir_kind || ':' || v_dir_debit || '/' || v_dir_credit) using errcode='22023';
        end if;
        if not exists (
          select 1 from jsonb_array_elements(
            case when jsonb_typeof(v_lines) = 'array' then v_lines else '[]'::jsonb end) x
           where coalesce(x->>'accountId','') = v_dir_debit
             and coalesce(public.finora_try_numeric(x->>'debit'),0) > 0
        ) then
          raise exception '%', public.finora_ledger_error('FINORA_POSTING_DIRECTION_MISSING', v_dir_kind) using errcode='22023';
        end if;
      end if;
    end if;
  end if;

  -- 4.4 اعتبارسنجی کامل آرتیکل‌ها (قبل از هر نوشتن)
  select * into v_totals from public.finora_ledger_validate_lines(v_uid, v_company, v_lines);

  -- 4.5 شماره
  v_voucher_id := 'JV' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20));

  insert into public.records(owner_id, collection, id, data)
  values (v_uid, 'journalVouchers', v_voucher_id, jsonb_build_object(
    'id', v_voucher_id,
    'companyId', v_company,
    'fiscalYearId', v_fy,
    'date', v_date,
    'description', coalesce(p_event->>'description',''),
    'reference', coalesce(p_event->>'reference',''),
    'voucherType', v_voucher_type,
    -- سند ابتدا draft درج می‌شود تا گارد «فرزند زیر سند قطعی» آرتیکل‌های خودِ همین
    -- تراکنش را مسدود نکند؛ در پایان همین تراکنش به posted تبدیل می‌شود.
    'status', 'draft',
    'sourceType', v_source_type,
    'sourceId', v_source_id,
    'sourceVersion', v_source_version,
    'totalDebit', v_totals.debit,
    'totalCredit', v_totals.credit,
    'createdAt', now(),
    'createdBy', v_uid,
    'postingTxnId', v_txn,
    'postingEngine', 'finora_post_event/v1',
    'eventId', nullif(v_event_id,'')
  )) returning data->>'number' into v_number;

  for v_line in
    select x, ord from jsonb_array_elements(v_lines) with ordinality as t(x, ord)
  loop
    v_lineno := v_lineno + 1;
    insert into public.records(owner_id, collection, id, data)
    values (v_uid, 'journalLines', 'JL' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)), jsonb_build_object(
      'companyId', v_company,
      'voucherId', v_voucher_id,
      'lineNo', v_lineno,
      'accountId', v_line.x->>'accountId',
      'debit', coalesce((v_line.x->>'debit')::numeric, 0),
      'credit', coalesce((v_line.x->>'credit')::numeric, 0),
      'description', coalesce(v_line.x->>'description','')
    ));

    v_dims := coalesce(v_line.x->'dimensions','[]'::jsonb);
    if jsonb_array_length(v_dims) > 0 then
      insert into public.records(owner_id, collection, id, data)
      select v_uid, 'journalLineDimensions',
             'JLD' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)),
             jsonb_build_object(
               'companyId', v_company,
               'voucherId', v_voucher_id,
               'journalLineId', (select l.id from public.records l
                                 where l.owner_id=v_uid and l.collection='journalLines'
                                   and l.data->>'voucherId'=v_voucher_id
                                   and (l.data->>'lineNo')::int = v_lineno),
               'dimensionTypeId', d->>'dimensionTypeId',
               'dimensionValueId', d->>'dimensionValueId')
      from jsonb_array_elements(v_dims) d;
    end if;
  end loop;

  -- 4.7 وضعیت نهایی. حالت draft (ذخیرهٔ عادی سند منبع، مثل خرید) سند را
  -- **موقت** می‌گذارد؛ تبدیل draft→posted اقدام جداست. در حالت posted همان
  -- تبدیل اتمیک قبلی در همین تراکنش انجام می‌شود (بدون تغییر رفتار).


  -- 4.8 ممیزی append-only (شاهد تغییرناپذیر رخداد)
  insert into public.records(owner_id, collection, id, data)
  values (v_uid, 'enterpriseAudit', 'EA' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,20)), jsonb_build_object(
    'companyId', v_company,
    'action', 'draft',
    'entity', 'journalVoucher',
    'entityId', v_voucher_id,
    'voucherNumber', v_number,
    'sourceType', v_source_type,
    'sourceId', v_source_id,
    'sourceVersion', v_source_version,
    'eventId', nullif(v_event_id,''),
    'debit', v_totals.debit,
    'credit', v_totals.credit,
    'at', now()
  ));

  return jsonb_build_object(
    'ok', true, 'idempotent', false,
    'voucherId', v_voucher_id,
    'number', v_number,
    'status', 'draft',
    'debit', v_totals.debit,
    'credit', v_totals.credit,
    'lineCount', v_lineno,
    'sourceType', v_source_type, 'sourceId', v_source_id, 'sourceVersion', v_source_version,
    'txnId', v_txn);
end $$;
create or replace function public.finora_finalize_draft_voucher(
  p_voucher_id text, p_source_type text, p_source_id text, p_expected_debit numeric,
  p_expected_credit numeric, p_expected_lines int, p_date text)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_v record;
  v_lines int;
  v_debit numeric;
  v_credit numeric;
begin
  if v_uid is null then
    raise exception '%', public.finora_ledger_error('FINORA_AUTH_REQUIRED') using errcode='42501';
  end if;

  select r.id, r.data into v_v
    from public.records r
   where r.owner_id = v_uid and r.collection = 'journalVouchers' and r.id = p_voucher_id
   for update;
  if not found then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID', p_voucher_id || ' <missing>') using errcode='22023';
  end if;
  if coalesce(v_v.data->>'status','') not in ('draft','submitted','reviewed','rejected') then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID',
      p_voucher_id || ' status=' || coalesce(v_v.data->>'status','<empty>')) using errcode='22023';
  end if;

  -- محتوای درخواست باید با پیش‌نویس یکی باشد؛ وگرنه «قطعی‌سازی» یک سند دیگر است.
  select count(*),
         coalesce(sum(coalesce(public.finora_try_numeric(l.data->>'debit'),0)),0),
         coalesce(sum(coalesce(public.finora_try_numeric(l.data->>'credit'),0)),0)
    into v_lines, v_debit, v_credit
    from public.records l
   where l.owner_id = v_uid and l.collection = 'journalLines' and l.data->>'voucherId' = p_voucher_id;

  if v_lines <> coalesce(p_expected_lines, -1)
     or v_debit <> coalesce(p_expected_debit, -1)
     or v_credit <> coalesce(p_expected_credit, -1)
     or coalesce(p_date,'') <> coalesce(v_v.data->>'date','') then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_EVENT_CONFLICT',
      p_source_id || ' finalize differs from draft voucher ' || p_voucher_id) using errcode='40001';
  end if;


  if v_v.data->>'sourceId' is distinct from p_source_id or v_v.data->>'sourceType' is distinct from p_source_type then
    raise exception 'FINORA_SOURCE_LINK_INVALID';
  end if;
  return jsonb_build_object('voucherId',v_v.id,'number',v_v.data->>'number','status',v_v.data->>'status',
    'debit',v_debit,'credit',v_credit,'lines',v_lines);
end $$;

create or replace function public.finora_post_source_event(p_event jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_company text := coalesce(p_event->>'companyId','');
  v_collection text := coalesce(p_event->>'sourceCollection','');
  v_source_id text := coalesce(p_event->>'sourceId','');
  v_source record;
  v_voucher record;
  v_link text;
  v_source_type text := coalesce(p_event->>'sourceType','');
  v_final jsonb;
  v_amount_text text;
  v_source_amount numeric;
  v_event_debit numeric := 0;
  v_event_credit numeric := 0;
  v_event_lines int := 0;
  v_existing_lines int := 0;
  v_result jsonb;
  v_allowed text[] := array['invoices','purchases','payments','expenses'];
begin
  if v_uid is null then
    raise exception '%', public.finora_ledger_error('FINORA_AUTH_REQUIRED') using errcode='42501';
  end if;
  if not public.has_active_license() then
    raise exception '%', public.finora_ledger_error('FINORA_LICENSE_REQUIRED') using errcode='42501';
  end if;
  if v_company = '' then
    raise exception '%', public.finora_ledger_error('FINORA_COMPANY_REQUIRED') using errcode='22023';
  end if;
  if v_source_id = '' then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_REQUIRED') using errcode='22023';
  end if;
  if not (v_collection = any(v_allowed)) then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_TYPE_INVALID', v_collection) using errcode='22023';
  end if;

  -- (۱) قفل ردیف منبع: تنها نقطهٔ سریال‌سازی. دو نشست هم‌زمان با همین شناسه،
  --     یکی پس از دیگری می‌روند؛ نه دو سند، نه دو شماره.
  select r.id, r.data into v_source
    from public.records r
   where r.owner_id = v_uid
     and r.collection = v_collection
     and r.id = v_source_id
     for update;
  if not found then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_NOT_FOUND', v_collection || '/' || v_source_id) using errcode='22023';
  end if;
  if coalesce(v_source.data->>'deletedAt','') <> ''
     or coalesce((v_source.data->>'deleted')::boolean, false) then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_DELETED', v_source_id) using errcode='22023';
  end if;
  if coalesce(v_source.data->>'companyId','') <> v_company then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_COMPANY_MISMATCH',
      v_source_id || ': source=' || coalesce(v_source.data->>'companyId','<empty>') || ' event=' || v_company) using errcode='22023';
  end if;

  -- جمع آرتیکل‌های درخواست، برای مقایسه با منبع و با سند موجود
  select coalesce(sum(coalesce(public.finora_try_numeric(x->>'debit'), 0)), 0),
         coalesce(sum(coalesce(public.finora_try_numeric(x->>'credit'), 0)), 0),
         count(*)
    into v_event_debit, v_event_credit, v_event_lines
    from jsonb_array_elements(case when jsonb_typeof(coalesce(p_event->'lines','[]'::jsonb)) = 'array'
                                   then coalesce(p_event->'lines','[]'::jsonb) else '[]'::jsonb end) x;

  -- پیوند از دو جا می‌آید: خود منبع، یا صریحاً از پاکت (voucherId).
  -- پیش‌نویسِ ساخته‌شده با mode='draft' منبع را پیوند نمی‌زند؛ پس بدون این
  -- ترتیب، شناسهٔ پیش‌نویس نادیده گرفته می‌شد و سند دوم ساخته می‌شد.
  v_link := coalesce(nullif(v_source.data->>'journalVoucherId',''), nullif(p_event->>'voucherId',''), '');

  -- (۲) پیوند موجود — سه حالت صریح، هیچ سومی نیست:
  --     الف) سند posted ⇒ همان رفتار idempotent قبلی (بدون هیچ نوشتن).
  --     ب) سند draft با محتوای یکسان ⇒ همین پیش‌نویس «ارتقا» می‌یابد؛ سند
  --        دوم ساخته نمی‌شود (اصلاح شکاف اثبات‌شدهٔ 20261212110000).
  --     ج) هر چیز دیگر ⇒ FINORA_SOURCE_LINK_INVALID، پیش از هر نوشتن.
  if v_link <> '' then
    select r.id, r.data into v_voucher
      from public.records r
     where r.owner_id = v_uid and r.collection = 'journalVouchers' and r.id = v_link
     for update;
    if not found then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID', v_link || ' <missing>') using errcode='22023';
    end if;
    -- اگر پیوند از پاکت آمده، باید واقعاً سند همین منبع باشد؛ وگرنه می‌شد
    -- سند منبع دیگری را «قطعی» کرد.
    if coalesce(v_voucher.data->>'sourceId','') <> ''
       and (coalesce(v_voucher.data->>'sourceId','') <> v_source_id
            or coalesce(v_voucher.data->>'sourceType','') <> coalesce(nullif(v_source_type,''), v_collection)) then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID',
        v_link || ' belongs to ' || coalesce(v_voucher.data->>'sourceType','?') || '/' || coalesce(v_voucher.data->>'sourceId','?')) using errcode='22023';
    end if;

    if coalesce(v_voucher.data->>'status','') in ('draft','submitted','reviewed','rejected') then
      v_final := public.finora_finalize_draft_voucher(
        v_link, v_source_type, v_source_id, v_event_debit, v_event_credit, v_event_lines,
        coalesce(p_event->>'date',''));
      update public.records r
         set data = coalesce(r.data,'{}'::jsonb) || jsonb_build_object(
               'journalVoucherId', v_link,
               'accountingStatus','draft'),
             updated_at = now()
       where r.owner_id = v_uid and r.collection = v_collection and r.id = v_source_id;
      return jsonb_build_object(
        'ok', true, 'idempotent', false, 'sourceLinked', true,
        'voucherId', v_link, 'number', v_final->>'number', 'status', v_voucher.data->>'status',
        'debit', (v_final->>'debit')::numeric, 'credit', (v_final->>'credit')::numeric,
        'sourceType', v_source_type, 'sourceId', v_source_id, 'sourceVersion', coalesce((public.finora_try_numeric(p_event->>'sourceVersion'))::int, 1));
    end if;

    if coalesce(v_voucher.data->>'status','') <> 'posted' then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID',
        v_link || ' status=' || coalesce(nullif(v_voucher.data->>'status',''), '<missing>')) using errcode='22023';
    end if;
    if coalesce(v_source.data->>'accountingStatus','') <> 'posted' then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_LINK_INVALID',
        v_source_id || ' linked but accountingStatus=' || coalesce(nullif(v_source.data->>'accountingStatus',''),'<empty>')) using errcode='22023';
    end if;

    select count(*) into v_existing_lines
      from public.records l
     where l.owner_id = v_uid and l.collection = 'journalLines'
       and l.data->>'voucherId' = v_link;

    if v_event_lines <> v_existing_lines
       or v_event_debit <> coalesce((v_voucher.data->>'totalDebit')::numeric, -1)
       or v_event_credit <> coalesce((v_voucher.data->>'totalCredit')::numeric, -1)
       or coalesce(p_event->>'date','') <> coalesce(v_voucher.data->>'date','') then
      raise exception '%', public.finora_ledger_error('FINORA_SOURCE_EVENT_CONFLICT',
        v_source_id || ' replay differs from posted voucher ' || v_link) using errcode='40001';
    end if;

    return jsonb_build_object(
      'ok', true, 'idempotent', true, 'sourceLinked', true,
      'voucherId', v_voucher.id, 'number', v_voucher.data->>'number', 'status', v_voucher.data->>'status',
      'debit', (v_voucher.data->>'totalDebit')::numeric, 'credit', (v_voucher.data->>'totalCredit')::numeric,
      'sourceType', coalesce(v_voucher.data->>'sourceType',''), 'sourceId', v_source_id,
      'sourceVersion', coalesce(nullif(v_voucher.data->>'sourceVersion','')::int, 1));
  end if;

  -- (۳) منبع بدون پیوند باید قابل قطعی‌شدن باشد
  if coalesce(v_source.data->>'accountingStatus','') not in ('', 'draft') then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_NOT_DRAFT',
      v_source_id || ' accountingStatus=' || coalesce(nullif(v_source.data->>'accountingStatus',''),'<empty>')) using errcode='22023';
  end if;

  -- (۴) ثبت اتمیک از همان دروازهٔ سرور (اعتبارسنجی، شماره، آرتیکل، ممیزی)
  v_result := public.finora_post_event(
    p_event
    || jsonb_build_object(
         'sourceType', coalesce(nullif(p_event->>'sourceType',''), v_collection),
         'sourceId', v_source_id,
         'sourceVersion', coalesce((public.finora_try_numeric(p_event->>'sourceVersion'))::int, 1)));

  -- (۵) اعتبارسنجی مبتنی بر منبع: دفتر باید آینهٔ مبلغ منبع باشد
  v_amount_text := coalesce(nullif(v_source.data->>'grandTotal',''),
                            nullif(v_source.data->>'amount',''),
                            nullif(v_source.data->>'total',''));
  v_source_amount := public.finora_try_numeric(v_amount_text);
  if v_source_amount is not null and v_source_amount <> v_event_debit then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_AMOUNT_MISMATCH',
      v_source_id || ': source=' || v_source_amount::text || ' ledger=' || v_event_debit::text) using errcode='22023';
  end if;

  -- (۶) پیوند منبع در همان تراکنش: تنها فیلدهای مجاز گارد 20261206140000
  update public.records r
     set data = r.data || jsonb_build_object(
           'journalVoucherId', v_result->>'voucherId',
           'accountingStatus', coalesce(v_result->>'status','draft'),
           'accountingVersion', coalesce((public.finora_try_numeric(r.data->>'accountingVersion'))::int, 1))
   where r.owner_id = v_uid
     and r.collection = v_collection
     and r.id = v_source_id;

  return v_result || jsonb_build_object('sourceLinked', true);
end $$;

-- Legacy reversal signatures now preserve exactly the same authorization and audit path.
create or replace function public.finora_reverse_voucher(p_voucher_id text,p_date text,p_reason text)
returns jsonb language sql security invoker set search_path='' as $$
  select public.finora_voucher_transition(p_voucher_id,'reverse',p_reason)
$$;
create or replace function public.finora_reverse_voucher_v2(p_voucher_id text,p_date text,p_reason text)
returns jsonb language sql security invoker set search_path='' as $$
  select public.finora_voucher_transition(p_voucher_id,'reverse',p_reason)
$$;

-- An edited submitted/reviewed voucher first returns to the preparer as a draft.
-- Child writers and finalization/deletion take the same parent lock.
create function private.finora_workflow_child_lock() returns trigger
language plpgsql security definer set search_path='' as $$
declare r public.records; v public.records; vid text;
begin
  if tg_op='DELETE' then r:=old; else r:=new; end if;
  if r.collection not in ('journalLines','journalLineDimensions') then return r; end if;
  if tg_op='UPDATE' and old.data=new.data then return new; end if;
  if tg_op='UPDATE' and (old.owner_id,old.collection,old.data->>'voucherId',old.data->>'journalLineId') is distinct from
      (new.owner_id,new.collection,new.data->>'voucherId',new.data->>'journalLineId') then raise exception 'FINORA_SOURCE_LINK_INVALID'; end if;
  vid:=r.data->>'voucherId';
  if r.collection='journalLineDimensions' then
    select line.data->>'voucherId' into vid from public.records line where line.owner_id=r.owner_id and line.collection='journalLines' and line.id=r.data->>'journalLineId';
    if not found or (nullif(r.data->>'voucherId','') is not null and vid<>r.data->>'voucherId') then raise exception 'FINORA_SOURCE_LINK_INVALID'; end if;
  end if;
  select h.* into strict v from public.records h where h.owner_id=r.owner_id and h.collection='journalVouchers' and h.id=vid for update;
  if v.data->>'status' in ('posted','reversed') then raise exception 'FINORA_IMMUTABLE_POSTED'; end if;
  if v.data->>'status' in ('submitted','reviewed','rejected') then
    perform public.finora_voucher_transition(vid,'return_to_draft','بازگشت برای ویرایش یا حذف آرتیکل');
  end if;
  return r;
end $$;
create trigger finora_workflow_child_lock before insert or update or delete on public.records
 for each row execute function private.finora_workflow_child_lock();

create or replace function public.finora_post_sale(p_payload jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_event    jsonb := coalesce(p_payload->'event','{}'::jsonb);
  v_wh       text := nullif(p_payload->>'warehouseCode','');
  v_date     text := coalesce(nullif(p_payload->>'date',''), nullif(v_event->>'date',''));
  v_lines    jsonb := coalesce(p_payload->'stockLines','[]'::jsonb);
  v_source   text := coalesce(nullif(v_event->>'sourceId',''),'');
  v_srctype  text := coalesce(nullif(v_event->>'sourceType',''),'sale');
  v_version  int  := coalesce(nullif(v_event->>'sourceVersion','')::int, 1);
  v_line     record;
  v_idx      int := 0;
  v_allowed  text[];
  v_acl      jsonb;
  v_linesum  numeric := 0;
  v_source_amt numeric;
  v_moves    jsonb := '[]'::jsonb;
  v_move     jsonb;
  v_result   jsonb;
  v_linked   int := 0;
begin
  if v_uid is null then
    raise exception '%', public.finora_ledger_error('FINORA_AUTH_REQUIRED') using errcode='42501';
  end if;
  if v_source = '' then
    raise exception '%', public.finora_ledger_error('FINORA_SOURCE_REQUIRED') using errcode='22023';
  end if;
  if v_date is null or v_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception '%', public.finora_ledger_error('FINORA_DATE_FORMAT', coalesce(v_date,'null')) using errcode='22023';
  end if;
  if v_event->>'companyId' is null or v_event->>'companyId' = '' then
    raise exception '%', public.finora_ledger_error('FINORA_COMPANY_REQUIRED') using errcode='22023';
  end if;
  if v_event->>'fiscalYearId' is null or v_event->>'fiscalYearId' = '' then
    raise exception '%', public.finora_ledger_error('FINORA_FISCAL_YEAR_REQUIRED') using errcode='22023';
  end if;
  if jsonb_typeof(coalesce(v_event->'lines','[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(v_event->'lines','[]'::jsonb)) < 2 then
    raise exception '%', public.finora_ledger_error('FINORA_MIN_TWO_LINES') using errcode='22023';
  end if;
  if jsonb_typeof(v_lines) <> 'array' then
    raise exception '%', public.finora_ledger_error('FINORA_STOCK_LINES_SHAPE') using errcode='22023';
  end if;
  if v_wh is null and jsonb_array_length(v_lines) > 0 then
    raise exception '%', public.finora_ledger_error('FINORA_WAREHOUSE_REQUIRED') using errcode='22023';
  end if;

  -- ۰) F03 — تعیین حساب سمت سرور، پیش از هر نوشتن.
  --    اگر پروفایل ثبت خودکار برای این شرکت/نوع ثبت تعریف شده باشد، هر حساب
  --    سند باید همان حسابی باشد که سرور تعیین کرده است. پیش از این گارد،
  --    مرجع تعیین حساب مرورگر بود و سرور فقط وجود حساب را می‌سنجید.
  v_allowed := public.finora_posting_accounts_allowed(v_event);
  if array_length(v_allowed, 1) is not null then
    for v_acl in select x from jsonb_array_elements(v_event->'lines') x loop
      if not (coalesce(v_acl->>'accountId','') = any (v_allowed)) then
        raise exception '%', public.finora_ledger_error('FINORA_ACCOUNT_NOT_IN_PROFILE', coalesce(v_acl->>'accountId','')) using errcode='22023';
      end if;
    end loop;
  end if;

  --    و مبلغ سند باید همان مبلغ ثبت‌شدهٔ فاکتور روی سرور باشد، نه ادعای کلاینت.
  select coalesce(sum(coalesce((x->>'debit')::numeric,0)),0) into v_linesum
  from jsonb_array_elements(v_event->'lines') x;

  select coalesce(nullif(r.data->>'grandTotal','')::numeric, null)
    into v_source_amt
  from public.records r
  where r.owner_id = v_uid and r.collection = 'invoices' and r.id = v_source;

  if v_source_amt is not null and v_source_amt <> v_linesum then
    raise exception '%', public.finora_ledger_error('FINORA_AMOUNT_NOT_AUTHORITATIVE', v_linesum::text || '/' || v_source_amt::text) using errcode='22023';
  end if;

  -- ۱) گردش انبار: هر ردیف در همین تراکنش؛ خطای موجودی کل کار را برمی‌گرداند.
  --    ترتیب ردیف‌ها همان ترتیب سند است تا کلید idempotency پایدار بماند.
  for v_line in
    select x from jsonb_array_elements(v_lines) with ordinality as t(x, ord) order by t.ord
  loop
    if coalesce((v_line.x->>'qty')::numeric,0) <= 0 then
      raise exception '%', public.finora_ledger_error('FINORA_STOCK_QTY_INVALID', coalesce(v_line.x->>'itemCode','')) using errcode='22023';
    end if;
    if coalesce(v_line.x->>'itemCode','') = '' then
      raise exception '%', public.finora_ledger_error('FINORA_STOCK_ITEM_REQUIRED') using errcode='22023';
    end if;

    v_move := public.finora_stock_move(jsonb_build_object(
      'warehouseCode', v_wh,
      'itemCode', v_line.x->>'itemCode',
      'kind', 'out',
      'qty', (v_line.x->>'qty')::numeric,
      'unitCost', nullif(v_line.x->>'unitCost',''),
      'date', v_date,
      'sourceType', v_srctype,
      'sourceId', v_source,
      'idempotencyKey', v_srctype || '|' || v_source || '|' || v_wh || '|' || (v_line.x->>'itemCode') || '|' || v_idx
    ));
    v_moves := v_moves || jsonb_build_array(jsonb_build_object(
      'itemCode', v_line.x->>'itemCode',
      'movementId', v_move->>'movementId',
      'duplicate', coalesce((v_move->>'duplicate')::boolean,false)));
    v_idx := v_idx + 1;
  end loop;

  -- ۲) سند اتمیک: فقط اگر گردش انبار کامل شد.
  --    finora_post_event هر رد را با استثنا برمی‌گرداند؛ پس رسیدن به این خط
  --    یعنی سند ساخته شده است. هیچ شاخهٔ «ok=false» این‌جا لازم نیست.
  v_result := public.finora_post_event(v_event);

  -- ۳) F03 — پیوند منبع، در **همان تراکنش**. پیش از این، سند ساخته و قطعی
  --    می‌شد ولی فاکتور همچنان draft می‌ماند و پیوندی به سند نداشت؛ یعنی
  --    «سند هست، منبع قطعی نشده» و تکرار فروش می‌توانست وضعیت متناقض بسازد.
  --    حالا همان‌جا منبع به سند قطعی پیوند می‌خورد (فقط اگر هنوز پیوندی ندارد).
  update public.records r
     set data = r.data || jsonb_build_object(
           'journalVoucherId', v_result->>'voucherId',
           'accountingStatus',coalesce(v_result->>'status','draft'),
           'accountingVersion', coalesce((public.finora_try_numeric(r.data->>'accountingVersion'))::int, 1))
   where r.owner_id = v_uid and r.collection = 'invoices' and r.id = v_source
     and coalesce(r.data->>'journalVoucherId','') = '';
  get diagnostics v_linked = row_count;

  return v_result || jsonb_build_object(
    'ok', true,
    'sourceLinked', v_linked > 0,
    'movements', v_moves,
    'idempotent', coalesce((v_result->>'idempotent')::boolean,false),
    'stockLines', jsonb_array_length(v_lines));
end $$;

create function public.finora_voucher_submit(p_voucher_id text,p_reason text default null)
returns jsonb language sql security invoker set search_path='' as $$
 select public.finora_voucher_transition(p_voucher_id,'submit',p_reason)
$$;
revoke all on function public.finora_voucher_submit(text,text) from public,anon;
grant execute on function public.finora_voucher_submit(text,text) to authenticated;

create function public.finora_voucher_mark_reviewed(p_voucher_id text,p_reason text default null)
returns jsonb language sql security invoker set search_path='' as $$
 select public.finora_voucher_transition(p_voucher_id,'review',p_reason)
$$;
revoke all on function public.finora_voucher_mark_reviewed(text,text) from public,anon;
grant execute on function public.finora_voucher_mark_reviewed(text,text) to authenticated;

create function public.finora_voucher_finalize(p_voucher_id text,p_reason text default null)
returns jsonb language sql security invoker set search_path='' as $$
 select public.finora_voucher_transition(p_voucher_id,'finalize',p_reason)
$$;
revoke all on function public.finora_voucher_finalize(text,text) from public,anon;
grant execute on function public.finora_voucher_finalize(text,text) to authenticated;

create function public.finora_voucher_reject(p_voucher_id text,p_reason text default null)
returns jsonb language sql security invoker set search_path='' as $$
 select public.finora_voucher_transition(p_voucher_id,'reject',p_reason)
$$;
revoke all on function public.finora_voucher_reject(text,text) from public,anon;
grant execute on function public.finora_voucher_reject(text,text) to authenticated;
