\set ON_ERROR_STOP on
\set owner 'bbbbbbbb-1111-4111-8111-111111111111'
\set company 'LIC-COMPANY'
\set fy 'LIC-FY'

begin;

-- Auth bootstrap creates the test organization and its initial license.
insert into auth.users(id,email)
values (:'owner'::uuid,'voucher-license-guard@example.invalid')
on conflict do nothing;

select organization_id as org
  from public.licenses
 where user_id=:'owner'::uuid
 limit 1
\gset

update public.licenses
   set plan='lifetime',status='active',max_users=10,ends_at='2099-12-31',
       modules=array['full_suite']::text[]
 where user_id=:'owner'::uuid;

insert into public.organization_members(organization_id,user_id,status,is_owner)
values (:'org'::uuid,:'owner'::uuid,'active',true)
on conflict (organization_id,user_id)
do update set status='active',is_owner=true;

select id as member_id
  from public.organization_members
 where organization_id=:'org'::uuid and user_id=:'owner'::uuid
 limit 1
\gset

delete from public.member_module_permissions
 where organization_id=:'org'::uuid and member_id=:'member_id'::uuid
   and module_key='accounting';

insert into public.member_module_permissions
  (id,organization_id,member_id,module_key,capabilities,scope_type)
values
  (gen_random_uuid(),:'org'::uuid,:'member_id'::uuid,'accounting',
   array['read','create','edit','delete','configure','review','finalize']::text[],
   'organization');

insert into public.records(owner_id,organization_id,collection,id,data)
values
  (:'owner'::uuid,:'org'::uuid,'companies',:'company',
   jsonb_build_object('companyId',:'company','name','License guard test','timezone','Asia/Tehran')),
  (:'owner'::uuid,:'org'::uuid,'fiscalYears',:'fy',
   jsonb_build_object('companyId',:'company','status','open','startDate','1405/01/01','endDate','1405/12/29')),
  (:'owner'::uuid,:'org'::uuid,'journalVouchers','V-LIC-TRANSITION',
   jsonb_build_object('id','V-LIC-TRANSITION','companyId',:'company','fiscalYearId',:'fy',
     'status','draft','sourceType','manual','sourceId','','createdBy',:'owner',
     'voucherType','general','isReversal',false,'totalDebit',100,'totalCredit',100)),
  (:'owner'::uuid,:'org'::uuid,'journalVouchers','V-LIC-DELETE',
   jsonb_build_object('id','V-LIC-DELETE','companyId',:'company','fiscalYearId',:'fy',
     'status','draft','sourceType','manual','sourceId','','createdBy',:'owner',
     'voucherType','general','isReversal',false,'totalDebit',100,'totalCredit',100)),
  -- Keep this as draft: the license gate must run before the later state/test-mode guards.
  (:'owner'::uuid,:'org'::uuid,'journalVouchers','V-LIC-RETURN',
   jsonb_build_object('id','V-LIC-RETURN','companyId',:'company','fiscalYearId',:'fy',
     'status','draft','sourceType','manual','sourceId','','createdBy',:'owner',
     'voucherType','general','isReversal',false,'totalDebit',100,'totalCredit',100,
     'issueDate','1405/01/01','date','1405/01/01')),
  (:'owner'::uuid,:'org'::uuid,'journalVouchers','V-LIC-DIRECT',
   jsonb_build_object('id','V-LIC-DIRECT','companyId',:'company','fiscalYearId',:'fy',
     'status','draft','sourceType','manual','sourceId','','createdBy',:'owner',
     'voucherType','general','isReversal',false,'totalDebit',100,'totalCredit',100)),
  (:'owner'::uuid,:'org'::uuid,'journalVouchers','V-LIC-QUEUE',
   jsonb_build_object('id','V-LIC-QUEUE','companyId',:'company','fiscalYearId',:'fy',
     'status','draft','sourceType','manual','sourceId','','createdBy',:'owner',
     'voucherType','general','isReversal',false,'totalDebit',100,'totalCredit',100,
     'issueDate','1405/01/01','date','1405/01/01','officialDate','1405/01/01')),
  (:'owner'::uuid,:'org'::uuid,'journalVouchers','V-LIC-POST-EVENT',
   jsonb_build_object('id','V-LIC-POST-EVENT','companyId',:'company','fiscalYearId',:'fy',
     'status','draft','sourceType','manual','sourceId','','createdBy',:'owner',
     'voucherType','general','isReversal',false,'totalDebit',100,'totalCredit',100,
     'postingEngine','atomic','postingTxnId','license-test-txn','postingMode','posted'));

