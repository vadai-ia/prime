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
  add column candidate_response text check (candidate_response in ('accepted', 'tentative', 'declined')),
  add column candidate_response_at timestamptz,
  add column proposed_start_at timestamptz,
  add column proposed_end_at timestamptz;

create table public.outlook_subscriptions (
  user_id          uuid primary key references public.users (id) on delete cascade,
  subscription_id  text not null unique,
  client_state     text not null,
  expires_at       timestamptz not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

alter table public.outlook_subscriptions enable row level security;

create table public.message_templates (
  key         text primary key check (key in ('discard_email')),
  subject     text not null check (length(btrim(subject)) between 1 and 200),
  body        text not null check (length(btrim(body)) between 1 and 5000),
  updated_by  uuid references public.users (id) on delete set null,
  updated_at  timestamptz not null default now()
);

alter table public.message_templates enable row level security;

create policy message_templates_select_staff on public.message_templates for select to authenticated
  using ((select app.is_staff()));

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
