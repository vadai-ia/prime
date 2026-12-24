# Genera los archivos de supabase/manual/ (los que se pegan en el SQL Editor) a partir de las
# migraciones, en versión RE-EJECUTABLE: el SQL Editor no lleva historial de migraciones, así
# que cada archivo tiene que poder correrse dos veces (o sobre una base a medias) sin fallar.
# Cada uno va en una transacción y termina con un checklist de ok / FALTA.
#
#   python scripts/build-manual.py
#
# Las migraciones de supabase/migrations/ no se tocan: ahí cada una corre una sola vez.
import io
import os
import re

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")


def idempotent(sql: str, expected: dict) -> str:
    """expected = cuántas sentencias de cada tipo trae el archivo; si no cuadra, alguien cambió la
    migración y hay que revisar que la conversión siga cubriendo todo."""

    def sub(pattern, repl, kind, flags=re.M):
        nonlocal sql
        sql, n = re.subn(pattern, repl, sql, flags=flags)
        assert n == expected.get(kind, 0), (kind, n, expected.get(kind, 0))

    # create type no tiene "if not exists"
    sub(r"^create type (public\.\w+) as enum \(([^;]*)\);$",
        r"do $$ begin\n  create type \1 as enum (\2);\nexception when duplicate_object then null;\nend $$;", "type")
    sub(r"^create table public\.", "create table if not exists public.", "table")
    sub(r"^create index ", "create index if not exists ", "index")
    sub(r"^create sequence ", "create sequence if not exists ", "sequence")
    sub(r"^(\s+)add column ", r"\1add column if not exists ", "column")
    sub(r"^create trigger (\w+)\n(\s+(?:before|after)[^\n]* on (public\.\w+))$",
        r"drop trigger if exists \1 on \3;\ncreate trigger \1\n\2", "trigger")
    sub(r"^drop policy (\w+) on ", r"drop policy if exists \1 on ", "drop_policy")
    sub(r"^create policy (\w+) on (public\.\w+) ",
        r"drop policy if exists \1 on \2;\ncreate policy \1 on \2 ", "policy")
    leftover = re.findall(r"^create (?:type|table|index|sequence|trigger|policy) (?!if not exists)\S+", sql, flags=re.M)
    leftover = [x for x in leftover if not x.startswith(("create trigger", "create policy"))]  # esos van precedidos de su drop ... if exists
    assert not leftover, leftover
    return sql


HEAD_04 = """-- Prime HR · migraciones 0014 y 0015 para pegar en el SQL Editor (después de 03_*.sql).
-- Asignación de reclutadores por vacante, visibilidad acotada, permisos solo-admin y
-- candidatos por reclutador (round robin). Decisiones de la junta del 11 sep 2026.
--
-- Pegar COMPLETO y correr ANTES de levantar la app con el código nuevo: /perfiles y
-- /clientes ya consultan job_profile_assignments.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ. Si ya estaba aplicado (o quedó a medias), vuelve a dejar
-- todo igual y no toca datos: las asignaciones y los candidatos ya repartidos se conservan.
-- Va en una transacción: si algo falla no queda nada a medias.
-- Al final sale un checklist: todas las filas deben decir "ok".
--
-- Después de la primera vez nadie tiene vacantes asignadas: el reclutador entra y no ve
-- nada hasta que un admin lo marque en Perfiles → (vacante) → pestaña Reclutadores.
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0014 y 0015.

begin;

"""

TAIL_04 = """
-- Historial (coherente con el bloque de 01_todas_las_migraciones.sql; se crea si no lo corriste)
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0014', 'recruiter_assignments'),
  ('0015', 'candidate_scope')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  pol as (select tablename, policyname from pg_policies where schemaname = 'public'),
  fn  as (select n.nspname || '.' || p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace),
  trg as (select c.relname || '.' || t.tgname as name from pg_trigger t join pg_class c on c.oid = t.tgrelid where not t.tgisinternal),
  col as (select table_name || '.' || column_name as name from information_schema.columns where table_schema = 'public'),
  checks (orden, objeto, ok) as (
    values
      (1,  'enum assignment_action (assigned, unassigned)',
           (select array_agg(e.enumlabel::text order by e.enumsortorder) from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'assignment_action') = array['assigned', 'unassigned']),
      (2,  'enum assignment_source (manual, user_deactivated, role_changed)',
           (select array_agg(e.enumlabel::text order by e.enumsortorder) from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'assignment_source') = array['manual', 'user_deactivated', 'role_changed']),
      (3,  'tabla job_profile_assignments con RLS',
           coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.job_profile_assignments')), false)),
      (4,  'tabla job_profile_assignment_events con RLS',
           coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.job_profile_assignment_events')), false)),
      (5,  'columnas turn_seq y last_candidate_at en job_profile_assignments',
           (select count(*) from col where name in ('job_profile_assignments.turn_seq', 'job_profile_assignments.last_candidate_at')) = 2),
      (6,  'columnas assigned_recruiter_id y assigned_at en applications',
           (select count(*) from col where name in ('applications.assigned_recruiter_id', 'applications.assigned_at')) = 2),
      (7,  'v_pipeline trae assigned_recruiter_id y assigned_recruiter_name',
           (select count(*) from col where name in ('v_pipeline.assigned_recruiter_id', 'v_pipeline.assigned_recruiter_name')) = 2),
      (8,  'secuencia app.recruiter_turn_seq',
           to_regclass('app.recruiter_turn_seq') is not null),
      (9,  'helpers de visibilidad (6) y app.has_permission',
           (select count(*) from fn where name in ('app.assigned_profile_ids', 'app.assigned_client_ids', 'app.can_access_profile', 'app.can_access_client', 'app.can_access_application', 'app.can_access_candidate', 'app.has_permission')) = 7),
      (10, 'RPC set_profile_recruiters y find_candidate_by_phone',
           (select count(*) from fn where name in ('public.set_profile_recruiters', 'public.find_candidate_by_phone')) = 2),
      (11, 'round robin: funciones y triggers',
           (select count(*) from fn where name in ('app.next_recruiter_for_profile', 'app.distribute_unassigned_applications', 'app.notify_application')) = 3
           and (select count(*) from trg where name in ('applications.applications_before_insert_assign', 'applications.applications_guard_reassign', 'job_profile_assignments.job_profile_assignments_redistribute')) = 3),
      (12, 'triggers de asignación e historial',
           (select count(*) from trg where name in ('job_profile_assignments.job_profile_assignments_before_insert', 'job_profile_assignments.job_profile_assignments_log', 'users.users_release_assignments')) = 3),
      (13, 'políticas nuevas del reclutador (clients, job_profiles, applications, candidates, users)',
           (select count(*) from pol where policyname in ('clients_select_recruiter', 'job_profiles_select_recruiter', 'applications_select_recruiter', 'candidates_select_recruiter', 'users_select_recruiter')) = 5),
      (14, 'políticas viejas "staff ve todo" eliminadas',
           (select count(*) from pol where policyname in ('clients_select_staff', 'job_profiles_select_staff', 'job_profiles_insert_staff', 'applications_select_staff', 'candidates_all_staff', 'users_select_staff', 'job_intakes_all_staff', 'report_runs_select_staff', 'import_batches_all_staff')) = 0),
      (15, 'notify_staff ya no es ejecutable por usuarios',
           not has_function_privilege('authenticated', 'public.notify_staff(public.notification_kind, text, text, text, uuid, text)', 'execute')),
      (16, 'log_audit rechaza export a quien no es admin',
           (select prosrc like '%has_permission(''export'')%' from pg_proc where oid = to_regproc('public.log_audit')))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""


HEAD_05 = """-- Prime HR · migración 0016 para pegar en el SQL Editor (después de 04_*.sql).
-- Captura manual: estado "realizada" para entrevistas e historial de la persona por teléfono.
--
-- Pegar COMPLETO y correr ANTES de levantar la app con el código nuevo: la ficha del candidato
-- y el alta ya llaman candidate_history_by_phone.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Va en una transacción.
-- Al final sale un checklist: todas las filas deben decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0016.

