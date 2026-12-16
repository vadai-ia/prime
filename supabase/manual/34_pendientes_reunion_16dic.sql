-- Prime HR · migración 0050 para pegar en el SQL Editor (después de 33_*.sql).
-- Pendientes de la reunión del 16 dic: fotografía opcional en el expediente, registro de reasignados,
-- columnas nuevas para Candidatos (pendiente de responder, última actividad, reasignado), la evaluación
-- de la vacante (pesos, umbral, prefiltro, mínimos) solo la cambia un admin y el reclutador no puede dar
-- de alta a alguien cuyo teléfono o correo ya está registrado a nombre de otro.
--
-- Correr ANTES de desplegar el código nuevo: Candidatos ya lee las columnas nuevas de v_pipeline.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos de candidatos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0050.

begin;

-- 0050 · Pendientes de la reunión con Prime del 16 dic 2026
--
-- 1. Expediente: "Fotografía reciente" pasa a opcional (lo demás sigue obligatorio).
-- 2. Reasignados: se registra quién tenía al postulante antes y cuándo se le cambió el responsable.
--    Cuenta como reasignado cuando pasa de un reclutador a otro, también si en medio quedó sin
--    responsable (por ejemplo, porque al anterior lo quitaron de la vacante). Asignar por primera vez a
--    alguien que entró sin responsable (WhatsApp, sugeridos) no es reasignar. Lo hace el mismo trigger
--    que ya cuida que solo un admin reasigne (app.guard_application_reassign, de 0015).
-- 3. Candidatos: v_pipeline agrega, al final, la hora del último mensaje enviado, si el WhatsApp está
--    pendiente de responder (misma regla que v_notifications.wa_pending, 0047), la última actividad
--    (último mensaje del candidato o cambio de etapa, para ordenar "como WhatsApp") y la reasignación.
-- 4. La evaluación de la vacante (pesos del CV, umbral, prefiltro, mínimos psicométricos) la cambia solo
--    un admin: se homologa entre el equipo y no la mueve cada reclutador. El reclutador la sigue leyendo.

-- ---------------------------------------------------------------------------
-- 1. Fotografía opcional
-- ---------------------------------------------------------------------------
update public.document_types set required = false where key = 'fotografia' and required;

-- ---------------------------------------------------------------------------
-- 2. Reasignados
-- ---------------------------------------------------------------------------
alter table public.applications
  add column if not exists previous_recruiter_id uuid references public.users (id) on delete set null,
  add column if not exists reassigned_at timestamptz;

create index if not exists applications_reassigned_at_idx on public.applications (reassigned_at) where reassigned_at is not null;

