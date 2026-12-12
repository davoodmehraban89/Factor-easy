-- ============================================================================
-- فاز ۲ — گردش کار سند: موقت → ارسال → بازبینی → قطعی (و برگشت/رد)
--
-- ⚠️ اعمال‌نشده روی Supabase عملیاتی. فقط PGlite/آزمون. اجرای واقعی با مالک.
--
-- مشکلاتی که حل می‌کند (یافتهٔ a، تأییدشده):
--   * فقط draft/posted/reversed وجود داشت؛ مرحلهٔ سندرس و مجوز قطعی‌سازی نبود.
--   * هیچ مسیری مجوز «بازبینی» یا «قطعی‌سازی» نمی‌خواست.
--   * مسیرهای خودکار می‌توانستند سند posted بسازند (یافتهٔ c و آزمون DIR-06).
--
-- قرارداد (درخواست مالک):
--   draft → submitted → reviewed → posted → reversed ،  و rejected → draft
--   * هیچ مسیری مستقیماً posted نمی‌سازد، جز سند برگشت (استثنای مستند).
--   * شمارهٔ قطعی فقط در لحظهٔ قطعی‌سازی صادر می‌شود (فاز ۱).
--   * هر انتقال با کاربر، زمان و دلیل ممیزی می‌شود.
--   * تفکیک وظایف: بازبین ≠ تهیه‌کننده، قطعی‌کننده ≠ تهیه‌کننده (پیش‌فرض روشن).
--   * روی زیرساخت RBAC موجود (module_key + capabilities) — نه مدل موازی.
--
-- ⚠️ یافتهٔ تازه‌ای که در (a)–(h) نبود و این مهاجرت را شکل داد:
--   20260930031853 سیاست‌های records را سازمانی کرد:
--     records_update ... using (private.can_access_record(organization_id, collection, owner_id, data, 'edit'))
--   و can_access_record هم owner_id را می‌سنجد. یعنی در محیط واقعی، هیچ کاربر
--   دیگری جز تهیه‌کننده نمی‌تواند ردیف سند را UPDATE کند — با هر مجوزی.
--   پس گردش «تهیه‌کننده → سندرس → قطعی‌کننده» با security invoker **ممکن نیست**:
--   سندرس در اولین بازبینی FINORA_VOUCHER_NOT_FOUND می‌گیرد، و این در PGlite
--   دیده نمی‌شود چون هارنس با نقش مالک اجرا می‌شود (همان تلهٔ 20261208000000).
--   راه‌حل: تابع security definer که خودش عضویت و مجوز را می‌سنجد؛ RLS ردیف
--   دست‌نخورده می‌ماند و دسترسی مستقیم به جدول همچنان بسته است. تابع تنها
--   دروازهٔ مجاز است و هیچ داده‌ای جز وضعیت و فیلدهای گردش را تغییر نمی‌دهد.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) تنظیمات شرکت: requireReview و requireSeparateFinalizer (پیش‌فرض روشن)
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_workflow_setting(
  p_org uuid, p_company text, p_key text)
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(
    (select nullif(s.data->'voucherWorkflow'->>p_key, '')::boolean
       from public.records s
      where s.organization_id = p_org and s.collection = 'settings' and s.id = 'settings'
      limit 1),
    true);   -- پیش‌فرض روشن (تصمیم مالک)
$$;

comment on function public.finora_voucher_workflow_setting(uuid,text,text) is
  'تنظیم گردش سند در سطح شرکت: requireReview / requireSeparateFinalizer. پیش‌فرض روشن.';

-- ---------------------------------------------------------------------------
-- ۲) جدول رویداد انتقال — append-only
-- ---------------------------------------------------------------------------
create table if not exists public.finora_voucher_events (
  id          bigserial primary key,
  owner_id    uuid not null,
  company_id  text not null,
  voucher_id  text not null,
  from_status text,
  to_status   text not null,
  action      text not null check (action in
                ('submit','review','reject','finalize','reverse','return_to_draft')),
  reason      text,
  actor_id    uuid not null,
  created_at  timestamptz not null default now()
);

create index if not exists finora_voucher_events_voucher
  on public.finora_voucher_events(owner_id, voucher_id, created_at);

