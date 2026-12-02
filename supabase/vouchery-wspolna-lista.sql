-- Wspólna lista zużytych kodów voucherów: Karta <-> Wolne Okienko (2026-12-03).
--
-- Kod vouchera nie przechodzi mostem razem z wizytą, więc ten sam kod mógł trafić na dwie wizyty, po jednej
-- w Karcie i w Wolnym Okienku. Teraz przy każdej synchronizacji mostu (co 5 minut) systemy wymieniają listy kodów:
--  • Karta wysyła kody przy swoich wizytach i prośbach (bez odwołanych), Wolne Okienko odrzuca je u siebie.
--  • Wolne Okienko przysyła kody ze swoich wizyt, zapisujemy je w wo_voucher_codes i Karta odrzuca je przy wpisywaniu
--    (komunikat „Ten kod vouchera jest już użyty: wizyta w Wolnym Okienku, DD.MM.”).
-- Zostaje okno do 5 minut, gdy ten sam kod wpisze się w obu systemach naraz.
-- Wymaga vouchery-wizyty.sql i pelny-most-3.sql. Uruchom w Supabase → SQL Editor (można ponownie). Nie kasuje danych.

-- ---------- 1) Kody z Wolnego Okienka ----------
create table if not exists public.wo_voucher_codes (
  code_key    text primary key,
  wo_booking  text,
  start_at    timestamptz,
  updated_at  timestamptz not null default now()
);
alter table public.wo_voucher_codes enable row level security;
-- Brak polityk: zapis i odczyt tylko przez funkcje.

-- Czy kod jest przy wizycie w Wolnym Okienku (opis do komunikatu) albo null. Pomija wizytę, która w Karcie
-- jest tą samą wizytą z Wolnego Okienka (p_plan).
create or replace function public.voucher_code_in_wo(p_code text, p_plan bigint)
returns text language sql stable security definer set search_path = public as $$
  select 'wizyta w Wolnym Okienku, ' || coalesce(to_char(w.start_at at time zone 'Europe/Warsaw', 'DD.MM'), '?')
    from public.wo_voucher_codes w
   where w.code_key = public.voucher_code_key(p_code)
     and not exists (select 1 from public.day_plan p join public.booksy_bookings b on b.id = p.booking_id
                      where p.id = p_plan and b.booksy_id = 'wo-' || w.wo_booking)
   limit 1
$$;
revoke all on function public.voucher_code_in_wo(text, bigint) from public, anon, authenticated;

