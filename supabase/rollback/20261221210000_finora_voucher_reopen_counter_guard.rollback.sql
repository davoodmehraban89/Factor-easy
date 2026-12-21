-- Restore the pre-wave-zero reopen behavior exactly.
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
  if new.data = old.data then return new; end if;
  raise exception 'posted/reversed journal voucher is immutable';
end $$;

drop trigger if exists trg_finora_guard_posted_journal on public.records;
create trigger trg_finora_guard_posted_journal
before update or delete on public.records
for each row execute function public.finora_guard_posted_journal();

create or replace function public.finora_guard_posted_journal_children()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare vid text; parent_status text;
begin
  if old.collection not in ('journalLines','journalLineDimensions') then return case when tg_op='DELETE' then old else new end; end if;
  vid := old.data->>'voucherId';
  select r.data->>'status' into parent_status
  from public.records r
  where r.owner_id=old.owner_id and r.collection='journalVouchers' and r.id=vid;
  if parent_status in ('posted','reversed') then raise exception 'posted/reversed journal lines are immutable'; end if;
  return case when tg_op='DELETE' then old else new end;
end $$;

drop trigger if exists trg_finora_guard_posted_journal_children on public.records;
create trigger trg_finora_guard_posted_journal_children
before update or delete on public.records
for each row execute function public.finora_guard_posted_journal_children();

create unique index if not exists ux_finora_journal_number
on public.records(owner_id,(data->>'companyId'),(data->>'fiscalYearId'),(data->>'number'))
where collection='journalVouchers' and data->>'status' in ('posted','reversed');

create unique index if not exists ux_finora_journal_source_version
on public.records(owner_id,(data->>'companyId'),(data->>'sourceType'),(data->>'sourceId'),((coalesce(data->>'sourceVersion','1'))::integer))
where collection='journalVouchers' and data->>'status' in ('posted','reversed') and coalesce(data->>'sourceId','') <> '';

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


commit;
