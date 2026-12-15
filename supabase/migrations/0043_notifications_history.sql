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
