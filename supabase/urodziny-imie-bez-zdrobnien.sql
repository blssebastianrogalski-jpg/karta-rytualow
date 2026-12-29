-- Życzenia urodzinowe: samo imię w zwykłej formie (Anna, Magdalena), bez zdrobnień (Aniu, Madziu) i bez Pan/Pani.
-- Zmienia tylko tekst życzeń. Przypomnienie 14 dni przed urodzinami nie zawiera imienia, więc zostaje bez zmian.
-- Funkcja call_name (zdrobnienia) zostaje, bo korzystają z niej inne wiadomości.
create or replace function public.birthday_wish_text(p_name text, p_gift boolean, out title text, out body text, out sms text)
language plpgsql immutable as $$
declare imie text := public.first_name(p_name);
begin
  if imie = '' then
    title := 'Wszystkiego najlepszego! 🎂';
    sms   := 'Wszystkiego najlepszego! Życzę Ci spokoju, czułości dla siebie i chwil tylko dla Ciebie. Dużo Dobrostanu, Justyna';
  else
    title := imie || ', wszystkiego najlepszego! 🎂';
    sms   := imie || ', wszystkiego najlepszego! Życzę Ci spokoju, czułości dla siebie i chwil tylko dla Ciebie. Dużo Dobrostanu, Justyna';
  end if;
  body := 'Życzę Ci spokoju, czułości dla siebie i chwil tylko dla Ciebie. Dużo Dobrostanu, Justyna';
end $$;

-- Podgląd: powinno pokazać "Magdalena, wszystkiego najlepszego! 🎂" i "Anna, wszystkiego najlepszego! ..."
select (public.birthday_wish_text('Magdalena Kowalska', true)).title as push_tytul,
       (public.birthday_wish_text('anna', true)).sms as sms;
