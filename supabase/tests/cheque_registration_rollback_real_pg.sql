-- Verify rollback of cheque registration (run after its rollback file).
do $$
declare
  v_map text;
begin
  if to_regprocedure('public.finora_cheque_register_draft(text,text)') is not null then
    raise exception 'rollback 131000 left finora_cheque_register_draft';
  end if;
  if to_regprocedure('public.finora_cheque_registration_roles(text)') is not null then
    raise exception 'rollback 131000 left finora_cheque_registration_roles';
  end if;
  if to_regprocedure('public.finora_counterparty_balance(uuid,text,text,boolean)') is not null then
    raise exception 'rollback 131000 left finora_counterparty_balance';
  end if;
  if to_regprocedure('public.finora_pending_draft_count(uuid,text)') is not null then
    raise exception 'rollback 131000 left finora_pending_draft_count';
  end if;
  if not has_function_privilege('authenticated','public.finora_cheque_account_map(uuid,text,text)','EXECUTE')
     or not has_function_privilege('service_role','public.finora_cheque_account_map(uuid,text,text)','EXECUTE') then
    raise exception 'rollback 131000 did not restore account-map EXECUTE ACLs';
  end if;
  select pg_get_functiondef('public.finora_cheque_account_map(uuid,text,text)'::regprocedure) into v_map;
  if position('counterpartyReceivable' in v_map) > 0
     or position('1114' in v_map) = 0
     or position('2111' in v_map) = 0 then
    raise exception 'rollback 131000 did not restore the 060400 account map';
  end if;
  raise notice 'ROLLBACK_OK 20261213100000';
end $$;
