-- Real PostgreSQL acceptance test for single-voucher reopen ordering.
-- Runs only after the full migration chain in a disposable CI database.
-- The surrounding transaction is rolled back; no operational rows are touched.
begin;
grant select on public.records, public.finora_voucher_events to authenticated;
-- Fault injection is transaction-local and only for the negative test cases.
-- No operational triggers or authorization rules are disabled by this test.
create function pg_temp.finora_test_cancel_write() returns trigger
language plpgsql as $test$ begin return null; end $test$;
do $reopen_sequence$
declare
  v_owner uuid := gen_random_uuid();
  v_reviewer uuid := gen_random_uuid();
  v_finalizer uuid := gen_random_uuid();
  v_owner2 uuid := gen_random_uuid();
  v_org2 uuid;
  v_company2 text := 'REOPEN2-' || replace(gen_random_uuid()::text,'-','');
  v_fiscal2 text := 'FY2-' || replace(gen_random_uuid()::text,'-','');
  v_year2 text;
  v_issue_date2 text;
  v_debit2 text := 'REOPEN2-DR-' || replace(gen_random_uuid()::text,'-','');
  v_credit2 text := 'REOPEN2-CR-' || replace(gen_random_uuid()::text,'-','');
  v_reviewer_member2 uuid;
  v_finalizer_member2 uuid;
  v_owner_member2 uuid;
  v_ids2 text[] := array[]::text[];
  v_id2 text;
  v_ref2 text;
  v_draft2 text;
  v_data2 jsonb;
  v_counter2_before integer;
  v_counter2_after integer;
  v_events2_before integer;
  v_events2_after integer;
  v_duplicate_id text := 'DUPLICATE-CROSS-ORG';
  v_nonowner_delete_id text := 'NONOWNER-DIRECT-DELETE';
  v_duplicate_count integer;
  v_delete_count integer;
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
  v_case text;
  v_expected text;
  v_fault_voucher text;
  v_fault_cheque text := 'REOPEN-FAULT-CHEQUE';
  v_duplicate_cheque text := 'REOPEN-DUPLICATE-CHEQUE';
