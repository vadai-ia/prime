-- Prime HR · migraciones 0044 y 0045 para pegar en el SQL Editor (después de 28_*.sql).
-- Respuesta del candidato a la invitación de Outlook (aceptó, rechazó o propuso otra hora) y correo de
-- descarte con un texto general que edita el admin (Configuración → Mensajes).
--
-- Correr ANTES de desplegar el código nuevo: la ficha ya lee las columnas nuevas de interviews y el
-- descarte lee message_templates.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos (si ya editaron el texto del descarte, no lo regresa).
-- Va en dos transacciones: los tipos de aviso nuevos tienen que existir antes de usarse.
-- Al final sale un checklist: todas las filas deben decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0044 y 0045.

begin;

-- 0044 · Tipos de aviso por la respuesta del candidato a la invitación de Outlook (15 dic 2026)
--
-- Van solos: un valor de enum nuevo no se puede usar en la misma transacción que lo crea. Los usa 0045.

alter type public.notification_kind add value if not exists 'interview_accepted';
alter type public.notification_kind add value if not exists 'interview_declined';
alter type public.notification_kind add value if not exists 'interview_proposed';


commit;

begin;

-- 0045 · Respuesta del candidato en Outlook y correo de descarte editable (15 dic 2026)
--
-- Pedido del usuario (14 y 15 dic): que la app avise cuando el candidato acepta, rechaza o propone otra
-- hora en la invitación de Outlook, y que el aviso de descarte salga por correo con un texto general
-- que el admin edita.
--
-- - interviews.candidate_response / candidate_response_at: la última respuesta del candidato leída del
--   evento de Outlook (attendees[].status). Sirve para procesar cada respuesta una sola vez.
--   proposed_start_at / proposed_end_at: la hora que propuso (proposedNewTime) hasta que el reclutador
--   reagenda a esa hora o la descarta. No es dato interno: el cliente lee la fila y no pasa nada.
-- - outlook_subscriptions: una suscripción de Microsoft Graph a los cambios del calendario de cada
--   reclutador con Outlook conectado. Solo la toca el servidor (service role): RLS sin políticas.
-- - message_templates: textos que el admin edita (por ahora solo 'discard_email'). Staff los lee para la
--   vista previa; solo el admin los cambia. Va con su texto por omisión: sin él no sale el correo.
-- - notify_interview_response(): aviso en la campana (admins y responsable, como notify_application)
--   para el webhook, que corre con service role.

alter table public.interviews
  add column if not exists candidate_response text check (candidate_response in ('accepted', 'tentative', 'declined')),
  add column if not exists candidate_response_at timestamptz,
  add column if not exists proposed_start_at timestamptz,
  add column if not exists proposed_end_at timestamptz;

create table if not exists public.outlook_subscriptions (
  user_id          uuid primary key references public.users (id) on delete cascade,
  subscription_id  text not null unique,
  client_state     text not null,
  expires_at       timestamptz not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

alter table public.outlook_subscriptions enable row level security;

create table if not exists public.message_templates (
  key         text primary key check (key in ('discard_email')),
  subject     text not null check (length(btrim(subject)) between 1 and 200),
  body        text not null check (length(btrim(body)) between 1 and 5000),
  updated_by  uuid references public.users (id) on delete set null,
  updated_at  timestamptz not null default now()
);

alter table public.message_templates enable row level security;

drop policy if exists message_templates_select_staff on public.message_templates;
create policy message_templates_select_staff on public.message_templates for select to authenticated
  using ((select app.is_staff()));

drop policy if exists message_templates_update_admin on public.message_templates;
create policy message_templates_update_admin on public.message_templates for update to authenticated
  using ((select app.is_admin())) with check ((select app.is_admin()));

insert into public.message_templates (key, subject, body) values (
  'discard_email',
  'Tu postulación a {vacante}',
  E'Hola {nombre}:\n\nGracias por tu interés en la vacante de {vacante} y por el tiempo que dedicaste al proceso.\n\nEn esta ocasión no continuarás en el proceso de selección. Te deseamos mucho éxito.\n\nPrime HR Innovation'
)
on conflict (key) do nothing;

create or replace function public.notify_interview_response(
  p_interview_id uuid,
  p_kind         public.notification_kind,
  p_title        text,
  p_body         text default null
)
returns int
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_application_id uuid;
begin
  select i.application_id into v_application_id from public.interviews i where i.id = p_interview_id;
  if v_application_id is null then
    return 0;
  end if;
  return app.notify_application(v_application_id, p_kind, p_title, p_body, '/candidatos/' || v_application_id || '?tab=entrevista');
end;
$$;

revoke execute on function public.notify_interview_response(uuid, public.notification_kind, text, text) from public, anon, authenticated;
grant execute on function public.notify_interview_response(uuid, public.notification_kind, text, text) to service_role;


create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0044', 'interview_response_kinds'),
  ('0045', 'interview_responses_discard_email')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'tipos de aviso interview_accepted, interview_declined e interview_proposed',
          (select count(*) from pg_enum e join pg_type t on t.oid = e.enumtypid
           where t.typname = 'notification_kind' and e.enumlabel in ('interview_accepted', 'interview_declined', 'interview_proposed')) = 3),
      (2, 'respuesta del candidato en interviews (4 columnas)',
          (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'interviews'
           and column_name in ('candidate_response', 'candidate_response_at', 'proposed_start_at', 'proposed_end_at')) = 4),
      (3, 'suscripciones de Outlook solo para el servidor (RLS sin políticas)',
          exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'outlook_subscriptions' and c.relrowsecurity)
          and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'outlook_subscriptions')),
      (4, 'texto del correo de descarte (message_templates) y sus políticas',
          exists (select 1 from public.message_templates where key = 'discard_email')
          and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'message_templates') = 2),
      (5, 'aviso de respuesta (notify_interview_response) solo para el servidor',
          exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'notify_interview_response')
          and not has_function_privilege('authenticated', 'public.notify_interview_response(uuid, public.notification_kind, text, text)', 'execute'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
