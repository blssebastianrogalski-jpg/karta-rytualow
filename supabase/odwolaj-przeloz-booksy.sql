-- Odwołaj / Przełóż przy KAŻDEJ umówionej wizycie na karcie klientki (2026-12-01).
-- Dotąd przyciski były tylko przy wizytach z „Zapytaj o termin”. Teraz także przy wizytach z Booksy i z Wolnego Okienka:
--  • Odwołaj: wizyta znika z planu, rezerwacja jest oznaczona jako odwołana przez klientkę (most odwołuje ją
--    w Wolnym Okienku i w Booksy, pelny-most-2.sql), zapis w historii odwołań z godziną odwołania (zasada 24 h
--    i zadatek z historia-odwolan.sql działają jak dotąd), push do studia,
--  • Przełóż: prośba o nowy termin jak dla wizyt z aplikacji; po potwierdzeniu w panelu ta sama rezerwacja
--    dostaje nowy termin (zmiana idzie przez Wolne Okienko do Booksy), stary termin zostaje do potwierdzenia.
--  • przełożenie przez klientkę liczy się w historii odwołań jak odwołanie (Sebastian, 2026-12-01):
--    prośba później niż 24 h przed wizytą = wizyta nieodbyta, wcześniej = zwykłe odwołanie (zasada 2 pod rząd).
--    Zapis powstaje przy potwierdzeniu w panelu; odrzucona lub anulowana prośba nic nie zapisuje.
--    Przesunięcie wizyty przez studio w panelu (plan_move) się nie liczy.
-- Karta dostaje pole booksy przy wizycie (own zostaje bez zmian, starsza wersja karty nic nie zmienia).
-- Wymaga wcześniejszych wizyty-sms-odwolanie.sql, historia-odwolan.sql, pelny-most-2.sql.
-- Uruchom w Supabase → SQL Editor (można ponownie). Nie kasuje danych.

-- ---------- Karta klientki ----------
-- ---------- Karta klientki ----------

create or replace function public.get_my_card(p_token text)
returns json language plpgsql security definer set search_path = public as $$
declare c public.cards;
begin
  select * into c from public.cards where token = p_token;
  if not found then return null; end if;
  return (public.card_json(c, true)::jsonb || public.referral_json(c.id) || jsonb_build_object('upcoming', coalesce((
    select jsonb_agg(jsonb_build_object('id', p.id, 'day', p.day, 'start_at', p.start_at, 'service', p.service,
                                        'own', p.booking_id is null,
                                        'booksy', p.booking_id is not null,
                                        'moving', exists (select 1 from public.booking_requests r
                                                           where r.move_of = p.id and r.status in ('new', 'suggested')))
                     order by p.day, p.start_at nulls last)
    from (
      select id, day, start_at, service, booking_id from public.day_plan
      where card_id = c.id and status = 'planned' and day >= public.today_pl()
        and (start_at is null or start_at > now() - interval '1 hour')
      order by day, start_at nulls last limit 3
    ) p), '[]'::jsonb)))::json;
end $$;

-- ---------- Klientka odwołuje wizytę (także z Booksy / Wolnego Okienka) ----------

