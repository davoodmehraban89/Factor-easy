-- Verify the rollback restores the original three-argument invoker path without changing ACL.
do $$
declare v_fn text; v_definer boolean;
begin
  select pg_get_functiondef(p.oid),p.prosecdef into strict v_fn,v_definer
  from pg_proc p where p.oid='public.finora_sync_records(jsonb,jsonb,uuid)'::regprocedure;
  if v_definer or position('on conflict (organization_id,collection,id) do update set data=excluded.data' in lower(v_fn))=0
     or position('for v_item' in lower(v_fn))>0 then
    raise exception 'FAIL: rollback did not restore original organization sync invoker';
  end if;
  if not has_function_privilege('authenticated','public.finora_sync_records(jsonb,jsonb,uuid)','EXECUTE')
    or has_function_privilege('anon','public.finora_sync_records(jsonb,jsonb,uuid)','EXECUTE') then
    raise exception 'FAIL: sync function ACL changed';
  end if;
  raise notice 'PASS: original organization sync rollback and ACL verified';
end $$;
