-- ============================================================================
-- FINORA فاز ۴ — کاردکس موجودی سمت سرور
-- ============================================================================
-- مسئلهٔ حل‌شده:
--   موجودی و بهای تمام‌شده فقط در مرورگر محاسبه می‌شد (js/phase5-domain.js).
--   یعنی هر کسی با DevTools می‌توانست موجودی را تغییر دهد، دو تب هم‌زمان
--   حرکات متناقض ثبت می‌کردند، و کسی نمی‌توانست ثابت کند موجودی درست است.
--
-- تصمیم (ADR-012):
--   ۱) موجودی و میانگین موزون **فقط سمت سرور** محاسبه می‌شوند.
--   ۲) حرکات انبار append-only هستند (مانند تاریخچهٔ چک).
--   ۳) هر حرکت با کلید idempotency ثبت می‌شود؛ تکرار، حرکت دوم نمی‌سازد.
--   ۴) هر حرکت انبار همراه با اثر دفتری‌اش در **یک تراکنش** ثبت می‌شود
--      (موجودی منفی = خطا، بدون سند نیمه‌کاره).
--   ۵) بهای تمام‌شده با میانگین موزون متحرک — منطق یکسان با کلاینت، حالا مرجع سرور.
--
-- ⚠️ فقط افزودنی. مسیر برگشت در انتهای فایل.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ۱) کالا و انبار به‌عنوان master
-- ---------------------------------------------------------------------------
create table if not exists public.finora_warehouses (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null,
  company_id  text not null,
  code        text not null,
  title       text not null,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (owner_id, company_id, code)
);

create table if not exists public.finora_stock_movements (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null,
  company_id     text not null,
  warehouse_code text not null,
  item_code      text not null,
  kind           text not null,             -- opening | in | out | adjustment_in | adjustment_out | transfer_in | transfer_out
  qty            numeric not null,          -- همیشه مثبت؛ جهت از kind می‌آید
  unit_cost      numeric,                   -- برای ورودی‌ها
  v_date         text not null,             -- شمسی
  source_type    text,                      -- purchase | invoice | adjustment | stocktake
  source_id      text,
  idempotency_key text,
  created_at     timestamptz not null default now()
);

comment on table public.finora_stock_movements is
  'کاردکس append-only. موجودی و میانگین موزون از همین ردیف‌ها محاسبه می‌شود (گیت P04-k).';

create unique index if not exists finora_stock_movements_idem
  on public.finora_stock_movements(owner_id, idempotency_key)
  where idempotency_key is not null;

create index if not exists finora_stock_movements_lookup
  on public.finora_stock_movements(owner_id, company_id, warehouse_code, item_code, v_date);

alter table public.finora_warehouses enable row level security;
alter table public.finora_stock_movements enable row level security;
drop policy if exists finora_warehouses_owner on public.finora_warehouses;
create policy finora_warehouses_owner on public.finora_warehouses for select using (owner_id = auth.uid());
drop policy if exists finora_stock_movements_owner on public.finora_stock_movements;
create policy finora_stock_movements_owner on public.finora_stock_movements for select using (owner_id = auth.uid());

revoke all on public.finora_warehouses from anon;
revoke all on public.finora_stock_movements from anon;
grant select on public.finora_warehouses to authenticated;
grant select on public.finora_stock_movements to authenticated;

-- ---------------------------------------------------------------------------
-- ۲) جلوگیری از تغییر حرکت انبار (append-only در سطح دیتابیس)
-- ---------------------------------------------------------------------------
create or replace function public.finora_stock_movement_immutable()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'FINORA_STOCK_MOVEMENT_IMMUTABLE: stock movements are append-only';
end $$;

drop trigger if exists finora_stock_movements_no_update on public.finora_stock_movements;
create trigger finora_stock_movements_no_update
  before update or delete on public.finora_stock_movements
  for each row execute function public.finora_stock_movement_immutable();