begin;

"""

TAIL_05 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values ('0016', 'manual_capture')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with checks (orden, objeto, ok) as (
  values
    (1, 'enum interview_status incluye completed (Realizada)',
        exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'interview_status' and e.enumlabel = 'completed')),
    (2, 'RPC candidate_history_by_phone',
        to_regprocedure('public.candidate_history_by_phone(text)') is not null),
    (3, 'el historial lo llama un usuario con sesión, no un anónimo',
        coalesce(has_function_privilege('authenticated', to_regprocedure('public.candidate_history_by_phone(text)'), 'execute'), false)
        and not coalesce(has_function_privilege('anon', to_regprocedure('public.candidate_history_by_phone(text)'), 'execute'), true)),
    (4, 'requisito: migraciones 0014 y 0015 aplicadas (archivo 04)',
        to_regprocedure('app.can_access_application(uuid)') is not null)
)
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""

HEAD_06 = """-- Prime HR · migración 0017 para pegar en el SQL Editor (después de 05_*.sql).
-- Catálogos que la app necesita: los 10 tipos de documento del expediente y los 6 templates de
-- WhatsApp. Estaban solo en la semilla de desarrollo; sin ellos la pestaña Expediente sale vacía.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ: actualiza textos del catálogo y no borra documentos ya subidos.
-- Al final sale un checklist: todas las filas deben decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0017.

begin;

"""

TAIL_06 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values ('0017', 'catalogs')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with checks (orden, objeto, ok) as (
  values
    (1, 'catálogo del expediente: 10 tipos de documento',
        (select count(*) from public.document_types) >= 10),
    (2, 'están INE, CURP y constancia de situación fiscal',
        (select count(*) from public.document_types where key in ('ine', 'curp', 'rfc')) = 3),
    (3, 'templates de WhatsApp registrados (6)',
        (select count(*) from public.wa_templates) >= 6)
)
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""

HEAD_07 = """-- Prime HR · migración 0018 para pegar en el SQL Editor (después de 06_*.sql).
-- Cancelar una contratación: al regresar de Contratado se limpian fecha de contratación, fecha de
-- ingreso, decisión del cliente y seguimientos pendientes. La línea de tiempo conserva todo.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: todo debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0018.

begin;

"""

TAIL_07 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values ('0018', 'cancel_hire')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with checks (orden, objeto, ok) as (
  values
    (1, 'al salir de Contratado se limpia la contratación',
        (select prosrc like '%new.hired_at                := null%' from pg_proc where oid = to_regproc('app.before_application_stage_change'))),
    (2, 'trigger que borra los seguimientos pendientes',
        exists (select 1 from pg_trigger where tgname = 'applications_after_hire_cancelled' and not tgisinternal))
)
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""

HEAD_08 = """-- Prime HR · migraciones 0019 y 0020 para pegar en el SQL Editor (después de 07_*.sql).
-- Microsoft 365: 'teams' como plataforma de entrevista (y valor por defecto al agendar),
-- 'microsoft' como integración (cada reclutador conecta su Outlook) y como origen de webhooks.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Va en DOS transacciones: Postgres no deja usar
-- un valor de enum en la misma transacción en que se agrega. Al final sale un checklist: todo "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0019 y 0020.

begin;

"""

TAIL_08 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0019', 'microsoft_enums'),
  ('0020', 'teams_default')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  enum_has (typ, val) as (
    select t.typname::text, e.enumlabel::text from pg_enum e join pg_type t on t.oid = e.enumtypid
  ),
  checks (orden, objeto, ok) as (
    values
      (1, 'meeting_platform incluye teams',
          exists (select 1 from enum_has where typ = 'meeting_platform' and val = 'teams')),
      (2, 'integration_provider incluye microsoft',
          exists (select 1 from enum_has where typ = 'integration_provider' and val = 'microsoft')),
      (3, 'webhook_source incluye microsoft',
          exists (select 1 from enum_has where typ = 'webhook_source' and val = 'microsoft')),
      (4, 'interviews.platform es teams por defecto',
          coalesce((select column_default from information_schema.columns
            where table_schema = 'public' and table_name = 'interviews' and column_name = 'platform'), '') like '%teams%')
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""

HEAD_09 = """-- Prime HR · migración 0021 para pegar en el SQL Editor (después de 08_*.sql).
-- Lista negra: solo el admin la ve y la maneja. Una persona marcada no puede volver a postularse
-- (lo impide la base, venga del alta manual, la carga masiva o WhatsApp).
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Va en una transacción.
-- Al final sale un checklist: todo debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0021.

begin;

