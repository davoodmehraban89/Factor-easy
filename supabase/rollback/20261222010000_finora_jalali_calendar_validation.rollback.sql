-- Restore the exact pre-calendar-validation function definition.
begin;

do $rollback$
declare
  v_definition text;
begin
  select function_definition
    into strict v_definition
    from private.finora_jalali_key_rollback_defs
   where id = 1;

  execute regexp_replace(v_definition, E';[[:space:]]*$', '');
end
$rollback$;

drop table private.finora_jalali_key_rollback_defs;

commit;
