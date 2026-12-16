-- Prime HR · migración 0048 para pegar en el SQL Editor (después de 31_*.sql).
-- Filtros guardados en Vacantes: cada quien guarda sus combinaciones de filtros con un nombre y solo ve las suyas.
--
-- Correr ANTES de desplegar el código nuevo: la página Vacantes ya lee saved_filters (sin la tabla, la
-- página funciona pero no deja guardar).
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0048.

begin;

-- 0048 · Filtros guardados (16 dic 2026)
--
-- Pedido del usuario: en Vacantes, guardar combinaciones de filtros con un nombre; cada quien ve solo los
-- suyos. Se guarda la parte de la URL con los filtros (`query`, sin "?"); la página la valida al abrirla
-- igual que si se tecleara, así que un filtro guardado nunca deja ver más de lo que RLS permite.
--
--   saved_filters  filtros de una página (`page`) de un usuario. Solo los lee y cambia su dueño.
--   Por ahora page = 'perfiles' (Vacantes); 'candidatos' queda permitido para usar lo mismo ahí.

create table if not exists public.saved_filters (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references public.users (id) on delete cascade,
  page       text not null check (page in ('perfiles', 'candidatos')),
  name       text not null check (length(btrim(name)) between 1 and 60),
  query      text not null default '' check (length(query) <= 1000),
  created_at timestamptz not null default now(),
  constraint saved_filters_user_page_name_key unique (user_id, page, name)
);

alter table public.saved_filters enable row level security;

-- Cada quien los suyos; nadie (ni el admin) lee los de otro.
drop policy if exists saved_filters_all_own on public.saved_filters;
create policy saved_filters_all_own on public.saved_filters for all to authenticated
  using (user_id = (select auth.uid()) and (select app.is_staff()))
  with check (user_id = (select auth.uid()) and (select app.is_staff()));


create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0048', 'saved_filters')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'tabla saved_filters con RLS',
          exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'saved_filters' and c.relrowsecurity)),
      (2, 'cada quien solo sus filtros (saved_filters_all_own)',
          exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'saved_filters' and policyname = 'saved_filters_all_own')
          and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'saved_filters') = 1)
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
