-- Prime HR · migración 0047 para pegar en el SQL Editor (después de 30_*.sql).
-- Aviso de correo repetido en el alta (candidate_history_by_email) y, en Notificaciones, la vacante de
-- cada aviso y si un WhatsApp sigue pendiente de responder (columnas nuevas de v_notifications).
--
-- Correr ANTES de desplegar el código nuevo: el alta y la página Notificaciones ya los usan.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0047.

begin;

-- 0047 · Correo repetido en el alta y notificaciones por vacante y por respuesta (16 dic 2026)
--
-- Pedidos del usuario:
-- 1. Que no se dupliquen contactos. El teléfono ya es la identidad (único desde 0005), pero una persona
--    que llega con el mismo correo y otro teléfono se registraba como otra sin aviso. El correo NO se
--    vuelve único (hay familias que comparten uno): el alta avisa y quien captura decide.
--    candidate_history_by_email hace lo mismo que candidate_history_by_phone (0016): divulgación
--    controlada a cualquier staff, sin datos del candidato salvo los últimos 4 dígitos de su teléfono
--    para reconocerlo. Excluye a quien ya tenga el teléfono capturado (es la misma persona).
-- 2. En Notificaciones, filtrar por vacante y ver si un WhatsApp sigue "Pendiente de responder".
--    v_notifications agrega la vacante de la postulación y wa_pending: en los avisos de WhatsApp, si el
--    último mensaje del candidato es más nuevo que el último que se le envió (la respuesta del bot
--    también cuenta). Sigue siendo security_invoker: sin acceso a la postulación, salen vacíos.

create or replace function public.candidate_history_by_email(p_email text, p_phone text default null)
returns table (
  candidate_id       uuid,
  phone_last4        text,
  application_id     uuid,
  profile_title      text,
  client_name        text,
  stage              public.application_stage,
  applied_at         timestamptz,
  stage_changed_at   timestamptz,
  discard_reason_key public.discard_reason_key,
  recruiter_name     text,
  is_mine            boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select
    c.id,
    right(c.phone_e164, 4),
    a.id,
    p.title,
    cl.name,
    a.stage,
    a.applied_at,
    a.stage_changed_at,
    a.discard_reason_key,
    u.full_name,
    case when a.id is null then false else app.can_access_application(a.id) end
  from public.candidates c
  left join public.applications a on a.candidate_id = c.id
  left join public.job_profiles p on p.id = a.profile_id
  left join public.clients cl     on cl.id = p.client_id
  left join public.users u        on u.id = a.assigned_recruiter_id
  where nullif(btrim(p_email), '') is not null
    and lower(c.email) = lower(btrim(p_email))
    and c.phone_e164 is distinct from p_phone
    and app.is_staff()
  order by c.id, a.applied_at desc
$$;

revoke execute on function public.candidate_history_by_email(text, text) from public, anon;
grant execute on function public.candidate_history_by_email(text, text) to authenticated, service_role;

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
  c.full_name as candidate_name,
  a.profile_id,
  p.title as profile_title,
  case
    when n.kind = 'wa_message' and a.candidate_id is not null then exists (
      select 1 from public.wa_conversations w
      where w.candidate_id = a.candidate_id
        and w.last_inbound_at is not null
        and w.last_inbound_at > coalesce(w.last_outbound_at, '-infinity'::timestamptz)
    )
  end as wa_pending
from public.notifications n
left join public.applications a on n.entity_type = 'application' and a.id = n.entity_id
left join public.candidates c on c.id = a.candidate_id
left join public.job_profiles p on p.id = a.profile_id;

grant select on public.v_notifications to authenticated;


create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0047', 'email_duplicates_notification_filters')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'búsqueda por correo (candidate_history_by_email) solo para usuarios con sesión',
          exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'candidate_history_by_email')
          and not has_function_privilege('anon', 'public.candidate_history_by_email(text, text)', 'execute')),
      (2, 'v_notifications con vacante y pendiente de responder',
          (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'v_notifications'
           and column_name in ('profile_id', 'profile_title', 'wa_pending')) = 3),
      (3, 'v_notifications sigue con security_invoker',
          exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = 'v_notifications' and c.relkind = 'v'
                    and coalesce(c.reloptions, '{}') @> array['security_invoker=true']))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