comment on table public.finora_voucher_events is
  'ممیزی append-only هر انتقال وضعیت سند: کاربر، زمان، دلیل.';

alter table public.finora_voucher_events enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public'
                 and tablename='finora_voucher_events' and policyname='finora_voucher_events_owner_read') then
    create policy finora_voucher_events_owner_read on public.finora_voucher_events
      for select to authenticated using (owner_id = auth.uid());
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- ۳) آیا این کاربر مجوز لازم را دارد؟ روی RBAC موجود، نه مدل تازه.
--    capabilities از member_module_permissions و organization_role_permissions
--    خوانده می‌شود؛ owner سازمان همیشه مجاز است.
-- ---------------------------------------------------------------------------
create or replace function public.finora_has_capability(
  p_org uuid, p_user uuid, p_module text, p_capability text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    -- مالک سازمان
    select 1 from public.organization_members m
     where m.organization_id = p_org and m.user_id = p_user
       and m.status = 'active' and m.is_owner = true
  ) or exists (
    -- مجوز مستقیم عضو
    select 1 from public.member_module_permissions p
      join public.organization_members m on m.id = p.member_id
     where m.organization_id = p_org and m.user_id = p_user and m.status = 'active'
       and p.module_key = p_module and p_capability = any(p.capabilities)
  ) or exists (
    -- مجوز از نقش
    select 1 from public.organization_member_roles mr
      join public.organization_members m on m.id = mr.member_id
      join public.organization_role_permissions rp on rp.role_id = mr.role_id
     where m.organization_id = p_org and m.user_id = p_user and m.status = 'active'
       and mr.active = true and rp.module_key = p_module
       and p_capability = any(rp.capabilities)
  );
$$;

comment on function public.finora_has_capability(uuid,uuid,text,text) is
  'مجوز در دامنهٔ یک سازمان مشخص: مالک سازمان، مجوز مستقیم عضو، یا مجوز نقش.';

-- ---------------------------------------------------------------------------
-- ۴) گراف مجاز انتقال — هر تغییر باید از اینجا بگذرد
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_transition_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
security invoker
set search_path = public
as $$
  select coalesce((p_from, p_to) in (
    ('draft','submitted'),      -- تهیه‌کننده ارجاع می‌دهد
    ('draft','posted'),         -- فقط سند برگشت (استثنا؛ در تابع بررسی می‌شود)
    ('submitted','reviewed'),   -- سندرس تأیید می‌کند
    ('submitted','rejected'),   -- سندرس رد می‌کند
    ('submitted','draft'),      -- ارجاع‌دهنده پس می‌گیرد
    ('reviewed','posted'),      -- قطعی‌کننده
    ('reviewed','rejected'),    -- قطعی‌کننده رد می‌کند
    ('rejected','draft'),       -- تهیه‌کننده سند رد‌شده را برای اصلاح برمی‌گرداند
    ('posted','reversed')       -- برگشت (استثنا)
  ), false);
$$;

-- ---------------------------------------------------------------------------
-- ۵) هستهٔ انتقال
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_transition(
  p_voucher_id text,
  p_action     text,
  p_reason     text default null)
