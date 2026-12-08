-- Prime HR · migraciones 0040, 0041 y 0042 para pegar en el SQL Editor (después de 26_*.sql).
-- Aviso en la campana cuando un candidato escribe por WhatsApp: le llega a su reclutador responsable
-- (notify_wa_inbound). Varios mensajes seguidos actualizan el mismo aviso sin leer. La campana se
-- actualiza sola (Realtime sobre notifications; cada quien recibe solo los suyos).
--
-- Correr ANTES de desplegar el código nuevo: el webhook de Whaapy ya llama notify_wa_inbound.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Va en dos transacciones: el tipo de aviso nuevo
-- tiene que existir antes de usarse. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0040, 0041 y 0042.

begin;

-- 0040 · Tipo de aviso "mensaje de WhatsApp" (8 dic 2026)
--
-- Va solo: un valor de enum nuevo no se puede usar en la misma transacción que lo crea. Lo usa 0041.

alter type public.notification_kind add value if not exists 'wa_message';


commit;

begin;

-- 0041 · Aviso en la campana cuando un candidato escribe por WhatsApp (8 dic 2026)
--
-- Pedido del usuario: que el reclutador responsable se entere cuando su candidato le escribe. Lo llama el
-- webhook de Whaapy (service role) por cada mensaje de entrada nuevo.
--
-- - Solo al responsable (applications.assigned_recruiter_id) de cada postulación no descartada del
--   candidato, mientras siga trabajando esa vacante y esté activo. Al admin no: vería todos los mensajes.
--   Sin responsable, nadie recibe aviso (el admin lo ve en Captación / Candidatos).
-- - Un aviso sin leer por postulación: si escribe varias veces seguidas, se actualiza ese (último mensaje
--   y hora) en vez de llenar la campana. Al leerlo, el siguiente mensaje abre uno nuevo.

create or replace function public.notify_wa_inbound(p_candidate_id uuid, p_preview text default null)
returns int
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_name  text;
  v_body  text := nullif(left(btrim(coalesce(p_preview, '')), 200), '');
  v_count int := 0;
  r       record;
begin
  select coalesce(nullif(btrim(c.full_name), ''), c.phone_e164, 'un candidato') into v_name
  from public.candidates c where c.id = p_candidate_id;
  if not found then
    return 0;
  end if;

  for r in
    select distinct on (a.assigned_recruiter_id) a.assigned_recruiter_id as user_id, a.id as application_id
    from public.applications a
    join public.job_profile_assignments ja on ja.profile_id = a.profile_id and ja.recruiter_id = a.assigned_recruiter_id
    join public.users u on u.id = a.assigned_recruiter_id and u.is_active
    where a.candidate_id = p_candidate_id
      and a.stage <> 'discarded'
    order by a.assigned_recruiter_id, a.created_at desc
  loop
    update public.notifications
    set body = v_body, created_at = now()
    where user_id = r.user_id
      and kind = 'wa_message'
      and entity_type = 'application'
      and entity_id = r.application_id
      and read_at is null;
    if not found then
      insert into public.notifications (user_id, kind, title, body, entity_type, entity_id, href)
      values (r.user_id, 'wa_message', 'WhatsApp de ' || v_name, v_body, 'application', r.application_id,
              '/candidatos/' || r.application_id || '?tab=whatsapp');
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke execute on function public.notify_wa_inbound(uuid, text) from public, anon, authenticated;
grant execute on function public.notify_wa_inbound(uuid, text) to service_role;


commit;

begin;

-- 0042 · Campana en tiempo real (8 dic 2026)
--
-- La campana escucha los cambios de public.notifications con Supabase Realtime: un aviso nuevo (o el de
-- WhatsApp que se actualiza) aparece sin recargar. Realtime respeta RLS (notifications_select_own): cada
-- usuario solo recibe los suyos. Si la publicación no existe (base local sin Realtime), no hace nada.

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;


create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0040', 'wa_message_kind'),
  ('0041', 'notify_wa_inbound'),
  ('0042', 'notifications_realtime')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'tipo de aviso wa_message',
          exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'notification_kind' and e.enumlabel = 'wa_message')),
      (2, 'aviso de mensaje (notify_wa_inbound) solo para el servidor',
          exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'notify_wa_inbound')
          and not has_function_privilege('authenticated', 'public.notify_wa_inbound(uuid, text)', 'execute')),
      (3, 'campana en tiempo real (notifications en supabase_realtime)',
          exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
