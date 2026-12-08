-- Pieczątka za realizację vouchera. Starsze wpisy zachowują pierwotne rozliczenie.
alter table public.visits add column if not exists voucher_stamp boolean not null default false;

CREATE OR REPLACE FUNCTION public.record_visit(p_id uuid, p_mode text, p_service text DEFAULT NULL::text, p_plan_id bigint DEFAULT NULL::bigint)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.cards;
  n int;
  d int := 0;
  v_service text := nullif(trim(p_service), '');
begin
  perform public.staff_check();
  if p_mode is null or p_mode not in ('stamp', 'package_buy', 'package_visit', 'voucher') then raise exception 'Nieznany rodzaj wizyty.'; end if;
  select * into c from public.cards where id = p_id for update;
  if not found then raise exception 'Nie znaleziono karty.'; end if;
  if p_plan_id is not null then
    update public.day_plan
    set status = p_mode, service = coalesce(v_service, service)
    where id = p_plan_id and card_id = p_id and status = 'planned'
    returning service into v_service;
    if not found then raise exception 'Ta wizyta została już zapisana albo nie należy do tej karty.'; end if;
  end if;
  if p_mode <> 'package_visit' then
    if c.stamps >= 10 then raise exception 'Karta jest pełna. Rozpocznij nową kartę.'; end if;
    n := c.stamps + 1;
    d := case when p_mode = 'voucher' then 0 when n = 5 then 15 when n = 10 then 30 else 0 end;
    update public.cards set stamps = n where id = p_id returning * into c;
  end if;
  insert into public.visits (card_id, kind, service, discount, voucher_stamp)
  values (p_id, p_mode, v_service, d, p_mode = 'voucher');
  return public.card_json(c, true);
end $function$;

CREATE OR REPLACE FUNCTION public.remove_stamp(p_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  c public.cards;
  v public.visits;
begin
  perform public.staff_check();
  select * into c from public.cards where id = p_id for update;
  if c.stamps <= 0 then raise exception 'Na karcie nie ma pieczątek.'; end if;
  update public.cards set stamps = stamps - 1 where id = p_id returning * into c;
  select * into v from public.visits
  where card_id = p_id and (kind in ('stamp', 'package_buy') or (kind = 'voucher' and voucher_stamp))
  order by created_at desc, id desc limit 1;
  if v.kind = 'voucher' then
    update public.visits set voucher_stamp = false where id = v.id;
  elsif v.id is not null then
    delete from public.visits where id = v.id;
  end if;
  return public.card_json(c, true);
end $function$;

CREATE OR REPLACE FUNCTION public.visits_json(p_card uuid)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(json_agg(json_build_object(
    'id', v.id, 'kind', v.kind, 'service', v.service, 'discount', v.discount,
    'voucher_stamp', v.voucher_stamp, 'package_size', v.package_size, 'created_at', v.created_at,
    'package_kind_override', v.package_kind_override, 'package_size_override', v.package_size_override
  ) order by v.created_at desc, v.id desc), '[]'::json)
  from (select * from public.visits where card_id = p_card order by created_at desc, id desc limit 500) v;
$function$;

CREATE OR REPLACE FUNCTION public.card_json(c cards, with_token boolean DEFAULT false)
 RETURNS json
 LANGUAGE sql
 STABLE
AS $function$
  select json_build_object(
    'id', c.id, 'code', c.code, 'name', c.name, 'phone', c.phone, 'email', c.email,
    'bday_day', c.bday_day, 'bday_month', c.bday_month,
    'stamps', c.stamps, 'cards_completed', c.cards_completed,
    'birthday_used_year', c.birthday_used_year, 'source', c.source, 'note', c.note,
    'created_at', c.created_at,
    'token', case when with_token then c.token else null end,
    'link_code', case when with_token then c.link_code else null end,
    'bday_today', public.is_bday_today(c.bday_day, c.bday_month),
    'visits', coalesce((
      select json_agg(json_build_object('kind', v.kind, 'service', v.service, 'discount', v.discount, 'voucher_stamp', v.voucher_stamp, 'created_at', v.created_at) order by v.created_at desc)
      from (select * from public.visits where card_id = c.id order by created_at desc limit 12) v
    ), '[]'::json)
  );
$function$;
