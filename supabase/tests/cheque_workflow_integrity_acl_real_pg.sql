-- Forward acceptance for the cheque SECURITY DEFINER RPC.
-- This test runs only on the disposable PostgreSQL migration database in CI.
do $acl_check$
declare
  v_oid oid := 'public.finora_cheque_transition(text,text,text)'::regprocedure;
  v_security_definer boolean;
  v_config text[];
  v_definition text;
  v_exposed text[];
begin
  select p.prosecdef,p.proconfig,pg_catalog.pg_get_functiondef(p.oid)
    into v_security_definer,v_config,v_definition
    from pg_catalog.pg_proc p where p.oid=v_oid;

  if v_security_definer is distinct from true then
    raise exception 'FAIL: cheque transition RPC must remain SECURITY DEFINER';
  end if;
  if not coalesce(v_config,array[]::text[]) @> array['search_path=""']::text[] then
    raise exception 'FAIL: cheque transition RPC must pin an empty search_path: %',v_config;
  end if;
  if has_function_privilege('anon',v_oid,'EXECUTE') then
    raise exception 'FAIL: anon can execute SECURITY DEFINER cheque transition RPC';
  end if;
  if has_function_privilege('authenticated',v_oid,'EXECUTE') is distinct from true
     or has_function_privilege('service_role',v_oid,'EXECUTE') is distinct from true then
    raise exception 'FAIL: authenticated/service_role must retain cheque transition EXECUTE';
  end if;
  if exists (
    select 1
      from pg_catalog.pg_proc p
      cross join lateral pg_catalog.aclexplode(
        coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
     where p.oid=v_oid and a.grantee=0 and a.privilege_type='EXECUTE'
  ) then
    raise exception 'FAIL: PUBLIC still has EXECUTE on SECURITY DEFINER cheque transition RPC';
  end if;
  if position('auth.uid()' in v_definition)=0
     or position('organization_members' in v_definition)=0
     or position('private.can_access_record' in v_definition)=0 then
    raise exception 'FAIL: cheque transition RPC lost its actor, tenant or capability checks';
  end if;
  -- Global invariant: no public-schema SECURITY DEFINER routine is callable by anon/PUBLIC.
  select array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text)
    into v_exposed
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public'
     and p.prosecdef
     and has_function_privilege('anon',p.oid,'EXECUTE');
  if v_exposed is not null then
    raise exception 'FAIL: public SECURITY DEFINER routines executable by anon: %',v_exposed;
  end if;

  -- Internal helpers must not become PostgREST RPCs.
  if has_function_privilege('anon','public.finora_assert_numbering_installed()','EXECUTE')
     or has_function_privilege('authenticated','public.finora_assert_numbering_installed()','EXECUTE')
     or has_function_privilege('service_role','public.finora_assert_numbering_installed()','EXECUTE') then
    raise exception 'FAIL: internal numbering assertion helper is externally executable';
  end if;
  if has_function_privilege('anon','public.finora_official_date_guard()','EXECUTE')
     or has_function_privilege('authenticated','public.finora_official_date_guard()','EXECUTE')
     or has_function_privilege('service_role','public.finora_official_date_guard()','EXECUTE') then
    raise exception 'FAIL: trigger-only official-date guard is externally executable';
  end if;
  if has_function_privilege('anon','public.finora_voucher_company_boundary_guard()','EXECUTE')
     or has_function_privilege('authenticated','public.finora_voucher_company_boundary_guard()','EXECUTE')
     or has_function_privilege('service_role','public.finora_voucher_company_boundary_guard()','EXECUTE') then
    raise exception 'FAIL: trigger-only company-boundary guard is externally executable';
  end if;
  if has_function_privilege('anon','public.finora_company_allowed(uuid,uuid,uuid)','EXECUTE')
     or has_function_privilege('authenticated','public.finora_company_allowed(uuid,uuid,uuid)','EXECUTE')
     or has_function_privilege('service_role','public.finora_company_allowed(uuid,uuid,uuid)','EXECUTE') then
    raise exception 'FAIL: arbitrary-user company_allowed helper is externally executable';
  end if;
  if not has_function_privilege('authenticated','public.finora_require_company_access(uuid,uuid,text)','EXECUTE') then
    raise exception 'FAIL: authenticated company access RPC lost its grant';
  end if;
  select p.proconfig into v_config from pg_catalog.pg_proc p where p.oid='public.finora_require_company_access(uuid,uuid,text)'::regprocedure;
  if not coalesce(v_config,array[]::text[]) @> array['search_path=""']::text[] then
    raise exception 'FAIL: finora_require_company_access search_path is not pinned empty';
  end if;
  select p.proconfig into v_config from pg_catalog.pg_proc p where p.oid='public.finora_company_allowed(uuid,uuid,uuid)'::regprocedure;
  if not coalesce(v_config,array[]::text[]) @> array['search_path=""']::text[] then
    raise exception 'FAIL: finora_company_allowed search_path is not pinned empty';
  end if;
  select p.proconfig into v_config from pg_catalog.pg_proc p where p.oid='public.finora_voucher_company_boundary_guard()'::regprocedure;
  if not coalesce(v_config,array[]::text[]) @> array['search_path=""']::text[] then
    raise exception 'FAIL: company-boundary trigger search_path is not pinned empty';
  end if;
  raise notice 'PASS: cheque transition SECURITY DEFINER RPC is tenant-bound, search_path-pinned and callable only by authenticated/service_role';
end
$acl_check$;
