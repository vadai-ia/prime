-- Prime HR · migración 0037 para pegar en el SQL Editor (después de 23_*.sql).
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

-- 0037 · Cada postulante tiene un responsable (2 dic 2026, plan §2.3 y §12.31)
--
-- Antes (0029): el reclutador veía a todos los candidatos de las vacantes que trabajaba. Ahora una
-- vacante puede tener varios reclutadores, pero cada postulación tiene un responsable
-- (applications.assigned_recruiter_id) y solo él y los admins la ven.
--
-- - can_access_application / can_access_candidate y las políticas de applications vuelven a
--   "la postulación es mía y sigo trabajando la vacante" (como en 0015).
-- - Sin reparto por turno: al responsable lo elige un admin (select en la ficha o en el alta). Si un
--   reclutador da de alta a alguien, queda él. Lo que entra sin responsable (WhatsApp, alta de un
--   admin que no eligió, sugeridos) solo lo ve el admin hasta que lo asigne.
-- - Solo un admin cambia al responsable, y solo a alguien que trabaje la vacante
--   (app.guard_application_reassign, de 0015, sigue igual).
-- - Quitar a un reclutador de la vacante (o desactivarlo) deja sin responsable a sus postulantes en
--   proceso: los ve el admin y los reasigna.
-- - Avisos de un candidato: a los admins y a su responsable. Postulante nuevo sin responsable: a los
--   admins. Al asignarlo: al responsable.

-- ---------------------------------------------------------------------------
-- 1. La regla
-- ---------------------------------------------------------------------------
create or replace function app.can_access_application(p_application_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select app.is_admin() or (
    app.role() = 'recruiter'
    and exists (
      select 1
      from public.applications a
      join public.job_profile_assignments ja
        on ja.profile_id = a.profile_id and ja.recruiter_id = a.assigned_recruiter_id
      where a.id = p_application_id
        and a.assigned_recruiter_id = auth.uid()
    )
  )
$$;

create or replace function app.can_access_candidate(p_candidate_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select app.is_admin() or (
    app.role() = 'recruiter'
    and exists (
      select 1
      from public.applications a
      join public.job_profile_assignments ja
        on ja.profile_id = a.profile_id and ja.recruiter_id = a.assigned_recruiter_id
      where a.candidate_id = p_candidate_id
        and a.assigned_recruiter_id = auth.uid()
    )
  )
$$;

drop policy if exists applications_select_recruiter on public.applications;
drop policy if exists applications_select_recruiter on public.applications;
create policy applications_select_recruiter on public.applications for select to authenticated
  using (
    assigned_recruiter_id = (select auth.uid())
    and profile_id = any ((select app.assigned_profile_ids())::uuid[])
  );

drop policy if exists applications_update_recruiter on public.applications;
drop policy if exists applications_update_recruiter on public.applications;
create policy applications_update_recruiter on public.applications for update to authenticated
  using (
    assigned_recruiter_id = (select auth.uid())
    and profile_id = any ((select app.assigned_profile_ids())::uuid[])
  )
  with check (
    assigned_recruiter_id = (select auth.uid())
    and profile_id = any ((select app.assigned_profile_ids())::uuid[])
  );

-- ---------------------------------------------------------------------------
-- 2. Quien sale de la vacante suelta a sus postulantes en proceso
-- ---------------------------------------------------------------------------
create or replace function app.after_profile_assignment_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform set_config('app.reassigning', 'on', true);
    update public.applications
    set assigned_recruiter_id = null
    where profile_id = old.profile_id
      and assigned_recruiter_id = old.recruiter_id
      and stage not in ('hired', 'discarded');
    perform set_config('app.reassigning', '', true);
    return old;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Avisos
-- ---------------------------------------------------------------------------
create or replace function app.notify_application(
  p_application_id uuid,
  p_kind           public.notification_kind,
  p_title          text,
  p_body           text default null,
  p_href           text default null
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  insert into public.notifications (user_id, kind, title, body, entity_type, entity_id, href)
  select u.id, p_kind, p_title, p_body, 'application', p_application_id, p_href
  from public.users u
  where u.is_active
    and u.id is distinct from auth.uid()
    and (
      u.role = 'admin'
      or u.id = (select a.assigned_recruiter_id from public.applications a where a.id = p_application_id)
    );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function app.notify_application(uuid, public.notification_kind, text, text, text) from public, anon, authenticated;

-- Postulante nuevo sin responsable: a los admins, para que lo asignen. Con responsable (al entrar o
-- al asignarlo después): a él, salvo que lo haya capturado él mismo.
create or replace function app.notify_candidate_assigned()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ctx record;
begin
  if new.stage in ('discarded', 'hired')
     or (tg_op = 'UPDATE' and new.assigned_recruiter_id is not distinct from old.assigned_recruiter_id)
     or (tg_op = 'UPDATE' and new.assigned_recruiter_id is null)
     or new.assigned_recruiter_id is not distinct from auth.uid() and new.assigned_recruiter_id is not null then
    return new;
  end if;

  select * into v_ctx from app.application_context(new.id);
  if new.assigned_recruiter_id is null then
    insert into public.notifications (user_id, kind, title, body, entity_type, entity_id, href)
    select u.id, 'candidate_assigned', 'Postulante sin responsable: ' || v_ctx.full_name, v_ctx.context, 'application', new.id, '/candidatos/' || new.id
    from public.users u
    where u.role = 'admin' and u.is_active
      and u.id is distinct from auth.uid();
  else
    insert into public.notifications (user_id, kind, title, body, entity_type, entity_id, href)
    select u.id, 'candidate_assigned', 'Te asignaron a ' || v_ctx.full_name, v_ctx.context, 'application', new.id, '/candidatos/' || new.id
    from public.users u
    where u.id = new.assigned_recruiter_id and u.is_active;
  end if;
  return new;
end;
$$;

drop trigger if exists applications_notify_assigned on public.applications;
drop trigger if exists applications_notify_assigned on public.applications;
create trigger applications_notify_assigned
  after insert or update of assigned_recruiter_id on public.applications
  for each row execute function app.notify_candidate_assigned();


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