-- ---------- 2) Sprawdzanie kodu (jak w vouchery-wizyty.sql, a do tego kody z Wolnego Okienka) ----------
create or replace function public.voucher_attach(p_plan bigint, p_request bigint, p_code text, p_paper boolean, p_by text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v public.visit_vouchers; v_code text := public.voucher_code_norm(p_code); who text;
begin
  select * into v from public.visit_vouchers
   where (p_plan is not null and plan_id = p_plan) or (p_plan is null and request_id = p_request)
   limit 1;
  if v_code is null and not coalesce(p_paper, false) then
    if v.id is not null then delete from public.visit_vouchers where id = v.id; end if;
    return null;
  end if;
  if v_code is not null then
    if v_code !~ '^[A-Z0-9/_-]{3,40}$' then raise exception 'Kod vouchera: same litery i cyfry (3–40 znaków).'; end if;
    who := coalesce(public.voucher_code_taken(v_code, v.id), public.voucher_code_in_wo(v_code, p_plan));
    if who is not null then raise exception 'Ten kod vouchera jest już użyty: %.', who; end if;
  end if;
  if v.id is null then
    insert into public.visit_vouchers (plan_id, request_id, code, paper, added_by)
    values (p_plan, p_request, v_code, v_code is null, p_by) returning * into v;
  else
    update public.visit_vouchers set code = v_code, paper = v_code is null
     where id = v.id returning * into v;
  end if;
  return jsonb_build_object('code', v.code, 'paper', v.paper);
end $$;

create or replace function public.plan_add_voucher(p_card uuid, p_service text, p_day date, p_time time default null,
  p_code text default null, p_paper boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare pid bigint; who text;
begin
  perform public.staff_check();
  if not public.is_voucher_service(p_service) then raise exception 'Wybierz rytuał z sekcji „Vouchery”.'; end if;
  if public.voucher_code_norm(p_code) is null and not coalesce(p_paper, false) then
    raise exception 'Wpisz kod vouchera albo zaznacz „Voucher papierowy”.';
  end if;
  -- kod sprawdzony przed dodaniem wizyty, żeby nie zostawić wizyty bez vouchera
  who := coalesce(public.voucher_code_taken(public.voucher_code_norm(p_code)),
                 public.voucher_code_in_wo(public.voucher_code_norm(p_code), null));
  if who is not null then raise exception 'Ten kod vouchera jest już użyty: %.', who; end if;
  perform public.plan_add(p_card, p_service, p_day, p_time);
  select id into pid from public.day_plan
   where card_id = p_card and day = coalesce(p_day, public.today_pl()) and status = 'planned'
   order by created_at desc, id desc limit 1;
  return public.voucher_attach(pid, null, p_code, p_paper, 'panel');
end $$;
revoke all on function public.voucher_attach(bigint, bigint, text, boolean, text) from public, anon, authenticated;
revoke all on function public.plan_add_voucher(uuid, text, date, time, text, boolean) from public, anon;
grant execute on function public.plan_add_voucher(uuid, text, date, time, text, boolean) to authenticated;

-- ---------- 3) Most: wymiana list kodów ----------
-- Karta → Wolne Okienko: 'voucher_codes' w paczce wizyt (reszta funkcji bez zmian).
do $do$
declare
  v_def text := pg_get_functiondef('public.wo_script_karta_visits_v2(text)'::regprocedure);
  v_old text := $q$'version', 4,$q$;
begin
  if position('voucher_codes' in v_def) > 0 then return; end if;   -- już dopisane
  if position(v_old in v_def) = 0 then
    raise exception 'wo_script_karta_visits_v2: nie znaleziono miejsca na kody voucherów';
  end if;
  execute replace(v_def, v_old, v_old || $q$
    'voucher_codes', coalesce((select jsonb_agg(jsonb_build_object(
        'code', v.code, 'plan_id', v.plan_id,
        'label', coalesce(c.name, p.guest_name, 'klientka') || ', '
                 || coalesce(to_char(coalesce(p.start_at at time zone 'Europe/Warsaw', p.day::timestamp, r.pref_day::timestamp), 'DD.MM'), '?')))
      from public.visit_vouchers v
      left join public.day_plan p on p.id = v.plan_id
      left join public.booking_requests r on r.id = v.request_id
      left join public.cards c on c.id = coalesce(p.card_id, r.card_id)
      where v.code is not null
        and ((v.plan_id is not null and p.status <> 'skipped')
          or (v.plan_id is null and r.status in ('new', 'suggested', 'confirmed')))), '[]'::jsonb),$q$);
end
$do$;

-- Wolne Okienko → Karta: pozycja 'voucher_codes' podmienia całą listę (reszta funkcji bez zmian).
do $do$
declare
  v_def text := pg_get_functiondef('public.wo_script_karta_apply(text,jsonb)'::regprocedure);
  v_old text := $q$if v_at is null then continue; end if;$q$;
begin
  if position('voucher_codes' in v_def) > 0 then return; end if;   -- już dopisane
  if position(v_old in v_def) = 0 then
    raise exception 'wo_script_karta_apply: nie znaleziono miejsca na kody voucherów';
  end if;
  execute replace(v_def, v_old, v_old || $q$

      -- kody voucherów z wizyt w Wolnym Okienku: cała lista
      if v ? 'voucher_codes' then
        delete from public.wo_voucher_codes where true;
        insert into public.wo_voucher_codes (code_key, wo_booking, start_at)
        select distinct on (public.voucher_code_key(x ->> 'code')) public.voucher_code_key(x ->> 'code'),
               x ->> 'wo_booking', (x ->> 'start')::timestamptz
          from jsonb_array_elements(coalesce(v -> 'voucher_codes', '[]'::jsonb)) x
         where public.voucher_code_key(x ->> 'code') is not null;
        continue;
      end if;$q$);
end
$do$;

-- sprawdzenie: oba miejsca mostu znają kody (true | true)
select position('voucher_codes' in pg_get_functiondef('public.wo_script_karta_visits_v2(text)'::regprocedure)) > 0 as do_wolnego_okienka,
       position('voucher_codes' in pg_get_functiondef('public.wo_script_karta_apply(text,jsonb)'::regprocedure)) > 0 as z_wolnego_okienka;
