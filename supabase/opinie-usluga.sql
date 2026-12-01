-- Usługa przy opinii Google (panel, karta klientki).
-- Pokazuje właścicielce, na jakim rytuale klientka była przed:
--  * prośbą o opinię (push/SMS wieczorem po wizycie i przypomnieniem po 3 dniach),
--  * ostatnim kliknięciem „Zostaw opinię w Google” na karcie,
--  * oznaczeniem opinii i pieczątką za opinię.
-- Tylko odczyt: nie zmienia wysyłki próśb, tekstów push/SMS, pieczątek ani zadania co 6 godzin.
-- Uruchom w Supabase → SQL Editor (można ponownie). Niczego nie kasuje.

-- Ostatni rytuał klientki przed podaną chwilą: z historii wizyt (także przeniesionej z Booksy)
-- albo z planu dnia (wizyty z Booksy, Wolnego Okienka i wpisane w panelu), bez wizyt pominiętych.
create or replace function public.review_service_at(p_card uuid, p_at timestamptz)
returns text language sql stable security definer set search_path = public as $$
  select s.service from (
    select trim(v.service) as service, v.created_at as at
      from public.visits v
     where v.card_id = p_card and v.kind not in ('referral', 'gap', 'review')
       and nullif(trim(coalesce(v.service, '')), '') is not null and v.created_at <= p_at
    union all
    select trim(p.service), coalesce(p.start_at, (p.day::timestamp + time '12:00') at time zone 'Europe/Warsaw')
      from public.day_plan p
     where p.card_id = p_card and p.status <> 'skipped'
       and nullif(trim(coalesce(p.service, '')), '') is not null
       and coalesce(p.start_at, (p.day::timestamp + time '12:00') at time zone 'Europe/Warsaw') <= p_at
  ) s
  order by s.at desc
  limit 1
$$;
revoke execute on function public.review_service_at(uuid, timestamptz) from public, anon, authenticated;

-- Panel: historia próśb o opinię z usługą
create or replace function public.review_history(p_id uuid)
returns json language plpgsql stable security definer set search_path = public as $$
declare c public.cards; reqs json;
begin
  perform public.staff_check();
  select * into c from public.cards where id = p_id;
  if not found then return null; end if;
  -- usługa liczona na koniec dnia wizyty, więc przypomnienie po 3 dniach pokazuje tę samą wizytę co prośba
  select json_agg(json_build_object(
           'step', l.step, 'visit_day', l.visit_day, 'sent_at', l.sent_at, 'push', l.push, 'sms', l.sms,
           'service', public.review_service_at(c.id,
             least(l.sent_at, ((l.visit_day + 1)::timestamp at time zone 'Europe/Warsaw')))
         ) order by l.sent_at desc)
    into reqs
    from (select * from public.review_request_log where card_id = c.id order by sent_at desc limit 10) l;
  return json_build_object(
    'requests', coalesce(reqs, '[]'::json),
    'clicked_at', c.review_clicked_at,
    'clicked_service', case when c.review_clicked_at is not null then public.review_service_at(c.id, c.review_clicked_at) end,
    'done_at', c.review_done_at,
    'stamp_at', c.review_stamp_at,
    'done_service', case when coalesce(c.review_stamp_at, c.review_done_at) is not null
                         then public.review_service_at(c.id, coalesce(c.review_stamp_at, c.review_done_at)) end
  );
end $$;
revoke all on function public.review_history(uuid) from public, anon;
grant execute on function public.review_history(uuid) to authenticated;

-- Sprawdzenie (jako właścicielka w panelu działa samo; tu w SQL Editor bez staff_check):
-- select k.name, public.review_service_at(k.id, now()) from public.cards k limit 10;