"""

TAIL_09 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values ('0021', 'blacklist')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  fn as (select n.nspname || '.' || p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace),
  checks (orden, objeto, ok) as (
    values
      (1, 'enum blacklist_reason',
          to_regtype('public.blacklist_reason') is not null),
      (2, 'tabla candidate_blacklist con RLS',
          coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.candidate_blacklist')), false)),
      (3, 'política: solo admin la lee',
          exists (select 1 from pg_policies where tablename = 'candidate_blacklist' and policyname = 'candidate_blacklist_select_admin')),
      (4, 'trigger que bloquea postulaciones de la lista negra',
          exists (select 1 from pg_trigger where tgname = 'applications_block_blacklisted' and not tgisinternal)),
      (5, 'RPC blacklist_candidate, unblacklist_candidate e is_blacklisted',
          (select count(*) from fn where name in ('public.blacklist_candidate', 'public.unblacklist_candidate', 'public.is_blacklisted')) = 3)
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""

HEAD_10 = """-- Prime HR · migración 0022 para pegar en el SQL Editor (después de 09_*.sql).
-- Cola de tareas: recuperar tareas colgadas, correr una tarea al encolarla, fallar sin reintentar,
-- avisar a los admins cuando una tarea falla, reintentar o cancelar desde Configuración, y los
-- avisos de permanencia (30, 90 y 180 días).
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos (las tareas que ya estén en la cola se quedan).
-- Va en una transacción. Al final sale un checklist: todo debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0022.

begin;

"""

TAIL_10 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values ('0022', 'task_queue')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  fn as (select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as sig, p.proname as name
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'),
  checks (orden, objeto, ok) as (
    values
      (1, 'notification_kind incluye followup_due',
          exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'notification_kind' and e.enumlabel = 'followup_due')),
      (2, 'columna placement_followups.notified_at',
          exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'placement_followups' and column_name = 'notified_at')),
      (3, 'claim_scheduled_tasks con p_only (y sin la versión vieja)',
          (select count(*) from fn where name = 'claim_scheduled_tasks') = 1
          and exists (select 1 from fn where sig like 'public.claim_scheduled_tasks(%p_only uuid)')),
      (4, 'finish_scheduled_task con p_retry (y sin la versión vieja)',
          (select count(*) from fn where name = 'finish_scheduled_task') = 1
          and exists (select 1 from fn where sig like 'public.finish_scheduled_task(%p_retry boolean)')),
      (5, 'RPC retry_scheduled_task, cancel_scheduled_task y notify_followups_due',
          (select count(*) from fn where name in ('retry_scheduled_task', 'cancel_scheduled_task', 'notify_followups_due')) = 3)
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""

HEAD_11 = """-- Prime HR · migraciones 0023 y 0024 para pegar en el SQL Editor (después de 10_*.sql).
-- Permanencia (Sigue / Se fue / No se sabe), base de candidatos inactivos (solo admin), avisos
-- automáticos (candidato asignado, entrevista agendada, documento recibido, intento de registrar
-- a alguien de la lista negra) y quién conectó su Outlook.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Va en dos transacciones: los tipos de aviso
-- nuevos tienen que existir antes de usarse. Al final sale un checklist: todo debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0023 y 0024.

begin;

"""

TAIL_11 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0023', 'notification_kinds'),
  ('0024', 'admin_tools')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  fn as (select n.nspname || '.' || p.proname as name, p.prosrc as src from pg_proc p join pg_namespace n on n.oid = p.pronamespace),
  checks (orden, objeto, ok) as (
    values
      (1, 'notification_kind con candidate_assigned, interview_scheduled y blacklist_attempt',
          (select count(*) from pg_enum e join pg_type t on t.oid = e.enumtypid
           where t.typname = 'notification_kind' and e.enumlabel in ('candidate_assigned', 'interview_scheduled', 'blacklist_attempt')) = 3),
      (2, 'avisos: candidato asignado, entrevista agendada y documento recibido',
          (select count(*) from pg_trigger where not tgisinternal
           and tgname in ('applications_notify_assigned', 'interviews_notify_scheduled', 'candidate_documents_notify_received')) = 3),
      (3, 'los avisos no le llegan a quien hizo el cambio',
          exists (select 1 from fn where name = 'app.notify_application' and src like '%is distinct from auth.uid()%')),
      (4, 'RPC report_blacklist_attempt, record_placement_followup y list_user_integrations',
          (select count(*) from fn where name in ('public.report_blacklist_attempt', 'public.record_placement_followup', 'public.list_user_integrations')) = 3),
      (5, 'vista v_inactive_candidates',
          to_regclass('public.v_inactive_candidates') is not null)
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""

HEAD_12 = """-- Prime HR · migración 0025 para pegar en el SQL Editor (después de 11_*.sql).
-- Tipo de llamada a la IA "cv_extract": la carga masiva de CV lee nombre, teléfono y demás datos
-- de contacto del PDF y cada lectura queda registrada en ai_runs.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0025.

begin;

"""

TAIL_12 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0025', 'cv_extract_kind')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'ai_run_kind con cv_extract',
          exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
                  where t.typname = 'ai_run_kind' and e.enumlabel = 'cv_extract'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""

HEAD_13 = """-- Prime HR · migración 0026 para pegar en el SQL Editor (después de 12_*.sql).
-- Edición a mano de la evaluación de la vacante: reglas y preguntas del prefiltro, mínimos
-- psicométricos y sueldo máximo como bloqueo o alerta. Solo los cambios de pesos del CV piden
-- recalificar (cv_version). Cada edición de la vacante queda en Logs técnicos ('edit_profile').
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no borra datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0026.

begin;

"""

TAIL_13 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0026', 'profile_edit')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  col as (select column_name, is_nullable from information_schema.columns
          where table_schema = 'public' and table_name = 'job_profile_ai_configs'),
  checks (orden, objeto, ok) as (
    values
      (1, 'audit_action con edit_profile',
          exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
                  where t.typname = 'audit_action' and e.enumlabel = 'edit_profile')),
      (2, 'job_profile_ai_configs.cv_version (obligatoria)',
          exists (select 1 from col where column_name = 'cv_version' and is_nullable = 'NO')),
      (3, 'job_profile_ai_configs.salary_is_blocking',
          exists (select 1 from col where column_name = 'salary_is_blocking'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""

HEAD_14 = """-- Prime HR · migración 0027 para pegar en el SQL Editor (después de 13_*.sql).
-- Razón social y nombre comercial del cliente.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no borra datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0027.

begin;

