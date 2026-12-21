do $rollback_test$
declare
  v_definition text;
begin
  if to_regclass('private.finora_jalali_key_rollback_defs') is not null then
    raise exception 'FAIL: Jalali rollback snapshot table remains';
  end if;

  select pg_get_functiondef('public.finora_jalali_key(text)'::regprocedure)
    into strict v_definition;

  if position('language sql' in lower(v_definition)) = 0
     or position('p_date ~' in lower(v_definition)) = 0
     or position('make_date' in lower(v_definition)) > 0 then
    raise exception 'FAIL: rollback did not restore the exact pre-migration regex function: %', v_definition;
  end if;

  if public.finora_jalali_key('1404/12/30') is distinct from 14041230
     or public.finora_jalali_key('1405/13/01') is distinct from 14051301 then
    raise exception 'FAIL: rollback did not restore pre-migration key behavior';
  end if;

  raise notice 'PASS: Jalali rollback restored the prior function and removed its private snapshot';
end
$rollback_test$;
