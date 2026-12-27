-- Exact rollback for 20261221100000_finora_voucher_reopen_lifo_guard.sql.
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

-- Restore pre-LIFO documentation; the posted-journal guard had no comment before this migration.
comment on function public.finora_guard_posted_journal() is null;
comment on function public.finora_voucher_return_to_draft(text,text) is 'بازگشایی آزمایشی فقط توسط مالک فعال؛ سند برگشت فقط در بازگشایی سازمانی همراه سند اصل.';