create or replace function app.guard_application_reassign()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.assigned_recruiter_id is not distinct from old.assigned_recruiter_id then
    return new;
  end if;

  if not (app.is_admin() or app.is_service() or coalesce(current_setting('app.reassigning', true), '') = 'on') then
    raise exception 'Solo un administrador reasigna candidatos' using errcode = '42501';
  end if;

  if new.assigned_recruiter_id is not null and not exists (
    select 1 from public.job_profile_assignments
    where profile_id = new.profile_id and recruiter_id = new.assigned_recruiter_id
  ) then
    raise exception 'El reclutador no está asignado a esta vacante' using errcode = '23514';
  end if;

  new.assigned_at := case when new.assigned_recruiter_id is not null then now() end;
  -- Quién lo tenía antes (se conserva si en medio quedó sin responsable) y, si ahora lo toma otro, cuándo.
  if old.assigned_recruiter_id is not null then
    new.previous_recruiter_id := old.assigned_recruiter_id;
  end if;
  if new.assigned_recruiter_id is not null and new.previous_recruiter_id is not null
     and new.previous_recruiter_id is distinct from new.assigned_recruiter_id then
    new.reassigned_at := now();
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. v_pipeline: las mismas columnas de 0034 y, al final, las nuevas
-- ---------------------------------------------------------------------------
create or replace view public.v_pipeline
with (security_invoker = true)
as
select
  a.id                                  as application_id,
  a.candidate_id,
  a.profile_id,
  p.client_id,
  cl.name                               as client_name,
  p.title                               as profile_title,
  c.full_name,
  c.first_name,
  c.phone_e164,
  c.email,
  c.zone,
  c.municipality,
  c.age_reported,
  c.education_level,
  c.cv_file_path,
  a.stage,
  app.stage_order(a.stage)              as stage_order,
  a.stage_changed_at,
  a.applied_at,
  a.source_channel,
  a.prefilter_status,
  a.cv_score,
  ac.cv_threshold,
  a.commute_minutes,
  a.experience_months,
  a.salary_expectation,
  a.available,
  a.ai_note,
  a.discard_reason_key,
  a.discard_reason,
  a.discarded_from_stage,
  a.client_decision,
  a.hired_at,
  greatest(0, floor(extract(epoch from (now() - a.stage_changed_at)) / 86400))::int as days_in_stage,
  pi.id                                 as prime_interview_id,
  pi.status                             as prime_interview_status,
  pi.scheduled_at                       as prime_interview_at,
  pi.score                              as prime_interview_score,
  ci.id                                 as client_interview_id,
  ci.status                             as client_interview_status,
  ci.scheduled_at                       as client_interview_at,
  ps.status                             as psych_status,
  ps.verdict                            as psych_verdict,
  ps.fit_pct                            as psych_fit_pct,
  coalesce(d.validated_count, 0)::int   as docs_validated,
  coalesce(d.pending_review_count, 0)::int as docs_in_review,
  dt.required_count::int                as docs_required,
  wc.ai_paused                          as wa_ai_paused,
  wc.status                             as wa_status,
  wc.last_inbound_at                    as wa_last_inbound_at,
  a.assigned_recruiter_id,
  ru.full_name                          as assigned_recruiter_name,
  c.hired_badge_at,
  c.hired_application_id,
  wc.last_outbound_at                   as wa_last_outbound_at,
  coalesce(wc.last_inbound_at > coalesce(wc.last_outbound_at, '-infinity'::timestamptz), false) as wa_pending,
  greatest(a.stage_changed_at, wc.last_inbound_at) as last_activity_at,
  a.reassigned_at,
  a.previous_recruiter_id,
  pu.full_name                          as previous_recruiter_name
from public.applications a
join public.candidates c    on c.id = a.candidate_id
join public.job_profiles p  on p.id = a.profile_id
join public.clients cl      on cl.id = p.client_id
left join public.users ru   on ru.id = a.assigned_recruiter_id
left join public.users pu   on pu.id = a.previous_recruiter_id
left join public.job_profile_ai_configs ac on ac.profile_id = p.id
left join lateral (
  select i.id, i.status, i.scheduled_at, i.score
  from public.interviews i
  where i.application_id = a.id and i.type = 'prime' and i.status <> 'cancelled'
  order by i.scheduled_at desc nulls last
  limit 1
) pi on true
left join lateral (
  select i.id, i.status, i.scheduled_at
  from public.interviews i
  where i.application_id = a.id and i.type = 'client' and i.status <> 'cancelled'
  order by i.scheduled_at desc nulls last
  limit 1
) ci on true
left join lateral (
  select t.status, t.verdict, t.fit_pct
  from public.psychometric_tests t
  where t.application_id = a.id
  order by t.created_at desc
  limit 1
) ps on true
left join lateral (
  select
    count(*) filter (where cd.status = 'validated')                as validated_count,
    count(*) filter (where cd.status in ('received', 'in_review')) as pending_review_count
  from public.candidate_documents cd
  where cd.candidate_id = a.candidate_id and cd.status <> 'rejected'
) d on true
cross join lateral (
  select count(*) as required_count from public.document_types where required
) dt
left join lateral (
  select w.ai_paused, w.status, w.last_inbound_at, w.last_outbound_at
  from public.wa_conversations w
  where w.candidate_id = a.candidate_id
  order by (w.application_id = a.id) desc nulls last, w.created_at desc
  limit 1
) wc on true
where (select app.is_staff());

-- ---------------------------------------------------------------------------
-- 4. Evaluación de la vacante: solo admin la cambia
-- ---------------------------------------------------------------------------
drop policy if exists job_profile_ai_configs_insert_recruiter on public.job_profile_ai_configs;
drop policy if exists job_profile_ai_configs_update_recruiter on public.job_profile_ai_configs;

