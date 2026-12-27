-- Verify exact rollback boundary for the wave-zero cheque source integrity migration.
do $$
declare
  v_transition text;
  v_cheque text;
  v_reset text;
  v_reopen text;
  v_delete text;
begin
  if exists(select 1 from pg_trigger where tgrelid='public.records'::regclass
      and tgname='trg_finora_guard_linked_cheque_source_mutation' and not tgisinternal) then
    raise exception 'FAIL: linked-cheque source trigger remains after rollback';
  end if;
  if exists(select 1 from pg_policies where schemaname='public'
      and tablename='finora_cheque_events' and policyname='finora_cheque_events_transition_insert') then
    raise exception 'FAIL: cheque-event INSERT policy remains after rollback';
  end if;
  select pg_get_functiondef('public.finora_voucher_transition(text,text,text)'::regprocedure) into v_transition;
  if position('cheque_event' in v_transition)>0 then
    raise exception 'FAIL: cheque_event voucher path remains after rollback';
  end if;
  select pg_get_functiondef('public.finora_cheque_transition(text,text,text)'::regprocedure) into v_cheque;
  if position('finora.cheque_transition_rpc' in v_cheque)>0
     or position('private.can_access_record' in v_cheque)>0 then
    raise exception 'FAIL: authorized cheque-transition replacement remains after rollback';
  end if;
  if has_function_privilege('anon','public.finora_cheque_transition(text,text,text)','EXECUTE') then
    raise exception 'FAIL: anon can execute cheque transition after rollback';
  end if;
  if not has_function_privilege('authenticated','public.finora_cheque_transition(text,text,text)','EXECUTE')
     or not has_function_privilege('service_role','public.finora_cheque_transition(text,text,text)','EXECUTE') then
    raise exception 'FAIL: authorized cheque-transition roles lost EXECUTE after rollback';
  end if;
  select pg_get_functiondef('public.finora_reset_linked_source(text,text,uuid,uuid,text,uuid)'::regprocedure) into v_reset;
  if position('data = data || jsonb_build_object' in v_reset)=0 then
    raise exception 'FAIL: original linked-source reset function was not restored';
  end if;
  select pg_get_functiondef('public.finora_voucher_return_to_draft(text,text)'::regprocedure) into v_reopen;
  if position('finora.cheque_source_mutation' in v_reopen)>0 then
    raise exception 'FAIL: cheque source reopen GUC remains after rollback';
  end if;
  select pg_get_functiondef('public.finora_voucher_direct_delete(text,text)'::regprocedure) into v_delete;
  if position('finora.cheque_source_mutation' in v_delete)>0 then
    raise exception 'FAIL: cheque source delete GUC remains after rollback';
  end if;
  raise notice 'PASS: cheque workflow integrity rollback restored prior function definitions and removed policy/trigger';
end $$;