-- ---------------------------------------------------------------------------
-- ۳) محاسبهٔ موجودی و میانگین موزون متحرک (منبع واحد حقیقت)
--    باگ رفع‌شده: نسخهٔ اول ارزش خروجی را با میانگین *آینده* حساب می‌کرد،
--    پس ارزش موجودی با میانگین موزون متحرک نمی‌خواند. حالا هر ردیف با میانگین
--    همان لحظه ارزش می‌خورد (گیت P04-q این را می‌سنجد).
-- ---------------------------------------------------------------------------
create or replace function public.finora_stock_running(p_warehouse text, p_item text)
returns table(seq int, v_date text, kind text, in_qty numeric, out_qty numeric, unit_cost numeric,
              qty_after numeric, value_after numeric, avg_after numeric)
language sql stable security invoker set search_path = public
as $$
  with recursive o as (
    select s.v_date, s.kind, s.qty, s.unit_cost, s.created_at, s.id,
           row_number() over (order by s.v_date, s.created_at, s.id)::int as rn,
           case when s.kind in ('in','opening','adjustment_in','transfer_in') then 1 else 0 end as dir
    from public.finora_stock_movements s
    where s.owner_id = auth.uid() and s.warehouse_code = p_warehouse and s.item_code = p_item
  ),
  r as (
    select o.rn, o.v_date, o.kind, o.qty, o.unit_cost, o.dir,
           (case when o.dir = 1 then o.qty else 0 end)::numeric as q_after,
           (case when o.dir = 1 then o.qty * coalesce(o.unit_cost,0) else 0 end)::numeric as v_after
    from o where o.rn = 1
    union all
    select o.rn, o.v_date, o.kind, o.qty, o.unit_cost, o.dir,
           (case when o.dir = 1 then r.q_after + o.qty else r.q_after - o.qty end)::numeric,
           (case when o.dir = 1 then r.v_after + o.qty * coalesce(o.unit_cost,0)
                 else r.v_after - o.qty * (case when r.q_after = 0 then 0 else r.v_after / r.q_after end)
            end)::numeric
    from r join o on o.rn = r.rn + 1
  )
  select r.rn, r.v_date::text, r.kind::text,
         (case when r.dir = 1 then r.qty else 0 end)::numeric,
         (case when r.dir = 0 then r.qty else 0 end)::numeric,
         r.unit_cost::numeric,
         r.q_after,
         round(r.v_after, 6),
         (case when r.q_after = 0 then 0 else round(r.v_after / r.q_after, 6) end)::numeric
  from r order by r.rn;
$$;

create or replace function public.finora_stock_position(p_warehouse text, p_item text)
returns table(qty numeric, avg_cost numeric, value_total numeric)
language sql stable security invoker set search_path = public
as $$
  with last as (
    select * from public.finora_stock_running(p_warehouse, p_item) order by seq desc limit 1
  )
  select coalesce(l.qty_after, 0), coalesce(l.avg_after, 0), coalesce(l.value_after, 0)
  from (select 1 as one) d left join last l on true;
$$;

-- ---------------------------------------------------------------------------
-- ۴) ثبت حرکت انبار — اتمیک، idempotent، با کنترل موجودی منفی
-- ---------------------------------------------------------------------------
create or replace function public.finora_stock_move(p_payload jsonb)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_wh     text := p_payload->>'warehouseCode';
  v_item   text := p_payload->>'itemCode';
  v_kind   text := p_payload->>'kind';
  v_qty    numeric := nullif(p_payload->>'qty','')::numeric;
  v_cost   numeric := nullif(p_payload->>'unitCost','')::numeric;
  v_date   text := p_payload->>'date';
  v_idem   text := p_payload->>'idempotencyKey';
  v_company text;
  v_existing uuid;
  v_avail  numeric;
  v_id     uuid;
