-- Prime HR · migración 0038 para pegar en el SQL Editor (después de 24_*.sql).
-- Captación por redes sociales: frases asociadas a una vacante (social_phrases), registro de cada
-- contacto de Whaapy con tag "fb" (social_leads) y el reparto parejo de responsable
-- (pick_social_recruiter). Todo solo para admin.
--
-- Correr ANTES de desplegar el código nuevo: Captación ya lee social_phrases y social_leads.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0038.

begin;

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

create table if not exists public.social_phrases (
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

create index if not exists social_phrases_profile_id_idx on public.social_phrases (profile_id);

alter table public.social_phrases enable row level security;

drop trigger if exists social_phrases_set_updated_at on public.social_phrases;
create trigger social_phrases_set_updated_at
  before update on public.social_phrases
  for each row execute function app.set_updated_at();

drop policy if exists social_phrases_all_admin on public.social_phrases;
create policy social_phrases_all_admin on public.social_phrases for all to authenticated
  using ((select app.is_admin()))
  with check ((select app.is_admin()));

create table if not exists public.social_leads (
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

create index if not exists social_leads_status_idx on public.social_leads (status);

alter table public.social_leads enable row level security;

drop trigger if exists social_leads_set_updated_at on public.social_leads;
create trigger social_leads_set_updated_at
  before update on public.social_leads
  for each row execute function app.set_updated_at();

-- Solo lectura para el admin; escribe el service role (sin RLS).
drop policy if exists social_leads_select_admin on public.social_leads;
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


create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0038', 'social_leads')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'tabla social_phrases con RLS',
          exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = 'social_phrases' and c.relrowsecurity)),
      (2, 'frases solo para admin',
          exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'social_phrases' and policyname = 'social_phrases_all_admin')
          and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'social_phrases') = 1),
      (3, 'tabla social_leads con RLS',
          exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = 'social_leads' and c.relrowsecurity)),
      (4, 'captación: solo lectura para admin',
          exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'social_leads' and policyname = 'social_leads_select_admin')
          and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'social_leads') = 1),
      (5, 'reparto parejo (pick_social_recruiter) solo para el servidor',
          exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'pick_social_recruiter')
          and not has_function_privilege('authenticated', 'public.pick_social_recruiter(uuid)', 'execute'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
