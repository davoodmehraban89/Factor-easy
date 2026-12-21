-- Baseline acceptance test for reopening posted vouchers in reverse final-number order.
-- Runs on the complete migration chain in a disposable PostgreSQL database.
-- The surrounding transaction is rolled back; no operational rows are touched.
begin;
do $reopen_sequence$
declare
  owner_id uuid := gen_random_uuid();
  reviewer_id uuid := gen_random_uuid();
  finalizer_id uuid := gen_random_uuid();
  org_id uuid := gen_random_uuid();
  company_id text := 'REOPEN-' || replace(gen_random_uuid()::text,'-','');
  fiscal_id text := 'FY-' || replace(gen_random_uuid()::text,'-','');
  debit_id text := 'REOPEN-DR-' || replace(gen_random_uuid()::text,'-','');
  credit_id text := 'REOPEN-CR-' || replace(gen_random_uuid()::text,'-','');
  jalali_today text := public.finora_jalali_date(current_date);
  fiscal_year text := left(public.finora_jalali_date(current_date),4);
  issue_date text := public.finora_jalali_date(current_date);
  member_owner uuid;
  member_reviewer uuid;
  member_finalizer uuid;
  created jsonb;
  voucher_ids text[] := array[]::text[];
  voucher_data jsonb;
  counter_before integer;
  counter_after integer;
  trial_debit_before numeric;
  trial_credit_before numeric;
  trial_debit_after numeric;
  trial_credit_after numeric;
  event_count_before integer;
  event_count_after integer;
  ref_before text;
  draft_before text;
  final_before text;
  i integer;