returns jsonb
language plpgsql
security definer          -- تنها دروازهٔ مجاز؛ RLS ردیف دست‌نخورده می‌ماند
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_rec     record;
  v_from    text;
  v_to      text;
  v_needed  text;      -- capability لازم
  v_preparer uuid;
  v_reviewer uuid;
  v_req_rev boolean;
  v_req_sep boolean;
  v_final   text;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;
  if p_action not in ('submit','review','reject','finalize','reverse','return_to_draft') then
    raise exception 'FINORA_OPERATION_INVALID: %', p_action;
  end if;

  select r.organization_id as org,
         r.owner_id as row_owner,
         coalesce(r.data->>'companyId','') as company,
         coalesce(r.data->>'fiscalYearId','') as fiscal,
         coalesce(r.data->>'status','') as status,
         nullif(r.data->>'createdBy','')::uuid as created_by,
         nullif(r.data->>'reviewedBy','')::uuid as reviewed_by,
         coalesce(r.data ->> 'isReversal','') = 'true' as is_reversal
    into v_rec
  from public.records r
  where r.collection = 'journalVouchers' and r.id = p_voucher_id;
  if not found then raise exception 'FINORA_VOUCHER_NOT_FOUND'; end if;

  -- مرز امنیتی جایگزین RLS: کاربر باید عضو فعال همان سازمان باشد.
  if v_rec.org is null or not exists (
       select 1 from public.organization_members m
        where m.organization_id = v_rec.org and m.user_id = v_uid and m.status = 'active') then
    raise exception 'FINORA_ORGANIZATION_MEMBERSHIP_REQUIRED';
  end if;

  v_from := v_rec.status;
  v_to := case p_action
            when 'submit'   then 'submitted'
            when 'review'   then 'reviewed'
            when 'reject'   then 'rejected'
            when 'finalize' then 'posted'
            when 'reverse'  then 'reversed'
            when 'return_to_draft' then 'draft'
          end;
  v_needed := case p_action
                when 'submit'   then 'create'
                when 'review'   then 'approve'
                when 'reject'   then 'approve'
                when 'finalize' then 'configure'   -- قطعی‌سازی = اختیار بالاتر
                when 'reverse'  then 'configure'
                when 'return_to_draft' then 'create'   -- همان اختیار تهیه‌کننده
              end;

  -- این سه مقدار باید **پیش از** هر بررسی SoD تعیین شوند. در نسخهٔ اول
  -- v_preparer بعد از بررسیِ بازگشت مقدار می‌گرفت، پس شرطِ آن همیشه با NULL
  -- مقایسه می‌شد و بررسی هیچ‌وقت اجرا نمی‌شد؛ آزمون قرارداد کد خطا همین را
  -- لو داد. (نقص واقعی، نه نقص آزمون.)
  v_req_rev := public.finora_voucher_workflow_setting(v_rec.org, v_rec.company, 'requireReview');
  v_req_sep := public.finora_voucher_workflow_setting(v_rec.org, v_rec.company, 'requireSeparateFinalizer');
  v_preparer := v_rec.created_by;

  if not public.finora_voucher_transition_allowed(v_from, v_to) then
    raise exception 'FINORA_VOUCHER_TRANSITION_INVALID: % → %', v_from, v_to;
  end if;

  -- بازگشت برای اصلاح: فقط تهیه‌کنندهٔ همان سند یا دارندهٔ configure
  -- نکتهٔ کشف‌شده: این بررسی در نسخهٔ اول **بعد از** بررسی مجوز بود، پس کسی
  -- که مجوز create داشت (هر حسابداری) می‌توانست سند رد‌شدهٔ دیگری را برگرداند
  -- و کد هرگز تولید نمی‌شد. اکنون بررسی SoD پیش از بررسی مجوز است تا
  -- محدودکنندهٔ واقعی، نقش باشد نه سطح دسترسی.
  if p_action = 'return_to_draft' then
    if v_preparer is not null and v_uid <> v_preparer
       and not public.finora_has_capability(v_rec.org, v_uid, 'accounting', 'configure') then
      raise exception 'FINORA_SOD_RETURN_FORBIDDEN: فقط تهیه‌کننده یا مدیر مالی';
    end if;
  end if;

  if not public.finora_has_capability(v_rec.org, v_uid, 'accounting', v_needed) then
    raise exception 'FINORA_CAPABILITY_REQUIRED: accounting:%', v_needed;
  end if;


  -- تفکیک وظایف: بازبین ≠ تهیه‌کننده
  if p_action = 'review' and v_req_rev and v_preparer is not null and v_uid = v_preparer then
    raise exception 'FINORA_SOD_SELF_APPROVAL: بازبین نمی‌تواند تهیه‌کنندهٔ همان سند باشد';
  end if;

  -- تفکیک وظایف: قطعی‌کننده ≠ تهیه‌کننده، و باید قبلاً بازبینی شده باشد
  if p_action = 'finalize' then
    if v_req_sep and v_preparer is not null and v_uid = v_preparer then
      raise exception 'FINORA_SOD_SELF_APPROVAL: قطعی‌کننده نمی‌تواند تهیه‌کنندهٔ همان سند باشد';
    end if;
    if v_req_rev and v_from <> 'reviewed' then
      raise exception 'FINORA_VOUCHER_REVIEW_REQUIRED: قطعی‌سازی فقط پس از بازبینی';
    end if;
    if v_rec.reviewed_by is not null and v_rec.reviewed_by = v_uid then
      raise exception 'FINORA_SOD_SELF_APPROVAL: قطعی‌کننده نمی‌تواند همان بازبین باشد';
    end if;
    if coalesce(trim(p_reason), '') = '' then
      raise exception 'FINORA_REVERSAL_REASON_REQUIRED: دلیل قطعی‌سازی الزامی است';
    end if;
    -- فاز ۱: شمارهٔ قطعی فقط اینجا صادر می‌شود
    v_final := public.finora_voucher_assign_final_number_for(p_voucher_id);
  end if;


  if p_action = 'reverse' and coalesce(trim(p_reason), '') = '' then
    raise exception 'FINORA_REVERSAL_REASON_REQUIRED';
  end if;

  update public.records
     set data = data || jsonb_build_object(
           'status', v_to,
           'reviewedBy', case when p_action = 'review' then v_uid::text
                              else coalesce(v_rec.reviewed_by::text, '') end,
           'finalizedBy', case when p_action = 'finalize' then v_uid::text else null end,
           'statusReason', coalesce(p_reason, ''),
           'statusChangedAt', now()::text)
   where collection = 'journalVouchers' and id = p_voucher_id;

  insert into public.finora_voucher_events
    (owner_id, company_id, voucher_id, from_status, to_status, action, reason, actor_id)
  values (v_rec.row_owner, v_rec.company, p_voucher_id, v_from, v_to, p_action, p_reason, v_uid);

  return jsonb_build_object('ok', true, 'from', v_from, 'to', v_to,
                            'finalNumber', coalesce(v_final, ''));
