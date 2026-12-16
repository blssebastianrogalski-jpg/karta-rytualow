-- Recepcja telefoniczna AI (Wolne Okienko): powiadomienie push dla właścicielki w aplikacji Karty.
-- Most wizyt (Apps Script, co 5 minut) podaje z Wolnego Okienka pozycje 'ai_notice'.
-- Każda pozycja daje jeden push (zapamiętujemy id w wo_ai_notices). Nie kasuje żadnych danych.
-- Uruchom w Supabase Karty → SQL Editor (raz). Można uruchomić ponownie bez szkody.

create table if not exists public.wo_ai_notices (
  id         text primary key,
  title      text,
  created_at timestamptz not null default now()
);
alter table public.wo_ai_notices enable row level security;
-- Brak polityk: tylko funkcje poniżej.

create or replace function public.wo_ai_notice_take(v jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare got text;
begin
  if coalesce(v ->> 'ai_notice', '') = '' then return; end if;
  insert into public.wo_ai_notices (id, title) values (v ->> 'ai_notice', left(v ->> 'title', 120))
  on conflict (id) do nothing returning id into got;
  if got is null then return; end if;                          -- już powiadomiona
  if (v ->> 'changed_at')::timestamptz < now() - interval '1 day' then return; end if;
  perform public.gap_owner_push(coalesce(v ->> 'title', 'Recepcja AI'), left(coalesce(v ->> 'body', ''), 300),
    coalesce(nullif(v ->> 'url', ''), 'panel.html'));
end $$;
revoke execute on function public.wo_ai_notice_take(jsonb) from public, anon, authenticated;

-- Wstawka do wo_script_karta_apply (funkcja mostu): pozycje 'ai_notice' idą do wo_ai_notice_take.
-- Podmiana tekstu obecnej wersji funkcji, tylko gdy wstawki jeszcze nie ma.
do $mig$
declare d text; mark text := '      -- dane klientki zmienione w Wolnym Okienku';
begin
  d := pg_get_functiondef('public.wo_script_karta_apply(text, jsonb)'::regprocedure);
  if position('ai_notice' in d) > 0 then return; end if;
  if position(mark in d) = 0 then raise exception 'wo_script_karta_apply: nie znaleziono miejsca na wstawkę'; end if;
  d := replace(d, mark, E'      -- rozmowa recepcji telefonicznej AI: push dla właścicielki\n'
    || E'      if v ? ''ai_notice'' then\n'
    || E'        perform public.wo_ai_notice_take(v);\n'
    || E'        continue;\n'
    || E'      end if;\n\n' || mark);
  execute d;
end $mig$;
