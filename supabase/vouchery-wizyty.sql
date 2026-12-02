-- Wizyty z voucherem (2026-12-02).
--
-- Voucher to już opłacony rytuał. Rozpoznajemy go po nazwie usługi zaczynającej się od „Voucher”
-- (lista CFG.VOUCHERS w config.js; te same nazwy co usługi „VOUCHER …” w Wolnym Okienku i w Booksy).
--  • Panel: „Dodaj do planu” i „Przesuń wizytę” mają sekcję „Vouchery (opłacone)”. Przy voucherze
--    elektronicznym studio wpisuje kod, przy papierowym zaznacza „papierowy” (bez kodu, studio sprawdza swoją listę).
--  • Karta klientki: „Zapytaj o termin” ma sekcję „Mam voucher”. Klientka wpisuje kod albo zaznacza papierowy.
--  • Ten sam kod nie może być na dwóch wizytach naraz. Odwołana wizyta (status skipped) albo usunięta z planu zwalnia kod,
--    odbyta (każdy inny status) go zużywa.
--  • Pieczątka: decyduje studio przy zapisie wizyty. Nowy rodzaj „voucher” = wizyta z vouchera bez pieczątki.
--    Z pieczątką studio klika jak dotąd „Pojedynczy rytuał · +1 pieczątka”.
-- Kodu nie sprawdzamy w sklepie (vouchery ze sklepu nie są w tej bazie). Studio widzi kod w panelu i porównuje go z voucherem.
--
-- Uruchom w Supabase → SQL Editor (można ponownie). Nie kasuje danych.

-- ---------- 1) Kod albo „papierowy” przy wizycie i przy prośbie o termin ----------
create table if not exists public.visit_vouchers (
  id          bigint generated always as identity primary key,
  plan_id     bigint unique references public.day_plan(id) on delete cascade,
  request_id  bigint unique references public.booking_requests(id) on delete cascade,
  code        text check (code is null or code ~ '^[A-Z0-9/_-]{3,40}$'),
  paper       boolean not null default false,
  added_by    text not null default 'panel' check (added_by in ('panel', 'klientka')),
  created_at  timestamptz not null default now(),
  check (plan_id is not null or request_id is not null),
  check ((code is null) = paper)
);
alter table public.visit_vouchers enable row level security;
-- Brak polityk: zapis i odczyt tylko przez funkcje poniżej.

-- kod jak na voucherze: wielkie litery, bez spacji; do porównania liczą się tylko litery i cyfry
create or replace function public.voucher_code_norm(p_code text) returns text
language sql immutable as $$
  select nullif(upper(regexp_replace(coalesce(p_code, ''), '\s+', '', 'g')), '')
$$;
create or replace function public.voucher_code_key(p_code text) returns text
language sql immutable as $$
  select nullif(regexp_replace(upper(coalesce(p_code, '')), '[^A-Z0-9]', '', 'g'), '')
$$;

create or replace function public.is_voucher_service(p_service text) returns boolean
language sql immutable as $$
  select coalesce(p_service, '') ~* '^\s*voucher'
$$;

-- Kto już ma ten kod (opis do komunikatu) albo null. Pomija wiersz p_skip (ta sama wizyta / prośba).
create or replace function public.voucher_code_taken(p_code text, p_skip bigint default null)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(c.name, p.guest_name, 'inna klientka') || ', '
         || to_char(coalesce(p.start_at at time zone 'Europe/Warsaw', p.day::timestamp, r.pref_day::timestamp), 'DD.MM')
    from public.visit_vouchers v
    left join public.day_plan p on p.id = v.plan_id
    left join public.booking_requests r on r.id = v.request_id
    left join public.cards c on c.id = coalesce(p.card_id, r.card_id)
   where public.voucher_code_key(v.code) = public.voucher_code_key(p_code)
     and v.id is distinct from p_skip
     and ((v.plan_id is not null and p.status <> 'skipped')
       or (v.plan_id is null and r.status in ('new', 'suggested', 'confirmed')))
   order by v.created_at
   limit 1
$$;

-- wspólny zapis: kod albo papierowy; p_code i p_paper puste = usunięcie informacji o voucherze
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
    who := public.voucher_code_taken(v_code, v.id);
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
revoke all on function public.voucher_attach(bigint, bigint, text, boolean, text),
  public.voucher_code_taken(text, bigint) from public, anon, authenticated;

