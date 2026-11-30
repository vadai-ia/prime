-- Prime HR · migración 0036 para pegar en el SQL Editor (después de 22_*.sql).
-- Entrevistas Presencial y Llamada además de Teams (interviews.platform y interviews.location) y
-- notas internas de la entrevista (interview_notes), que solo ve el equipo de Prime.
--
-- Correr ANTES de desplegar el código nuevo: la ficha ya lee interview_notes.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0036.

begin;

-- 0036 · Entrevistas presenciales y por llamada, y notas internas
--
-- Pedido por el usuario el 30 nov: no todas las entrevistas son por Teams. Al agendar se elige
-- Teams, Presencial o Llamada:
--   interviews.platform   nuevos valores 'in_person' y 'phone' de meeting_platform
--   interviews.location   dirección de la entrevista presencial (la ve el candidato en la invitación)
-- Y notas internas de la entrevista, solo para Prime. Van en su propia tabla porque el cliente lee
-- la fila completa de interviews (interviews_select_client): una columna ahí la vería él también.
-- interview_notes usa la misma regla que interviews para el equipo: admin, o quien ve la postulación.

alter type public.meeting_platform add value if not exists 'in_person';
alter type public.meeting_platform add value if not exists 'phone';

alter table public.interviews
  add column if not exists location text check (location is null or length(location) <= 300);

create table if not exists public.interview_notes (
  interview_id uuid primary key references public.interviews (id) on delete cascade,
  notes        text not null check (length(notes) between 1 and 4000),
  updated_by   uuid references public.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

alter table public.interview_notes enable row level security;

drop trigger if exists interview_notes_set_updated_at on public.interview_notes;
create trigger interview_notes_set_updated_at
  before update on public.interview_notes
  for each row execute function app.set_updated_at();

-- Solo el equipo de Prime con acceso a la postulación. El cliente no tiene política: no las ve.
drop policy if exists interview_notes_all_staff on public.interview_notes;
create policy interview_notes_all_staff on public.interview_notes for all to authenticated
  using (
    (select app.is_admin())
    or exists (select 1 from public.interviews i where i.id = interview_id and app.can_access_application(i.application_id))
  )
  with check (
    (select app.is_admin())
    or exists (select 1 from public.interviews i where i.id = interview_id and app.can_access_application(i.application_id))
  );


create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0036', 'interview_modes_notes')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'plataformas Presencial y Llamada',
          (select count(*) from pg_enum e join pg_type t on t.oid = e.enumtypid
           where t.typname = 'meeting_platform' and e.enumlabel in ('in_person', 'phone')) = 2),
      (2, 'interviews.location (dirección)',
          exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'interviews' and column_name = 'location')),
      (3, 'tabla interview_notes con RLS',
          exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = 'interview_notes' and c.relrowsecurity)),
      (4, 'notas solo para el equipo de Prime',
          exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'interview_notes' and policyname = 'interview_notes_all_staff')
          and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'interview_notes') = 1)
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
