-- Verify that the fiscal candidate rollback removes only its own schema additions.
do $$
declare v_count integer; v_def text;
begin
 if to_regclass('private.finora_company_year_grace') is not null then
  raise exception 'FAIL: fiscal grace table survived rollback';
 end if;
 if to_regclass('private.finora_fiscal_rollback_defs') is not null
    or to_regclass('private.finora_fiscal_rollback_constraints') is not null then
  raise exception 'FAIL: rollback snapshots survived rollback';
 end if;
 if exists(select 1 from information_schema.columns where table_schema='public'
   and table_name='finora_voucher_events' and column_name='fiscal_evidence') then
  raise exception 'FAIL: fiscal audit column survived rollback';
 end if;
 if not exists(select 1 from pg_trigger where tgrelid='public.records'::regclass
   and tgname='zz_finora_official_date' and not tgisinternal) then
  raise exception 'FAIL: original official-date trigger was not restored';
 end if;
 if to_regprocedure('public.finora_set_voucher_grace(uuid,text,text,date,text)') is not null
    or to_regprocedure('public.finora_list_voucher_grace(uuid,text,text)') is not null
    or to_regprocedure('public.finora_jalali_date(date)') is not null then
  raise exception 'FAIL: fiscal candidate helper functions survived rollback';
 end if;
 select count(*) into v_count from pg_constraint c
  where c.contype='c' and c.conrelid in
   ('public.member_module_permissions'::regclass,'public.organization_role_permissions'::regclass)
   and pg_get_constraintdef(c.oid) like '%capabilities <@%';
 if v_count<>2 then raise exception 'FAIL: capability constraints were not restored (% found)',v_count; end if;
 select pg_get_functiondef('public.finora_voucher_transition(text,text,text)'::regprocedure) into v_def;
 if position('finora_company_year_grace' in v_def)>0 then
  raise exception 'FAIL: pre-candidate transition function was not restored';
 end if;
 if has_function_privilege('anon','public.finora_official_date_guard()','EXECUTE')
    or has_function_privilege('authenticated','public.finora_official_date_guard()','EXECUTE')
    or has_function_privilege('service_role','public.finora_official_date_guard()','EXECUTE') then
  raise exception 'FAIL: trigger-only official-date guard is externally executable after rollback';
 end if;
 raise notice 'PASS: fiscal rollback restored transition, capability constraints and official-date trigger; no fiscal artifacts remain';
end $$;