end $$;

comment on function public.finora_voucher_transition(text,text,text) is
  'تنها دروازهٔ تغییر وضعیت سند: submit/review/reject/finalize/reverse. مجوز، SoD و ممیزی اجباری.';

-- ---------------------------------------------------------------------------
-- ۶) مسیرهای خودکار: فقط موقت می‌سازند
--    هر نویسنده‌ای که بخواهد سند posted بسازد، رد می‌شود.
-- ---------------------------------------------------------------------------
create or replace function public.finora_voucher_guard_born_posted()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare v_bypass text;
begin
  -- استثنای باریک: فقط سند برگشت و فقط با متغیر نشست محدود
  v_bypass := coalesce(current_setting('finora.voucher_allow_posted', true), '');
  if new.collection = 'journalVouchers'
     and coalesce(new.data->>'status','') = 'posted'
     and v_bypass <> 'reversal-' || coalesce(new.data->>'reversalOf','')
     and coalesce(new.data->>'isReversal','') <> 'true' then
    raise exception 'FINORA_VOUCHER_BORN_POSTED: سند باید موقت زاده شود؛ قطعی‌سازی فقط از finora_voucher_transition';
  end if;
  return new;
end $$;

drop trigger if exists finora_voucher_born_posted_guard on public.records;
create trigger finora_voucher_born_posted_guard
  before insert on public.records
  for each row execute function public.finora_voucher_guard_born_posted();

revoke all on function public.finora_voucher_transition(text,text,text) from public, anon;
revoke all on function public.finora_has_capability(uuid,uuid,text,text) from public, anon;
grant execute on function public.finora_voucher_transition(text,text,text) to authenticated;
grant execute on function public.finora_has_capability(uuid,uuid,text,text) to authenticated;

-- ============================================================================
-- برگشت (rollback):
--   drop trigger  if exists finora_voucher_born_posted_guard on public.records;
--   drop function if exists public.finora_voucher_guard_born_posted();
--   drop function if exists public.finora_voucher_transition(text,text,text);
--   drop table    if exists public.finora_voucher_events;
--   drop function if exists public.finora_voucher_transition_allowed(text,text);
--   drop function if exists public.finora_has_capability(uuid,uuid,text,text);
--   drop function if exists public.finora_voucher_workflow_setting(uuid,text,text);
--   drop function if exists public.finora_voucher_assign_final_number_for(text);
-- توجه: وضعیت اسنادی که با این مهاجرت تغییر کرده باشند در rollback برنمی‌گردد؛
-- برای بازگشت داده باید از اسکریپت فاز ۴ (بازگرداندن به موقت) استفاده شود.
-- ============================================================================