begin
  insert into auth.users(id,email,raw_user_meta_data)
  values
    (owner_id,'reopen_owner_'||left(replace(owner_id::text,'-',''),12)||'@example.test',
      jsonb_build_object('username','reopen_owner_'||left(replace(owner_id::text,'-',''),12))),
    (reviewer_id,'reopen_reviewer_'||left(replace(reviewer_id::text,'-',''),12)||'@example.test',
      jsonb_build_object('username','reopen_reviewer_'||left(replace(reviewer_id::text,'-',''),12))),
    (finalizer_id,'reopen_finalizer_'||left(replace(finalizer_id::text,'-',''),12)||'@example.test',
      jsonb_build_object('username','reopen_finalizer_'||left(replace(finalizer_id::text,'-',''),12)))
  on conflict (id) do nothing;

  insert into public.organizations(id,name,status,owner_user_id)
  values(org_id,'Voucher reopen sequence fixture','active',owner_id);
  insert into public.organization_members(organization_id,user_id,status,is_owner)
  values(org_id,owner_id,'active',true) returning id into member_owner;
  insert into public.organization_members(organization_id,user_id,status,is_owner)
  values(org_id,reviewer_id,'active',false) returning id into member_reviewer;
  insert into public.organization_members(organization_id,user_id,status,is_owner)
  values(org_id,finalizer_id,'active',false) returning id into member_finalizer;

  update public.licenses set organization_id=org_id,max_users=10,max_companies=5,
    status='active',modules=array['full_suite'],ends_at=current_date+365
   where user_id in (owner_id,reviewer_id,finalizer_id);

  insert into public.member_module_permissions(organization_id,member_id,module_key,capabilities,scope_type)
  values
    (org_id,member_owner,'accounting',array['create','read','edit','delete','configure','review','finalize'],'organization'),
    (org_id,member_reviewer,'accounting',array['read','review'],'organization'),
    (org_id,member_finalizer,'accounting',array['read','finalize'],'organization');

  insert into public.records(owner_id,organization_id,collection,id,data)
  values
    (owner_id,org_id,'companies',company_id,jsonb_build_object('name','Reopen sequence','timezone','Asia/Tehran')),
    (owner_id,org_id,'fiscalYears',fiscal_id,jsonb_build_object('companyId',company_id,'status','open',
      'startDate',fiscal_year||'/01/01','endDate',fiscal_year||'/12/29')),
    (owner_id,org_id,'accounts',debit_id,jsonb_build_object('companyId',company_id,'code','1101',
      'title','Debit','nature','debit','active',true,'postingAllowed',true)),
    (owner_id,org_id,'accounts',credit_id,jsonb_build_object('companyId',company_id,'code','2101',
      'title','Credit','nature','credit','active',true,'postingAllowed',true));

  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  set local role authenticated;
  perform public.finora_test_mode_set(company_id,true,'Disposable reopen sequence acceptance test');

  -- Create and finalize three real manual vouchers through the production RPCs.
  for i in 1..3 loop
    created := public.finora_post_event(jsonb_build_object(
      'companyId',company_id,'fiscalYearId',fiscal_id,'date',issue_date,
      'description','Reopen sequence voucher '||i,'reference','REOPEN-'||i,
      'sourceType','manual','sourceId','','sourceVersion',1,
      'postingKind','manual','voucherType','manual','mode','draft',
      'lines',jsonb_build_array(
        jsonb_build_object('accountId',debit_id,'debit',100,'credit',0,'description','debit'),
        jsonb_build_object('accountId',credit_id,'debit',0,'credit',100,'description','credit')
      )
    ));
    if coalesce(created->>'voucherId','')='' then
      raise exception 'FAIL: draft creation returned no voucher id: %',created;
    end if;
    voucher_ids := array_append(voucher_ids,created->>'voucherId');
    perform public.finora_voucher_transition(created->>'voucherId','submit','Submit sequence fixture');
    perform set_config('request.jwt.claim.sub',reviewer_id::text,true);
    perform public.finora_voucher_transition(created->>'voucherId','review','Review sequence fixture');
    perform set_config('request.jwt.claim.sub',finalizer_id::text,true);
    perform public.finora_voucher_transition(created->>'voucherId','finalize','Finalize sequence fixture');
    perform set_config('request.jwt.claim.sub',owner_id::text,true);
  end loop;

  if (select array_agg(data->>'finalNumber' order by data->>'finalNumber')
        from public.records where owner_id=owner_id and organization_id=org_id
          and collection='journalVouchers' and id=any(voucher_ids))
     is distinct from array['1','2','3']::text[] then
    raise exception 'FAIL: fixture did not receive final numbers 1,2,3';
  end if;

  select data into strict voucher_data from public.records
   where owner_id=owner_id and organization_id=org_id
     and collection='journalVouchers' and id=voucher_ids[2];
  ref_before:=voucher_data->>'refNumber';
  draft_before:=voucher_data->>'draftNumber';
  final_before:=voucher_data->>'finalNumber';
  select last_value into strict counter_before from public.finora_voucher_counters
   where owner_id=owner_id and company_id=company_id and fiscal_year=fiscal_id and kind='final';
  select coalesce(sum(debit),0),coalesce(sum(credit),0)
    into trial_debit_before,trial_credit_before
    from public.finora_trial_balance(company_id,issue_date);
  select count(*) into event_count_before from public.finora_voucher_events
   where owner_id=owner_id and company_id=company_id and voucher_id=voucher_ids[2];

  -- This must fail: final number 3 is still posted, so voucher 2 is not the tail.
  begin
    perform public.finora_voucher_return_to_draft(voucher_ids[2],'Out-of-order reopen must be rejected');
    raise exception 'FAIL_EXPECTED: voucher 2 reopened while voucher 3 remained posted';
  exception when others then
    if sqlerrm <> 'FINORA_FINAL_NUMBER_NOT_LATEST' then raise; end if;
  end;

  select data into strict voucher_data from public.records
   where owner_id=owner_id and organization_id=org_id
     and collection='journalVouchers' and id=voucher_ids[2];
  select last_value into strict counter_after from public.finora_voucher_counters
   where owner_id=owner_id and company_id=company_id and fiscal_year=fiscal_id and kind='final';
  select coalesce(sum(debit),0),coalesce(sum(credit),0)
    into trial_debit_after,trial_credit_after
    from public.finora_trial_balance(company_id,issue_date);
  select count(*) into event_count_after from public.finora_voucher_events
   where owner_id=owner_id and company_id=company_id and voucher_id=voucher_ids[2];

  if voucher_data->>'status' is distinct from 'posted'
     or voucher_data->>'finalNumber' is distinct from final_before
     or voucher_data->>'refNumber' is distinct from ref_before
     or voucher_data->>'draftNumber' is distinct from draft_before
     or counter_after is distinct from counter_before
     or row(trial_debit_after,trial_credit_after) is distinct from row(trial_debit_before,trial_credit_before)
     or event_count_after is distinct from event_count_before then
    raise exception 'FAIL: rejected out-of-order reopen changed voucher/counter/ledger/audit';
  end if;

  raise notice 'PASS: out-of-order reopen rejected without changing voucher, numbers, counter, ledger or audit';
end
$reopen_sequence$;
rollback;
