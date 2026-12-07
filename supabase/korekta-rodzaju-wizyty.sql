-- Korekta historii pakietu nie zmienia źródła wizyty ani rozliczonych pieczątek.
alter table public.visits
  add column if not exists package_kind_override text check (package_kind_override in ('ordinary', 'package_visit', 'package_buy')),
  add column if not exists package_size_override smallint check (package_size_override between 2 and 50);

create or replace function public.visits_json(p_card uuid)
returns json language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object(
    'id', v.id, 'kind', v.kind, 'service', v.service, 'discount', v.discount,
    'package_size', v.package_size, 'created_at', v.created_at,
    'package_kind_override', v.package_kind_override, 'package_size_override', v.package_size_override
  ) order by v.created_at desc, v.id desc), '[]'::json)
  from (select * from public.visits where card_id = p_card order by created_at desc, id desc limit 500) v;
$$;

create or replace function public.correct_visit_package(p_card uuid, p_visit bigint, p_kind text, p_size int)
returns json language plpgsql security definer set search_path = '' as $$
begin
  perform public.staff_check();
  if p_kind is not null and p_kind not in ('ordinary', 'package_visit', 'package_buy') then
    raise exception 'Wybierz rodzaj wizyty z listy.';
  end if;
  if p_kind = 'package_buy' and (p_size is null or p_size not between 2 and 50) then
    raise exception 'Podaj liczbę rytuałów od 2 do 50.';
  end if;

  update public.visits set package_kind_override = p_kind,
    package_size_override = case when p_kind = 'package_buy' then p_size else null end
  where id = p_visit and card_id = p_card
    and (kind in ('booksy', 'stamp', 'package_visit')
      or (kind = 'package_buy' and coalesce(service, '') !~* '\d+\s*wizyt'));
  if not found then raise exception 'Tej wizyty nie można poprawić na tej karcie.'; end if;
  return public.visits_json(p_card);
end;
$$;

revoke all on function public.visits_json(uuid) from public, anon, authenticated;
revoke all on function public.correct_visit_package(uuid, bigint, text, int) from public, anon, authenticated;
grant execute on function public.correct_visit_package(uuid, bigint, text, int) to authenticated;