"""

TAIL_14 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0027', 'client_legal_names')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  col as (select column_name from information_schema.columns
          where table_schema = 'public' and table_name = 'clients'),
  checks (orden, objeto, ok) as (
    values
      (1, 'clients.legal_name (razón social)', exists (select 1 from col where column_name = 'legal_name')),
      (2, 'clients.trade_name (nombre comercial)', exists (select 1 from col where column_name = 'trade_name'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""

HEAD_15 = """-- Prime HR · migración 0028 para pegar en el SQL Editor (después de 14_*.sql).
-- Edición de los datos del candidato desde su ficha: cada cambio queda en Logs técnicos
-- ('edit_candidate'), con los campos que cambiaron y sin sus valores.
--
-- Pegar ANTES de abrir la app con el código nuevo: guardar los datos registra 'edit_candidate'.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no borra datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0028.

begin;

"""

TAIL_15 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0028', 'candidate_edit')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'audit_action con edit_candidate',
          exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
                  where t.typname = 'audit_action' and e.enumlabel = 'edit_candidate'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""

HEAD_16 = """-- Prime HR · migración 0029 para pegar en el SQL Editor (después de 15_*.sql).
-- El reclutador ve a TODOS los candidatos de las vacantes que trabaja (ya no solo los suyos).
-- Se acaba el reparto por turno: los candidatos nuevos no se asignan a nadie y quitar a un
-- reclutador de una vacante no reparte nada. Los avisos de un candidato llegan a todos los
-- reclutadores de su vacante.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no borra datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0029.

begin;

"""

TAIL_16 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0029', 'vacancy_scope')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  fn as (select p.proname, pg_get_functiondef(p.oid) as def
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'app'),
  pol as (select policyname, qual from pg_policies where schemaname = 'public' and tablename = 'applications'),
  checks (orden, objeto, ok) as (
    values
      (1, 'can_access_application por vacante',
          exists (select 1 from fn where proname = 'can_access_application' and def not like '%assigned_recruiter_id%')),
      (2, 'can_access_candidate por vacante',
          exists (select 1 from fn where proname = 'can_access_candidate' and def not like '%assigned_recruiter_id%')),
      (3, 'applications: el reclutador ve toda su vacante',
          exists (select 1 from pol where policyname = 'applications_select_recruiter' and qual not like '%assigned_recruiter_id%')),
      (4, 'sin reparto por turno',
          exists (select 1 from fn where proname = 'next_recruiter_for_profile' and def not like '%turn_seq%')),
      (5, 'avisos a los reclutadores de la vacante',
          exists (select 1 from fn where proname = 'notify_application' and def like '%job_profile_assignments%'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""

# Entre migraciones que van en transacciones separadas ("separate": True).
BETWEEN = "\ncommit;\n\nbegin;\n\n"


HEAD_17 = """-- Prime HR · migración 0030 para pegar en el SQL Editor (después de 16_*.sql).
-- Tipo de llamada a la IA "intake_extract": en el levantamiento se sube el descriptivo de puesto
-- (PDF o Word) y Claude llena las secciones II a VII. Cada lectura queda registrada en ai_runs.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0030.

begin;

"""

TAIL_17 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0030', 'intake_extract_kind')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'ai_run_kind con intake_extract',
          exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
                  where t.typname = 'ai_run_kind' and e.enumlabel = 'intake_extract'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""


HEAD_18 = """-- Prime HR · migración 0031 para pegar en el SQL Editor (después de 17_*.sql).
-- Canales Indeed, OCC y Computrabajo en el catálogo de origen del candidato (source_channel).
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0031.

begin;

"""

TAIL_18 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0031', 'job_board_channels')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  ch as (select e.enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'source_channel'),
  checks (orden, objeto, ok) as (
    values
      (1, 'canal Indeed', exists (select 1 from ch where enumlabel = 'indeed')),
      (2, 'canal OCC', exists (select 1 from ch where enumlabel = 'occ')),
      (3, 'canal Computrabajo', exists (select 1 from ch where enumlabel = 'computrabajo'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""


HEAD_19 = """-- Prime HR · migración 0032 para pegar en el SQL Editor (después de 18_*.sql).
-- Candidatos sugeridos de otras vacantes (solo admin): búsqueda por texto del CV, tabla de
-- sugerencias con RLS de admin y la función que arma la lista (solo la usa la cola).
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
-- La primera vez tarda un poco más: calcula el índice de texto de todos los CVs.
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0032.

begin;

"""

TAIL_19 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0032', 'cross_client_suggestions')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'candidates.cv_tsv (búsqueda en el CV)',
          exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'candidates' and column_name = 'cv_tsv')),
      (2, 'tabla profile_candidate_suggestions con RLS',
          exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = 'profile_candidate_suggestions' and c.relrowsecurity)),
      (3, 'solo el admin ve las sugerencias',
          exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'profile_candidate_suggestions'
                  and policyname = 'profile_candidate_suggestions_select_admin')),
      (4, 'permiso suggest_candidates',
          exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'app' and p.proname = 'has_permission' and pg_get_functiondef(p.oid) like '%suggest_candidates%')),
      (5, 'función suggestion_pool (solo service role)',
          exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'suggestion_pool')
          and not has_function_privilege('authenticated', 'public.suggestion_pool(uuid, int)', 'execute'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""


HEAD_20 = """-- Prime HR · migración 0033 para pegar en el SQL Editor (después de 19_*.sql).
-- Reportes por rango de fechas: funciones bi_* con "desde" y "hasta" que dan lo mismo que las
-- vistas v_bi_* pero de un periodo. Aplican la misma visibilidad (el reclutador, solo sus vacantes).
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0033.

begin;

"""

TAIL_20 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0033', 'bi_date_range')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  fn (orden, name) as (values (1, 'bi_funnel'), (2, 'bi_channel'), (3, 'bi_stage_durations'), (4, 'bi_discard_reasons'), (5, 'bi_prefilter_failures')),
  checks (orden, objeto, ok) as (
    select fn.orden, 'función ' || fn.name || ' (con sesión, sin anónimo)',
           exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = fn.name)
           and has_function_privilege('authenticated', 'public.' || fn.name || '(timestamptz, timestamptz)', 'execute')
           and not has_function_privilege('anon', 'public.' || fn.name || '(timestamptz, timestamptz)', 'execute')
    from fn
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""


HEAD_23 = """-- Prime HR · migración 0036 para pegar en el SQL Editor (después de 22_*.sql).
-- Entrevistas Presencial y Llamada además de Teams (interviews.platform y interviews.location) y
-- notas internas de la entrevista (interview_notes), que solo ve el equipo de Prime.
--
-- Correr ANTES de desplegar el código nuevo: la ficha ya lee interview_notes.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0036.

begin;

