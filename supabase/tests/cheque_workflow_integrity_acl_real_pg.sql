-- Forward acceptance for the cheque SECURITY DEFINER RPC.
-- This test runs only on the disposable PostgreSQL migration database in CI.
do $acl_check$
declare
  v_oid oid := 'public.finora_cheque_transition(text,text,text)'::regprocedure;
  v_security_definer boolean;
  v_config text[];
  v_definition text;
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
  raise notice 'PASS: cheque transition SECURITY DEFINER RPC is tenant-bound, search_path-pinned and callable only by authenticated/service_role';
end
$acl_check$;
