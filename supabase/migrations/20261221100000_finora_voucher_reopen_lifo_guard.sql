-- Wave zero: LIFO-safe voucher reopen with a shared final-number row lock.
-- Candidate-only. The operational database remains read-only.
create or replace function public.finora_guard_posted_journal()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog
as $fn$
declare
  old_status text := old.data->>'status';
  new_status text;
  v_reopen_token text := pg_catalog.current_setting('finora.voucher_reopen',true);
  v_trusted_reopen boolean := current_user in ('postgres','supabase_admin','supabase_migrations_admin')
    and (
      v_reopen_token = 'single:' || old.id || ':' || coalesce(auth.uid()::text,'')
      or v_reopen_token = 'bulk:' || old.organization_id::text || ':' || coalesce(auth.uid()::text,'')
    );
  v_reopen_keys text[] := array[
    'status','finalNumber','postedAt','postedBy','reviewedBy','finalizedBy',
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
  if old_status='posted' and new_status='reversed'
     and (old.data - array['status','reversalVoucherId','reversedAt']) =
         (new.data - array['status','reversalVoucherId','reversedAt'])
     and coalesce(new.data->>'reversalVoucherId','') <> '' then
    return new;
  end if;

  -- Only owner-guarded SECURITY DEFINER reopen RPCs may cross posted -> draft.
  -- A user-set GUC alone is insufficient: current_user must be a trusted DB owner.
  if v_trusted_reopen
     and new_status='draft'
     and nullif(old.data->>'finalNumber','') is not null
     and nullif(new.data->>'finalNumber','') is null
     and (old.data - v_reopen_keys) is not distinct from (new.data - v_reopen_keys) then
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
  if v_rec.final_number !~ '^[0-9]+

  update public.records
     set data=(data-'finalNumber'-'postedAt'-'postedBy'-'reviewedBy'-'finalizedBy')
       || jsonb_build_object('status','draft','returnedToDraftAt',now(),
          'returnedToDraftBy',v_uid,'statusChangedAt',now())
   where collection='journalVouchers' and id=p_voucher_id
     and owner_id=v_rec.row_owner and organization_id=v_rec.org;
  get diagnostics v_rows=row_count;
  if v_rows<>1 then raise exception 'FINORA_VOUCHER_VERSION_CONFLICT'; end if;
  perform pg_catalog.set_config('finora.voucher_reopen',coalesce(v_prev_reopen,''),true);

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
end $$; then
    raise exception 'FINORA_FINAL_NUMBER_NOT_LATEST';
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
     and nullif(r.data->>'finalNumber','') ~ '^[0-9]+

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
end $$;;

  if v_counter is null or v_max_final is null
     or v_counter<>v_max_final or v_rec.final_number::integer<>v_counter then
    raise exception 'FINORA_FINAL_NUMBER_NOT_LATEST';
  end if;

  v_snapshot := public.finora_voucher_snapshot(p_voucher_id,v_rec.org,v_rec.row_owner);

  update public.finora_voucher_counters
     set last_value=v_counter-1,updated_at=now()
   where owner_id=v_rec.row_owner and company_id=v_rec.company
     and fiscal_year=v_rec.fiscal_year and kind='final' and last_value=v_counter;
  get diagnostics v_counter_rows=row_count;
  if v_counter_rows<>1 then raise exception 'FINORA_COUNTER_VERSION_CONFLICT'; end if;

  v_prev_reopen := pg_catalog.current_setting('finora.voucher_reopen',true);
  perform pg_catalog.set_config('finora.voucher_reopen','single:' || p_voucher_id || ':' || v_uid::text,true);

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
  v_prev_reopen text;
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

  v_prev_reopen := pg_catalog.current_setting('finora.voucher_reopen',true);
  perform pg_catalog.set_config('finora.voucher_reopen','bulk:' || p_organization::text || ':' || v_uid::text,true);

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

  perform pg_catalog.set_config('finora.voucher_reopen',coalesce(v_prev_reopen,''),true);

  return jsonb_build_object('dryRun', false, 'applied', true,
    'converted', v_total, 'sourcesReset', v_sources, 'sourcesSkipped', v_skipped,
    'chequesLeftAsIs', v_cheques, 'linksCleared', v_links, 'companies', v_companies);
end $$;