create or replace function public.visit_cancel(p_token text, p_plan_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare p public.day_plan; c public.cards; secret text; what text; b public.booksy_bookings;
begin
  select * into c from public.cards where token = p_token;
  if not found then raise exception 'Nie znaleziono karty.'; end if;
  select * into p from public.day_plan where id = p_plan_id and card_id = c.id for update;
  if not found or p.status <> 'planned' then raise exception 'Tej wizyty już nie ma w planie. Odśwież kartę.'; end if;
  if coalesce(p.start_at, (p.day + 1)::timestamp at time zone 'Europe/Warsaw') <= now() then
    raise exception 'Ta wizyta już się zaczęła. Zadzwoń do studia.';
  end if;
  -- prośby powiązane z tą wizytą: potwierdzona → odwołana, czekające na przełożenie → anulowane
  update public.booking_requests set status = 'cancelled', reply = 'Odwołana przez klientkę w aplikacji', handled_at = now()
   where plan_id = p.id and status = 'confirmed';
  update public.booking_requests set status = 'cancelled', handled_at = now()
   where move_of = p.id and status in ('new', 'suggested');
  if p.booking_id is not null then
    -- wizyta z Booksy / Wolnego Okienka: historia odwołań z godziną odwołania (zasada 24 h),
    -- a usunięcie z planu oznacza rezerwację jako odwołaną przez klientkę (most odwoła ją w Wolnym Okienku i w Booksy)
    select * into b from public.booksy_bookings where id = p.booking_id;
    begin
      perform public.incident_record(c.id, coalesce(b.client_phone9, public.risk_phone9(c.phone)), c.name,
        coalesce(p.start_at, b.start_at), now(), false, 'app', p.booking_id, p.id, coalesce(p.service, b.service));
    exception when others then null;  -- historia nigdy nie blokuje odwołania
    end;
    perform set_config('tctd.powod', 'client', true);
  end if;
  delete from public.day_plan where id = p.id;
  perform set_config('tctd.powod', '', true);

  -- powiadomienie dla studia (bez blokowania odwołania, gdy push nie działa)
  begin
    select decrypted_secret into secret from vault.decrypted_secrets where name = 'push_secret';
    if secret is not null then
      what := c.name || ' · ' || coalesce(p.service, 'rytuał') || ' · ' || public.pl_day_label(p.day)
              || coalesce(', ' || to_char(p.start_at at time zone 'Europe/Warsaw', 'HH24:MI'), '');
      perform net.http_post(
        url := 'https://pqvndgttgzaosjqjtxbg.supabase.co/functions/v1/send-push',
        body := jsonb_build_object('owner', true, 'title', 'Klientka odwołała wizytę',
                  'body', what || case when p.booking_id is null then '. Zniknęła z planu dnia. Jeśli była też w Booksy, usuń ją tam.'
                                       else '. Zniknęła z planu dnia, odwołanie idzie przez Wolne Okienko do Booksy. Sprawdź w Booksy, czy zniknęła.' end, 'url', 'panel.html'),
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', secret));
    end if;
  exception when others then null;
  end;
end $$;

-- ---------- Prośba o przełożenie (także wizyty z Booksy / Wolnego Okienka) ----------

create or replace function public.request_create(p_token text, p_service text, p_day date, p_part text, p_time text,
  p_phone text, p_message text, p_retry_of bigint default null, p_move_of bigint default null)
returns json language plpgsql security definer set search_path = public as $$
declare c public.cards; r public.booking_requests; p9 text; att smallint := 1; part text; tm time; svc text;
        conflict text; sug jsonb; st text := 'new'; mv bigint := p_move_of;
begin
  select * into c from public.cards where token = p_token;
  if not found then raise exception 'Nie znaleziono karty.'; end if;
  p9 := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  if length(p9) < 9 then raise exception 'Podaj numer telefonu, żebym mogła oddzwonić.'; end if;
  if p_day is null or p_day < public.today_pl() then raise exception 'Wybierz dzień od dziś.'; end if;
  if p_day > public.today_pl() + 60 then raise exception 'Termin możesz wybrać najwyżej 60 dni naprzód.'; end if;
  -- „inny dzień” po propozycji wolnych godzin = druga próba (poprzednia prośba się zamyka, przełożenie przechodzi dalej)
  if p_retry_of is not null then
    update public.booking_requests set status = 'cancelled', handled_at = now()
     where id = p_retry_of and card_id = c.id and status = 'suggested'
    returning coalesce(mv, move_of) into mv;
    if found then att := 2; end if;
  end if;
  if mv is not null then
    if not exists (select 1 from public.day_plan where id = mv and card_id = c.id and status = 'planned') then
      raise exception 'Tej wizyty nie można już przełożyć w aplikacji. Zadzwoń do studia.';
    end if;
    -- jedna prośba o przełożenie na wizytę: nowsza zastępuje starszą
    update public.booking_requests set status = 'cancelled', handled_at = now()
     where move_of = mv and status in ('new', 'suggested');
  end if;
  if (select count(*) from public.booking_requests where card_id = c.id and status in ('new', 'suggested')) >= 3 then
    raise exception 'Masz już 3 prośby czekające na odpowiedź. Odezwę się wkrótce.';
  end if;
  part := case when p_part in ('morning', 'midday', 'evening') then p_part else 'any' end;
  tm := nullif(trim(coalesce(p_time, '')), '')::time;
  svc := nullif(trim(coalesce(p_service, '')), '');
  conflict := public.request_conflict(p_day, part, tm, svc);
  if conflict is not null and att = 1 then
    sug := public.free_slots((p_day + coalesce(tm, case part when 'morning' then '09:00' when 'midday' then '12:00' when 'evening' then '16:00' else '12:00' end::time))
                             at time zone 'Europe/Warsaw', public.svc_minutes(svc));
    if jsonb_array_length(sug) > 0 then st := 'suggested'; else sug := null; end if;
  end if;
  insert into public.booking_requests (card_id, service, pref_day, pref_part, pref_time, phone, message, status, attempt, conflict_info, suggestions, move_of)
  values (c.id, svc, p_day, part, tm, trim(p_phone), nullif(trim(coalesce(p_message, '')), ''), st, att, conflict, sug, mv)
  returning * into r;
  return public.request_json(r)::json;
end $$;

-- ---------- Potwierdzenie przełożenia w panelu ----------

create or replace function public.request_confirm(p_id bigint, p_day date, p_time text, p_service text default null)
returns json language plpgsql security definer set search_path = public as $$
declare r public.booking_requests; t time; st timestamptz; pid bigint; svc text; old_id bigint;
        op public.day_plan; bb public.booksy_bookings; mins int;
begin
  perform public.staff_check();
  select * into r from public.booking_requests where id = p_id for update;
  if not found then raise exception 'Nie znaleziono prośby.'; end if;
  if r.status not in ('new', 'suggested', 'declined') then raise exception 'Ta prośba jest już załatwiona.'; end if;
  if p_day is null or p_day < public.today_pl() then raise exception 'Wybierz dzień od dziś.'; end if;
  if p_day > public.today_pl() + 60 then raise exception 'Termin najwyżej 60 dni naprzód.'; end if;
  t := nullif(trim(coalesce(p_time, '')), '')::time;
  if t is null then raise exception 'Podaj godzinę wizyty.'; end if;
  st := (p_day + t) at time zone 'Europe/Warsaw';
  svc := coalesce(nullif(trim(coalesce(p_service, '')), ''), r.service);
  old_id := r.move_of;
  select * into op from public.day_plan where id = old_id and status = 'planned' for update;
  -- przełożenie przez klientkę liczy się w historii jak odwołanie (Regulamin wizyt pkt 5):
  -- później niż 24 h przed wizytą = wizyta nieodbyta; liczy się godzina prośby o przełożenie
  if found then
    begin
      insert into public.visit_incidents (card_id, phone9, name, kind, visit_at, reported_at, source, plan_id, service, note)
      select c.id, public.risk_phone9(c.phone), c.name,
             case when r.created_at > coalesce(op.start_at, (op.day + time '09:00') at time zone 'Europe/Warsaw') - interval '24 hours'
                  then 'late' else 'cancel' end,
             coalesce(op.start_at, (op.day + time '09:00') at time zone 'Europe/Warsaw'), r.created_at, 'app', op.id, op.service,
             'Przełożona w aplikacji na ' || to_char(st at time zone 'Europe/Warsaw', 'DD.MM HH24:MI')
        from public.cards c where c.id = r.card_id;
    exception when others then null;  -- historia nigdy nie blokuje potwierdzenia
    end;
  end if;
  if found and op.booking_id is not null then
    -- jak plan_move z pelny-most-2.sql: ta sama rezerwacja dostaje nowy termin, zmiana idzie przez Wolne Okienko do Booksy
    select * into bb from public.booksy_bookings where id = op.booking_id for update;
    if found then
      mins := case when svc is distinct from op.service then coalesce(public.svc_minutes(svc), 60)
                   else greatest(5, (extract(epoch from bb.end_at - bb.start_at) / 60)::int) end;
      update public.booksy_bookings set start_at = st, end_at = st + make_interval(mins => coalesce(mins, 60)), service = svc,
        sync_changed_at = now(), last_event_at = greatest(last_event_at, now()), gcal_state = 'pending',
        gcal_attempts = 0, gcal_error = null, next_try_at = now(), updated_at = now()
       where id = bb.id;
      perform public.booksy_mark_conflicts();
    end if;
    update public.day_plan
       set day = p_day, start_at = st, service = coalesce(svc, service),
           duration_min = case when svc is distinct from op.service then null else duration_min end,
           reminded_at = null
     where id = op.id;
    update public.booking_requests
       set status = 'confirmed', confirmed_at = st, plan_id = op.id, service = coalesce(svc, op.service), reply = null,
           suggestions = null, handled_at = now()
     where id = p_id returning * into r;
    return public.request_json(r)::json;
  end if;
  select id into pid from public.day_plan
   where card_id = r.card_id and day = p_day and status = 'planned' and booking_id is null
   order by (id = old_id) desc, id limit 1;
  if pid is not null then
    update public.day_plan set start_at = st, service = coalesce(svc, service) where id = pid;
  else
    insert into public.day_plan (card_id, day, service, start_at) values (r.card_id, p_day, svc, st) returning id into pid;
  end if;
  update public.booking_requests
     set status = 'confirmed', confirmed_at = st, plan_id = pid, service = svc, reply = null, suggestions = null, handled_at = now()
   where id = p_id returning * into r;
  if old_id is not null and old_id <> pid then
    update public.booking_requests set status = 'cancelled', reply = 'Przełożona na nowy termin', handled_at = now()
     where plan_id = old_id and status = 'confirmed';
    delete from public.day_plan where id = old_id and status = 'planned' and booking_id is null;
  end if;
  return public.request_json(r)::json;
end $$;

revoke all on function public.visit_cancel(text, bigint),
  public.request_create(text, text, date, text, text, text, text, bigint, bigint) from public;
grant execute on function public.visit_cancel(text, bigint),
  public.request_create(text, text, date, text, text, text, text, bigint, bigint), public.get_my_card(text) to anon, authenticated;

select 'Odwołaj i Przełóż dla wszystkich wizyt gotowe' as wynik;
