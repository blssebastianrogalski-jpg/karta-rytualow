-- Czas tej samej usługi w planie Karty i w Wolnym Okienku.
update public.booking_settings
set durations = coalesce(durations, '{}'::jsonb) || jsonb_build_object(
  'Wizyty PAKIETOWE Kobido UP- Rytuał Naturalnego Blasku', 90
)
where id = 1;
