-- Validate Jalali calendar dates, including Esfand leap-day rules.
-- Keep the breakpoint table synchronized with public.finora_jalali_date(date).
begin;

create table private.finora_jalali_key_rollback_defs (
  id integer primary key check (id = 1),
  function_definition text not null
);
revoke all on private.finora_jalali_key_rollback_defs from public, anon, authenticated;

insert into private.finora_jalali_key_rollback_defs (id, function_definition)
values (
  1,
  pg_get_functiondef('public.finora_jalali_key(text)'::regprocedure)
);

create or replace function public.finora_jalali_key(p_date text)
returns integer
language plpgsql
immutable
set search_path = ''
as $function$
declare
  v_year integer;
  v_month integer;
  v_day integer;
  v_step integer;
  v_calc_year integer;
  v_gy integer;
  v_jp integer;
  v_break integer;
  v_jump integer;
  v_leapj integer;
  v_n integer;
  v_march integer;
  v_start_date date;
  v_next_start_date date;
  v_year_days integer;
begin
  if p_date is null or p_date !~ '^\d{4}/\d{1,2}/\d{1,2}$' then
    return null;
  end if;

  v_year := pg_catalog.split_part(p_date, '/', 1)::integer;
  v_month := pg_catalog.split_part(p_date, '/', 2)::integer;
  v_day := pg_catalog.split_part(p_date, '/', 3)::integer;

  if v_year < 1 or v_year > 3176
     or v_month < 1 or v_month > 12
     or v_day < 1 or v_day > 31 then
    return null;
  end if;

  -- Compute the Gregorian day of Nowruz for this Jalali year and the next.
  -- Their difference is the exact Jalali year length: 365 or 366 days.
  for v_step in 0..1 loop
    v_calc_year := v_year + v_step;
    v_gy := v_calc_year + 621;
    v_jp := -61;
    v_leapj := -14;
    v_jump := 0;

    foreach v_break in array array[
      9,38,199,426,686,756,818,1111,1181,1210,
      1635,2060,2097,2192,2262,2324,2394,2456,3178
    ] loop
      v_jump := v_break - v_jp;
      exit when v_calc_year < v_break;
      v_leapj := v_leapj + (v_jump / 33) * 8 + (v_jump % 33) / 4;
      v_jp := v_break;
    end loop;

    v_n := v_calc_year - v_jp;
    v_leapj := v_leapj + (v_n / 33) * 8 + ((v_n % 33) + 3) / 4;
    if v_jump % 33 = 4 and v_jump - v_n = 4 then
      v_leapj := v_leapj + 1;
    end if;

    v_march := 20 + v_leapj
      - (v_gy / 4 - ((v_gy / 100 + 1) * 3) / 4 - 150);

    if v_march < 1 or v_march > 31 then
      return null;
    end if;

    if v_step = 0 then
      v_start_date := pg_catalog.make_date(v_gy, 3, v_march);
    else
      v_next_start_date := pg_catalog.make_date(v_gy, 3, v_march);
    end if;
  end loop;

  v_year_days := v_next_start_date - v_start_date;
  if v_year_days not in (365, 366) then
    return null;
  end if;

  -- Farvardin through Shahrivar: 31 days; Mehr through Bahman: 30 days.
  if v_month between 7 and 11 and v_day > 30 then
    return null;
  end if;

  -- Esfand has 29 days in a common year and 30 in a leap year.
  if v_month = 12 and v_day > v_year_days - 336 then
    return null;
  end if;

  return v_year * 10000 + v_month * 100 + v_day;
exception
  when datetime_field_overflow or numeric_value_out_of_range or invalid_text_representation then
    return null;
end
$function$;

commit;
