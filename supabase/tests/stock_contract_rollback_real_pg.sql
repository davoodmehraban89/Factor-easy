-- Verify rollback of the stock contract privilege migration.
do $$
declare
  v_rls boolean;
  v_comment text;
begin
  if exists (
    select 1 from pg_policies
    where schemaname='public' and tablename='finora_stock_movements'
      and policyname='finora_stock_movements_insert'
  ) then
    raise exception 'rollback 07000001 left the insert policy';
  end if;
  if has_table_privilege('authenticated','public.finora_stock_movements','INSERT') then
    raise exception 'rollback 07000001 left INSERT privilege';
  end if;
  if not has_table_privilege('authenticated','public.finora_stock_movements','SELECT') then
    raise exception 'rollback 07000001 removed SELECT privilege';
  end if;
  if has_table_privilege('authenticated','public.finora_stock_movements','UPDATE')
     or has_table_privilege('authenticated','public.finora_stock_movements','DELETE') then
    raise exception 'rollback 07000001 widened UPDATE/DELETE privileges';
  end if;
  select c.relrowsecurity into v_rls
    from pg_class c where c.oid='public.finora_stock_movements'::regclass;
  if not coalesce(v_rls,false) then
    raise exception 'rollback 07000001 disabled RLS';
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname='public' and tablename='finora_stock_movements'
      and policyname='finora_stock_movements_owner' and cmd='SELECT'
  ) then
    raise exception 'rollback 07000001 removed owner SELECT policy';
  end if;
  select obj_description('public.finora_stock_movements'::regclass,'pg_class')
    into v_comment;
  if v_comment is distinct from 'کاردکس append-only. موجودی و میانگین موزون از همین ردیف‌ها محاسبه می‌شود (گیت P04-k).' then
    raise exception 'rollback 07000001 did not restore the table comment';
  end if;
  raise notice 'ROLLBACK_OK 20261207000001';
end $$;