begin
  insert into auth.users(id,email)
  values(v_owner,v_owner::text||'@example.test'),
        (v_reviewer,v_reviewer::text||'@example.test'),
        (v_finalizer,v_finalizer::text||'@example.test'),
        (v_owner2,v_owner2::text||'@example.test');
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
  -- Repeat the same LIFO sequence in a second organization, company and prior fiscal year.
  select o.id into strict v_org2 from public.organizations o where o.owner_user_id=v_owner2;
  update public.licenses set max_users=10,max_companies=5,status='active',
    modules=array['full_suite'],ends_at=current_date+365
   where organization_id=v_org2;
  insert into public.organization_members(organization_id,user_id)
    values(v_org2,v_reviewer) returning id into v_reviewer_member2;
  insert into public.organization_members(organization_id,user_id)
    values(v_org2,v_finalizer) returning id into v_finalizer_member2;
  insert into public.organization_members(organization_id,user_id)
    values(v_org2,v_owner) returning id into v_owner_member2;
  insert into public.member_module_permissions(organization_id,member_id,module_key,capabilities,scope_type)
    values(v_org2,v_reviewer_member2,'accounting',array['read','review'],'organization'),
          (v_org2,v_finalizer_member2,'accounting',array['read','finalize'],'organization');
  v_year2:=(v_year::integer-1)::text;
  v_issue_date2:=v_year2||'/12/15';
  insert into public.records(owner_id,organization_id,collection,id,data) values
    (v_owner2,v_org2,'companies',v_company2,jsonb_build_object('name','Second org reopen sequence','timezone','Asia/Tehran')),
    (v_owner2,v_org2,'fiscalYears',v_fiscal2,jsonb_build_object('companyId',v_company2,'status','open',
      'startDate',v_year2||'/01/01','endDate',v_year2||'/12/29')),
    (v_owner2,v_org2,'accounts',v_debit2,jsonb_build_object('companyId',v_company2,'code','1101',
      'title','Debit 2','nature','debit','active',true,'postingAllowed',true)),
    (v_owner2,v_org2,'accounts',v_credit2,jsonb_build_object('companyId',v_company2,'code','2101',
      'title','Credit 2','nature','credit','active',true,'postingAllowed',true));

  perform set_config('request.jwt.claim.sub',v_owner2::text,true);
  for v_i in 1..3 loop
    v_id2:='REOPEN2-V-'||v_i||'-'||replace(gen_random_uuid()::text,'-','');
    insert into public.records(owner_id,organization_id,collection,id,data)
    values(v_owner2,v_org2,'journalVouchers',v_id2,jsonb_build_object(
      'id',v_id2,'companyId',v_company2,'fiscalYearId',v_fiscal2,'date',v_issue_date2,
      'issueDate',v_issue_date2,'status','draft','voucherType','manual','sourceType','manual',
      'sourceId','','createdBy',v_owner2,'isAdjustment',true,'adjustmentReason','Second org prior-year sequence',
      'totalDebit',100,'totalCredit',100,'description','Second organization reopen voucher '||v_i));
    insert into public.records(owner_id,organization_id,collection,id,data)
    values
      (v_owner2,v_org2,'journalLines',v_id2||'-D',jsonb_build_object('companyId',v_company2,
        'voucherId',v_id2,'lineNo',1,'accountId',v_debit2,'debit',100,'credit',0)),
      (v_owner2,v_org2,'journalLines',v_id2||'-C',jsonb_build_object('companyId',v_company2,
        'voucherId',v_id2,'lineNo',2,'accountId',v_credit2,'debit',0,'credit',100));
    perform public.finora_voucher_assign_numbers(v_id2);
    v_ids2:=array_append(v_ids2,v_id2);
  end loop;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner2::text,true);
  perform public.finora_test_mode_set(v_org2,v_company2,true,'Second organization disposable prior-year reopen test');
  perform public.finora_set_voucher_grace(v_org2,v_company2,v_fiscal2,current_date+2,'Second organization prior-year acceptance grace');
  for v_i in 1..3 loop
    perform public.finora_voucher_transition(v_ids2[v_i],'submit','Submit second-org adjustment');
    perform set_config('request.jwt.claim.sub',v_reviewer::text,true);
    perform public.finora_voucher_transition(v_ids2[v_i],'review','Review second-org adjustment');
    perform set_config('request.jwt.claim.sub',v_finalizer::text,true);
    perform public.finora_voucher_transition(v_ids2[v_i],'finalize','Finalize second-org adjustment');
    perform set_config('request.jwt.claim.sub',v_owner2::text,true);
  end loop;
  reset role;

  select r.data into strict v_data2 from public.records r where r.owner_id=v_owner2
    and r.organization_id=v_org2 and r.collection='journalVouchers' and r.id=v_ids2[2];
  v_ref2:=v_data2->>'refNumber';
  v_draft2:=v_data2->>'draftNumber';
  select c.last_value into strict v_counter2_before from public.finora_voucher_counters c
   where c.owner_id=v_owner2 and c.company_id=v_company2 and c.fiscal_year=v_fiscal2 and c.kind='final';
  select count(*) into v_events2_before from public.finora_voucher_events e
   where e.owner_id=v_owner2 and e.company_id=v_company2 and e.voucher_id=v_ids2[2];

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner2::text,true);
  begin
    perform public.finora_voucher_return_to_draft(v_ids2[2],'Second-org out-of-order reopen must fail');
    raise exception 'FAIL_EXPECTED: second-org voucher 2 reopened while voucher 3 remained posted';
  exception when others then
    if sqlerrm<>'FINORA_FINAL_NUMBER_NOT_LATEST' then raise; end if;
  end;
  reset role;
  select c.last_value into strict v_counter2_after from public.finora_voucher_counters c
   where c.owner_id=v_owner2 and c.company_id=v_company2 and c.fiscal_year=v_fiscal2 and c.kind='final';
  select count(*) into v_events2_after from public.finora_voucher_events e
   where e.owner_id=v_owner2 and e.company_id=v_company2 and e.voucher_id=v_ids2[2];
  if v_counter2_after<>v_counter2_before or v_events2_after<>v_events2_before then
    raise exception 'FAIL: second-org rejected reopen changed counter or audit';
  end if;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner2::text,true);
  perform public.finora_voucher_return_to_draft(v_ids2[3],'Second-org reopen 3');
  perform public.finora_voucher_return_to_draft(v_ids2[2],'Second-org reopen 2');
  perform public.finora_voucher_transition(v_ids2[2],'submit','Second-org resubmit 2');
  perform set_config('request.jwt.claim.sub',v_reviewer::text,true);
  perform public.finora_voucher_transition(v_ids2[2],'review','Second-org independent re-review 2');
  perform set_config('request.jwt.claim.sub',v_finalizer::text,true);
  perform public.finora_voucher_transition(v_ids2[2],'finalize','Second-org re-finalize 2');
  reset role;
  select r.data into strict v_data2 from public.records r where r.owner_id=v_owner2
    and r.organization_id=v_org2 and r.collection='journalVouchers' and r.id=v_ids2[2];
  select c.last_value into strict v_counter2_after from public.finora_voucher_counters c
   where c.owner_id=v_owner2 and c.company_id=v_company2 and c.fiscal_year=v_fiscal2 and c.kind='final';
  if v_data2->>'status' is distinct from 'posted'
     or v_data2->>'finalNumber' is distinct from '2'
     or v_data2->>'refNumber' is distinct from v_ref2
     or v_data2->>'draftNumber' is distinct from v_draft2
     or v_data2->>'issueDate' is distinct from v_issue_date2
     or v_data2->>'officialDate' is distinct from v_year2||'/12/29'
     or v_counter2_after<>2 then
    raise exception 'FAIL: second-org prior-year sequence did not reuse number 2 or preserve fiscal evidence: %',v_data2;
  end if;
  if (select last_value from public.finora_voucher_counters where owner_id=v_owner
       and company_id=v_company and fiscal_year=v_fiscal and kind='final')<>2 then
    raise exception 'FAIL: second-org sequence modified the first organization counter';
  end if;

  -- Same voucher ID in two accessible organizations must fail closed as ambiguous.
  insert into public.records(owner_id,organization_id,collection,id,data) values
    (v_owner,v_org,'journalVouchers',v_duplicate_id,jsonb_build_object(
      'companyId',v_company,'fiscalYearId',v_fiscal,'status','draft','sourceType','manual','sourceId','')),
    (v_owner2,v_org2,'journalVouchers',v_duplicate_id,jsonb_build_object(
      'companyId',v_company2,'fiscalYearId',v_fiscal2,'status','draft','sourceType','manual','sourceId',''));
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  begin
    perform public.finora_voucher_direct_delete(v_duplicate_id,'Ambiguous duplicate ID must be rejected');
    raise exception 'FAIL_EXPECTED: duplicate voucher ID was deleted across organizations';
  exception when others then
    if sqlerrm<>'FINORA_VOUCHER_ID_AMBIGUOUS' then raise; end if;
  end;
  reset role;
  select count(*) into v_duplicate_count from public.records r
   where r.collection='journalVouchers' and r.id=v_duplicate_id;
  if v_duplicate_count<>2 then raise exception 'FAIL: ambiguous duplicate-ID delete changed rows'; end if;

  insert into public.records(owner_id,organization_id,collection,id,data)
  values(v_owner,v_org,'journalVouchers',v_nonowner_delete_id,jsonb_build_object(
    'companyId',v_company,'fiscalYearId',v_fiscal,'status','draft','sourceType','manual','sourceId','',
    'createdBy',v_owner));
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_finalizer::text,true);
  begin
    perform public.finora_voucher_direct_delete(v_nonowner_delete_id,'Non-owner delete must be rejected');
    raise exception 'FAIL_EXPECTED: non-owner directly deleted a draft voucher';
  exception when others then
    if sqlerrm not like 'FINORA_OWNER_ONLY:%' then raise; end if;
  end;
  reset role;
  select count(*) into v_delete_count from public.records r
   where r.owner_id=v_owner and r.organization_id=v_org
     and r.collection='journalVouchers' and r.id=v_nonowner_delete_id;
  if v_delete_count<>1 then raise exception 'FAIL: non-owner delete changed the voucher row'; end if;



  -- A sole owner of the second organization may delete only its own duplicate ID.
  insert into public.records(owner_id,organization_id,collection,id,data) values
    (v_owner,v_org,'journalLines',v_duplicate_id||'-D',jsonb_build_object(
      'companyId',v_company,'voucherId',v_duplicate_id,'lineNo',1,'accountId',v_debit,'debit',100,'credit',0)),
    (v_owner2,v_org2,'journalLines',v_duplicate_id||'-D',jsonb_build_object(
      'companyId',v_company2,'voucherId',v_duplicate_id,'lineNo',1,'accountId',v_debit2,'debit',100,'credit',0));
  perform set_config('request.jwt.claim.sub',v_owner2::text,true);
  set local role authenticated;
  perform public.finora_voucher_direct_delete(v_duplicate_id,'Delete only the second organization draft');
  reset role;
  if (select count(*) from public.records where organization_id=v_org and
      ((collection='journalVouchers' and id=v_duplicate_id) or (collection='journalLines' and id=v_duplicate_id||'-D')))<>2
     or exists(select from public.records where organization_id=v_org2 and
      ((collection='journalVouchers' and id=v_duplicate_id) or (collection='journalLines' and id=v_duplicate_id||'-D'))) then
    raise exception 'FAIL: scoped deletion affected the wrong organization or left child rows';
  end if;
  raise notice 'PASS: sole accessible organization deletion preserves duplicate ID and child in other organization';

  -- Corrupt only disposable historical fixtures in rolled-back subtransactions.
  -- Each real RPC must report its exact domain error; the exception rolls back
  -- fixture edits and any attempted workflow writes.
  v_fault_voucher:=v_ids[2];
  for v_case,v_expected in select * from (values
    ('scope','FINORA_FINAL_NUMBER_SCOPE_REQUIRED'),
    ('issue','FINORA_VOUCHER_ISSUE_DATE_REQUIRED'),
    ('number','FINORA_FINAL_NUMBER_INVALID'),
    ('counter','FINORA_FINAL_NUMBER_COUNTER_MISSING'),
    ('counter_conflict','FINORA_COUNTER_VERSION_CONFLICT')
  ) as cases(kind,expected) loop
    begin
      if v_case in ('scope','issue','number') then
        set local session_replication_role=replica;
        update public.records r set data=case v_case
          when 'scope' then r.data-'fiscalYearId'
          when 'issue' then r.data-'issueDate'-'originalDate'-'date'
          else r.data||jsonb_build_object('finalNumber','invalid') end
        where r.organization_id=v_org and r.collection='journalVouchers' and r.id=v_fault_voucher;
        set local session_replication_role=origin;
      elsif v_case='counter' then
        delete from public.finora_voucher_counters
         where owner_id=v_owner and company_id=v_company and fiscal_year=v_fiscal and kind='final';
      else
        create trigger finora_test_cancel_counter before update on public.finora_voucher_counters
          for each row execute function pg_temp.finora_test_cancel_write();
      end if;
      perform set_config('request.jwt.claim.sub',v_owner::text,true);
      set local role authenticated;
      perform public.finora_voucher_return_to_draft(v_fault_voucher,'Negative reopen probe');
      raise exception 'FAIL_EXPECTED: reopen accepted fault %',v_case;
    exception when others then
      if sqlerrm<>v_expected then raise exception 'FAIL: expected %, got %',v_expected,sqlerrm; end if;
    end;
    reset role;
    raise notice 'PASS: reopen rejected %',v_expected;
  end loop;
  if (select last_value from public.finora_voucher_counters where owner_id=v_owner
      and company_id=v_company and fiscal_year=v_fiscal and kind='final')<>2 then
    raise exception 'FAIL: fault injection altered final counter';
  end if;

  -- Duplicate cheque IDs in two accessible tenants are ambiguous.
  insert into public.records(owner_id,organization_id,collection,id,data) values
    (v_owner,v_org,'cheques',v_duplicate_cheque,jsonb_build_object(
      'companyId',v_company,'status','registered','direction','received','amount',100)),
    (v_owner2,v_org2,'cheques',v_duplicate_cheque,jsonb_build_object(
      'companyId',v_company2,'status','registered','direction','received','amount',100));
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  begin
    perform public.finora_cheque_transition(v_duplicate_cheque,'deposited',null);
    raise exception 'FAIL_EXPECTED: ambiguous cheque transitioned';
  exception when others then
    if sqlerrm<>'FINORA_CHEQUE_ID_AMBIGUOUS' then raise; end if;
  end;
  reset role;
  -- Seed a linked historical source fixture; invoke real guard as authenticated.
  insert into public.records(owner_id,organization_id,collection,id,data) values
    (v_owner,v_org,'cheques',v_fault_cheque,jsonb_build_object(
      'companyId',v_company,'status','registered','direction','received','amount',100,
      'journalVoucherId',v_fault_voucher));
  grant update on public.records to authenticated;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  begin
    perform set_config('finora.cheque_source_mutation','transition',true);
    update public.records set data=data||jsonb_build_object('amount',200)
      where organization_id=v_org and collection='cheques' and id=v_fault_cheque;
    raise exception 'FAIL_EXPECTED: linked source amount changed';
  exception when others then
    if sqlerrm<>'FINORA_CHEQUE_SOURCE_LINKED' then raise; end if;
  end;
  reset role;
  -- A suppressed source update must roll back the event insertion.
  begin
    create trigger finora_test_cancel_cheque before update on public.records
      for each row when (old.collection='cheques')
      execute function pg_temp.finora_test_cancel_write();
    set local role authenticated;
    perform set_config('request.jwt.claim.sub',v_owner::text,true);
    perform public.finora_cheque_transition(v_fault_cheque,'deposited',null);
    raise exception 'FAIL_EXPECTED: cheque transition accepted a missing update';
  exception when others then
    if sqlerrm<>'FINORA_CHEQUE_VERSION_CONFLICT' then raise; end if;
  end;
  reset role;
  if exists(select from public.finora_cheque_events where cheque_id=v_fault_cheque)
     or (select data->>'status' from public.records where organization_id=v_org
         and collection='cheques' and id=v_fault_cheque)<>'registered' then
    raise exception 'FAIL: rejected cheque transition left a partial event or source change';
  end if;
  raise notice 'PASS: ambiguous cheque, linked source mutation and version conflict fail closed';

  raise notice 'PASS: LIFO reopen, counter lock, re-finalization number 2, immutable ref/draft and audit';
  raise notice 'PASS: second organization/company/prior year LIFO and fiscal grace are isolated';
  raise notice 'PASS: duplicate cross-organization voucher ID is ambiguous and non-owner delete is rejected';
end
$reopen_sequence$;
rollback;
