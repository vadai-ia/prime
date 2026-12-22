-- Prime HR · migración 0051 para pegar en el SQL Editor (después de 34_*.sql).
-- Estado general de la IA de Whaapy: apagada por un admin, el reclutador no puede encenderla en la ficha.
--
-- Se puede correr antes o después de desplegar: sin la tabla, la ficha se comporta como antes.
-- SE PUEDE CORRER MÁS DE UNA VEZ: no cambia el estado que ya haya puesto un admin.
-- Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0051.

begin;

-- 0051 · Estado general de la IA de Whaapy (22 dic 2026)
--
-- Si la IA de Whaapy está apagada para todo el negocio, encenderla en una conversación no sirve. Whaapy no
-- documenta cómo leer ese estado general (solo cambiarlo, POST /agent/v1/toggle), así que se guarda aquí lo
-- último que un admin puso en Configuración → Integraciones.
--
-- enabled: true encendida, false apagada, null sin definir (nadie la ha puesto desde Prime). Con null la
-- ficha se comporta como antes. Staff la lee (la ficha deshabilita el botón); solo un admin la cambia.

create table if not exists public.app_switches (
  key         text primary key check (key in ('whaapy_ai')),
  enabled     boolean,
  updated_by  uuid references public.users (id) on delete set null,
  updated_at  timestamptz not null default now()
);

alter table public.app_switches enable row level security;

drop policy if exists app_switches_select_staff on public.app_switches;
create policy app_switches_select_staff on public.app_switches for select to authenticated
  using ((select app.is_staff()));

drop policy if exists app_switches_update_admin on public.app_switches;
create policy app_switches_update_admin on public.app_switches for update to authenticated
  using ((select app.is_admin())) with check ((select app.is_admin()));

insert into public.app_switches (key) values ('whaapy_ai')
on conflict (key) do nothing;


create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0051', 'whaapy_ai_switch')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'tabla app_switches con RLS',
          coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.app_switches')), false)),
      (2, 'staff lo lee y solo el admin lo cambia',
          (select count(*) from pg_policies where schemaname = 'public' and tablename = 'app_switches'
           and policyname in ('app_switches_select_staff', 'app_switches_update_admin')) = 2),
      (3, 'fila de la IA de Whaapy',
          exists (select 1 from public.app_switches where key = 'whaapy_ai'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
