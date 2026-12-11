-- Vouchery papierowe do odbioru w studiu (zamówienia ze sklepu z formą „papierowy, odbiór osobisty”).
-- Panel pokazuje okienko „Vouchery do odbioru” z dwoma przyciskami:
--   „Voucher gotowy”     = odbiór osobisty w studiu,
--   „Voucher w skrzynce” = odbiór ze skrzynki na zamek szyfrowy (w wiadomości kod i krótki instruktaż).
-- Po kliknięciu wychodzi push (gdy kupująca ma kartę z włączonymi powiadomieniami) i SMS (polski numer komórkowy).
-- Listę zamówień daje fragment kodu w sklepie (wordpress/odbior-voucherow.php), tu zapisuję tylko, komu i kiedy wysłałam wiadomość.
-- Kod do zamka skrzynki jest w jednym miejscu: booking_settings.voucher_box_code (domyślnie 308), zmienia się go w panelu.
-- Uruchom w Supabase → SQL Editor (można ponownie). Nie kasuje danych. Uruchomione 2026-12-11.

alter table public.booking_settings add column if not exists voucher_box_code text not null default '308';

create table if not exists public.voucher_pickups (
  order_id      bigint primary key,            -- numer zamówienia WooCommerce (ID)
  order_number  text,
  buyer_name    text,
  phone         text,
  mode          text not null check (mode in ('gotowy', 'skrzynka')),
  card_id       uuid references public.cards(id) on delete set null,
  sms           boolean not null default false,
  push          boolean not null default false,
  email         boolean not null default false,
  sends         smallint not null default 1,   -- ile razy wysłano (ponowna wysyłka albo zmiana gotowy → skrzynka)
  sent_at       timestamptz not null default now(),
  sent_by       uuid references auth.users(id) on delete set null
);
create index if not exists voucher_pickups_sent_idx on public.voucher_pickups(sent_at desc);
alter table public.voucher_pickups enable row level security;
revoke all on public.voucher_pickups from anon, authenticated;

-- Kod do zamka (tylko panel studia)
create or replace function public.voucher_box_code()
returns text language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Brak dostępu.'; end if;
  return (select voucher_box_code from public.booking_settings where id = 1);
end $$;
revoke execute on function public.voucher_box_code() from public, anon;
grant execute on function public.voucher_box_code() to authenticated;

create or replace function public.voucher_box_code_set(p_code text)
returns text language plpgsql security definer set search_path = public as $$
declare c text := trim(coalesce(p_code, ''));
begin
  if not public.is_staff() then raise exception 'Brak dostępu.'; end if;
  if c !~ '^[0-9]{3,8}$' then raise exception 'Kod do zamka: same cyfry, od 3 do 8.'; end if;
  update public.booking_settings set voucher_box_code = c where id = 1;
  return c;
end $$;
revoke execute on function public.voucher_box_code_set(text) from public, anon;
grant execute on function public.voucher_box_code_set(text) to authenticated;

-- Komu już wysłałam wiadomość (ostatnie 200 dni)
create or replace function public.voucher_pickups_list()
returns setof public.voucher_pickups language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Brak dostępu.'; end if;
  return query select * from public.voucher_pickups where sent_at > now() - interval '200 days' order by sent_at desc;
end $$;
revoke execute on function public.voucher_pickups_list() from public, anon;
grant execute on function public.voucher_pickups_list() to authenticated;