-- ---------- 2) Panel ----------
-- voucher przy wizycie z planu (po plan_add albo przy zmianie wizyty)
create or replace function public.plan_set_voucher(p_plan_id bigint, p_code text default null, p_paper boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p public.day_plan;
begin
  perform public.staff_check();
  select * into p from public.day_plan where id = p_plan_id for update;
  if not found then raise exception 'Nie znaleziono wizyty w planie.'; end if;
  if not public.is_voucher_service(p.service) and (public.voucher_code_norm(p_code) is not null or coalesce(p_paper, false)) then
    raise exception 'Najpierw wybierz rytuał z sekcji „Vouchery”.';
  end if;
  return public.voucher_attach(p.id, null, p_code, p_paper, 'panel');
end $$;
revoke all on function public.plan_set_voucher(bigint, text, boolean) from public, anon;
grant execute on function public.plan_set_voucher(bigint, text, boolean) to authenticated;

-- nowa wizyta z planu tej klientki (ostatnio dodana na ten dzień i godzinę) + voucher, w jednym wywołaniu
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
  who := public.voucher_code_taken(public.voucher_code_norm(p_code));
  if who is not null then raise exception 'Ten kod vouchera jest już użyty: %.', who; end if;
  perform public.plan_add(p_card, p_service, p_day, p_time);
  select id into pid from public.day_plan
   where card_id = p_card and day = coalesce(p_day, public.today_pl()) and status = 'planned'
   order by created_at desc, id desc limit 1;
  return public.voucher_attach(pid, null, p_code, p_paper, 'panel');
end $$;
revoke all on function public.plan_add_voucher(uuid, text, date, time, text, boolean) from public, anon;
grant execute on function public.plan_add_voucher(uuid, text, date, time, text, boolean) to authenticated;

-- vouchery wizyt w planie dnia: { "<plan_id>": {code, paper} }
create or replace function public.plan_vouchers(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.staff_check();
  return coalesce((select jsonb_object_agg(p.id::text, jsonb_build_object('code', v.code, 'paper', v.paper))
                     from public.visit_vouchers v join public.day_plan p on p.id = v.plan_id
                    where p.day between p_from and p_to), '{}'::jsonb);
end $$;
revoke all on function public.plan_vouchers(date, date) from public, anon;
grant execute on function public.plan_vouchers(date, date) to authenticated;

-- voucher wizyty otwartej z planu (karta klientki w panelu)
create or replace function public.plan_voucher(p_plan_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.staff_check();
  return (select jsonb_build_object('code', v.code, 'paper', v.paper) from public.visit_vouchers v where v.plan_id = p_plan_id);
end $$;
revoke all on function public.plan_voucher(bigint) from public, anon;
grant execute on function public.plan_voucher(bigint) to authenticated;

-- ---------- 3) Karta klientki: voucher przy prośbie o termin ----------
create or replace function public.request_set_voucher(p_token text, p_id bigint, p_code text default null, p_paper boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.booking_requests;
begin
  select r2.* into r from public.booking_requests r2 join public.cards c on c.id = r2.card_id
   where r2.id = p_id and c.token = p_token for update of r2;
  if not found then raise exception 'Nie znaleziono prośby.'; end if;
  if r.status not in ('new', 'suggested') then raise exception 'Ta prośba jest już załatwiona.'; end if;
  if not public.is_voucher_service(r.service) then raise exception 'Wybierz voucher z listy „Mam voucher”.'; end if;
  return public.voucher_attach(null, r.id, p_code, p_paper, 'klientka');
end $$;
revoke all on function public.request_set_voucher(text, bigint, text, boolean) from public;
grant execute on function public.request_set_voucher(text, bigint, text, boolean) to anon, authenticated;

-- prośba z voucherem potwierdzona: voucher przechodzi na wizytę w planie
create or replace function public.booking_requests_voucher_to_plan() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.plan_id is not null and new.status = 'confirmed' and new.plan_id is distinct from old.plan_id
     and not exists (select 1 from public.visit_vouchers where plan_id = new.plan_id) then
    update public.visit_vouchers set plan_id = new.plan_id where request_id = new.id and plan_id is null;
  end if;
  return new;
exception when others then
  return new; -- voucher nigdy nie blokuje potwierdzenia terminu
end $$;
revoke execute on function public.booking_requests_voucher_to_plan() from public, anon, authenticated;
drop trigger if exists booking_requests_voucher_to_plan on public.booking_requests;
create trigger booking_requests_voucher_to_plan after update of plan_id, status on public.booking_requests
  for each row execute function public.booking_requests_voucher_to_plan();

-- prośby (panel i karta) pokazują voucher
create or replace function public.request_json(r public.booking_requests) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'id', r.id, 'card_id', r.card_id, 'service', r.service, 'pref_day', r.pref_day, 'pref_part', r.pref_part,
    'pref_time', to_char(r.pref_time, 'HH24:MI'), 'phone', r.phone, 'message', r.message, 'status', r.status,
    'confirmed_at', r.confirmed_at, 'reply', r.reply, 'handled_at', r.handled_at, 'created_at', r.created_at,
    'attempt', r.attempt, 'conflict', r.conflict_info, 'suggestions', r.suggestions, 'move_of', r.move_of,
    'move_from', (select jsonb_build_object('day', p.day, 'start_at', p.start_at) from public.day_plan p where p.id = r.move_of),
    'voucher', (select jsonb_build_object('code', v.code, 'paper', v.paper) from public.visit_vouchers v where v.request_id = r.id))
$$;

-- ---------- 4) Wizyta z vouchera bez pieczątki ----------
-- nowy rodzaj „voucher” w historii wizyt i w planie dnia (dopisany do istniejących wartości)
do $$
declare r record; def text;
begin
  for r in select conname, pg_get_constraintdef(oid) d from pg_constraint
            where conrelid = 'public.visits'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%kind%' loop
    if r.d not like '%''voucher''%' then
      def := replace(r.d, '''stamp''::text', '''stamp''::text, ''voucher''::text');
      execute format('alter table public.visits drop constraint %I', r.conname);
      execute format('alter table public.visits add constraint %I %s', r.conname, def);
    end if;
  end loop;
  for r in select conname, pg_get_constraintdef(oid) d from pg_constraint
            where conrelid = 'public.day_plan'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%status%' loop
    if r.d not like '%''voucher''%' then
      def := replace(r.d, '''stamp''::text', '''stamp''::text, ''voucher''::text');
      execute format('alter table public.day_plan drop constraint %I', r.conname);
      execute format('alter table public.day_plan add constraint %I %s', r.conname, def);
    end if;
  end loop;
end $$;

-- Zapis wizyty. p_mode: stamp | package_buy | package_visit | voucher (wizyta z vouchera, bez pieczątki)
create or replace function public.record_visit(p_id uuid, p_mode text, p_service text default null, p_plan_id bigint default null)
returns json language plpgsql security definer set search_path = public as $$
declare c public.cards; n int; d int := 0;
begin
  perform public.staff_check();
  if p_mode not in ('stamp', 'package_buy', 'package_visit', 'voucher') then raise exception 'Nieznany rodzaj wizyty.'; end if;
  select * into c from public.cards where id = p_id for update;
  if not found then raise exception 'Nie znaleziono karty.'; end if;
  if p_mode not in ('package_visit', 'voucher') then
    if c.stamps >= 10 then raise exception 'Karta jest pełna. Rozpocznij nową kartę.'; end if;
    n := c.stamps + 1;
    d := case when n = 5 then 15 when n = 10 then 30 else 0 end;
    update public.cards set stamps = n where id = p_id returning * into c;
  end if;
  insert into public.visits (card_id, kind, service, discount) values (p_id, p_mode, nullif(trim(coalesce(p_service, '')), ''), d);
  if p_plan_id is not null then
    update public.day_plan set status = p_mode, service = coalesce(nullif(trim(coalesce(p_service, '')), ''), service) where id = p_plan_id;
  end if;
  return public.card_json(c, true);
end $$;

-- ---------- 5) Czas rytuałów z voucherem (jak bez vouchera) ----------
update public.booking_settings
   set durations = durations || jsonb_build_object(
     'Voucher Kobido UP®', 90,
     'Voucher Master Kobido UP®', 120,
     'Voucher Ukojenie Dla Żuchwy i Twarzy', 60,
     'Voucher Head SPA Premium', 90,
     'Voucher Refleksologia Stóp Premium', 45,
     'Voucher Masaż relaksacyjny 60 min', 60,
     'Voucher Masaż relaksacyjny 90 min', 90,
     'Voucher Masaż relaksacyjno-aromaterapeutyczny 60 min', 60,
     'Voucher Masaż relaksacyjno-aromaterapeutyczny 90 min', 90,
     'Voucher Ciepło, które otula (masaż gorącą świecą)', 60,
     'Voucher Odprężający masaż głowy, szyi i obręczy', 45)
 where id = 1;

-- sprawdzenie: 11 voucherów z czasem i nowy rodzaj wizyty
select (select count(*) from jsonb_object_keys((select durations from public.booking_settings where id = 1)) k where k like 'Voucher %') as vouchery_z_czasem,
       exists (select 1 from pg_constraint where conrelid = 'public.visits'::regclass and pg_get_constraintdef(oid) like '%''voucher''%') as rodzaj_voucher;
