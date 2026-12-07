-- 0038 · Captación por redes sociales (7 dic 2026)
--
-- Los anuncios de Facebook abren WhatsApp; una automatización de Whaapy le pone el tag "fb" al
-- contacto. Cuando Whaapy avisa que se creó un contacto (contact.created), Prime revisa el tag: sin
-- "fb" ahí termina. Con "fb", lee sus primeros mensajes y los compara con las frases que un admin
-- asoció a una vacante (social_phrases). Si coincide una, da de alta al candidato en esa vacante y le
-- asigna responsable entre quienes la trabajan: al que tenga menos postulantes en proceso en esa
-- vacante, y entre empatados al azar. Si no coincide ninguna, queda en Captación para el admin.
--
-- Es el único reparto automático (decisión del usuario del 7 dic; plan §2.3): todo lo demás que entra
-- sin responsable sigue esperando a que un admin lo asigne.
--
--   social_phrases  frase → vacante. Solo admin.
--   social_leads    qué pasó con cada contacto de Whaapy (uno por contacto). Lo escribe el service
--                   role (la cola); lo lee solo el admin.

create table public.social_phrases (
  id                uuid primary key default gen_random_uuid(),
  phrase            text not null check (length(btrim(phrase)) between 3 and 300),
  -- minúsculas, sin acentos ni signos (lo calcula la app): así se compara y no se repite
  phrase_normalized text not null check (length(phrase_normalized) between 3 and 300),
  profile_id        uuid not null references public.job_profiles (id) on delete cascade,
  created_by        uuid references public.users (id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint social_phrases_phrase_normalized_key unique (phrase_normalized)
);

create index social_phrases_profile_id_idx on public.social_phrases (profile_id);

alter table public.social_phrases enable row level security;

create trigger social_phrases_set_updated_at
  before update on public.social_phrases
  for each row execute function app.set_updated_at();

create policy social_phrases_all_admin on public.social_phrases for all to authenticated
  using ((select app.is_admin()))
  with check ((select app.is_admin()));

create table public.social_leads (
  whaapy_contact_id text primary key,
  phone_e164        text,
  contact_name      text,
  first_message     text,
  -- no_tag: sin tag "fb" · no_match: ninguna frase coincide · assigned: postulado con responsable ·
  -- no_recruiter: postulado, pero la vacante no tiene reclutadores · already_applied: ya estaba en
  -- esa vacante · blacklisted: en lista negra · error: falló algo (detail)
  status            text not null check (status in ('no_tag', 'no_match', 'assigned', 'no_recruiter', 'already_applied', 'blacklisted', 'error')),
  phrase_id         uuid references public.social_phrases (id) on delete set null,
  profile_id        uuid references public.job_profiles (id) on delete set null,
  application_id    uuid references public.applications (id) on delete set null,
  detail            text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index social_leads_status_idx on public.social_leads (status);

alter table public.social_leads enable row level security;

create trigger social_leads_set_updated_at
  before update on public.social_leads
  for each row execute function app.set_updated_at();

-- Solo lectura para el admin; escribe el service role (sin RLS).
create policy social_leads_select_admin on public.social_leads for select to authenticated
  using ((select app.is_admin()));

-- Responsable para un postulante de redes: entre los reclutadores activos de la vacante, el que tenga
-- menos postulantes en proceso en ella (sin contratados ni descartados); entre empatados, al azar.
-- null si la vacante no tiene reclutadores. Solo la llama el service role (la cola).
create or replace function public.pick_social_recruiter(p_profile_id uuid)
returns uuid
language sql
volatile
security definer
set search_path = public
as $$
  select ja.recruiter_id
  from public.job_profile_assignments ja
  join public.users u on u.id = ja.recruiter_id and u.is_active and u.role = 'recruiter'
  where ja.profile_id = p_profile_id
  order by (
    select count(*) from public.applications a
    where a.profile_id = p_profile_id
      and a.assigned_recruiter_id = ja.recruiter_id
      and a.stage not in ('hired', 'discarded')
  ), random()
  limit 1
$$;

revoke execute on function public.pick_social_recruiter(uuid) from public, anon, authenticated;
grant execute on function public.pick_social_recruiter(uuid) to service_role;
