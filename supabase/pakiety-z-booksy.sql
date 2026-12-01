-- Pakiety rozpoznawane po nazwie usługi z Booksy (2026-12-01).
-- Aplikacja sama liczy pakiet z nazw usług („Kobido START — 3 wizyty” = zakup i 1. rytuał,
-- „Pakiety …” i „WIZYTY Pakietowe …” = kolejne wizyty z pakietu). Ten plik dodaje tylko odczyt
-- WSZYSTKICH umówionych wizyt klientki (karta pokazywała najbliższe 3), żeby zakładka „Pakiet”
-- widziała też wizyty umówione daleko do przodu.
-- Niczego nie zmienia w danych ani w pieczątkach. Można uruchomić kilka razy.

create or replace function public.planned_json(p_card uuid)
returns json language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object('id', p.id, 'day', p.day, 'start_at', p.start_at, 'service', p.service)
                  order by p.day, p.start_at nulls last), '[]'::json)
  from (select id, day, start_at, service from public.day_plan
         where card_id = p_card and status = 'planned' and day >= public.today_pl()
         order by day, start_at nulls last limit 30) p;
$$;

create or replace function public.my_planned(p_token text)
returns json language plpgsql stable security definer set search_path = public as $$
declare cid uuid;
begin
  select id into cid from public.cards where token = p_token;
  if cid is null then return '[]'::json; end if;
  return public.planned_json(cid);
end $$;

create or replace function public.card_planned(p_id uuid)
returns json language plpgsql stable security definer set search_path = public as $$
begin
  perform public.staff_check();
  return public.planned_json(p_id);
end $$;

revoke all on function public.planned_json(uuid) from public, anon, authenticated;
revoke all on function public.my_planned(text), public.card_planned(uuid) from public;
grant execute on function public.my_planned(text) to anon, authenticated;
grant execute on function public.card_planned(uuid) to authenticated;
