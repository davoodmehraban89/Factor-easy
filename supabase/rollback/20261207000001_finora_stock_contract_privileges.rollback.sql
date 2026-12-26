-- Rollback for 20261207000001_finora_stock_contract_privileges.sql
-- Restore the pre-migration append-only surface: SELECT only for authenticated.
begin;
drop policy if exists finora_stock_movements_insert on public.finora_stock_movements;
revoke insert on public.finora_stock_movements from authenticated;
comment on table public.finora_stock_movements is
  'کاردکس append-only. موجودی و میانگین موزون از همین ردیف‌ها محاسبه می‌شود (گیت P04-k).';
commit;
