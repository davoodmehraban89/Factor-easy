-- Verify rollback of cheque post-effect (run after its rollback file).
do $$
declare
  v_effect text;
begin
  select pg_get_functiondef('public.finora_cheque_post_effect(text,text,text,text)'::regprocedure) into v_effect;
  if position('counterpartyDimensionLines' in v_effect) > 0
     or position('finora_cheque_ledger_effect' in v_effect) = 0
     or position('counterpartyReceivable' in v_effect) > 0 then
    raise exception 'rollback 130900 did not restore the 060400 ledger effect definition';
  end if;
  if to_regprocedure('public.finora_cheque_transition_with_ledger(text,text,text,text)') is null then
    raise exception 'rollback 130900 unexpectedly removed the base transition wrapper';
  end if;
  raise notice 'ROLLBACK_OK 20261213090000';
end $$;