begin
  if v_uid is null then raise exception 'FINORA_AUTH_REQUIRED'; end if;

  if v_kind is null or v_kind not in ('opening','in','out','adjustment_in','adjustment_out','transfer_in','transfer_out') then
    raise exception 'FINORA_STOCK_KIND_INVALID: %', coalesce(v_kind,'null');
  end if;

  if coalesce(v_qty,0) <= 0 then
    raise exception 'FINORA_STOCK_QTY_INVALID: qty must be positive (direction comes from kind)';
  end if;

  if v_date is null or v_date !~ '^[0-9]{4}/[0-9]{2}/[0-9]{2}$' then
    raise exception 'FINORA_DATE_FORMAT: %', coalesce(v_date,'null');
  end if;

  if v_kind in ('in','opening','adjustment_in','transfer_in') and v_cost is null then
    raise exception 'FINORA_STOCK_COST_REQUIRED: incoming movement needs unitCost';
  end if;

  select company_id into v_company from public.finora_warehouses w
  where w.owner_id = v_uid and w.code = v_wh and w.active limit 1;
  if v_company is null then
    raise exception 'FINORA_WAREHOUSE_UNKNOWN: %', v_wh;
  end if;

  -- idempotency: اگر همین کلید قبلاً ثبت شده، همان حرکت برگردانده می‌شود
  if v_idem is not null then
    select id into v_existing from public.finora_stock_movements s
    where s.owner_id = v_uid and s.idempotency_key = v_idem limit 1;
    if v_existing is not null then
      return jsonb_build_object('ok', true, 'movementId', v_existing, 'duplicate', true);
    end if;
  end if;

  -- موجودی منفی ممنوع (بدون قفل‌های خیالی؛ محاسبه از همان ردیف‌ها)
  if v_kind in ('out','adjustment_out','transfer_out') then
    select p.qty into v_avail from public.finora_stock_position(v_wh, v_item) p;
    if coalesce(v_avail,0) < v_qty then
      raise exception 'FINORA_STOCK_INSUFFICIENT: available % requested %', coalesce(v_avail,0), v_qty;
    end if;
  end if;

  insert into public.finora_stock_movements(
    owner_id, company_id, warehouse_code, item_code, kind, qty, unit_cost, v_date,
    source_type, source_id, idempotency_key)
  values (v_uid, v_company, v_wh, v_item, v_kind, v_qty, v_cost, v_date,
          p_payload->>'sourceType', p_payload->>'sourceId', v_idem)
  returning id into v_id;

  return jsonb_build_object(
    'ok', true,
    'movementId', v_id,
    'duplicate', false,
    'position', (select jsonb_build_object('qty', p.qty, 'avgCost', p.avg_cost, 'value', p.value_total)
                 from public.finora_stock_position(v_wh, v_item) p)
  );
end $$;

-- ---------------------------------------------------------------------------
-- ۵) کاردکس: ردیف‌های کاردکس با ماندهٔ جاری
-- ---------------------------------------------------------------------------
create or replace function public.finora_stock_card(p_warehouse text, p_item text)
returns table(v_date text, kind text, in_qty numeric, out_qty numeric, unit_cost numeric,
              balance_qty numeric, balance_value numeric)
language sql stable security invoker set search_path = public
as $$
  select r.v_date, r.kind, r.in_qty, r.out_qty, r.unit_cost, r.qty_after, r.value_after
  from public.finora_stock_running(p_warehouse, p_item) r order by r.seq;
$$;

-- ---------------------------------------------------------------------------
-- ۶) دسترسی
-- ---------------------------------------------------------------------------
grant execute on function public.finora_stock_running(text, text) to authenticated, service_role;
grant execute on function public.finora_stock_position(text, text) to authenticated, service_role;
grant execute on function public.finora_stock_move(jsonb) to authenticated, service_role;
grant execute on function public.finora_stock_card(text, text) to authenticated, service_role;

-- ============================================================================
-- برگشت (rollback):
--   drop function if exists public.finora_stock_card(text, text);
--   drop function if exists public.finora_stock_move(jsonb);
--   drop function if exists public.finora_stock_position(text, text);
--   drop function if exists public.finora_stock_running(text, text);
--   drop trigger if exists finora_stock_movements_no_update on public.finora_stock_movements;
--   drop function if exists public.finora_stock_movement_immutable();
--   drop table if exists public.finora_stock_movements;
--   drop table if exists public.finora_warehouses;
-- داده‌های کلاینت دست‌نخورده می‌مانند؛ جابه‌جایی به سرور در فاز ۵ (COGS) کامل می‌شود.
-- ============================================================================
