-- Prime HR · migraciones 0053 y 0054 para pegar en el SQL Editor (después de 36_*.sql).
-- Etapa "En espera de respuesta cliente" entre Entrevista cliente y Contratado. El cliente la ve en su
-- portal y puede dar su Vo.Bo. o no continuar desde ella.
--
-- Correr ANTES de desplegar el código nuevo: la app ya mueve candidatos a 'client_response'.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos (nadie cambia de etapa). Va en dos transacciones: la
-- etapa tiene que existir antes de usarse. Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0053 y 0054.

begin;

-- 0053 · Etapa "En espera de respuesta cliente" entre Entrevista cliente y Contratado (24 dic 2026)
--
-- Pedido de Prime: separar a quien ya tuvo la entrevista con el cliente y solo espera su respuesta. Va antes
-- de 'hired' en el enum: app.stage_order() usa ese orden, así que embudo, regresos y "avanzar" la toman solos.
--
-- Va sola: un valor de enum nuevo no se puede usar en la misma transacción que lo crea (lo usa 0054).

alter type public.application_stage add value if not exists 'client_response' before 'hired';


commit;

begin;

-- 0054 · El portal y la etapa "En espera de respuesta cliente" (24 dic 2026)
--
-- El cliente sigue viendo al candidato en la etapa nueva (0053) y puede dar su Vo.Bo. o no continuar desde
-- ella, igual que en Entrevista cliente.

create or replace function app.client_visible(
  p_stage public.application_stage,
  p_discarded_from public.application_stage
)
returns boolean
language sql
immutable
as $$
  select case
    when p_stage = 'discarded'
      then p_discarded_from in ('psychometric', 'documents', 'client_interview', 'client_response')
    else p_stage in ('psychometric', 'documents', 'client_interview', 'client_response', 'hired')
  end
$$;

-- La misma función de 0015; solo cambia desde qué etapas se puede decidir.
create or replace function public.client_decide_application(
  p_application_id uuid,
  p_decision       public.client_decision,
  p_comment        text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_client uuid := app.client_id();
  v_app    public.applications;
  v_name   text;
  v_title  text;
  v_client_name text;
begin
  if not app.is_client() then
    raise exception 'Solo el contacto del cliente puede decidir' using errcode = '42501';
  end if;

  select a.* into v_app
  from public.applications a
  join public.job_profiles p on p.id = a.profile_id
  where a.id = p_application_id
    and p.client_id = v_client
  for update of a;

  if not found then
    raise exception 'Postulación no encontrada' using errcode = '42501';
  end if;

  if v_app.stage not in ('client_interview', 'client_response') then
    raise exception 'La postulación no está en entrevista con cliente (etapa actual: %)', v_app.stage
      using errcode = '22023';
  end if;

  perform set_config('app.actor_type', 'client', true);
  perform set_config(
    'app.stage_reason',
    coalesce(p_comment, case p_decision when 'approve' then 'Vo.Bo. del cliente' else 'No continuar (cliente)' end),
    true
  );

  update public.applications
  set stage                   = case p_decision when 'approve' then 'hired'::public.application_stage else 'discarded'::public.application_stage end,
      discard_reason_key      = case p_decision when 'reject' then 'client_rejected'::public.discard_reason_key else discard_reason_key end,
      client_decision         = p_decision,
      client_decision_at      = now(),
      client_decision_by      = auth.uid(),
      client_decision_comment = p_comment
  where id = p_application_id
  returning * into v_app;

  perform set_config('app.actor_type', '', true);
  perform set_config('app.stage_reason', '', true);

  select c.full_name, p.title, cl.name into v_name, v_title, v_client_name
  from public.candidates c, public.job_profiles p
  join public.clients cl on cl.id = p.client_id
  where c.id = v_app.candidate_id and p.id = v_app.profile_id;

  perform app.notify_application(
    v_app.id,
    'client_decision',
    case p_decision when 'approve' then v_client_name || ' dio Vo.Bo. a ' || v_name else v_client_name || ' no continúa con ' || v_name end,
    v_title || case when p_comment is not null then ' · ' || p_comment else '' end,
    '/candidatos/' || v_app.id
  );

  return jsonb_build_object('id', v_app.id, 'stage', v_app.stage, 'decided_at', v_app.client_decision_at);
end;
$$;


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
