-- Run after the full migration chain in a disposable PostgreSQL database.
-- The signed-in actors use the authenticated role and the installed RPCs,
-- guards, reports and audit tables. All fixtures and transitions roll back.
begin;
-- Supabase grants API roles SELECT on public tables by default. The vanilla
-- PostgreSQL migration harness creates the role, but omits this platform grant.
grant select on public.records, public.finora_voucher_events to authenticated;
do $test$
declare
  preparer uuid := gen_random_uuid();
  reviewer uuid := gen_random_uuid();
  finalizer uuid := gen_random_uuid();
  org uuid;
  reviewer_member uuid;
  finalizer_member uuid;
  company text := 'test-company-' || gen_random_uuid();
  fiscal text := gen_random_uuid()::text;
  retired_company text := 'test-retired-company-' || gen_random_uuid();
  retired_fiscal text := gen_random_uuid()::text;
  retired_history_count integer;
  voucher text := 'test-voucher-' || gen_random_uuid();
  debit_account text := 'test-debit-' || gen_random_uuid();
  credit_account text := 'test-credit-' || gen_random_uuid();
  prior_year text := (left(public.finora_jalali_date(current_date),4)::int - 1)::text;
  period_end text := prior_year || '/09/30';
  issue_date text := prior_year || '/07/14';
  decision jsonb;
  candidate_data jsonb;
  events int;
  report_debit numeric;
  report_credit numeric;
  candidate text;
  variant int;
  reopen_final_number text;
  reopen_ref_number text;
  reopen_draft_number text;
  reopen_old_finalize_at text;
  reopen_finalize_count int;
  reopen_counter_after int;
  reopen_data jsonb;
  other_owner uuid;
  other_org uuid;
  other_member uuid;
  other_reviewer_member uuid;
  other_voucher text;
  other_issue_date text;
  other_start_date text;
  other_debit_account text := 'test-debit-other-' || gen_random_uuid();
  other_credit_account text := 'test-credit-other-' || gen_random_uuid();
  scope_counter_before bigint;
  scope_counter_after bigint;
  scope_events_before bigint;
  scope_events_after bigint;
  scope_posted_before bigint;
  scope_posted_after bigint;
  scope_status_after text;
  scope_outside_status_after text;
  scope_guard_raised boolean := false;
  reversal_company text := 'test-reversal-company-' || gen_random_uuid();
  reversal_fiscal text := gen_random_uuid()::text;
  reversal_original text := 'test-reversal-original-' || gen_random_uuid();
  reversal_debit_account text := 'test-reversal-debit-' || gen_random_uuid();
  reversal_credit_account text := 'test-reversal-credit-' || gen_random_uuid();
  reversal_id text;
  reversal_issue_date text;
  reversal_start_date text;
  reversal_action jsonb;
  reversal_reopen jsonb;
  reversal_original_data jsonb;
  reversal_data jsonb;
  reversal_draft_before bigint := 0;
  reversal_draft_after bigint := 0;
  reversal_ref_before bigint := 0;
  reversal_ref_after bigint := 0;
  reversal_final_after bigint := 0;
  reversal_reopen_events bigint := 0;
  fake_reversal_id text := 'JVRFAKE'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12));
  direct_guard_blocked boolean := false;