"""

TAIL_23 = """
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
"""


HEAD_22 = """-- Prime HR · migración 0035 para pegar en el SQL Editor (después de 21_*.sql).
-- Al quitar a alguien de la lista negra, las postulaciones que la lista negra descartó vuelven a
-- "Nuevo" (solo en vacantes que no estén cerradas). No reabre a nadie que ya se haya quitado antes.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0035.

begin;

"""

TAIL_22 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0035', 'unblacklist_reopen')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  fn as (select pg_get_functiondef(p.oid) as def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = 'unblacklist_candidate'),
  checks (orden, objeto, ok) as (
    values
      (1, 'quitar de la lista negra regresa a Nuevo',
          exists (select 1 from fn where def like '%Quitado de la lista negra%')),
      (2, 'solo con sesión (sin anónimo)',
          has_function_privilege('authenticated', 'public.unblacklist_candidate(uuid, text)', 'execute')
          and not has_function_privilege('anon', 'public.unblacklist_candidate(uuid, text)', 'execute'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""


HEAD_21 = """-- Prime HR · migración 0034 para pegar en el SQL Editor (después de 20_*.sql).
-- Distintivo de contratado: la persona contratada lo lleva en la base (candidates.hired_badge_at)
-- y se le quita sola al sacarla de Contratado. Los que ya están contratados lo reciben al correrlo.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos de captura. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0034.

begin;

"""

TAIL_21 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0034', 'hired_badge')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'candidates.hired_badge_at y hired_application_id',
          (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'candidates'
           and column_name in ('hired_badge_at', 'hired_application_id')) = 2),
      (2, 'trigger que pone y quita el distintivo',
          exists (select 1 from pg_trigger where tgname = 'applications_hired_badge' and not tgisinternal)),
      (3, 'candado: no se escribe a mano',
          exists (select 1 from pg_trigger where tgname = 'candidates_guard_hired_badge' and not tgisinternal)),
      (4, 'v_pipeline trae el distintivo',
          exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'v_pipeline' and column_name = 'hired_badge_at')),
      (5, 'cada contratado tiene su distintivo',
          not exists (select 1 from public.applications a join public.candidates c on c.id = a.candidate_id
                      where a.stage = 'hired' and c.hired_badge_at is null)
          and not exists (select 1 from public.candidates c where c.hired_badge_at is not null
                          and not exists (select 1 from public.applications a where a.candidate_id = c.id and a.stage = 'hired')))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""


HEAD_24 = """-- Prime HR · migración 0037 para pegar en el SQL Editor (después de 23_*.sql).
-- Un responsable por postulante: la vacante puede tener varios reclutadores, pero cada postulación
-- la ven solo su responsable y los admins. Al responsable lo elige un admin (select en la ficha o
-- en el alta); si un reclutador da de alta a alguien, queda él.
--
-- OJO, cambia lo que ve cada quien en cuanto se corre: las postulaciones que hoy no tienen
-- responsable dejan de verlas los reclutadores hasta que un admin se las asigne
-- (Candidatos → filtro "Sin responsable"). Correr junto con el despliegue del código nuevo.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no borra ni cambia datos. Al final sale un checklist: debe decir
-- "ok", y una fila informativa con cuántas postulaciones en proceso están sin responsable.
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0037.

begin;

"""

TAIL_24 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0037', 'candidate_owner')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: las filas 1 a 6 deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- La fila 7 es informativa: postulaciones en proceso que hoy solo ve el admin.
-- ---------------------------------------------------------------------------
with
  fn as (select p.proname, pg_get_functiondef(p.oid) as def
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'app'),
  pol as (select policyname, qual from pg_policies where schemaname = 'public' and tablename = 'applications'),
  checks (orden, objeto, ok) as (
    values
      (1, 'can_access_application por responsable',
          exists (select 1 from fn where proname = 'can_access_application' and def like '%assigned_recruiter_id = auth.uid()%')),
      (2, 'can_access_candidate por responsable',
          exists (select 1 from fn where proname = 'can_access_candidate' and def like '%assigned_recruiter_id = auth.uid()%')),
      (3, 'applications: el reclutador lee y edita solo las suyas',
          (select count(*) from pol where policyname in ('applications_select_recruiter', 'applications_update_recruiter') and qual like '%assigned_recruiter_id%') = 2),
      (4, 'solo el admin cambia al responsable',
          exists (select 1 from pg_trigger where tgname = 'applications_guard_reassign' and not tgisinternal)),
      (5, 'quien sale de la vacante suelta a sus postulantes en proceso',
          exists (select 1 from fn where proname = 'after_profile_assignment_change' and def like '%assigned_recruiter_id = null%')),
      (6, 'avisos: al responsable y, sin responsable, a los admins',
          exists (select 1 from fn where proname = 'notify_application' and def not like '%job_profile_assignments%')
          and exists (select 1 from fn where proname = 'notify_candidate_assigned' and def like '%Postulante sin responsable%'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
union all
select 7, 'postulaciones en proceso sin responsable (solo las ve el admin)',
       (select count(*)::text from public.applications where assigned_recruiter_id is null and stage not in ('hired', 'discarded'))
order by orden;
"""


HEAD_25 = """-- Prime HR · migración 0038 para pegar en el SQL Editor (después de 24_*.sql).
-- Captación por redes sociales: frases asociadas a una vacante (social_phrases), registro de cada
-- contacto de Whaapy con tag "fb" (social_leads) y el reparto parejo de responsable
-- (pick_social_recruiter). Todo solo para admin.
--
-- Correr ANTES de desplegar el código nuevo: Captación ya lee social_phrases y social_leads.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0038.

begin;

"""

TAIL_25 = """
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
"""


HEAD_26 = """-- Prime HR · migración 0039 para pegar en el SQL Editor (después de 25_*.sql).
-- Captación: tags de Whaapy asociados a una vacante (social_tags). El contacto con un tag asociado
-- ("ventas telasist", "retencion telasist") entra al reparto automático aunque no traiga "fb".
-- Solo admin.
--
-- Correr ANTES de desplegar el código nuevo: Captación ya lee social_tags.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0039.

begin;

"""

TAIL_26 = """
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
"""


HEAD_37 = """-- Prime HR · migraciones 0053 y 0054 para pegar en el SQL Editor (después de 36_*.sql).
-- Etapa "En espera de respuesta cliente" entre Entrevista cliente y Contratado. El cliente la ve en su
-- portal y puede dar su Vo.Bo. o no continuar desde ella.
--
-- Correr ANTES de desplegar el código nuevo: la app ya mueve candidatos a 'client_response'.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos (nadie cambia de etapa). Va en dos transacciones: la
-- etapa tiene que existir antes de usarse. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0053 y 0054.

begin;

"""

