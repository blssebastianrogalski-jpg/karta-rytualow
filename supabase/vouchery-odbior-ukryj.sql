-- Okienko „Vouchery do odbioru w studiu”: ręczne usuwanie zamówień z listy w panelu.
-- Zamówienie, do którego wyszła wiadomość „Voucher w skrzynce” (SMS, push albo e-mail), znika z panelu samo (tylko w panelu, bez zmian w bazie).
-- Tu zapisuję zamówienia usunięte ręcznie przyciskiem „Usuń z listy” (np. voucher odebrany osobiście albo zamówienie anulowane).
-- Nic nie kasuje w sklepie ani w historii wysyłek. Uruchom w Supabase → SQL Editor (można ponownie).

create table if not exists public.voucher_pickup_hidden (
  order_id   bigint primary key,            -- numer zamówienia WooCommerce (ID)
  hidden_at  timestamptz not null default now(),
  hidden_by  uuid references auth.users(id) on delete set null
);
alter table public.voucher_pickup_hidden enable row level security;
revoke all on public.voucher_pickup_hidden from anon, authenticated;

-- Lista ręcznie usuniętych zamówień (numery ID)
create or replace function public.voucher_pickups_hidden()
returns setof bigint language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Brak dostępu.'; end if;
  return query select order_id from public.voucher_pickup_hidden where hidden_at > now() - interval '400 days';
end $$;
revoke execute on function public.voucher_pickups_hidden() from public, anon;
grant execute on function public.voucher_pickups_hidden() to authenticated;

-- Usuń z listy (p_hide = true) albo przywróć (p_hide = false)
create or replace function public.voucher_pickup_hide(p_order bigint, p_hide boolean default true)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Brak dostępu.'; end if;
  if p_order is null or p_order <= 0 then raise exception 'Brak numeru zamówienia.'; end if;
  if coalesce(p_hide, true) then
    insert into public.voucher_pickup_hidden (order_id, hidden_by) values (p_order, auth.uid())
    on conflict (order_id) do update set hidden_at = now(), hidden_by = excluded.hidden_by;
  else
    delete from public.voucher_pickup_hidden where order_id = p_order;
  end if;
end $$;
revoke execute on function public.voucher_pickup_hide(bigint, boolean) from public, anon;
grant execute on function public.voucher_pickup_hide(bigint, boolean) to authenticated;
