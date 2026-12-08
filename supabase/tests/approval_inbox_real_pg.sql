-- ============================================================================
-- اثبات رفتاری کارتابل تأیید روی PostgreSQL واقعی (نه PGlite، نه شبیه‌ساز) و با
-- نقش واقعی `authenticated` تا RLS اعمال شود:
--   ۱) تأییدکنندهٔ هم‌سازمان درخواست را می‌بیند (باگ قبلی: کارتابل خالی بود).
--   ۲) عضو سازمان دیگر آن را نمی‌بیند (جداسازی سازمان).
--   ۳) درخواست خودِ کاربر در فهرست تصمیم‌گیری خودش نمی‌آید.
--   ۴) سیاست RLS جدول مستقل از تابع فهرست، همان قاعده را اعمال می‌کند.
--
-- نکتهٔ طراحی آزمون: ممیزی سازمان عمداً append-only و حذف‌ناپذیر است، پس این
-- آزمون چیزی را پاک نمی‌کند؛ هر اجرا هویت‌های تازه می‌سازد و تکرارپذیر می‌ماند.
-- اجرا: psql -v ON_ERROR_STOP=1 روی پایگاه‌دادهٔ تست پس از همهٔ مهاجرت‌ها.
-- ============================================================================
set client_min_messages = notice;

do $$
declare
  v_owner uuid := gen_random_uuid();
  v_peer  uuid := gen_random_uuid();
  v_out   uuid := gen_random_uuid();
  v_org   uuid;
  v_req   uuid;
  v_rows  int;
  v_visible uuid;
begin
  -- همان مسیر واقعی ثبت‌نام: تریگر پروفایل، سازمان و مجوز آزمایشی را می‌سازد.
  insert into auth.users(id,email) values
    (v_owner,'owner-'||v_owner||'@test'),
    (v_peer ,'peer-' ||v_peer ||'@test'),
    (v_out  ,'out-'  ||v_out  ||'@test');
  select o.id into v_org from public.organizations o where o.owner_user_id = v_owner;

  -- ظرفیت سازمان برای دعوت یک همکار، و عضویت فعال او.
  update public.licenses set max_users = 10, max_companies = 5, status = 'active',
         ends_at = current_date + 365 where organization_id = v_org;
  insert into public.organization_members(organization_id,user_id,is_owner) values (v_org,v_peer,false);

  -- درخواست تأیید سازمان، ثبت‌شده توسط owner.
  insert into public.finora_approval_inbox(
    owner_id,organization_id,company_id,operation,amount,requested_by,event_key,payload,status)
  values (v_owner,v_org,'CO-1','post',5000000,v_owner,'k-'||gen_random_uuid()::text,'{}'::jsonb,'pending')
  returning id into v_req;

  -- از این نقطه همهٔ خواندن‌ها با نقش واقعی کلاینت اجرا می‌شوند تا RLS اعمال شود.
  set local role authenticated;

  -- ۱) تأییدکنندهٔ هم‌سازمان: باید ببیند
  perform set_config('request.jwt.claim.sub',v_peer::text,true);
  select count(*) into v_rows from public.finora_approval_inbox where id = v_req;
  if v_rows <> 1 then raise exception 'GATE-1 FAIL: هم‌سازمان ردیف را ندید (RLS)'; end if;
  select request_id into v_visible from public.finora_approval_inbox_list('CO-1',false) where request_id = v_req;
  if v_visible is distinct from v_req then raise exception 'GATE-1 FAIL: فهرست کارتابل درخواست هم‌سازمان را برنگرداند'; end if;
  raise notice 'GATE-1 PASS: تأییدکنندهٔ هم‌سازمان درخواست را می‌بیند (RLS + فهرست)';

  -- ۲) عضو سازمان دیگر: نباید ببیند
  perform set_config('request.jwt.claim.sub',v_out::text,true);
  select count(*) into v_rows from public.finora_approval_inbox where id = v_req;
  if v_rows <> 0 then raise exception 'GATE-2 FAIL: بیگانه ردیف را دید (RLS)'; end if;
  select count(*) into v_rows from public.finora_approval_inbox_list('CO-1',false) where request_id = v_req;
  if v_rows <> 0 then raise exception 'GATE-2 FAIL: فهرست برای بیگانه ردیف داد'; end if;
  raise notice 'GATE-2 PASS: عضو سازمان دیگر درخواست را نمی‌بیند (RLS + فهرست)';

  -- ۳) درخواست خودِ کاربر در فهرست تصمیم‌گیری خودش نمی‌آید
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  select count(*) into v_rows from public.finora_approval_inbox_list('CO-1',false) where request_id = v_req;
  if v_rows <> 0 then raise exception 'GATE-3 FAIL: درخواست خودِ کاربر در کارتابل تصمیم او آمد'; end if;
  raise notice 'GATE-3 PASS: درخواست خودِ کاربر از کارتابل تصمیم خودش حذف می‌شود';

  reset role;
  perform set_config('request.jwt.claim.sub','',true);
end $$;