-- Wysyłka: push na kartę z tym numerem (jeśli ma powiadomienia) i SMS na polski numer komórkowy.
-- Treść układa panel (podgląd przed wysyłką), kod do zamka bierze z voucher_box_code().
-- Wynik: { sms, push, card } — gdy nic nie wyszło, panel wysyła wiadomość e-mailem przez sklep.
create or replace function public.voucher_pickup_send(
  p_order bigint, p_number text, p_name text, p_phone text, p_mode text,
  p_sms text, p_push_title text, p_push_body text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare secret text; k uuid; has_push boolean := false; do_sms boolean := false; p9 text := public.risk_phone9(p_phone);
begin
  if not public.is_staff() then raise exception 'Brak dostępu.'; end if;
  if p_order is null or p_order <= 0 then raise exception 'Brak numeru zamówienia.'; end if;
  if p_mode not in ('gotowy', 'skrzynka') then raise exception 'Nieznany sposób odbioru.'; end if;
  if length(trim(coalesce(p_sms, ''))) < 10 then raise exception 'Brak treści wiadomości.'; end if;
  if length(p_sms) > 1530 then raise exception 'Wiadomość jest za długa (najwyżej 1530 znaków).'; end if;

  select decrypted_secret into secret from vault.decrypted_secrets where name = 'push_secret';
  if secret is null then raise exception 'Brak sekretu push_secret w bazie.'; end if;

  if p9 is not null then
    select c.id into k from public.cards c where public.risk_phone9(c.phone) = p9
     order by exists (select 1 from public.push_subscriptions ps where ps.card_id = c.id) desc, c.created_at desc limit 1;
  end if;
  if k is not null and exists (select 1 from public.push_subscriptions ps where ps.card_id = k) and coalesce(p_push_title, '') <> '' then
    perform public.push_to_card(k, p_push_title, coalesce(p_push_body, ''), secret);
    has_push := true;
  end if;
  if public.phone_pl(p_phone) then
    perform public.sms_to(p_phone, trim(p_sms), secret, true);
    do_sms := true;
  end if;

  insert into public.voucher_pickups (order_id, order_number, buyer_name, phone, mode, card_id, sms, push, sent_by)
  values (p_order, p_number, p_name, p_phone, p_mode, k, do_sms, has_push, auth.uid())
  on conflict (order_id) do update set mode = excluded.mode, card_id = excluded.card_id, sms = excluded.sms,
    push = excluded.push, email = false, sends = public.voucher_pickups.sends + 1, sent_at = now(), sent_by = excluded.sent_by,
    order_number = excluded.order_number, buyer_name = excluded.buyer_name, phone = excluded.phone;

  return jsonb_build_object('sms', do_sms, 'push', has_push, 'card', k);
end $$;
revoke execute on function public.voucher_pickup_send(bigint, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.voucher_pickup_send(bigint, text, text, text, text, text, text, text) to authenticated;

-- Wiadomość poszła e-mailem (sklep dopisał notatkę dla klientki)
create or replace function public.voucher_pickup_email(p_order bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Brak dostępu.'; end if;
  update public.voucher_pickups set email = true where order_id = p_order;
end $$;
revoke execute on function public.voucher_pickup_email(bigint) from public, anon;
grant execute on function public.voucher_pickup_email(bigint) to authenticated;

-- ---------- Push do mnie, gdy ktoś opłaci voucher z odbiorem w studiu ----------
-- Sklep (odbior-voucherow.php) po opłaceniu zamówienia wywołuje voucher_pickup_new ze swoim kluczem.
-- W bazie trzymam tylko skrót SHA-256 klucza (booking_settings.voucher_push_key_hash). Klucz ustawia się raz:
--   update public.booking_settings set voucher_push_key_hash = encode(sha256(convert_to('KLUCZ_Z_FRAGMENTU', 'UTF8')), 'hex') where id = 1;
alter table public.booking_settings add column if not exists voucher_push_key_hash text;

create table if not exists public.voucher_pickup_alerts (
  order_id  bigint primary key,
  at        timestamptz not null default now()
);
alter table public.voucher_pickup_alerts enable row level security;
revoke all on public.voucher_pickup_alerts from anon, authenticated;

create or replace function public.voucher_pickup_new(p_key text, p_order bigint, p_name text, p_items text)
returns boolean language plpgsql security definer set search_path = public as $$
declare h text;
begin
  select voucher_push_key_hash into h from public.booking_settings where id = 1;
  if h is null or encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex') <> h then raise exception 'Brak dostępu.'; end if;
  if p_order is null or p_order <= 0 then return false; end if;
  insert into public.voucher_pickup_alerts (order_id) values (p_order) on conflict do nothing;
  if not found then return false; end if;  -- o tym zamówieniu już było
  perform public.gap_owner_push('Nowy voucher do odbioru w studiu',
    left(coalesce(nullif(trim(p_name), ''), 'Klientka') || ': ' || coalesce(nullif(trim(p_items), ''), 'voucher papierowy') || '. Przygotuj go i daj znać w panelu.', 300),
    'panel.html#odbiory');
  return true;
end $$;
revoke execute on function public.voucher_pickup_new(text, bigint, text, text) from public;
grant execute on function public.voucher_pickup_new(text, bigint, text, text) to anon, authenticated;