begin
  if not exists(select 1 from pg_constraint
      where conrelid='private.finora_company_year_grace'::regclass
        and conname='finora_company_year_grace_organization_fk'
        and contype='f' and convalidated) then
    raise exception 'FAIL: grace ledger organization FK is missing or unvalidated';
  end if;
  if has_table_privilege('anon','private.finora_company_year_grace','INSERT')
     or has_table_privilege('authenticated','private.finora_company_year_grace','INSERT') then
    raise exception 'FAIL: API roles can write the immutable grace ledger directly';
  end if;
  if has_function_privilege('anon','public.finora_set_voucher_grace(uuid,text,text,date,text)','EXECUTE')
     or not has_function_privilege('authenticated','public.finora_set_voucher_grace(uuid,text,text,date,text)','EXECUTE')
     or has_function_privilege('anon','public.finora_list_voucher_grace(uuid,text,text)','EXECUTE')
     or not has_function_privilege('authenticated','public.finora_list_voucher_grace(uuid,text,text)','EXECUTE') then
    raise exception 'FAIL: fiscal grace RPC ACL is not least-privilege';
  end if;
  insert into auth.users(id,email)
  select actor, actor || '@example.test' from unnest(array[preparer,reviewer,finalizer]) actor;
  select id into strict org from public.organizations where owner_user_id=preparer;
  update public.licenses set max_users=10,max_companies=5,status='active',modules=array['full_suite'],
    ends_at=current_date+365 where organization_id=org;
  insert into public.organization_members(organization_id,user_id) values(org,reviewer) returning id into reviewer_member;
  insert into public.organization_members(organization_id,user_id) values(org,finalizer) returning id into finalizer_member;
  insert into public.member_module_permissions(organization_id,member_id,module_key,capabilities,scope_type)
    values(org,reviewer_member,'accounting',array['read','review'],'organization'),
          (org,finalizer_member,'accounting',array['read','finalize'],'organization');
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  insert into public.records(owner_id,organization_id,collection,id,data) values
    (preparer,org,'companies',company,jsonb_build_object('name','Fiscal integration fixture','timezone','Asia/Tehran')),
    (preparer,org,'fiscalYears',fiscal,jsonb_build_object('companyId',company,'status','open',
      'startDate',prior_year||'/01/01','endDate',period_end)),
    (preparer,org,'accounts',debit_account,jsonb_build_object('companyId',company,'code','1101','title','Debit','nature','debit')),
    (preparer,org,'accounts',credit_account,jsonb_build_object('companyId',company,'code','2101','title','Credit','nature','credit')),
    (preparer,org,'journalVouchers',voucher,jsonb_build_object('id',voucher,'companyId',company,
      'date',issue_date,'fiscalYearId',fiscal,'status','draft','voucherType','manual','createdBy',preparer,
      'totalDebit',137,'totalCredit',137,'description','Prior fiscal year')),
    (preparer,org,'journalLines',voucher||'-debit',jsonb_build_object('companyId',company,'voucherId',voucher,
      'lineNo',1,'accountId',debit_account,'debit',137,'credit',0)),
    (preparer,org,'journalLines',voucher||'-credit',jsonb_build_object('companyId',company,'voucherId',voucher,
      'lineNo',2,'accountId',credit_account,'debit',0,'credit',137));

  set local role authenticated;
  perform public.finora_voucher_transition(voucher,'submit','Submitted fiscal test');
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  perform public.finora_voucher_transition(voucher,'review','Reviewed fiscal test');
  perform set_config('request.jwt.claim.sub',finalizer::text,true);
  begin
    perform public.finora_voucher_transition(voucher,'finalize','No grace configured');
    raise exception 'FAIL: prior year posted before the owner enabled a grace period';
  exception when others then
    if sqlerrm <> 'FINORA_PRIOR_PERIOD_WINDOW_CLOSED' then raise; end if;
  end;

  perform set_config('request.jwt.claim.sub',preparer::text,true);
  if exists(select from public.finora_trial_balance(company,period_end)) then
    raise exception 'FAIL: official trial balance included a reviewed voucher';
  end if;
  perform set_config('request.jwt.claim.sub',finalizer::text,true);
  begin
    perform public.finora_set_voucher_grace(org,company,fiscal,current_date+2,'Non-owner decision');
    raise exception 'FAIL: finalizer authorized their own grace period';
  exception when others then
    if sqlerrm <> 'FINORA_OWNER_ONLY' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  perform public.finora_set_voucher_grace(org,company,fiscal,current_date-2,'Expired grace period');
  perform set_config('request.jwt.claim.sub',finalizer::text,true);
  begin
    perform public.finora_voucher_transition(voucher,'finalize','Expired grace');
    raise exception 'FAIL: expired grace period accepted';
  exception when others then
    if sqlerrm <> 'FINORA_PRIOR_PERIOD_WINDOW_CLOSED' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  begin
    perform public.finora_set_voucher_grace(org,company,fiscal,current_date+2,' ');
    raise exception 'FAIL: owner extended grace without an audit reason';
  exception when others then
    if sqlerrm <> 'FINORA_REASON_REQUIRED' then raise; end if;
  end;
  perform public.finora_set_voucher_grace(org,company,fiscal,current_date+2,'Owner opened the prior year for final review');
  -- A grace decision does not bypass a fiscal-year lock.
  reset role;
  update public.records set data=jsonb_set(data,'{status}','"locked"'::jsonb)
   where owner_id=preparer and organization_id=org and collection='fiscalYears' and id=fiscal;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',finalizer::text,true);
  begin
    perform public.finora_voucher_transition(voucher,'finalize','Locked year');
    raise exception 'FAIL: a locked fiscal year accepted finalization';
  exception when others then
    if sqlerrm <> 'FINORA_FISCAL_YEAR_LOCKED' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  reset role;
  update public.records set data=jsonb_set(data,'{status}','"open"'::jsonb)
   where owner_id=preparer and organization_id=org and collection='fiscalYears' and id=fiscal;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',finalizer::text,true);
  decision := public.finora_voucher_transition(voucher,'finalize','Finalized fiscal test');
  if decision->>'to' is distinct from 'posted' then raise exception 'FAIL: finalization did not post the voucher: %', decision; end if;
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  select data into strict decision from public.records
    where owner_id=preparer and organization_id=org and collection='journalVouchers' and id=voucher;
  if decision->>'date' is distinct from period_end or decision->>'officialDate' is distinct from period_end
     or decision->>'issueDate' is distinct from issue_date or decision->>'fiscalYearId' is distinct from fiscal
     or nullif(decision->>'finalNumber','') is null or decision->>'postedAt' is null
     or (decision->>'postedAt')::timestamptz not between transaction_timestamp() and clock_timestamp() then
    raise exception 'FAIL: official date, issue date, fiscal year, final number or actual posting time: %',decision;
  end if;
  if exists(select from public.finora_trial_balance(company,prior_year||'/09/29')) then
    raise exception 'FAIL: official ledger recognized the voucher before fiscal close date';
  end if;
  select sum(debit),sum(credit) into report_debit,report_credit from public.finora_trial_balance(company,period_end);
  if report_debit is distinct from 137::numeric or report_credit is distinct from 137::numeric then
    raise exception 'FAIL: fiscal-end official ledger debit %, credit %',report_debit,report_credit;
  end if;
  select count(*) into events from public.finora_voucher_events e
    where e.owner_id=preparer and e.company_id=company and e.voucher_id=voucher
      and (e.action,e.actor_id,e.from_status,e.to_status) in
        (('submit',preparer,'draft','submitted'),('review',reviewer,'submitted','reviewed'),('finalize',finalizer,'reviewed','posted'));
  if events<>3 or exists(select from public.finora_voucher_events e where e.owner_id=preparer and e.voucher_id=voucher
    group by e.action having count(*)>1) then raise exception 'FAIL: inconsistent three-actor audit: % events',events; end if;
  if not exists(select from public.finora_voucher_events e where e.owner_id=preparer and e.company_id=company
      and e.voucher_id=voucher and e.action='finalize' and e.actor_id=finalizer
      and e.fiscal_evidence @> jsonb_build_object('issueDate',issue_date,'officialDate',period_end,
        'preparer',preparer,'reviewer',reviewer,'finalizer',finalizer,'finalNumber',decision->>'finalNumber')
      and (e.fiscal_evidence->>'finalizedAt')::timestamptz=(decision->>'postedAt')::timestamptz) then
    raise exception 'FAIL: immutable fiscal audit evidence is missing or disagrees with the voucher';
  end if;
  reset role;
  if not exists(select from private.finora_company_year_grace g where g.organization_id=org
      and g.company_id=company and g.fiscal_year_id=fiscal and g.deadline=current_date+2
      and g.reason='Owner opened the prior year for final review' and g.decided_by=preparer) then
    raise exception 'FAIL: the owner decision and reason for renewal were lost';
  end if;
  begin
    update private.finora_company_year_grace set reason='tampered'
     where organization_id=org and company_id=company and fiscal_year_id=fiscal;
    raise exception 'FAIL: fiscal grace audit row was mutable';
  exception when others then
    if sqlerrm <> 'FINORA_AUDIT_IMMUTABLE' then raise; end if;
  end;
  -- The owner read model is scoped and the immutable decision history is visible.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  select count(*) into events from public.finora_list_voucher_grace(org,company,fiscal);
  if events<>2 then raise exception 'FAIL: owner read model returned % decisions, expected 2',events; end if;
  if not exists(select from public.finora_list_voucher_grace(org,company,fiscal)
      where reason='Owner opened the prior year for final review' and deadline=current_date+2
        and decided_by=preparer) then
    raise exception 'FAIL: owner read model omitted the latest decision evidence';
  end if;
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  begin
    perform * from public.finora_list_voucher_grace(org,company,fiscal);
    raise exception 'FAIL: non-owner read fiscal grace history';
  exception when others then
    if sqlerrm <> 'FINORA_OWNER_ONLY' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  select count(*) into events from public.finora_list_voucher_grace(org,company||'-other',fiscal);
  if events<>0 then raise exception 'FAIL: owner read fiscal grace history for another company'; end if;
  begin
    perform public.finora_set_voucher_grace(org,company||'-missing',fiscal,current_date+3,'Missing company');
    raise exception 'FAIL: grace decision accepted for a missing company';
  exception when others then
    if sqlerrm <> 'FINORA_DATE_OUT_OF_PERIOD' then raise; end if;
  end;
  reset role;

  -- Retire a source company/year after recording a decision. The audit row is
  -- intentionally not FK-bound to polymorphic records and must remain readable.
  insert into public.records(owner_id,organization_id,collection,id,data) values
    (preparer,org,'companies',retired_company,jsonb_build_object('name','Retired grace fixture')),
    (preparer,org,'fiscalYears',retired_fiscal,jsonb_build_object('companyId',retired_company,
      'status','open','startDate',prior_year||'/01/01','endDate',prior_year||'/12/29'));
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  perform public.finora_set_voucher_grace(org,retired_company,retired_fiscal,current_date+3,
    'Historical decision survives source retirement');
  reset role;
  delete from public.records where organization_id=org and collection='fiscalYears' and id=retired_fiscal;
  delete from public.records where organization_id=org and collection='companies' and id=retired_company;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  select count(*) into retired_history_count
    from public.finora_list_voucher_grace(org,retired_company,retired_fiscal);
  if retired_history_count<>1 then
    raise exception 'FAIL: immutable grace history disappeared after source retirement (%)',retired_history_count;
  end if;
  reset role;

  -- A valid grace decision cannot by itself authorize an issue date outside the year.
  for variant in 1..3 loop
    candidate:=voucher||'-adjust-'||variant;
    perform set_config('request.jwt.claim.sub',preparer::text,true);
    insert into public.records(owner_id,organization_id,collection,id,data)
      select owner_id,organization_id,collection,candidate,
        jsonb_build_object('id',candidate,'companyId',company,'status','draft','date',prior_year||'/10/15',
          'fiscalYearId',fiscal,'isAdjustment',variant>1,'adjustmentReason',case when variant=3 then 'Year-end accrual' else '' end,
          'createdBy',preparer,'totalDebit',137,'totalCredit',137)
      from public.records where owner_id=preparer and organization_id=org and collection='journalVouchers' and id=voucher;
    insert into public.records(owner_id,organization_id,collection,id,data)
      select owner_id,organization_id,collection,candidate||'-'||(data->>'lineNo'),
        jsonb_set(data,'{voucherId}',to_jsonb(candidate))
      from public.records where owner_id=preparer and organization_id=org and collection='journalLines' and data->>'voucherId'=voucher;
    perform public.finora_voucher_assign_numbers(candidate);
    set local role authenticated;
    perform public.finora_voucher_transition(candidate,'submit',null);
    perform set_config('request.jwt.claim.sub',reviewer::text,true);
    perform public.finora_voucher_transition(candidate,'review','Checked prior-year adjustment');
    perform set_config('request.jwt.claim.sub',finalizer::text,true);
    if variant<3 then
      begin
        perform public.finora_voucher_transition(candidate,'finalize','Out-of-period issue');
        raise exception 'FAIL: incomplete adjustment posted for variant %',variant;
      exception when others then
        if sqlerrm <> 'FINORA_ADJUSTMENT_APPROVAL_REQUIRED' then raise; end if;
      end;
    else
      decision:=public.finora_voucher_transition(candidate,'finalize','Approved adjustment');
      select data into strict candidate_data from public.records
       where owner_id=preparer and organization_id=org and collection='journalVouchers' and id=candidate;
      if decision->>'to' is distinct from 'posted'
         or candidate_data->>'adjustmentApprovedBy' is distinct from reviewer::text
         or candidate_data->>'issueDate' is distinct from prior_year||'/10/15'
         or candidate_data->>'officialDate' is distinct from period_end then
        raise exception 'FAIL: adjustment lacks the approved issue date, effective date or reviewer: %',candidate_data;
      end if;
    end if;
    reset role;
  end loop;

  -- Reopen and re-finalize the approved prior-year adjustment. The old
  -- issue date, ref number and temporary number remain; prior finalization
  -- evidence stays immutable and a fresh independent review is mandatory.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  perform public.finora_test_mode_set(org,company,true,'Disposable prior-year adjustment reopen test');
  select data into strict reopen_data from public.records
   where owner_id=preparer and organization_id=org and collection='journalVouchers' and id=candidate;
  reopen_final_number:=reopen_data->>'finalNumber';
  reopen_ref_number:=reopen_data->>'refNumber';
  reopen_draft_number:=reopen_data->>'draftNumber';
  select e.fiscal_evidence->>'finalizedAt' into strict reopen_old_finalize_at
   from public.finora_voucher_events e
   where e.owner_id=preparer and e.company_id=company and e.voucher_id=candidate
     and e.action='finalize' order by e.created_at limit 1;
  select count(*) into reopen_finalize_count from public.finora_voucher_events e
   where e.owner_id=preparer and e.company_id=company and e.voucher_id=candidate and e.action='finalize';
  perform public.finora_voucher_return_to_draft(candidate,'Reopen prior-year adjustment for a fresh review');
  select data into strict reopen_data from public.records
   where owner_id=preparer and organization_id=org and collection='journalVouchers' and id=candidate;
  if reopen_data->>'status' is distinct from 'draft'
     or reopen_data->>'date' is distinct from prior_year||'/10/15'
     or reopen_data->>'issueDate' is distinct from prior_year||'/10/15'
     or nullif(reopen_data->>'finalNumber','') is not null
     or reopen_data->>'officialDate' is not null
     or reopen_data->>'refNumber' is distinct from reopen_ref_number
     or reopen_data->>'draftNumber' is distinct from reopen_draft_number
     or reopen_data ? 'reviewedBy' or reopen_data ? 'adjustmentApprovedBy'
     or reopen_finalize_count<>1 then
    raise exception 'FAIL: reopened adjustment did not restore original issue state or preserved metadata: %',reopen_data;
  end if;

  perform public.finora_voucher_transition(candidate,'submit','Resubmit reopened prior-year adjustment');
  perform set_config('request.jwt.claim.sub',finalizer::text,true);
  begin
    perform public.finora_voucher_transition(candidate,'finalize','Try finalize without a fresh review');
    raise exception 'FAIL: reopened adjustment finalized without a fresh independent review';
  exception when others then
    if split_part(sqlerrm,':',1) not in ('FINORA_VOUCHER_REVIEW_REQUIRED','FINORA_ADJUSTMENT_APPROVAL_REQUIRED') then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  perform public.finora_voucher_transition(candidate,'review','Fresh independent review after reopen');
  perform set_config('request.jwt.claim.sub',finalizer::text,true);
  decision:=public.finora_voucher_transition(candidate,'finalize','Re-finalize approved prior-year adjustment');
  reset role;

  select data into strict reopen_data from public.records
   where owner_id=preparer and organization_id=org and collection='journalVouchers' and id=candidate;
  select count(*) into reopen_finalize_count from public.finora_voucher_events e
   where e.owner_id=preparer and e.company_id=company and e.voucher_id=candidate and e.action='finalize';
  select c.last_value into strict reopen_counter_after from public.finora_voucher_counters c
   where c.owner_id=preparer and c.company_id=company and c.fiscal_year=fiscal and c.kind='final';
  if decision->>'to' is distinct from 'posted'
     or reopen_data->>'status' is distinct from 'posted'
     or reopen_data->>'finalNumber' is distinct from reopen_final_number
     or reopen_data->>'refNumber' is distinct from reopen_ref_number
     or reopen_data->>'draftNumber' is distinct from reopen_draft_number
     or reopen_data->>'issueDate' is distinct from prior_year||'/10/15'
     or reopen_data->>'date' is distinct from period_end
     or reopen_data->>'officialDate' is distinct from period_end
     or reopen_data->>'adjustmentApprovedBy' is distinct from reviewer::text
     or reopen_counter_after is distinct from reopen_final_number::integer
     or reopen_finalize_count<>2
     or not exists(select from public.finora_voucher_events e where e.owner_id=preparer
         and e.company_id=company and e.voucher_id=candidate and e.action='finalize'
         and e.fiscal_evidence->>'finalizedAt'=reopen_old_finalize_at) then
    raise exception 'FAIL: adjustment re-finalization did not reuse number/preserve old audit or apply current fiscal policy: %',reopen_data;
  end if;

  -- Adjustment review is mandatory even when the company's ordinary review
  -- policy is disabled. Neither skipping review nor self-review may authorize
  -- an out-of-period adjustment.
  reset role;
  insert into public.records(owner_id,organization_id,collection,id,data)
  values(preparer,org,'settings','settings',
    jsonb_build_object('voucherWorkflow',jsonb_build_object('requireReview',false)))
  on conflict (organization_id,collection,id) do update
    set data=public.records.data||excluded.data;
  for variant in 1..2 loop
    candidate:=voucher||'-no-review-'||variant;
    perform set_config('request.jwt.claim.sub',preparer::text,true);
    insert into public.records(owner_id,organization_id,collection,id,data)
      select owner_id,organization_id,collection,candidate,
        jsonb_build_object('id',candidate,'companyId',company,'status','draft','date',prior_year||'/10/15',
          'fiscalYearId',fiscal,'isAdjustment',true,'adjustmentReason','Required year-end correction',
          'createdBy',preparer,'totalDebit',137,'totalCredit',137)
      from public.records where owner_id=preparer and organization_id=org
        and collection='journalVouchers' and id=voucher;
    insert into public.records(owner_id,organization_id,collection,id,data)
      select owner_id,organization_id,collection,candidate||'-'||(data->>'lineNo'),
        jsonb_set(data,'{voucherId}',to_jsonb(candidate))
      from public.records where owner_id=preparer and organization_id=org
        and collection='journalLines' and data->>'voucherId'=voucher;
    set local role authenticated;
    perform public.finora_voucher_transition(candidate,'submit','Submit adjustment with review policy off');
    if variant=2 then
      -- This action must not create a valid adjustment approval when the
      -- preparer attempts to review their own document.
      perform public.finora_voucher_transition(candidate,'review','Attempted self-review');
    end if;
    perform set_config('request.jwt.claim.sub',finalizer::text,true);
    begin
      perform public.finora_voucher_transition(candidate,'finalize','Try finalize without independent review');
      raise exception 'FAIL: adjustment finalized without an independent reviewer (variant %)',variant;
    exception when others then
      if sqlerrm <> 'FINORA_ADJUSTMENT_APPROVAL_REQUIRED' then raise; end if;
    end;
    reset role;
    -- The universal trigger must reject the same bypass on source-event paths
    -- that do not call finora_voucher_transition.
    perform set_config('request.jwt.claim.sub',preparer::text,true);
    begin
      update public.records set data=data||jsonb_build_object('status','posted')
       where owner_id=preparer and organization_id=org
         and collection='journalVouchers' and id=candidate;
      raise exception 'FAIL: universal official-date trigger accepted an unreviewed adjustment';
    exception when others then
      if sqlerrm <> 'FINORA_ADJUSTMENT_APPROVAL_REQUIRED' then raise; end if;
    end;
  end loop;
  -- A user may create owned vouchers while an active member of multiple
  -- independently licensed organizations. Seed the outside voucher through the
  -- same draft -> submit -> review -> finalize server workflow as a real tenant.
  reset role;
  other_owner := gen_random_uuid();
  other_voucher := 'same-owner-outside-' || gen_random_uuid()::text;
  other_issue_date := public.finora_jalali_date((statement_timestamp() at time zone 'Asia/Tehran')::date);
  other_start_date := public.finora_jalali_date((statement_timestamp() at time zone 'Asia/Tehran')::date - 1);
  perform set_config('request.jwt.claim.sub',other_owner::text,true);
  -- Auth bootstrap creates the second organization's own license before its
  -- owner membership; never duplicate the preparer's user-keyed license.
  insert into auth.users(id,email)
    values(other_owner,other_owner || '@example.test');
  select id into strict other_org
    from public.organizations where owner_user_id=other_owner;
  update public.licenses
     set max_users=3,status='active',modules=array['full_suite']::text[],
         ends_at=current_date+365,updated_at=now()
   where user_id=other_owner and organization_id=other_org;
  if not found then
    raise exception 'FAIL: independent organization owner bootstrap did not create its license';
  end if;

  -- The independent organization owner invites the same preparer and reviewer.
  perform set_config('request.jwt.claim.sub',other_owner::text,true);
  insert into public.organization_members(organization_id,user_id,status,is_owner,position_title)
    values(other_org,preparer,'active',false,'تهیه‌کننده')
    returning id into strict other_member;
  insert into public.organization_members(organization_id,user_id,status,is_owner,position_title)
    values(other_org,reviewer,'active',false,'بازبین')
    returning id into strict other_reviewer_member;
  insert into public.member_module_permissions(organization_id,member_id,module_key,capabilities,scope_type)
    values(other_org,other_member,'accounting',array['read','create','edit']::text[],'own'),
          (other_org,other_reviewer_member,'accounting',array['read','review']::text[],'organization');

  -- Same record owner, company and fiscal IDs; tenant data remains organization-scoped.
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  insert into public.records(owner_id,organization_id,collection,id,data)
    values(preparer,other_org,'companies',company,
      jsonb_build_object('name','Independent org duplicate-scope fixture','timezone','Asia/Tehran'));
  insert into public.records(owner_id,organization_id,collection,id,data)
    values(preparer,other_org,'fiscalYears',fiscal,
      jsonb_build_object('companyId',company,'status','open',
        'startDate',other_start_date,'endDate',other_issue_date));
  insert into public.records(owner_id,organization_id,collection,id,data)
    values(preparer,other_org,'accounts',other_debit_account,
      jsonb_build_object('companyId',company,'code','3101','title','Other org debit','nature','debit')),
      (preparer,other_org,'accounts',other_credit_account,
      jsonb_build_object('companyId',company,'code','4101','title','Other org credit','nature','credit'));
  insert into public.records(owner_id,organization_id,collection,id,data)
    values(preparer,other_org,'journalVouchers',other_voucher,
      jsonb_build_object('id',other_voucher,'companyId',company,'date',other_issue_date,
        'issueDate',other_issue_date,'fiscalYearId',fiscal,'status','draft',
        'voucherType','manual','createdBy',preparer,'totalDebit',137,'totalCredit',137,
        'description','Cross-organization counter-scope fixture'));
  insert into public.records(owner_id,organization_id,collection,id,data)
    values(preparer,other_org,'journalLines',other_voucher || '-debit',
      jsonb_build_object('companyId',company,'voucherId',other_voucher,'lineNo',1,
        'accountId',other_debit_account,'debit',137,'credit',0)),
      (preparer,other_org,'journalLines',other_voucher || '-credit',
      jsonb_build_object('companyId',company,'voucherId',other_voucher,'lineNo',2,
        'accountId',other_credit_account,'debit',0,'credit',137));

  -- A separate reviewer and the second organization's owner finalize the voucher.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  perform public.finora_voucher_transition(other_voucher,'submit','Submitted cross-organization scope fixture');
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  perform public.finora_voucher_transition(other_voucher,'review','Reviewed cross-organization scope fixture');
  perform set_config('request.jwt.claim.sub',other_owner::text,true);
  decision := public.finora_voucher_transition(other_voucher,'finalize','Finalized cross-organization scope fixture');
  if decision->>'to' is distinct from 'posted' or nullif(decision->>'finalNumber','') is null then
    raise exception 'FAIL: second-organization voucher did not finalize through the server workflow: %',decision;
  end if;
  reset role;

  select c.last_value into strict scope_counter_before
    from public.finora_voucher_counters c
   where c.owner_id=preparer and c.company_id=company and c.fiscal_year=fiscal and c.kind='final';
  select count(*) into scope_events_before
    from public.finora_voucher_events e where e.owner_id=preparer and e.company_id=company;
  select count(*) into scope_posted_before
    from public.records r
   where r.owner_id=preparer and r.organization_id=org and r.collection='journalVouchers'
     and r.data->>'companyId'=company and r.data->>'fiscalYearId'=fiscal
     and r.data->>'status' in ('posted','reversed');
  if scope_posted_before=0 then
    raise exception 'FAIL: duplicate-scope fixture has no posted vouchers in the source organization';
  end if;

  perform set_config('request.jwt.claim.sub',preparer::text,true);
  set local role authenticated;
  scope_guard_raised:=false;
  begin
    perform public.finora_reopen_all_posted(org,false,company,'same owner duplicate company/fiscal scope test');
  exception when others then
    if position('FINORA_COUNTER_SCOPE_AMBIGUOUS' in sqlerrm)>0 then
      scope_guard_raised:=true;
    else
      raise;
    end if;
  end;
  reset role;

  select c.last_value into strict scope_counter_after
    from public.finora_voucher_counters c
   where c.owner_id=preparer and c.company_id=company and c.fiscal_year=fiscal and c.kind='final';
  select count(*) into scope_events_after
    from public.finora_voucher_events e where e.owner_id=preparer and e.company_id=company;
  select count(*) into scope_posted_after
    from public.records r
   where r.owner_id=preparer and r.organization_id=org and r.collection='journalVouchers'
     and r.data->>'companyId'=company and r.data->>'fiscalYearId'=fiscal
     and r.data->>'status' in ('posted','reversed');
  select r.data->>'status' into strict scope_status_after
    from public.records r
   where r.owner_id=preparer and r.organization_id=org and r.collection='journalVouchers' and r.id=voucher;
  select r.data->>'status' into strict scope_outside_status_after
    from public.records r
   where r.owner_id=preparer and r.organization_id=other_org and r.collection='journalVouchers' and r.id=other_voucher;
  if not scope_guard_raised
     or scope_counter_after is distinct from scope_counter_before
     or scope_events_after is distinct from scope_events_before
     or scope_posted_after is distinct from scope_posted_before
     or scope_status_after is distinct from 'posted'
     or scope_outside_status_after is distinct from 'posted' then
    raise exception 'FAIL: same-owner duplicate company/fiscal scope was not rejected atomically (guard %, counter %→%, events %→%, posted %→%, source voucher %, outside voucher %)',
      scope_guard_raised,scope_counter_before,scope_counter_after,scope_events_before,scope_events_after,
      scope_posted_before,scope_posted_after,scope_status_after,scope_outside_status_after;
  end if;
  -- Real reversal lifecycle: create, reverse, finalize the reversal, then reopen both rows.
  -- A separate company keeps the earlier cross-organization counter-scope fixture isolated.
  reset role;
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  reversal_issue_date := public.finora_jalali_date((statement_timestamp() at time zone 'Asia/Tehran')::date);
  reversal_start_date := public.finora_jalali_date(((statement_timestamp() at time zone 'Asia/Tehran')::date - 1));

  update public.member_module_permissions
     set capabilities=array['read','create','finalize']::text[]
   where organization_id=org and member_id=finalizer_member and module_key='accounting';
  if not found then
    raise exception 'FAIL: reversal fixture could not grant submit capability to the reversal preparer';
  end if;

  insert into public.records(owner_id,organization_id,collection,id,data) values
    (preparer,org,'companies',reversal_company,
      jsonb_build_object('name','Reversal bulk-reopen fixture','timezone','Asia/Tehran')),
    (preparer,org,'fiscalYears',reversal_fiscal,
      jsonb_build_object('companyId',reversal_company,'status','open',
        'startDate',reversal_start_date,'endDate',reversal_issue_date)),
    (preparer,org,'accounts',reversal_debit_account,
      jsonb_build_object('companyId',reversal_company,'code','7101','title','Reversal debit','nature','debit')),
    (preparer,org,'accounts',reversal_credit_account,
      jsonb_build_object('companyId',reversal_company,'code','8101','title','Reversal credit','nature','credit')),
    (preparer,org,'journalVouchers',reversal_original,
      jsonb_build_object('id',reversal_original,'companyId',reversal_company,
        'date',reversal_issue_date,'issueDate',reversal_issue_date,'fiscalYearId',reversal_fiscal,
        'status','draft','voucherType','manual','sourceType','manual','sourceId','',
        'createdBy',preparer,'totalDebit',251,'totalCredit',251,
        'description','Real reversal bulk-reopen regression')),
    (preparer,org,'journalLines',gen_random_uuid()::text,
      jsonb_build_object('companyId',reversal_company,'voucherId',reversal_original,'lineNo',1,
        'accountId',reversal_debit_account,'debit',251,'credit',0)),
    (preparer,org,'journalLines',gen_random_uuid()::text,
      jsonb_build_object('companyId',reversal_company,'voucherId',reversal_original,'lineNo',2,
        'accountId',reversal_credit_account,'debit',0,'credit',251));

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  perform public.finora_test_mode_set(org,reversal_company,true,'Enable real reversal bulk-reopen regression');

  perform public.finora_voucher_transition(reversal_original,'submit','Submit original reversal fixture');
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  perform public.finora_voucher_transition(reversal_original,'review','Review original reversal fixture');
  perform set_config('request.jwt.claim.sub',finalizer::text,true);
  reversal_action := public.finora_voucher_transition(reversal_original,'finalize','Finalize original reversal fixture');
  if reversal_action->>'to' is distinct from 'posted'
     or nullif(reversal_action->>'finalNumber','') is null then
    raise exception 'FAIL: original reversal fixture did not finalize: %',reversal_action;
  end if;

  reset role;
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  insert into public.records(owner_id,organization_id,collection,id,data)
  values(preparer,org,'journalVouchers',fake_reversal_id,
    jsonb_build_object('id',fake_reversal_id,'companyId',reversal_company,
      'fiscalYearId',reversal_fiscal,'status','draft','voucherType','reversal',
      'sourceType','reversal','sourceId',reversal_original,
      'reversalOf',reversal_original,'isReversal',true));

  -- Even trusted SQL cannot use the narrow exception without the transition GUC.
  perform set_config('finora.voucher_reverse_authorized','',true);
  begin
    update public.records
       set data=data||jsonb_build_object(
         'status','reversed','reversalVoucherId',fake_reversal_id,
         'reversedAt',now()::text,'statusChangedAt',now()::text)
     where owner_id=preparer and organization_id=org
       and collection='journalVouchers' and id=reversal_original;
  exception when others then
    if sqlerrm='posted/reversed journal voucher is immutable' then
      direct_guard_blocked := true;
    else
      raise;
    end if;
  end;
  if not direct_guard_blocked then
    raise exception 'FAIL: trusted direct UPDATE without transition GUC bypassed posted-journal guard';
  end if;
  select r.data into strict reversal_original_data
    from public.records r where r.owner_id=preparer and r.organization_id=org
      and r.collection='journalVouchers' and r.id=reversal_original;
  if reversal_original_data->>'status' is distinct from 'posted'
     or reversal_original_data ? 'reversalVoucherId' then
    raise exception 'FAIL: rejected direct reversal attempt changed the original voucher: %',reversal_original_data;
  end if;
  delete from public.records
   where owner_id=preparer and organization_id=org
     and collection='journalVouchers' and id=fake_reversal_id;

  select coalesce((select c.last_value from public.finora_voucher_counters c
    where c.owner_id=preparer and c.company_id=reversal_company
      and c.fiscal_year=reversal_fiscal and c.kind='draft'),0)
    into reversal_draft_before;
  select coalesce((select c.last_value from public.finora_voucher_counters c
    where c.owner_id=preparer and c.company_id=reversal_company
      and c.fiscal_year='' and c.kind='ref'),0)
    into reversal_ref_before;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',finalizer::text,true);
  reversal_action := public.finora_voucher_transition(reversal_original,'reverse','Reverse original voucher');
  reversal_id := reversal_action->>'reversalVoucherId';
  if reversal_action->>'to' is distinct from 'reversed' or coalesce(reversal_id,'')='' then
    raise exception 'FAIL: server reversal action did not create a linked reversal draft: %',reversal_action;
  end if;

  reset role;
  select coalesce((select c.last_value from public.finora_voucher_counters c
    where c.owner_id=preparer and c.company_id=reversal_company
      and c.fiscal_year=reversal_fiscal and c.kind='draft'),0)
    into reversal_draft_after;
  select coalesce((select c.last_value from public.finora_voucher_counters c
    where c.owner_id=preparer and c.company_id=reversal_company
      and c.fiscal_year='' and c.kind='ref'),0)
    into reversal_ref_after;
  select r.data into strict reversal_data
    from public.records r where r.owner_id=preparer and r.organization_id=org
      and r.collection='journalVouchers' and r.id=reversal_id;
  if reversal_draft_after is distinct from reversal_draft_before+1
     or reversal_ref_after is distinct from reversal_ref_before+1
     or reversal_data->>'draftNumber' is distinct from reversal_data->>'number'
     or nullif(reversal_data->>'draftNumber','')::bigint is distinct from reversal_draft_after
     or nullif(reversal_data->>'refNumber','')::bigint is distinct from reversal_ref_after
     or reversal_data->>'sourceType' is distinct from 'reversal'
     or reversal_data->>'sourceId' is distinct from reversal_original
     or reversal_data->>'isReversal' is distinct from 'true' then
    raise exception 'FAIL: reversal draft/reference allocation or source linkage is inconsistent (draft %→%, ref %→%, data %)',
      reversal_draft_before,reversal_draft_after,reversal_ref_before,reversal_ref_after,reversal_data;
  end if;

  -- Reversal preparer=finalizer; reviewer is independent; organization owner finalizes.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',finalizer::text,true);
  perform public.finora_voucher_transition(reversal_id,'submit','Submit reversal voucher');
  perform set_config('request.jwt.claim.sub',reviewer::text,true);
  perform public.finora_voucher_transition(reversal_id,'review','Review reversal voucher');
  perform set_config('request.jwt.claim.sub',preparer::text,true);
  reversal_action := public.finora_voucher_transition(reversal_id,'finalize','Owner finalizes reversal voucher');
  if reversal_action->>'to' is distinct from 'posted'
     or nullif(reversal_action->>'finalNumber','') is null then
    raise exception 'FAIL: reversal voucher did not finalize through the three-actor workflow: %',reversal_action;
  end if;

  reversal_reopen := public.finora_reopen_all_posted(
    org,false,reversal_company,'Real PostgreSQL reversal bulk-reopen regression');
  reset role;

  select r.data into strict reversal_original_data
    from public.records r where r.owner_id=preparer and r.organization_id=org
      and r.collection='journalVouchers' and r.id=reversal_original;
  select r.data into strict reversal_data
    from public.records r where r.owner_id=preparer and r.organization_id=org
      and r.collection='journalVouchers' and r.id=reversal_id;
  select coalesce((select c.last_value from public.finora_voucher_counters c
    where c.owner_id=preparer and c.company_id=reversal_company
      and c.fiscal_year=reversal_fiscal and c.kind='final'),0)
    into reversal_final_after;
  select count(*) into reversal_reopen_events
    from public.finora_voucher_events e
   where e.owner_id=preparer and e.company_id=reversal_company
     and e.voucher_id in (reversal_original,reversal_id) and e.action='reopen';

  if reversal_reopen->>'applied' is distinct from 'true'
     or reversal_reopen->>'converted' is distinct from '2'
     or reversal_reopen->>'linksCleared' is distinct from '2'
     or reversal_reopen->>'sourcesReset' is distinct from '0'
     or reversal_reopen->>'sourcesSkipped' is distinct from '0'
     or reversal_reopen->>'chequesLeftAsIs' is distinct from '0'
     or reversal_original_data->>'status' is distinct from 'draft'
     or reversal_data->>'status' is distinct from 'draft'
     or reversal_original_data ? 'reversalVoucherId'
     or reversal_data ? 'reversalOf'
     or reversal_data->>'sourceType' is distinct from 'reversal'
     or reversal_data->>'sourceId' is distinct from reversal_original
     or reversal_data->>'isReversal' is distinct from 'true'
     or reversal_original_data ? 'finalNumber'
     or reversal_data ? 'finalNumber'
     or reversal_final_after is distinct from 0
     or reversal_reopen_events < 4 then
    raise exception 'FAIL: bulk reopen did not atomically reopen original and reversal rows without source mapping (result %, original %, reversal %, final counter %, reopen events %)',
      reversal_reopen,reversal_original_data,reversal_data,reversal_final_after,reversal_reopen_events;
  end if;

  raise notice 'PASS: reversal creates exactly one draft number and bulk reopen handles reversal source without mapper';
  raise notice 'PASS: same-owner duplicate company/fiscal scope blocks reopen without changing vouchers, events, or counters';
  raise notice 'PASS: three actors, grace, approved adjustments, and mandatory independent adjustment review when requireReview=false';
