-- Fiscal-year finalization hardening. Candidate only; disposable test database only.
create table private.finora_fiscal_rollback_defs(id integer primary key check(id in (1,2)),ddl text not null);
revoke all on private.finora_fiscal_rollback_defs from public,anon,authenticated;
insert into private.finora_fiscal_rollback_defs select 1,pg_get_functiondef('public.finora_voucher_transition(text,text,text)'::regprocedure);
insert into private.finora_fiscal_rollback_defs select 2,pg_get_functiondef('public.finora_official_date_guard()'::regprocedure);
create table private.finora_fiscal_rollback_constraints(
 table_name text not null,constraint_name text not null,constraint_def text not null,
 primary key(table_name,constraint_name));
revoke all on private.finora_fiscal_rollback_constraints from public,anon,authenticated;
insert into private.finora_fiscal_rollback_constraints(table_name,constraint_name,constraint_def)
select c.conrelid::regclass::text,c.conname,pg_get_constraintdef(c.oid)
 from pg_constraint c
 where c.contype='c' and c.conrelid in
   ('public.member_module_permissions'::regclass,'public.organization_role_permissions'::regclass)
   and pg_get_constraintdef(c.oid) like '%capabilities <@%';

do $capabilities$
declare t text; c text;
begin
 foreach t in array array['member_module_permissions','organization_role_permissions'] loop
  select conname into strict c from pg_constraint
   where conrelid=format('public.%I',t)::regclass and contype='c'
     and pg_get_constraintdef(oid) like '%capabilities <@%';
  execute format('alter table public.%I drop constraint %I',t,c);
  execute format('alter table public.%I add constraint %I check (capabilities <@ array[%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L]::text[])',
   t,c,'read','create','edit','delete','approve','register','refer','archive','configure','review','finalize');
 end loop;
end $capabilities$;

create table private.finora_company_year_grace(
 decision_id bigint generated always as identity primary key,
 organization_id uuid not null,
 company_id text not null,
 fiscal_year_id text not null,
 deadline date,
 reason text not null check(length(btrim(reason))>0),
 decided_by uuid not null,
 decided_at timestamptz not null default statement_timestamp(),
 constraint finora_company_year_grace_organization_fk
   foreign key (organization_id) references public.organizations(id) on delete restrict
);
create index finora_company_year_grace_lookup_idx
  on private.finora_company_year_grace
  (organization_id,company_id,fiscal_year_id,decided_at desc,decision_id desc);
comment on table private.finora_company_year_grace is
  'Append-only owner decision audit. organization_id is FK-protected; company and fiscal-year IDs intentionally remain text references to polymorphic records so immutable history survives source retirement. finora_set_voucher_grace validates the same-tenant company/year pair on insertion.';
comment on column private.finora_company_year_grace.decided_by is
  'Actor UUID retained as audit attribution; intentionally no profile FK so profile retirement does not erase the actor identifier.';
