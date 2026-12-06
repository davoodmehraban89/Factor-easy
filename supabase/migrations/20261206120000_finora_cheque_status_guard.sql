-- ============================================================================
-- FINORA — بستن شکاف دور زدن ماشین حالت چک از مسیر کلاینت
-- ============================================================================
-- مسئلهٔ حل‌شده:
--   ماشین حالت R3 (ADR-009) فقط «انتقال» را کنترل می‌کرد. دو مسیر باز مانده بود
--   و کلاینت واقعی (`commitSaveCheque` در js/operations.js) از هر دو استفاده می‌کند:
--     ۱) INSERT چک با وضعیت دلخواه dropdown («باطل»، «وصول‌شده»، …)
--        → چکی که هرگز ثبت/خوابانده نشده وضعیت نهایی دارد و هیچ سندی هم ندارد.
--     ۲) UPDATE از «ثبت‌شده» به «وصول‌شده» بدون هیچ رویداد
--        → نه سند دفتری، نه تاریخچه، نه دلیل.
--
-- تصمیم (ADR-018):
--   ۱) چک فقط با وضعیت `registered` متولد می‌شود.
--   ۲) تغییر وضعیت فقط با **شاهد تراکنشی** مجاز است: در همان تراکنش، یک رکورد
--      `finora_cheque_events` با `id = txid_current()` موجود باشد. آن جدول فقط
--      `select` برای کلاینت دارد و هیچ policy نوشتن ندارد.
--   ۳) شاهد **قابل جعل نیست**: نسخهٔ اول من یک GUC (`set_config`) بود و آزمایش
--      نشان داد کلاینت می‌تواند آن را خودش ست کند — امنیت کاذب. رد شد.
--   ۴) اصلاح فیلدهای غیروضعیتی (بانک، مبلغ پیش از تعیین‌تکلیف، سررسید) آزاد است.
--
-- ⚠️ فقط افزودنی. مسیر برگشت در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) ستون شاهد تراکنش روی رویداد
-- ---------------------------------------------------------------------------
alter table public.finora_cheque_events
  add column if not exists txid bigint;

comment on column public.finora_cheque_events.txid is
  'شناسهٔ تراکنشی که رویداد را نوشت. گارد وضعیت فقط با همین شاهد، تغییر را مجاز می‌داند.';

create index if not exists finora_cheque_events_txid
  on public.finora_cheque_events(owner_id, txid);

-- ---------------------------------------------------------------------------
-- ۲) تابع انتقال، شاهد را می‌نویسد
--    بدنهٔ R3 عیناً حفظ می‌شود؛ فقط INSERT رویداد یک ستون txid می‌گیرد.
-- ---------------------------------------------------------------------------
do $outer$
declare
  v_src text;
begin
  select pg_get_functiondef(p.oid) into v_src
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'finora_cheque_transition'
  limit 1;

  if v_src is null then
    raise exception 'FINORA_MIGRATION_ORDER: finora_cheque_transition must exist before the status guard';
  end if;

  -- idempotent: اگر شاهد از قبل هست، دوباره ننویس
  if position('txid_current()' in v_src) = 0 then
    -- شاهد باید در همان INSERT نوشته شود: جدول رویداد append-only است و هر UPDATE
    -- (حتی بی‌اثر) با FINORA_CHEQUE_EVENT_IMMUTABLE رد می‌شود — همان دام فاز ۲.
    v_src := replace(
      v_src,
      'insert into public.finora_cheque_events(owner_id, company_id, cheque_id, from_status, to_status, amount, reason, actor_id)',
      'insert into public.finora_cheque_events(owner_id, company_id, cheque_id, from_status, to_status, amount, reason, actor_id, txid)'
    );
    v_src := replace(
      v_src,
      'values (v_owner, v_company, p_cheque_id, v_from, p_to_status, v_amount, nullif(btrim(coalesce(p_reason,'''')),''''), v_uid);',
      'values (v_owner, v_company, p_cheque_id, v_from, p_to_status, v_amount, nullif(btrim(coalesce(p_reason,'''')),''''), v_uid, txid_current());'
    );
    execute v_src;
  end if;
