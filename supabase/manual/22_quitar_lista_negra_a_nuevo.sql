-- Prime HR · migración 0035 para pegar en el SQL Editor (después de 21_*.sql).
-- Al quitar a alguien de la lista negra, las postulaciones que la lista negra descartó vuelven a
-- "Nuevo" (solo en vacantes que no estén cerradas). No reabre a nadie que ya se haya quitado antes.
--
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0035.

begin;

-- 0035 · Al quitar de la lista negra, sus postulaciones vuelven a Nuevo
--
-- Pedido por el usuario el 30 nov: quien sale de la lista negra regresa al proceso en "Nuevo" para
-- que el reclutador lo vuelva a revisar. Solo se reabren las postulaciones que descartó la propia
-- lista negra (blacklist_candidate, motivo "Descartado por administración", desde que se marcó) y
-- solo en vacantes que no estén cerradas. Las descartadas por otro motivo y las contratadas no se tocan.
-- El cambio de etapa queda en el historial con el motivo "Quitado de la lista negra".

create or replace function public.unblacklist_candidate(p_entry_id uuid, p_note text default null)
returns public.candidate_blacklist
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.candidate_blacklist;
begin
  if not app.has_permission('view_blacklist') then
    raise exception 'Solo un admin maneja la lista negra' using errcode = '42501';
  end if;

  update public.candidate_blacklist
  set removed_at = now(), removed_by = auth.uid(), removed_note = nullif(trim(p_note), '')
  where id = p_entry_id and removed_at is null
  returning * into v_row;

  if v_row.id is null then
    raise exception 'Registro no encontrado o ya se había quitado' using errcode = 'P0002';
  end if;

  if v_row.candidate_id is not null then
    perform set_config('app.stage_reason', 'Quitado de la lista negra', true);
    update public.applications a
    set stage = 'new'
    from public.job_profiles p
    where p.id = a.profile_id
      and a.candidate_id = v_row.candidate_id
      and a.stage = 'discarded'
      and a.discard_reason = 'Descartado por administración'
      and a.discarded_at >= v_row.created_at
      and p.status <> 'closed';
    perform set_config('app.stage_reason', '', true);
  end if;

  return v_row;
end;
$$;

revoke execute on function public.unblacklist_candidate(uuid, text) from public, anon;
grant execute on function public.unblacklist_candidate(uuid, text) to authenticated;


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
