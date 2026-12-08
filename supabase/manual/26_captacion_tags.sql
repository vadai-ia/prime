-- Prime HR · migración 0039 para pegar en el SQL Editor (después de 25_*.sql).
-- Captación: tags de Whaapy asociados a una vacante (social_tags). El contacto con un tag asociado
-- ("ventas telasist", "retencion telasist") entra al reparto automático aunque no traiga "fb".
-- Solo admin.
--
-- Correr ANTES de desplegar el código nuevo: Captación ya lee social_tags.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0039.

begin;

-- 0039 · Captación: tags de Whaapy asociados a una vacante (8 dic 2026)
--
-- La IA de Whaapy le pregunta a quien llegó sin vacante si le interesa Retención o Ventas y, cuando
-- contesta, le pone un tag ("retencion telasist", "ventas telasist"). Un admin asocia ese tag a una
-- vacante: el contacto que lo trae entra al reparto automático de 0038 aunque no traiga "fb", queda
-- postulado en esa vacante y con responsable parejo (pick_social_recruiter). A quien ya tiene
-- responsable en Prime no se le toca.
--
--   social_tags  tag de Whaapy → vacante. Solo admin.

create table if not exists public.social_tags (
  id             uuid primary key default gen_random_uuid(),
  tag            text not null check (length(btrim(tag)) between 1 and 100),
  -- minúsculas, sin acentos ni signos (lo calcula la app): así se compara y no se repite
  tag_normalized text not null check (length(tag_normalized) between 1 and 100),
  profile_id     uuid not null references public.job_profiles (id) on delete cascade,
  created_by     uuid references public.users (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint social_tags_tag_normalized_key unique (tag_normalized)
);

create index if not exists social_tags_profile_id_idx on public.social_tags (profile_id);

alter table public.social_tags enable row level security;

drop trigger if exists social_tags_set_updated_at on public.social_tags;
create trigger social_tags_set_updated_at
  before update on public.social_tags
  for each row execute function app.set_updated_at();

drop policy if exists social_tags_all_admin on public.social_tags;
create policy social_tags_all_admin on public.social_tags for all to authenticated
  using ((select app.is_admin()))
  with check ((select app.is_admin()));

-- Con qué tag entró el contacto (si entró por tag y no por frase).
alter table public.social_leads
  add column if not exists tag_id uuid references public.social_tags (id) on delete set null;


create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0039', 'social_tags')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'tabla social_tags con RLS',
          exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = 'social_tags' and c.relrowsecurity)),
      (2, 'tags solo para admin',
          exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'social_tags' and policyname = 'social_tags_all_admin')
          and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'social_tags') = 1),
      (3, 'social_leads.tag_id',
          exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'social_leads' and column_name = 'tag_id'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
