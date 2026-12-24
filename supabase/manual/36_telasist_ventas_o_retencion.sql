-- Prime HR · migración 0052 para pegar en el SQL Editor (después de 35_*.sql).
-- TELASIST: quien ya se postuló a Ventas no se puede postular a Retención, ni al revés. Solo ese caso.
--
-- Se puede correr antes o después de desplegar: el bloqueo empieza al correrlo.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos (quien ya estaba en las dos se queda igual).
-- Al final sale un checklist: debe decir "ok". Revisa que las filas 3 y 4 digan las vacantes correctas.
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0052.

begin;

-- 0052 · TELASIST: Ventas o Retención, no las dos (24 dic 2026)
--
-- Pedido del usuario: una persona que ya se postuló a Ventas de TELASIST no se puede postular a Retención de
-- TELASIST, ni al revés. Es el único caso: las demás vacantes, de TELASIST o de otro cliente, siguen igual.
--
-- Vale para todos (reclutador, admin, sugeridos y captación) y cuenta cualquier postulación, también las
-- descartadas. Las personas que ya estaban en las dos antes de esto no se tocan.
--
-- Cuáles son las vacantes: las del cliente TELASIST cuyo título dice "ventas" o "retención" (con o sin
-- acento). Va por título y no por id para que siga valiendo si la vacante se cierra y se abre otra igual.

create or replace function app.telasist_line(p_profile_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p.title ~* 'ventas' and p.title !~* 'retenci[oó]n' then 'ventas'
    when p.title ~* 'retenci[oó]n' and p.title !~* 'ventas' then 'retencion'
  end
  from public.job_profiles p
  join public.clients c on c.id = p.client_id
  where p.id = p_profile_id and c.name ~* 'telasist'
$$;

-- ¿La persona ya se postuló a la otra?
create or replace function app.telasist_conflict(p_candidate_id uuid, p_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select app.telasist_line(p_profile_id) is not null and exists (
    select 1 from public.applications a
    where a.candidate_id = p_candidate_id
      and app.telasist_line(a.profile_id) <> app.telasist_line(p_profile_id)
  )
$$;

revoke execute on function app.telasist_line(uuid) from public, anon, authenticated;
revoke execute on function app.telasist_conflict(uuid, uuid) from public, anon, authenticated;
grant execute on function app.telasist_line(uuid) to service_role;
grant execute on function app.telasist_conflict(uuid, uuid) to service_role;

create or replace function app.guard_telasist_line()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if app.telasist_line(new.profile_id) is null then
    return new;
  end if;
  -- Dos altas al mismo tiempo (una a cada vacante): la segunda espera a la primera y ya la ve.
  perform 1 from public.candidates where id = new.candidate_id for no key update;
  if app.telasist_conflict(new.candidate_id, new.profile_id) then
    raise exception 'telasist_line_conflict' using errcode = '23514',
      hint = 'Esta persona ya se postuló a Ventas o Retención de TELASIST: solo puede estar en una de las dos.';
  end if;
  return new;
end;
$$;

drop trigger if exists applications_guard_telasist on public.applications;
drop trigger if exists applications_guard_telasist on public.applications;
create trigger applications_guard_telasist
  before insert on public.applications
  for each row execute function app.guard_telasist_line();

-- ---------------------------------------------------------------------------
-- Sugeridos: la misma función de 0032, sin quien ya se postuló a la otra
-- ---------------------------------------------------------------------------
create or replace function public.suggestion_pool(p_profile_id uuid, p_limit int default 12)
returns table (candidate_id uuid, source_application_id uuid, match_rank real)
language sql
stable
security definer
set search_path = public
as $$
  with prof as (
    select
      p.id,
      -- el puesto pesa más; requisitos y actividades suman
      replace(plainto_tsquery('spanish'::regconfig, p.title)::text, '&', '|') as q_title,
      replace(plainto_tsquery('spanish'::regconfig, concat_ws(' ',
        p.title,
        (select string_agg(v.value, ' ') from jsonb_each_text(p.requirements) v),
        array_to_string(p.activities, ' ')
      ))::text, '&', '|') as q_all
    from public.job_profiles p
    where p.id = p_profile_id
  ),
  q as (
    select
      id,
      case when q_title = '' then null else q_title::tsquery end as q_title,
      case when q_all = '' then null else q_all::tsquery end as q_all
    from prof
  ),
  eligible as (
    select c.id, c.cv_tsv
    from public.candidates c, q
    where q.q_all is not null
      and c.cv_tsv @@ q.q_all
      -- ya está en esta vacante o ya se le sugirió
      and not exists (select 1 from public.applications a where a.candidate_id = c.id and a.profile_id = p_profile_id)
      and not exists (select 1 from public.profile_candidate_suggestions s where s.candidate_id = c.id and s.profile_id = p_profile_id)
      -- en proceso en otra vacante
      and not exists (select 1 from public.applications a where a.candidate_id = c.id and a.stage not in ('discarded', 'hired'))
      -- trabajando por Prime: contratado sin un seguimiento "se fue"
      and not exists (
        select 1 from public.applications a
        where a.candidate_id = c.id and a.stage = 'hired'
          and not exists (select 1 from public.placement_followups f where f.application_id = a.id and f.outcome = 'left')
      )
      -- TELASIST: ya se postuló a la otra (Ventas o Retención); la base rechazaría la postulación
      and not app.telasist_conflict(c.id, p_profile_id)
      -- lista negra
      and app.blacklist_entry_for(c.id, c.phone_e164, c.curp, c.email) is null
  )
  select
    e.id,
    (select a.id from public.applications a where a.candidate_id = e.id order by a.stage_changed_at desc, a.id limit 1),
    (2 * coalesce(ts_rank(e.cv_tsv, q.q_title), 0) + ts_rank(e.cv_tsv, q.q_all))::real as match_rank
  from eligible e, q
  order by match_rank desc, e.id
  limit greatest(1, least(p_limit, 50))
$$;

revoke execute on function public.suggestion_pool(uuid, int) from public, anon, authenticated;
grant execute on function public.suggestion_pool(uuid, int) to service_role;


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
