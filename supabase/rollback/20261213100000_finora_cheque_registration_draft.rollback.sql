-- Rollback for 20261213100000_finora_cheque_registration_draft.sql
-- Remove registration/balance APIs and restore the account map from 20261206040000.
begin;
drop function if exists public.finora_cheque_register_draft(text,text);
drop function if exists public.finora_counterparty_balance(uuid,text,text,boolean);
drop function if exists public.finora_pending_draft_count(uuid,text);
drop function if exists public.finora_cheque_registration_roles(text);

create or replace function public.finora_cheque_account_map(p_owner uuid, p_company text, p_role text)
returns text
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(
    (select nullif(s.data->'chequeAccounts'->>p_role,'')
       from public.records s
      where s.owner_id = p_owner and s.collection='settings' and s.id = 'settings'
      limit 1),
    case p_role
      when 'receivable'   then '1114'   -- اسناد دریافتنی
      when 'inTransit'    then '1115'   -- اسناد در جریان وصول
      when 'payable'      then '2111'   -- اسناد پرداختنی
      when 'bank'         then '1102'   -- بانک
      when 'cash'         then '1101'   -- صندوق
      else null
    end);
$$;

comment on function public.finora_cheque_account_map(uuid, text, text) is
  'نقشهٔ نقش→کد حساب برای چک. از تنظیمات شرکت خوانده می‌شود؛ پیش‌فرض فقط کدینگ استاندارد است.';

grant execute on function public.finora_cheque_account_map(uuid,text,text) to authenticated, service_role;
commit;
