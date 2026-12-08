-- 0041 · Aviso en la campana cuando un candidato escribe por WhatsApp (8 dic 2026)
--
-- Pedido del usuario: que el reclutador responsable se entere cuando su candidato le escribe. Lo llama el
-- webhook de Whaapy (service role) por cada mensaje de entrada nuevo.
--
-- - Solo al responsable (applications.assigned_recruiter_id) de cada postulación no descartada del
--   candidato, mientras siga trabajando esa vacante y esté activo. Al admin no: vería todos los mensajes.
--   Sin responsable, nadie recibe aviso (el admin lo ve en Captación / Candidatos).
-- - Un aviso sin leer por postulación: si escribe varias veces seguidas, se actualiza ese (último mensaje
--   y hora) en vez de llenar la campana. Al leerlo, el siguiente mensaje abre uno nuevo.

create or replace function public.notify_wa_inbound(p_candidate_id uuid, p_preview text default null)
returns int
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_name  text;
  v_body  text := nullif(left(btrim(coalesce(p_preview, '')), 200), '');
  v_count int := 0;
  r       record;
begin
  select coalesce(nullif(btrim(c.full_name), ''), c.phone_e164, 'un candidato') into v_name
  from public.candidates c where c.id = p_candidate_id;
  if not found then
    return 0;
  end if;

  for r in
    select distinct on (a.assigned_recruiter_id) a.assigned_recruiter_id as user_id, a.id as application_id
    from public.applications a
    join public.job_profile_assignments ja on ja.profile_id = a.profile_id and ja.recruiter_id = a.assigned_recruiter_id
    join public.users u on u.id = a.assigned_recruiter_id and u.is_active
    where a.candidate_id = p_candidate_id
      and a.stage <> 'discarded'
    order by a.assigned_recruiter_id, a.created_at desc
  loop
    update public.notifications
    set body = v_body, created_at = now()
    where user_id = r.user_id
      and kind = 'wa_message'
      and entity_type = 'application'
      and entity_id = r.application_id
      and read_at is null;
    if not found then
      insert into public.notifications (user_id, kind, title, body, entity_type, entity_id, href)
      values (r.user_id, 'wa_message', 'WhatsApp de ' || v_name, v_body, 'application', r.application_id,
              '/candidatos/' || r.application_id || '?tab=whatsapp');
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke execute on function public.notify_wa_inbound(uuid, text) from public, anon, authenticated;
grant execute on function public.notify_wa_inbound(uuid, text) to service_role;