end $outer$;

-- ---------------------------------------------------------------------------
-- ۳) گارد: تولد فقط registered، تغییر وضعیت فقط با شاهد تراکنشی
-- ---------------------------------------------------------------------------
create or replace function public.finora_guard_cheque_status_v2()
returns trigger
language plpgsql security invoker set search_path = public
as $$
declare
  v_old_status text;
  v_new_status text;
  v_witnessed boolean;
begin
  if new.collection <> 'cheques' then
    return new;
  end if;

  v_new_status := coalesce(new.data->>'status', '');

  -- (۱) تولد: فقط registered
  if tg_op = 'INSERT' then
    if v_new_status <> '' and v_new_status <> 'registered' then
      raise exception 'FINORA_CHEQUE_INITIAL_STATUS: a cheque must start as registered, got %', v_new_status;
    end if;
    return new;
  end if;

  -- (۲) تغییر وضعیت: فقط با شاهد تراکنشی
  v_old_status := coalesce(old.data->>'status', '');
  if tg_op = 'UPDATE' and v_new_status is distinct from v_old_status then
    select exists (
      select 1 from public.finora_cheque_events e
      where e.owner_id = old.owner_id
        and e.cheque_id = old.id
        and e.to_status = v_new_status
        and e.txid = txid_current()
    ) into v_witnessed;

    if not v_witnessed then
      raise exception 'FINORA_CHEQUE_EVENT_REQUIRED: status % -> % must be recorded by finora_cheque_transition in the same transaction',
        coalesce(nullif(v_old_status, ''), '(none)'), coalesce(nullif(v_new_status, ''), '(none)');
    end if;
  end if;

  return new;
end $$;

-- نام یگانه: نام `trg_finora_guard_cheque_status` از قبل در مهاجرت R3 گرفته شده و
-- استفادهٔ دوباره از آن، گارد اصلی را بی‌صدا *جایگزین* می‌کرد (گیت G10-i گرفت).
drop trigger if exists trg_finora_guard_cheque_status_zz on public.records;
create trigger trg_finora_guard_cheque_status_zz
  before insert or update on public.records
  for each row execute function public.finora_guard_cheque_status_v2();

-- ---------------------------------------------------------------------------
-- ۴) بستن مسیر درج رویداد برای کلاینت
--    گیت G10-x نشان داد کلاینت می‌تواند رویداد جعلی درج کند: جدول فقط policy
--    خواندن داشت و نبودِ policy نوشتن، دروازه نیست. مجوز درج از نقش‌های کلاینت
--    گرفته می‌شود؛ تنها مسیر باقی‌مانده تابع انتقال است (SECURITY INVOKER،
--    پس مالکیت از خودِ تابع می‌آید).
-- ---------------------------------------------------------------------------
revoke insert, update, delete on public.finora_cheque_events from anon, authenticated;

revoke all on function public.finora_guard_cheque_status_v2() from public;

-- ============================================================================
-- برگشت (rollback):
--   drop trigger if exists trg_finora_guard_cheque_status_zz on public.records;
--   grant insert on public.finora_cheque_events to authenticated;  -- بازگردانی مجوز قبلی
--   drop function if exists public.finora_guard_cheque_status_v2();
--   drop index if exists public.finora_cheque_events_txid;
--   alter table public.finora_cheque_events drop column if exists txid;
--   (تابع انتقال باید به نسخهٔ R3 برگردانده شود؛ مسیر: اجرای دوبارهٔ مهاجرت 20261206030000)
-- هیچ داده‌ای تغییر نمی‌کند؛ شکاف دوباره باز می‌شود (نه بدتر).
-- ============================================================================
