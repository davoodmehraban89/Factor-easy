-- Real PostgreSQL acceptance test for single-voucher reopen ordering.
-- Runs only after the full migration chain in a disposable CI database.
-- The surrounding transaction is rolled back; no operational rows are touched.
begin;
grant select on public.records, public.finora_voucher_events to authenticated;
do $reopen_sequence$
declare
  v_owner uuid := gen_random_uuid();
  v_reviewer uuid := gen_random_uuid();
  v_finalizer uuid := gen_random_uuid();
  v_org uuid;
  v_company text := 'REOPEN-' || replace(gen_random_uuid()::text,'-','');
  v_fiscal text := 'FY-' || replace(gen_random_uuid()::text,'-','');
  v_debit text := 'REOPEN-DR-' || replace(gen_random_uuid()::text,'-','');
  v_credit text := 'REOPEN-CR-' || replace(gen_random_uuid()::text,'-','');
  v_year text := left(public.finora_jalali_date(current_date),4);
  v_issue_date text := public.finora_jalali_date(current_date);
  v_reviewer_member uuid;
  v_finalizer_member uuid;
  v_ids text[] := array[]::text[];
  v_id text;
  v_data jsonb;
  v_counter_before integer;
  v_counter_after integer;
  v_debit_before numeric;
  v_credit_before numeric;
  v_debit_after numeric;
  v_credit_after numeric;
  v_events_before integer;
  v_events_after integer;
  v_ref text;
  v_draft text;
  v_final text;
  v_i integer;