revoke all on private.finora_company_year_grace from public,anon,authenticated;
create function private.finora_company_year_grace_immutable() returns trigger
language plpgsql set search_path='' as $$ begin raise exception 'FINORA_AUDIT_IMMUTABLE'; end $$;
create trigger finora_company_year_grace_immutable before update or delete on private.finora_company_year_grace
for each row execute function private.finora_company_year_grace_immutable();
create function public.finora_set_voucher_grace(p_org uuid,p_company text,p_year text,p_until date,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not exists(select 1 from public.organization_members m where m.organization_id=p_org
   and m.user_id=auth.uid() and m.is_owner and m.status='active') then raise exception 'FINORA_OWNER_ONLY'; end if;
 if private.organization_has_module_entitlement(p_org,'accounting',true) is distinct from true then
   raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:active_license';
 end if;
 if nullif(btrim(p_reason),'') is null then raise exception 'FINORA_REASON_REQUIRED'; end if;
 if not exists(select 1 from public.records c where c.organization_id=p_org and c.collection='companies' and c.id=p_company)
 or not exists(select 1 from public.records fy where fy.organization_id=p_org and fy.collection='fiscalYears'
   and fy.id=p_year and fy.data->>'companyId'=p_company) then raise exception 'FINORA_DATE_OUT_OF_PERIOD'; end if;
 insert into private.finora_company_year_grace(organization_id,company_id,fiscal_year_id,deadline,reason,decided_by)
 values(p_org,p_company,p_year,p_until,btrim(p_reason),auth.uid());
end $$;
revoke all on function public.finora_set_voucher_grace(uuid,text,text,date,text) from public,anon;
grant execute on function public.finora_set_voucher_grace(uuid,text,text,date,text) to authenticated;
-- Owner-only read model for the immutable extension decision ledger.
-- The caller cannot enumerate another organization, company or fiscal year.
create function public.finora_list_voucher_grace(p_org uuid,p_company text,p_year text)
returns table(decision_id bigint,deadline date,reason text,decided_by uuid,decided_at timestamptz)
language plpgsql security definer set search_path='' as $finora_grace$
begin
 if auth.uid() is null or not exists(select 1 from public.organization_members m
   where m.organization_id=p_org and m.user_id=auth.uid() and m.is_owner and m.status='active') then
   raise exception 'FINORA_OWNER_ONLY';
 end if;
 -- The owner-scoped immutable history remains readable after a company or
 -- fiscal-year record is retired. The write RPC validates the pair at insertion.
 return query select g.decision_id,g.deadline,g.reason,g.decided_by,g.decided_at
   from private.finora_company_year_grace g
   where g.organization_id=p_org and g.company_id=p_company and g.fiscal_year_id=p_year
   order by g.decided_at desc,g.decision_id desc;
end $finora_grace$;
revoke all on function public.finora_list_voucher_grace(uuid,text,text) from public,anon;
grant execute on function public.finora_list_voucher_grace(uuid,text,text) to authenticated;
alter table public.finora_voucher_events add column if not exists fiscal_evidence jsonb;
create function public.finora_jalali_date(p_day date) returns text
language plpgsql immutable strict set search_path='' as $$
declare gy int:=extract(year from p_day); jy int; jp int; jm int; jump int; leapj int:=-14; n int; march int; k int; m int; d int;
begin
 loop
  jy:=gy-621; jp:=-61; leapj:=-14;
  if jy<1 or jy>3176 then raise exception 'FINORA_DATE_FORMAT'; end if;
  foreach jm in array array[9,38,199,426,686,756,818,1111,1181,1210,1635,2060,2097,2192,2262,2324,2394,2456,3178] loop
   jump:=jm-jp; exit when jy<jm; leapj:=leapj+(jump/33)*8+(jump%33)/4; jp:=jm;
  end loop;
  n:=jy-jp; leapj:=leapj+(n/33)*8+((n%33)+3)/4;
  if jump%33=4 and jump-n=4 then leapj:=leapj+1; end if;
  march:=20+leapj-(gy/4-((gy/100+1)*3)/4-150);
  k:=p_day-make_date(gy,3,march); exit when k>=0; gy:=gy-1;
 end loop;
 if k<186 then m:=1+k/31; d:=1+k%31; else k:=k-186; m:=7+k/30; d:=1+k%30; end if;
 return lpad(jy::text,4,'0')||'/'||lpad(m::text,2,'0')||'/'||lpad(d::text,2,'0');
end $$;

-- Universal posted-voucher guard: also covers source-event finalizers that do not
-- call finora_voucher_transition. Never trust finalizedOn/allowCrossFiscal from JSON.
create or replace function public.finora_official_date_guard() returns trigger
language plpgsql security definer set search_path='' as $guard$
declare
 v_uid uuid:=auth.uid(); v_zone text; v_local_day date; v_official text; v_issue text;
 v_fy record; v_grace date; v_fiscal text; v_company text;
begin
 if new.collection<>'journalVouchers' or coalesce(new.data->>'status','')<>'posted'
    or coalesce(old.data->>'status','')='posted' then return new; end if;
 if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
 v_company:=coalesce(new.data->>'companyId','');
 v_fiscal:=coalesce(new.data->>'fiscalYearId','');
 v_issue:=coalesce(nullif(new.data->>'issueDate',''),nullif(old.data->>'issueDate',''),
                    nullif(old.data->>'date',''),nullif(new.data->>'date',''),'');
 if v_company='' or v_fiscal='' or v_issue='' or public.finora_jalali_key(v_issue) is null then
   raise exception 'FINORA_DATE_OUT_OF_PERIOD';
 end if;
 select coalesce(nullif(c.data->>'timezone',''),nullif(c.data->>'timeZone',''),'Asia/Tehran')
   into v_zone from public.records c
  where c.organization_id=new.organization_id and c.owner_id=new.owner_id
    and c.collection='companies' and c.id=v_company;
 if not found then raise exception 'FINORA_COMPANY_NOT_FOUND'; end if;
 select fy.* into strict v_fy from public.records fy
  where fy.organization_id=new.organization_id and fy.owner_id=new.owner_id
    and fy.collection='fiscalYears' and fy.id=v_fiscal and fy.data->>'companyId'=v_company
  for share;
 if coalesce(v_fy.data->>'startDate','')='' or coalesce(v_fy.data->>'endDate','')=''
   or public.finora_jalali_key(v_fy.data->>'startDate') is null
   or public.finora_jalali_key(v_fy.data->>'endDate') is null then
   raise exception 'FINORA_DATE_OUT_OF_PERIOD';
 end if;
 if public.finora_jalali_key(v_issue)<public.finora_jalali_key(v_fy.data->>'startDate')
   or public.finora_jalali_key(v_issue)>public.finora_jalali_key(v_fy.data->>'endDate') then
   if coalesce(new.data->>'isAdjustment','false')<>'true'
     or nullif(btrim(coalesce(new.data->>'adjustmentReason','')),'') is null
     or nullif(new.data->>'createdBy','') is null
     or nullif(new.data->>'reviewedBy','') is null
     or new.data->>'reviewedBy'=new.data->>'createdBy'
     or nullif(new.data->>'adjustmentApprovedBy','') is null
     or new.data->>'adjustmentApprovedBy' is distinct from new.data->>'reviewedBy' then
     raise exception 'FINORA_ADJUSTMENT_APPROVAL_REQUIRED';
   end if;
 end if;
 v_local_day:=(statement_timestamp() at time zone v_zone)::date;
 v_official:=public.finora_jalali_date(v_local_day);
 if public.finora_jalali_key(v_official)>public.finora_jalali_key(v_fy.data->>'endDate') then
   select g.deadline into v_grace from private.finora_company_year_grace g
    where g.organization_id=new.organization_id and g.company_id=v_company and g.fiscal_year_id=v_fiscal
    order by g.decision_id desc limit 1;
   if not found or v_grace is null or v_local_day>v_grace then
     raise exception 'FINORA_PRIOR_PERIOD_WINDOW_CLOSED';
   end if;
   v_official:=v_fy.data->>'endDate';
 elsif public.finora_jalali_key(v_official)<public.finora_jalali_key(v_fy.data->>'startDate') then
   raise exception 'FINORA_DATE_OUT_OF_PERIOD';
 end if;
 if v_fy.data->>'status' is distinct from 'open' then raise exception 'FINORA_FISCAL_YEAR_LOCKED'; end if;
 new.data:=new.data||jsonb_build_object('date',v_official,'officialDate',v_official,
   'issueDate',v_issue,'originalDate',v_issue,'originalFiscalYearId',v_fiscal,'finalFiscalYearId',v_fiscal);
 return new;
end $guard$;
comment on function public.finora_official_date_guard() is
 'Universal server-derived fiscal-date gate for manual and source-event voucher finalization.';
-- Trigger-only SECURITY DEFINER function; no client role needs direct EXECUTE.
revoke all on function public.finora_official_date_guard() from public, anon, authenticated, service_role;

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

  -- سندهای منبع باید از دروازهٔ همان ماژول عبور کنند؛ این RPC وضعیت سند
  -- دفتر را تغییر می‌دهد و نباید invoice/payment/cheque را نیمه‌قطعی رها کند.
  if v_rec.source_type not in ('manual','reversal')
     or (v_rec.source_type='manual' and v_rec.source_id<>'') then
    raise exception 'FINORA_SOURCE_WORKFLOW_USE_ORIGIN';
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

comment on function public.finora_voucher_transition(text,text,text) is
  'دروازهٔ گردش سروری با تاریخ رسمی سرورمحور، مهلت مالکانه، SoD و تراز آرتیکل‌ها.';