select set_config('request.jwt.claim.sub',:'owner',true);

-- Trusted CI fixture moves the queue row to submitted after its draft birth.
update public.records
   set data=data || jsonb_build_object('status','submitted','submittedAt',now(),'statusChangedAt',now())
 where organization_id=:'org'::uuid and collection='journalVouchers' and id='V-LIC-QUEUE';

-- Turn on test mode while the license is active; after expiry the owner must
-- not be able to use any of the privileged reopen/delete paths.
set local role authenticated;
select public.finora_test_mode_set(:'org'::uuid,:'company',true,'license guard CI setup');
reset role;

update public.licenses
   set status='cancelled',ends_at='2000-01-01'
 where user_id=:'owner'::uuid;

set local role authenticated;
select set_config('finora.test.organization',:'org',true);

do $license_guard$
declare
  v_owner uuid := auth.uid();
  v_org uuid := current_setting('finora.test.organization')::uuid;
  v_company text := 'LIC-COMPANY';
  v_fy text := 'LIC-FY';
  v_err text;
  v_count integer;
  v_status text;
begin
  -- Read-only queue remains available after expiry.
  select count(*)::integer into v_count
    from public.finora_voucher_queue(v_org,v_owner,v_company,'review') q
   where q.voucher_id='V-LIC-QUEUE';
  if v_count<>1 then
    raise exception 'FAIL: read-only review queue disappeared after license expiry (% rows)',v_count;
  end if;

  begin
    perform public.finora_voucher_transition('V-LIC-TRANSITION','submit',null);
    raise exception 'TEST_EXPECTED_DENIAL_NOT_RAISED: transition';
  exception when others then
    get stacked diagnostics v_err = message_text;
    if v_err='TEST_EXPECTED_DENIAL_NOT_RAISED: transition'
       or position('FINORA_CAPABILITY_REQUIRED: accounting:active_license' in v_err)=0 then
      raise exception 'FAIL: transition license gate returned %',v_err;
    end if;
  end;
  begin
    perform public.finora_voucher_delete('V-LIC-DELETE','expired license');
    raise exception 'TEST_EXPECTED_DENIAL_NOT_RAISED: delete';
  exception when others then
    get stacked diagnostics v_err = message_text;
    if v_err='TEST_EXPECTED_DENIAL_NOT_RAISED: delete'
       or position('FINORA_CAPABILITY_REQUIRED: accounting:active_license' in v_err)=0 then
      raise exception 'FAIL: delete license gate returned %',v_err;
    end if;
  end;
  begin
    perform public.finora_voucher_return_to_draft('V-LIC-RETURN','expired license');
    raise exception 'TEST_EXPECTED_DENIAL_NOT_RAISED: return_to_draft';
  exception when others then
    get stacked diagnostics v_err = message_text;
    if v_err='TEST_EXPECTED_DENIAL_NOT_RAISED: return_to_draft'
       or position('FINORA_CAPABILITY_REQUIRED: accounting:active_license' in v_err)=0 then
      raise exception 'FAIL: return-to-draft license gate returned %',v_err;
    end if;
  end;
  begin
    perform public.finora_voucher_direct_delete('V-LIC-DIRECT','expired license');
    raise exception 'TEST_EXPECTED_DENIAL_NOT_RAISED: direct_delete';
  exception when others then
    get stacked diagnostics v_err = message_text;
    if v_err='TEST_EXPECTED_DENIAL_NOT_RAISED: direct_delete'
       or position('FINORA_CAPABILITY_REQUIRED: accounting:active_license' in v_err)=0 then
      raise exception 'FAIL: direct-delete license gate returned %',v_err;
    end if;
  end;
  begin
    perform public.finora_reopen_all_posted(v_org,false,v_company,'expired license');
    raise exception 'TEST_EXPECTED_DENIAL_NOT_RAISED: reopen_all_posted';
  exception when others then
    get stacked diagnostics v_err = message_text;
    if v_err='TEST_EXPECTED_DENIAL_NOT_RAISED: reopen_all_posted'
       or position('FINORA_CAPABILITY_REQUIRED: accounting:active_license' in v_err)=0 then
      raise exception 'FAIL: bulk reopen license gate returned %',v_err;
    end if;
  end;

  begin
    perform public.finora_test_mode_set(v_org,v_company,true,'expired license');
    raise exception 'TEST_EXPECTED_DENIAL_NOT_RAISED: test_mode_set';
  exception when others then
    get stacked diagnostics v_err = message_text;
    if v_err='TEST_EXPECTED_DENIAL_NOT_RAISED: test_mode_set'
       or position('FINORA_CAPABILITY_REQUIRED: accounting:active_license' in v_err)=0 then
      raise exception 'FAIL: test-mode license gate returned %',v_err;
    end if;
  end;

  begin
    perform public.finora_set_voucher_grace(v_org,v_company,v_fy,date '2027-03-20','expired license');
    raise exception 'TEST_EXPECTED_DENIAL_NOT_RAISED: set_voucher_grace';
  exception when others then
    get stacked diagnostics v_err = message_text;
    if v_err='TEST_EXPECTED_DENIAL_NOT_RAISED: set_voucher_grace'
       or position('FINORA_CAPABILITY_REQUIRED: accounting:active_license' in v_err)=0 then
      raise exception 'FAIL: fiscal grace license gate returned %',v_err;
    end if;
  end;

  perform pg_catalog.set_config('finora.txn','license-test-txn',true);
  begin
    perform private.finora_post_event_finalize('V-LIC-POST-EVENT',v_owner,'license-test-txn',100,100);
    raise exception 'TEST_EXPECTED_DENIAL_NOT_RAISED: post_event_finalize';
  exception when others then
    get stacked diagnostics v_err = message_text;
    if v_err='TEST_EXPECTED_DENIAL_NOT_RAISED: post_event_finalize'
       or position('FINORA_CAPABILITY_REQUIRED: accounting:active_license' in v_err)=0 then
      raise exception 'FAIL: posting finalizer license gate returned %',v_err;
    end if;
  end;