TAIL_37 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0053', 'client_response_stage'),
  ('0054', 'client_response_portal')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'etapa client_response entre client_interview y hired',
          app.stage_order('client_response') = app.stage_order('client_interview') + 1
          and app.stage_order('hired') = app.stage_order('client_response') + 1),
      (2, 'el cliente la ve en su portal', app.client_visible('client_response', null) and app.client_visible('discarded', 'client_response')),
      (3, 'el cliente puede decidir desde ella',
          exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'client_decide_application' and pg_get_functiondef(p.oid) like '%client_response%'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""


HEAD_36 = """-- Prime HR · migración 0052 para pegar en el SQL Editor (después de 35_*.sql).
-- TELASIST: quien ya se postuló a Ventas no se puede postular a Retención, ni al revés. Solo ese caso.
--
-- Se puede correr antes o después de desplegar: el bloqueo empieza al correrlo.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos (quien ya estaba en las dos se queda igual).
-- Al final sale un checklist: debe decir "ok". Revisa que las filas 3 y 4 digan las vacantes correctas.
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0052.

begin;

"""

TAIL_36 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0052', 'telasist_sales_or_retention')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
select orden, objeto, estado
from (
  select 1 as orden, 'candado Ventas o Retención de TELASIST' as objeto,
    case when exists (select 1 from pg_trigger where tgname = 'applications_guard_telasist' and tgrelid = 'public.applications'::regclass)
      then 'ok' else 'FALTA' end as estado
  union all
  select 2, 'sugeridos sin quien ya se postuló a la otra',
    case when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname = 'public' and p.proname = 'suggestion_pool' and pg_get_functiondef(p.oid) like '%telasist_conflict%')
      and not has_function_privilege('authenticated', 'public.suggestion_pool(uuid, int)', 'execute')
      then 'ok' else 'FALTA' end
  union all
  -- Tienen que salir las vacantes reales: si dice FALTA, el título o el cliente no coinciden y no se bloquea nada.
  select 3, 'vacantes de Ventas: ' || coalesce(string_agg(p.title, ', '), 'ninguna'), case when count(*) > 0 then 'ok' else 'FALTA' end
  from public.job_profiles p where app.telasist_line(p.id) = 'ventas'
  union all
  select 4, 'vacantes de Retención: ' || coalesce(string_agg(p.title, ', '), 'ninguna'), case when count(*) > 0 then 'ok' else 'FALTA' end
  from public.job_profiles p where app.telasist_line(p.id) = 'retencion'
  union all
  -- Informativo: no se tocan.
  select 5, 'personas que ya estaban en las dos: ' || count(*), 'ok'
  from (
    select a.candidate_id from public.applications a
    where app.telasist_line(a.profile_id) is not null
    group by a.candidate_id having count(distinct app.telasist_line(a.profile_id)) = 2
  ) t
) t
order by orden;
"""


HEAD_35 = """-- Prime HR · migración 0051 para pegar en el SQL Editor (después de 34_*.sql).
-- Estado general de la IA de Whaapy: apagada por un admin, el reclutador no puede encenderla en la ficha.
--
-- Se puede correr antes o después de desplegar: sin la tabla, la ficha se comporta como antes.
-- SE PUEDE CORRER MÁS DE UNA VEZ: no cambia el estado que ya haya puesto un admin.
-- Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0051.

begin;

"""

TAIL_35 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0051', 'whaapy_ai_switch')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'tabla app_switches con RLS',
          coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.app_switches')), false)),
      (2, 'staff lo lee y solo el admin lo cambia',
          (select count(*) from pg_policies where schemaname = 'public' and tablename = 'app_switches'
           and policyname in ('app_switches_select_staff', 'app_switches_update_admin')) = 2),
      (3, 'fila de la IA de Whaapy',
          exists (select 1 from public.app_switches where key = 'whaapy_ai'))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""


HEAD_34 = """-- Prime HR · migración 0050 para pegar en el SQL Editor (después de 33_*.sql).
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

"""

TAIL_34 = """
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
"""


HEAD_33 = """-- Prime HR · migración 0049 para pegar en el SQL Editor (después de 32_*.sql).
-- Interruptor "Enviar correo de descarte" en Configuración → Mensajes. Arranca APAGADO: al descartar ya no
-- sale correo hasta que un admin lo prenda.
--
-- Se puede correr antes o después de desplegar: sin la columna, la app trata el correo como apagado.
-- SE PUEDE CORRER MÁS DE UNA VEZ: no cambia el texto ni vuelve a apagar el interruptor si ya lo prendieron.
-- Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0049.

begin;

"""

TAIL_33 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0049', 'discard_email_switch')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'interruptor del correo de descarte (message_templates.enabled)',
          exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'message_templates' and column_name = 'enabled')),
      (2, 'solo el admin lo cambia (política de update sin cambios)',
          exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'message_templates' and policyname = 'message_templates_update_admin'))
  )
select orden, objeto, estado
from (
  select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado from checks
  union all
  -- Informativo: cómo quedó el interruptor (arranca apagado).
  select 3, 'correo de descarte: ' || case when enabled then 'PRENDIDO' else 'apagado' end, 'ok'
  from public.message_templates where key = 'discard_email'
) t
order by orden;
"""


HEAD_32 = """-- Prime HR · migración 0048 para pegar en el SQL Editor (después de 31_*.sql).
-- Filtros guardados en Vacantes: cada quien guarda sus combinaciones de filtros con un nombre y solo ve las suyas.
--
-- Correr ANTES de desplegar el código nuevo: la página Vacantes ya lee saved_filters (sin la tabla, la
-- página funciona pero no deja guardar).
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0048.

begin;

"""

TAIL_32 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0048', 'saved_filters')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'tabla saved_filters con RLS',
          exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'saved_filters' and c.relrowsecurity)),
      (2, 'cada quien solo sus filtros (saved_filters_all_own)',
          exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'saved_filters' and policyname = 'saved_filters_all_own')
          and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'saved_filters') = 1)
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""


HEAD_31 = """-- Prime HR · migración 0047 para pegar en el SQL Editor (después de 30_*.sql).
-- Aviso de correo repetido en el alta (candidate_history_by_email) y, en Notificaciones, la vacante de
-- cada aviso y si un WhatsApp sigue pendiente de responder (columnas nuevas de v_notifications).
--
-- Correr ANTES de desplegar el código nuevo: el alta y la página Notificaciones ya los usan.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0047.

begin;

"""

