do $rollback$ declare v_ddl text; begin
 select ddl into strict v_ddl from private.finora_fiscal_rollback_defs where id=1; execute v_ddl;
 select ddl into strict v_ddl from private.finora_fiscal_rollback_defs where id=2; execute v_ddl;
end $rollback$;
drop function if exists public.finora_list_voucher_grace(uuid,text,text);
drop function if exists public.finora_set_voucher_grace(uuid,text,text,date,text);
drop trigger if exists finora_company_year_grace_immutable on private.finora_company_year_grace;
drop function if exists private.finora_company_year_grace_immutable();
drop table if exists private.finora_company_year_grace;
do $restore_caps$
declare r record;
begin
 for r in select * from private.finora_fiscal_rollback_constraints loop
  execute format('alter table %s drop constraint %I',r.table_name::regclass,r.constraint_name);
  execute format('alter table %s add constraint %I %s',r.table_name::regclass,r.constraint_name,r.constraint_def);
 end loop;
end $restore_caps$;
drop table if exists private.finora_fiscal_rollback_constraints;
drop table if exists private.finora_fiscal_rollback_defs;
alter table public.finora_voucher_events drop column if exists fiscal_evidence;
drop function if exists public.finora_jalali_date(date);
drop trigger if exists zz_finora_official_date on public.records;
create trigger zz_finora_official_date before update on public.records for each row execute function public.finora_official_date_guard();
comment on function public.finora_official_date_guard() is 'هنگام قطعی‌سازی: تاریخ رسمی = روز قطعی‌سازی، تاریخ صدور حفظ می‌شود.';
comment on function public.finora_voucher_transition(text,text,text) is 'دروازهٔ گردش سروری با قفل ردیف، SoD، مرز سازمان، نوع سند و جلوگیری از پرش draft→posted.';
select 'ROLLBACK_OK: fiscal-year finalization candidate reverted; posted rows untouched' as result;