end
$license_guard$;

reset role;

-- Read persisted fixture state as the database owner; the authenticated block
-- above intentionally does not receive direct table SELECT privileges.
do $license_postcheck$
declare
  v_org uuid := current_setting('finora.test.organization')::uuid;
  v_status text;
  v_count integer;
begin
  select data->>'status' into v_status from public.records
   where organization_id=v_org and collection='journalVouchers' and id='V-LIC-TRANSITION';
  if v_status<>'draft' then raise exception 'FAIL: expired transition changed voucher status to %',v_status; end if;

  select count(*)::integer into v_count from public.records
   where organization_id=v_org and collection='journalVouchers' and id='V-LIC-DELETE';
  if v_count<>1 then raise exception 'FAIL: expired delete removed the voucher'; end if;

  select data->>'status' into v_status from public.records
   where organization_id=v_org and collection='journalVouchers' and id='V-LIC-RETURN';
  if v_status<>'draft' then raise exception 'FAIL: expired return-to-draft changed status to %',v_status; end if;

  select count(*)::integer into v_count from public.records
   where organization_id=v_org and collection='journalVouchers' and id='V-LIC-DIRECT';
  if v_count<>1 then raise exception 'FAIL: expired direct-delete removed the voucher'; end if;
end
$license_postcheck$;

rollback;
\echo 'PASS: all SECURITY DEFINER accounting write gates deny expired licenses; read-only queue remains available'
