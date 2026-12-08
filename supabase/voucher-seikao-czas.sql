-- Realizacja vouchera zajmuje tyle samo czasu co rytuał SEIKAO®.
update public.booking_settings
set durations = durations || jsonb_build_object('Voucher SEIKAO®', coalesce((durations->>'SEIKAO®')::integer, 90))
where id = 1;
