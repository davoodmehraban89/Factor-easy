-- Wave zero: fix the real three-argument organization sync, without changing RLS or ACL.
create or replace function public.finora_sync_records(p_upserts jsonb default '[]'::jsonb,p_deletes jsonb default '[]'::jsonb,p_organization_id uuid default null) returns void
language plpgsql security invoker set search_path='' as $$
declare v_org uuid:=coalesce(p_organization_id,private.default_organization_id());
  v_item record;
  v_existing record;
  v_rows integer;
begin
  if (select auth.uid()) is null then raise exception 'authentication required'; end if;
  if v_org is null or v_org not in (select private.current_organization_ids()) then raise exception 'organization membership required' using errcode='42501'; end if;
  if not private.organization_has_module_entitlement(v_org,'core',true) then raise exception 'active license required' using errcode='42501'; end if;
  if exists(select 1 from jsonb_to_recordset(coalesce(p_upserts,'[]'::jsonb)) as x(collection text,id text,data jsonb) where not private.organization_has_module_entitlement(v_org,private.collection_module(x.collection),true)) or exists(select 1 from jsonb_to_recordset(coalesce(p_deletes,'[]'::jsonb)) as d(collection text,id text) where not private.organization_has_module_entitlement(v_org,private.collection_module(d.collection),true)) then raise exception 'module entitlement required' using errcode='42501'; end if;
  -- Duplicate identities in one batch remain invalid, as with the old upsert.
  if exists(select 1 from jsonb_to_recordset(coalesce(p_upserts,'[]'::jsonb))
      as x(collection text,id text,data jsonb) group by x.collection,x.id having count(*)>1) then
    raise exception 'duplicate sync record identity' using errcode='21000';
  end if;
  -- RLS remains authoritative: lock visible editable records, update only
  -- actual changes, and use INSERT only for genuinely new records.
  -- A concurrent insertion of the same identity fails closed with 23505.
  for v_item in select x.* from jsonb_to_recordset(coalesce(p_upserts,'[]'::jsonb))
    as x(collection text,id text,data jsonb) order by x.collection,x.id
  loop
    select r.owner_id,r.data into v_existing from public.records r
     where r.organization_id=v_org and r.collection=v_item.collection and r.id=v_item.id
     for update;
    if found then
      if not coalesce(private.can_access_record(v_org,v_item.collection,v_existing.owner_id,v_existing.data,'edit')
         or (v_item.collection='officeRegistries' and private.can_access_record(v_org,v_item.collection,v_existing.owner_id,v_existing.data,'register')),false) then
        raise exception 'record update not permitted' using errcode='42501';
      end if;
      if v_existing.data is distinct from v_item.data then
        update public.records r set data=v_item.data
         where r.organization_id=v_org and r.collection=v_item.collection and r.id=v_item.id;
        get diagnostics v_rows=row_count;
        if v_rows<>1 then raise exception 'record update not permitted' using errcode='42501'; end if;
      end if;
    else
      insert into public.records(organization_id,owner_id,collection,id,data)
      values(v_org,(select auth.uid()),v_item.collection,v_item.id,v_item.data);
    end if;
  end loop;
  delete from public.records r using jsonb_to_recordset(coalesce(p_deletes,'[]'::jsonb)) as d(collection text,id text) where r.organization_id=v_org and r.collection=d.collection and r.id=d.id;
end $$;