end $test$;

do $calendar$
declare
  failures text[] := array[]::text[];
  before_boundary date := (timestamptz '2026-03-20 20:29:59+00' at time zone 'Asia/Tehran')::date;
  after_boundary date := (timestamptz '2026-03-20 20:30:00+00' at time zone 'Asia/Tehran')::date;
  transition_def text := lower(pg_get_functiondef('public.finora_voucher_transition(text,text,text)'::regprocedure));
begin
  if public.finora_jalali_key('1403/12/30') is distinct from 14031230 then
    failures:=array_append(failures,'valid leap-year 1403/12/30 was rejected');
  end if;
  if public.finora_jalali_key('1404/12/30') is not null then
    failures:=array_append(failures,'non-leap 1404/12/30 was accepted');
  end if;
  if public.finora_jalali_key('1405/13/01') is not null then
    failures:=array_append(failures,'month 13 was accepted');
  end if;
  if public.finora_jalali_key('1405/01/32') is not null then
    failures:=array_append(failures,'day 32 was accepted');
  end if;
  if public.finora_jalali_key('1405/00/01') is not null then
    failures:=array_append(failures,'month 00 was accepted');
  end if;
  if public.finora_jalali_key('0000/01/01') is not null then
    failures:=array_append(failures,'year 0000 was accepted');
  end if;
  if public.finora_jalali_key('1405/06/31') is distinct from 14050631 then
    failures:=array_append(failures,'valid day 31 in a 31-day month was rejected');
  end if;
  if public.finora_jalali_key('1405/07/31') is not null then
    failures:=array_append(failures,'day 31 in a 30-day month was accepted');
  end if;
  if public.finora_jalali_key('3176/01/01') is distinct from 31760101 then
    failures:=array_append(failures,'last supported Jalali year was rejected');
  end if;
  if public.finora_jalali_key('3177/01/01') is not null then
    failures:=array_append(failures,'year beyond the supported Jalali range was accepted');
  end if;
  if public.finora_jalali_key('1405/1/1') is distinct from 14050101 then
    failures:=array_append(failures,'unpadded valid date did not normalize');
  end if;
  if public.finora_period_status(gen_random_uuid(),'unused','1404/12/30')->>'reason'
       is distinct from 'FINORA_DATE_FORMAT' then
    failures:=array_append(failures,'period_status did not classify impossible Jalali date as FINORA_DATE_FORMAT');
  end if;
  if public.finora_jalali_date(before_boundary) is distinct from '1404/12/29' then
    failures:=array_append(failures,'Asia/Tehran date immediately before local midnight is incorrect');
  end if;
  if public.finora_jalali_date(after_boundary) is distinct from '1405/01/01' then
    failures:=array_append(failures,'Asia/Tehran date at local midnight is incorrect');
  end if;
  if position('statement_timestamp()' in transition_def)=0
     or position('at time zone v_zone' in transition_def)=0 then
    failures:=array_append(failures,'voucher transition does not derive official day from statement_timestamp() and company timezone');
  end if;
  if cardinality(failures)>0 then
    raise exception 'FAIL: Jalali calendar validation: %',array_to_string(failures,'; ');
  end if;
  raise notice 'PASS: leap-year, impossible Jalali dates, normalization, Asia/Tehran midnight boundary, and server timestamp policy';
end;
$calendar$;
rollback;