-- ---------------------------------------------------------------------------
-- 5. Sin duplicados: el reclutador no da de alta a alguien que ya existe
-- ---------------------------------------------------------------------------
-- Reunión del 16 dic: si el teléfono o el correo ya están registrados, el reclutador no lo puede dar de
-- alta otra vez; el alta le dice a nombre de quién está y solo un admin lo reasigna o lo agrega a otra
-- vacante. Al admin no se le bloquea (decide con el aviso de la pantalla). El mensaje con el nombre lo
-- arma el alta (src/actions/candidates.ts); esto es el candado en la base por si algo se lo salta.
--  · Teléfono: el candidato ya existe (es único) y se reutiliza; la postulación nueva se rechaza si esa
--    persona tiene alguna postulación que no sea de quien la captura (de otro o sin responsable).
--  · Correo: no es único (hay familias que comparten uno), pero el reclutador no puede crear a otra
--    persona con un correo que ya está registrado.
create or replace function app.guard_duplicate_candidate()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if app.role() = 'recruiter'
     and nullif(btrim(new.email), '') is not null
     and exists (select 1 from public.candidates c where lower(c.email) = lower(btrim(new.email)) and c.id <> new.id) then
    raise exception 'duplicate_candidate_email' using errcode = '23505',
      hint = 'Ese correo ya está registrado. Solo un administrador lo puede reasignar.';
  end if;
  return new;
end;
$$;

drop trigger if exists candidates_guard_duplicate on public.candidates;
drop trigger if exists candidates_guard_duplicate on public.candidates;
create trigger candidates_guard_duplicate
  before insert on public.candidates
  for each row execute function app.guard_duplicate_candidate();

create or replace function app.guard_duplicate_application()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if app.role() = 'recruiter' and exists (
    select 1 from public.applications a
    where a.candidate_id = new.candidate_id
      and a.assigned_recruiter_id is distinct from auth.uid()
  ) then
    raise exception 'duplicate_candidate_owner' using errcode = '42501',
      hint = 'Esa persona ya está registrada a nombre de otro reclutador. Solo un administrador la puede reasignar.';
  end if;
  return new;
end;
$$;

drop trigger if exists applications_guard_duplicate on public.applications;
drop trigger if exists applications_guard_duplicate on public.applications;
create trigger applications_guard_duplicate
  before insert on public.applications
  for each row execute function app.guard_duplicate_application();


create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0050', 'meeting_dec16')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'fotografía reciente opcional en el expediente',
          not exists (select 1 from public.document_types where key = 'fotografia' and required)),
      (2, 'applications.previous_recruiter_id y reassigned_at',
          (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'applications'
           and column_name in ('previous_recruiter_id', 'reassigned_at')) = 2),
      (3, 'el trigger de reasignación registra al anterior',
          exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'app' and p.proname = 'guard_application_reassign' and pg_get_functiondef(p.oid) like '%previous_recruiter_id%')),
      (4, 'v_pipeline con pendiente de responder, última actividad y reasignado',
          (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'v_pipeline'
           and column_name in ('wa_last_outbound_at', 'wa_pending', 'last_activity_at', 'reassigned_at', 'previous_recruiter_id', 'previous_recruiter_name')) = 6),
      (5, 'evaluación de la vacante: el reclutador solo la lee',
          not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'job_profile_ai_configs'
                      and policyname in ('job_profile_ai_configs_insert_recruiter', 'job_profile_ai_configs_update_recruiter'))
          and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'job_profile_ai_configs' and policyname = 'job_profile_ai_configs_select_recruiter')),
      (6, 'sin duplicados: candado de correo repetido (reclutador)',
          exists (select 1 from pg_trigger where tgname = 'candidates_guard_duplicate' and tgrelid = 'public.candidates'::regclass)),
      (7, 'sin duplicados: candado de persona de otro reclutador',
          exists (select 1 from pg_trigger where tgname = 'applications_guard_duplicate' and tgrelid = 'public.applications'::regclass))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