begin
  insert into auth.users(id,email)
  values(v_owner,v_owner::text||'@example.test'),
        (v_reviewer,v_reviewer::text||'@example.test'),
        (v_finalizer,v_finalizer::text||'@example.test');
  select o.id into strict v_org from public.organizations o where o.owner_user_id=v_owner;
  update public.licenses set max_users=10,max_companies=5,status='active',
    modules=array['full_suite'],ends_at=current_date+365
   where organization_id=v_org;
  insert into public.organization_members(organization_id,user_id)
    values(v_org,v_reviewer) returning id into v_reviewer_member;
  insert into public.organization_members(organization_id,user_id)
    values(v_org,v_finalizer) returning id into v_finalizer_member;
  insert into public.member_module_permissions(organization_id,member_id,module_key,capabilities,scope_type)
    values(v_org,v_reviewer_member,'accounting',array['read','review'],'organization'),
          (v_org,v_finalizer_member,'accounting',array['read','finalize'],'organization');

  insert into public.records(owner_id,organization_id,collection,id,data) values
    (v_owner,v_org,'companies',v_company,jsonb_build_object('name','Reopen sequence','timezone','Asia/Tehran')),
    (v_owner,v_org,'fiscalYears',v_fiscal,jsonb_build_object('companyId',v_company,'status','open',
      'startDate',v_year||'/01/01','endDate',v_year||'/12/29')),
    (v_owner,v_org,'accounts',v_debit,jsonb_build_object('companyId',v_company,'code','1101',
      'title','Debit','nature','debit','active',true,'postingAllowed',true)),
    (v_owner,v_org,'accounts',v_credit,jsonb_build_object('companyId',v_company,'code','2101',
      'title','Credit','nature','credit','active',true,'postingAllowed',true));

  -- Seed fixture rows as the disposable database owner; the owner claim is still
  -- supplied because the number allocator validates auth.uid().
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  for v_i in 1..3 loop
    v_id := 'REOPEN-V-'||v_i||'-'||replace(gen_random_uuid()::text,'-','');
    insert into public.records(owner_id,organization_id,collection,id,data)
    values(v_owner,v_org,'journalVouchers',v_id,jsonb_build_object(
      'id',v_id,'companyId',v_company,'fiscalYearId',v_fiscal,'date',v_issue_date,
      'issueDate',v_issue_date,'status','draft','voucherType','manual','sourceType','manual',
      'sourceId','','createdBy',v_owner,'totalDebit',100,'totalCredit',100,
      'description','Reopen sequence voucher '||v_i));
    insert into public.records(owner_id,organization_id,collection,id,data)
    values
      (v_owner,v_org,'journalLines',v_id||'-D',jsonb_build_object('companyId',v_company,
        'voucherId',v_id,'lineNo',1,'accountId',v_debit,'debit',100,'credit',0)),
      (v_owner,v_org,'journalLines',v_id||'-C',jsonb_build_object('companyId',v_company,
        'voucherId',v_id,'lineNo',2,'accountId',v_credit,'debit',0,'credit',100));
    -- Fixture numbering is seeded with the owner claim before switching to the
    -- authenticated role; all state transitions below use the real RPC gates.
    perform public.finora_voucher_assign_numbers(v_id);
    v_ids:=array_append(v_ids,v_id);
  end loop;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  set local role authenticated;
  perform public.finora_test_mode_set(v_org,v_company,true,'Disposable reopen sequence acceptance test');
  for v_i in 1..3 loop
    perform public.finora_voucher_transition(v_ids[v_i],'submit','Submit sequence fixture');
    perform set_config('request.jwt.claim.sub',v_reviewer::text,true);
    perform public.finora_voucher_transition(v_ids[v_i],'review','Review sequence fixture');
    perform set_config('request.jwt.claim.sub',v_finalizer::text,true);
    perform public.finora_voucher_transition(v_ids[v_i],'finalize','Finalize sequence fixture');
    perform set_config('request.jwt.claim.sub',v_owner::text,true);
  end loop;
  reset role;
  if (select array_agg(r.data->>'finalNumber' order by (r.data->>'finalNumber')::integer)
        from public.records r where r.owner_id=v_owner and r.organization_id=v_org
          and r.collection='journalVouchers' and r.id=any(v_ids))
     is distinct from array['1','2','3']::text[] then
    raise exception 'FAIL: fixture did not receive final numbers 1,2,3';
  end if;
  select r.data into strict v_data from public.records r
   where r.owner_id=v_owner and r.organization_id=v_org
     and r.collection='journalVouchers' and r.id=v_ids[2];
  v_ref:=v_data->>'refNumber';
  v_draft:=v_data->>'draftNumber';
  v_final:=v_data->>'finalNumber';
  select c.last_value into strict v_counter_before from public.finora_voucher_counters c
   where c.owner_id=v_owner and c.company_id=v_company and c.fiscal_year=v_fiscal and c.kind='final';
  select coalesce(sum(t.debit),0),coalesce(sum(t.credit),0)
    into v_debit_before,v_credit_before from public.finora_trial_balance(v_company,v_issue_date) t;
  select count(*) into v_events_before from public.finora_voucher_events e
   where e.owner_id=v_owner and e.company_id=v_company and e.voucher_id=v_ids[2];

  -- Authenticated owner request: number 2 must not reopen while number 3 is posted.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  begin
    perform public.finora_voucher_return_to_draft(v_ids[2],'Out-of-order reopen must be rejected');
    raise exception 'FAIL_EXPECTED: voucher 2 reopened while voucher 3 remained posted';
  exception when others then
    if sqlerrm <> 'FINORA_FINAL_NUMBER_NOT_LATEST' then raise; end if;
  end;

  reset role;
  select r.data into strict v_data from public.records r
   where r.owner_id=v_owner and r.organization_id=v_org
     and r.collection='journalVouchers' and r.id=v_ids[2];
  select c.last_value into strict v_counter_after from public.finora_voucher_counters c
   where c.owner_id=v_owner and c.company_id=v_company and c.fiscal_year=v_fiscal and c.kind='final';
  select coalesce(sum(t.debit),0),coalesce(sum(t.credit),0)
    into v_debit_after,v_credit_after from public.finora_trial_balance(v_company,v_issue_date) t;
  select count(*) into v_events_after from public.finora_voucher_events e
   where e.owner_id=v_owner and e.company_id=v_company and e.voucher_id=v_ids[2];
  if v_data->>'status' is distinct from 'posted'
     or v_data->>'finalNumber' is distinct from v_final
     or v_data->>'refNumber' is distinct from v_ref
     or v_data->>'draftNumber' is distinct from v_draft
     or v_counter_after is distinct from v_counter_before
     or row(v_debit_after,v_credit_after) is distinct from row(v_debit_before,v_credit_before)
     or v_events_after is distinct from v_events_before then
    raise exception 'FAIL: rejected out-of-order reopen changed voucher/counter/ledger/audit';
  end if;

  -- Correct LIFO sequence: reopen 3, then 2. The counter must return to 1.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform public.finora_voucher_return_to_draft(v_ids[3],'Reopen latest final voucher');
  perform public.finora_voucher_return_to_draft(v_ids[2],'Reopen previous final voucher');
  perform public.finora_voucher_transition(v_ids[2],'submit','Resubmit reopened voucher 2');
  perform set_config('request.jwt.claim.sub',v_reviewer::text,true);
  perform public.finora_voucher_transition(v_ids[2],'review','Independent re-review voucher 2');
  perform set_config('request.jwt.claim.sub',v_finalizer::text,true);
  perform public.finora_voucher_transition(v_ids[2],'finalize','Re-finalize voucher 2');
  reset role;

  select r.data into strict v_data from public.records r
   where r.owner_id=v_owner and r.organization_id=v_org
     and r.collection='journalVouchers' and r.id=v_ids[2];
  select c.last_value into strict v_counter_after from public.finora_voucher_counters c
   where c.owner_id=v_owner and c.company_id=v_company and c.fiscal_year=v_fiscal and c.kind='final';
  if v_data->>'status' is distinct from 'posted'
     or v_data->>'finalNumber' is distinct from '2'
     or v_data->>'refNumber' is distinct from v_ref
     or v_data->>'draftNumber' is distinct from v_draft
     or v_counter_after is distinct from 2 then
    raise exception 'FAIL: re-finalization did not reuse number 2 and preserve ref/draft: %, counter=%',
      v_data,v_counter_after;
  end if;
  if not exists(select from public.finora_voucher_events e where e.owner_id=v_owner
      and e.company_id=v_company and e.voucher_id=v_ids[2] and e.action='finalize'
      and e.to_status='posted') then
    raise exception 'FAIL: finalization audit was not retained';
  end if;
  raise notice 'PASS: LIFO reopen, counter lock, re-finalization number 2, immutable ref/draft and audit';
end
$reopen_sequence$;
rollback;