TAIL_31 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0047', 'email_duplicates_notification_filters')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'búsqueda por correo (candidate_history_by_email) solo para usuarios con sesión',
          exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'candidate_history_by_email')
          and not has_function_privilege('anon', 'public.candidate_history_by_email(text, text)', 'execute')),
      (2, 'v_notifications con vacante y pendiente de responder',
          (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'v_notifications'
           and column_name in ('profile_id', 'profile_title', 'wa_pending')) = 3),
      (3, 'v_notifications sigue con security_invoker',
          exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = 'v_notifications' and c.relkind = 'v'
                    and coalesce(c.reloptions, '{}') @> array['security_invoker=true']))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""


HEAD_30 = """-- Prime HR · migración 0046 para pegar en el SQL Editor (después de 29_*.sql).
-- Etapa "Contactado" entre Nuevo y Prefiltro: columna propia en el tablero de Candidatos.
--
-- Correr ANTES de desplegar el código nuevo: la app ya mueve candidatos a 'contacted'.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos (nadie cambia de etapa). Al final sale un checklist.
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0046.

begin;

"""

TAIL_30 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0046', 'contacted_stage')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'etapa contacted justo después de new',
          (select array_position(enum_range(null::public.application_stage), 'contacted'::text::public.application_stage)
                - array_position(enum_range(null::public.application_stage), 'new'::public.application_stage)) = 1)
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""


HEAD_29 = """-- Prime HR · migraciones 0044 y 0045 para pegar en el SQL Editor (después de 28_*.sql).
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

"""

TAIL_29 = """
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
"""


HEAD_28 = """-- Prime HR · migración 0043 para pegar en el SQL Editor (después de 27_*.sql).
-- Historial de notificaciones: el admin puede leer las de todos (para filtrar por reclutador) y la
-- vista v_notifications agrega el candidato de cada aviso. Marcar como leídas sigue siendo de cada quien.
--
-- Correr ANTES de desplegar el código nuevo: la página Notificaciones ya lee v_notifications.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0043.

begin;

"""

TAIL_28 = """
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values
  ('0043', 'notifications_history')
on conflict (version) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- Checklist: todas las filas deben decir "ok". Si alguna dice FALTA, mándame la tabla.
-- ---------------------------------------------------------------------------
with
  checks (orden, objeto, ok) as (
    values
      (1, 'el admin lee todas las notificaciones (notifications_select_admin)',
          exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'notifications' and policyname = 'notifications_select_admin')),
      (2, 'marcar como leídas sigue siendo solo propio',
          (select count(*) from pg_policies where schemaname = 'public' and tablename = 'notifications' and cmd = 'UPDATE') = 1
          and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'notifications' and policyname = 'notifications_update_own')),
      (3, 'vista v_notifications (security_invoker)',
          exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = 'v_notifications' and c.relkind = 'v'
                    and coalesce(c.reloptions, '{}') @> array['security_invoker=true']))
  )
select orden, objeto, case when ok then 'ok' else 'FALTA' end as estado
from checks
order by orden;
"""


HEAD_27 = """-- Prime HR · migraciones 0040, 0041 y 0042 para pegar en el SQL Editor (después de 26_*.sql).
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

"""

TAIL_27 = """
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
"""

