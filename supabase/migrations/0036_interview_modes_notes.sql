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
  add column location text check (location is null or length(location) <= 300);

create table public.interview_notes (
  interview_id uuid primary key references public.interviews (id) on delete cascade,
  notes        text not null check (length(notes) between 1 and 4000),
  updated_by   uuid references public.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

alter table public.interview_notes enable row level security;

create trigger interview_notes_set_updated_at
  before update on public.interview_notes
  for each row execute function app.set_updated_at();

-- Solo el equipo de Prime con acceso a la postulación. El cliente no tiene política: no las ve.
create policy interview_notes_all_staff on public.interview_notes for all to authenticated
  using (
    (select app.is_admin())
    or exists (select 1 from public.interviews i where i.id = interview_id and app.can_access_application(i.application_id))
  )
  with check (
    (select app.is_admin())
    or exists (select 1 from public.interviews i where i.id = interview_id and app.can_access_application(i.application_id))
  );
