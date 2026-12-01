-- SEIKAO® na listach rytuałów: czas samego rytuału 90 min (jak w Wolnym Okienku).
-- Bez tego wpisu prośby o termin i plan dnia liczyłyby SEIKAO jako 60 min.
update public.booking_settings
   set durations = durations || '{"SEIKAO®": 90}'::jsonb
 where id = 1;

select durations ->> 'SEIKAO®' as seikao_min from public.booking_settings where id = 1;