TARGETS = [
    {
        "out": "04_asignacion_reclutadores_y_alcance.sql",
        "migrations": ["0014_recruiter_assignments.sql", "0015_candidate_scope.sql"],
        "head": HEAD_04,
        "tail": TAIL_04,
        "expected": {"type": 2, "table": 2, "index": 4, "sequence": 1, "column": 4, "trigger": 6, "drop_policy": 31, "policy": 49},
    },
    {
        "out": "05_captura_manual.sql",
        "migrations": ["0016_manual_capture.sql"],
        "head": HEAD_05,
        "tail": TAIL_05,
        "expected": {},  # solo alter type ... if not exists y create or replace function: ya es re-ejecutable
    },
    {
        "out": "06_catalogos.sql",
        "migrations": ["0017_catalogs.sql"],
        "head": HEAD_06,
        "tail": TAIL_06,
        "expected": {},  # solo inserts con on conflict
    },
    {
        "out": "07_cancelar_contratacion.sql",
        "migrations": ["0018_cancel_hire.sql"],
        "head": HEAD_07,
        "tail": TAIL_07,
        "expected": {"trigger": 1},
    },
    {
        "out": "08_microsoft_teams.sql",
        "migrations": ["0019_microsoft_enums.sql", "0020_teams_default.sql"],
        "head": HEAD_08,
        "tail": TAIL_08,
        "expected": {},  # alter type ... add value if not exists y set default: ya es re-ejecutable
        "separate": True,
    },
    {
        "out": "09_lista_negra.sql",
        "migrations": ["0021_blacklist.sql"],
        "head": HEAD_09,
        "tail": TAIL_09,
        "expected": {"type": 1, "table": 1, "index": 3, "trigger": 2, "policy": 1},
    },
    {
        "out": "10_cola_de_tareas.sql",
        "migrations": ["0022_task_queue.sql"],
        "head": HEAD_10,
        "tail": TAIL_10,
        "expected": {"column": 1},
    },
    {
        "out": "11_permanencia_inactivos_avisos.sql",
        "migrations": ["0023_notification_kinds.sql", "0024_admin_tools.sql"],
        "head": HEAD_11,
        "tail": TAIL_11,
        "expected": {"trigger": 3},
        "separate": True,
    },
    {
        "out": "12_lectura_de_cv.sql",
        "migrations": ["0025_cv_extract_kind.sql"],
        "head": HEAD_12,
        "tail": TAIL_12,
        "expected": {},  # solo alter type ... add value if not exists: ya es re-ejecutable
    },
    {
        "out": "13_editar_vacante.sql",
        "migrations": ["0026_profile_edit.sql"],
        "head": HEAD_13,
        "tail": TAIL_13,
        "expected": {"column": 2},  # el update solo toca filas sin cv_version y set not null se puede repetir
    },
    {
        "out": "14_razon_social_cliente.sql",
        "migrations": ["0027_client_legal_names.sql"],
        "head": HEAD_14,
        "tail": TAIL_14,
        "expected": {"column": 2},
    },
    {
        "out": "15_editar_candidato.sql",
        "migrations": ["0028_candidate_edit.sql"],
        "head": HEAD_15,
        "tail": TAIL_15,
        "expected": {},  # solo alter type ... add value if not exists: ya es re-ejecutable
    },
    {
        "out": "16_reclutador_ve_su_vacante.sql",
        "migrations": ["0029_vacancy_scope.sql"],
        "head": HEAD_16,
        "tail": TAIL_16,
        "expected": {"trigger": 1, "drop_policy": 2, "policy": 2},
    },
    {
        "out": "17_lectura_de_descriptivo.sql",
        "migrations": ["0030_intake_extract_kind.sql"],
        "head": HEAD_17,
        "tail": TAIL_17,
        "expected": {},  # solo alter type ... add value if not exists: ya es re-ejecutable
    },
    {
        "out": "18_canales_bolsas.sql",
        "migrations": ["0031_job_board_channels.sql"],
        "head": HEAD_18,
        "tail": TAIL_18,
        "expected": {},  # solo alter type ... add value if not exists: ya es re-ejecutable
    },
    {
        "out": "19_sugeridos_otras_vacantes.sql",
        "migrations": ["0032_cross_client_suggestions.sql"],
        "head": HEAD_19,
        "tail": TAIL_19,
        "expected": {"type": 1, "table": 1, "index": 2, "column": 1, "trigger": 1, "policy": 2},
    },
    {
        "out": "20_reportes_por_fecha.sql",
        "migrations": ["0033_bi_date_range.sql"],
        "head": HEAD_20,
        "tail": TAIL_20,
        "expected": {},  # solo create or replace function y grants: ya es re-ejecutable
    },
    {
        "out": "21_distintivo_contratado.sql",
        "migrations": ["0034_hired_badge.sql"],
        "head": HEAD_21,
        "tail": TAIL_21,
        "expected": {"column": 2, "trigger": 2},
    },
    {
        "out": "22_quitar_lista_negra_a_nuevo.sql",
        "migrations": ["0035_unblacklist_reopen.sql"],
        "head": HEAD_22,
        "tail": TAIL_22,
        "expected": {},  # solo create or replace function y grants: ya es re-ejecutable
    },
    {
        "out": "23_entrevista_presencial_llamada_notas.sql",
        "migrations": ["0036_interview_modes_notes.sql"],
        "head": HEAD_23,
        "tail": TAIL_23,
        "expected": {"table": 1, "column": 1, "trigger": 1, "policy": 1},
    },
    {
        "out": "24_responsable_por_postulante.sql",
        "migrations": ["0037_candidate_owner.sql"],
        "head": HEAD_24,
        "tail": TAIL_24,
        "expected": {"trigger": 1, "drop_policy": 2, "policy": 2},
    },
    {
        "out": "25_captacion_redes_sociales.sql",
        "migrations": ["0038_social_leads.sql"],
        "head": HEAD_25,
        "tail": TAIL_25,
        "expected": {"table": 2, "index": 2, "trigger": 2, "policy": 2},
    },
    {
        "out": "26_captacion_tags.sql",
        "migrations": ["0039_social_tags.sql"],
        "head": HEAD_26,
        "tail": TAIL_26,
        "expected": {"table": 1, "index": 1, "trigger": 1, "policy": 1, "column": 1},
    },
    {
        "out": "27_aviso_mensaje_whatsapp.sql",
        "migrations": ["0040_wa_message_kind.sql", "0041_notify_wa_inbound.sql", "0042_notifications_realtime.sql"],
        "head": HEAD_27,
        "tail": TAIL_27,
        "expected": {},
        "separate": True,
    },
    {
        "out": "28_historial_notificaciones.sql",
        "migrations": ["0043_notifications_history.sql"],
        "head": HEAD_28,
        "tail": TAIL_28,
        "expected": {"policy": 1},
    },
    {
        "out": "29_respuestas_outlook_correo_descarte.sql",
        "migrations": ["0044_interview_response_kinds.sql", "0045_interview_responses_discard_email.sql"],
        "head": HEAD_29,
        "tail": TAIL_29,
        "expected": {"table": 2, "policy": 2, "column": 4},
        "separate": True,
    },
    {
        "out": "30_etapa_contactado.sql",
        "migrations": ["0046_contacted_stage.sql"],
        "head": HEAD_30,
        "tail": TAIL_30,
        "expected": {},
    },
    {
        "out": "31_correo_repetido_filtros_notificaciones.sql",
        "migrations": ["0047_email_duplicates_notification_filters.sql"],
        "head": HEAD_31,
        "tail": TAIL_31,
        "expected": {},
    },
    {
        "out": "32_filtros_guardados.sql",
        "migrations": ["0048_saved_filters.sql"],
        "head": HEAD_32,
        "tail": TAIL_32,
        "expected": {"table": 1, "policy": 1},
    },
    {
        "out": "33_interruptor_correo_descarte.sql",
        "migrations": ["0049_discard_email_switch.sql"],
        "head": HEAD_33,
        "tail": TAIL_33,
        "expected": {"column": 1},
    },
    {
        "out": "34_pendientes_reunion_16dic.sql",
        "migrations": ["0050_meeting_dec16.sql"],
        "head": HEAD_34,
        "tail": TAIL_34,
        "expected": {"column": 2, "index": 1, "drop_policy": 2, "trigger": 2},
    },
    {
        "out": "35_ia_whaapy_general.sql",
        "migrations": ["0051_whaapy_ai_switch.sql"],
        "head": HEAD_35,
        "tail": TAIL_35,
        "expected": {"table": 1, "policy": 2},
    },
    {
        "out": "36_telasist_ventas_o_retencion.sql",
        "migrations": ["0052_telasist_sales_or_retention.sql"],
        "head": HEAD_36,
        "tail": TAIL_36,
        "expected": {"trigger": 1},
    },
    {
        "out": "37_etapa_respuesta_cliente.sql",
        "migrations": ["0053_client_response_stage.sql", "0054_client_response_portal.sql"],
        "head": HEAD_37,
        "tail": TAIL_37,
        "expected": {},
        "separate": True,
    },
]


def main():
    for t in TARGETS:
        parts = []
        for name in t["migrations"]:
            with io.open(os.path.join(ROOT, "supabase", "migrations", name), encoding="utf-8") as f:
                parts.append(f.read().replace("\r\n", "\n") + "\n")
        body = (BETWEEN if t.get("separate") else "").join(parts)
        out = os.path.join(ROOT, "supabase", "manual", t["out"])
        with io.open(out, "w", encoding="utf-8", newline="\n") as f:
            f.write(t["head"] + idempotent(body, t["expected"]) + t["tail"])
        print("ok", t["out"])


if __name__ == "__main__":
    main()
