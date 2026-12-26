-- Verify rollback of the zero-sum dimension candidate (run after its rollback file).
do $$
declare
  v_register text;
  v_effect text;
begin
  if to_regprocedure('public.finora_cheque_counterparty_side(text,text,text)') is not null then
    raise exception 'rollback 131600 left finora_cheque_counterparty_side';
  end if;
  if to_regprocedure('public.finora_cheque_dimension_line_count(text,jsonb)') is not null then
    raise exception 'rollback 131600 left finora_cheque_dimension_line_count';
  end if;
  select pg_get_functiondef('public.finora_cheque_register_draft(text,text)'::regprocedure) into v_register;
  select pg_get_functiondef('public.finora_cheque_post_effect(text,text,text,text)'::regprocedure) into v_effect;
  if not has_function_privilege('authenticated','public.finora_cheque_register_draft(text,text)','EXECUTE') then
    raise exception 'rollback 131600 did not restore authenticated registration EXECUTE';
  end if;
  if not has_function_privilege('authenticated','public.finora_cheque_post_effect(text,text,text,text)','EXECUTE')
     or not has_function_privilege('service_role','public.finora_cheque_post_effect(text,text,text,text)','EXECUTE') then
    raise exception 'rollback 131600 did not restore post-effect EXECUTE ACLs';
  end if;
  if position('finora_cheque_counterparty_side' in v_register) > 0
     or position('v_roles.debit_role in' in v_register) = 0 then
    raise exception 'rollback 131600 did not restore the 131000 registration definition';
  end if;
  if position('finora_cheque_counterparty_side' in v_effect) > 0
     or position('v_effect.debit_role in' in v_effect) = 0 then
    raise exception 'rollback 131600 did not restore the 130900 post-effect definition';
  end if;
  raise notice 'ROLLBACK_OK 20261213160000';
end $$;
