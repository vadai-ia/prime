-- 0039 · Captación: tags de Whaapy asociados a una vacante (8 dic 2026)
--
-- La IA de Whaapy le pregunta a quien llegó sin vacante si le interesa Retención o Ventas y, cuando
-- contesta, le pone un tag ("retencion telasist", "ventas telasist"). Un admin asocia ese tag a una
-- vacante: el contacto que lo trae entra al reparto automático de 0038 aunque no traiga "fb", queda
-- postulado en esa vacante y con responsable parejo (pick_social_recruiter). A quien ya tiene
-- responsable en Prime no se le toca.
--
--   social_tags  tag de Whaapy → vacante. Solo admin.

create table public.social_tags (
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

create index social_tags_profile_id_idx on public.social_tags (profile_id);

alter table public.social_tags enable row level security;

create trigger social_tags_set_updated_at
  before update on public.social_tags
  for each row execute function app.set_updated_at();

create policy social_tags_all_admin on public.social_tags for all to authenticated
  using ((select app.is_admin()))
  with check ((select app.is_admin()));

-- Con qué tag entró el contacto (si entró por tag y no por frase).
alter table public.social_leads
  add column tag_id uuid references public.social_tags (id) on delete set null;
