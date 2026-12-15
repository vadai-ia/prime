-- Prime HR · migración 0043 para pegar en el SQL Editor (después de 27_*.sql).
-- Historial de notificaciones: el admin puede leer las de todos (para filtrar por reclutador) y la
-- vista v_notifications agrega el candidato de cada aviso. Marcar como leídas sigue siendo de cada quien.
--
-- Correr ANTES de desplegar el código nuevo: la página Notificaciones ya lee v_notifications.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0043.

begin;

-- 0043 · Historial de notificaciones (14 dic 2026)
--
-- Pedido de Prime: un apartado "Notificaciones" en el menú con todo el historial. El reclutador filtra
-- el suyo por fecha y por candidato; el admin además elige de qué reclutador ver.
--
-- - El admin lee las notificaciones de todos (notifications_select_admin). Marcar como leídas sigue
--   siendo solo de cada quien (notifications_update_own y mark_notifications_read no cambian): que el
--   admin revise no le quita al reclutador sus avisos sin leer. La campana y su Realtime filtran por
--   user_id, así que al admin no le llegan los avisos ajenos a la campana.
-- - v_notifications (security_invoker) agrega el candidato del aviso cuando apunta a una postulación.
--   Hereda RLS: si el reclutador ya no tiene acceso a esa postulación, el aviso sale sin candidato.

drop policy if exists notifications_select_admin on public.notifications;
create policy notifications_select_admin on public.notifications for select to authenticated
  using ((select app.is_admin()));

create or replace view public.v_notifications
with (security_invoker = true)
as
select
  n.id,
  n.user_id,
  n.kind,
  n.title,
  n.body,
  n.entity_type,
  n.entity_id,
  n.href,
  n.read_at,
  n.created_at,
  a.candidate_id,
  c.full_name as candidate_name
from public.notifications n
left join public.applications a on n.entity_type = 'application' and a.id = n.entity_id
left join public.candidates c on c.id = a.candidate_id;

grant select on public.v_notifications to authenticated;


create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0043', 'notifications_history')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'el admin lee todas las notificaciones (notifications_select_admin)',
          exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'notifications' and policyname = 'notifications_select_admin')),
      (2, 'marcar como leídas sigue siendo solo propio',
          (select count(*) from pg_policies where schemaname = 'public' and tablename = 'notifications' and cmd = 'UPDATE') = 1
          and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'notifications' and policyname = 'notifications_update_own')),
      (3, 'vista v_notifications (security_invoker)',
          exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = 'v_notifications' and c.relkind = 'v'
                    and coalesce(c.reloptions, '{}') @> array['security_invoker=true']))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
