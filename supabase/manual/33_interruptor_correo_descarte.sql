-- Prime HR · migración 0049 para pegar en el SQL Editor (después de 32_*.sql).
-- Interruptor "Enviar correo de descarte" en Configuración → Mensajes. Arranca APAGADO: al descartar ya no
-- sale correo hasta que un admin lo prenda.
--
-- Se puede correr antes o después de desplegar: sin la columna, la app trata el correo como apagado.
-- SE PUEDE CORRER MÁS DE UNA VEZ: no cambia el texto ni vuelve a apagar el interruptor si ya lo prendieron.
-- Al final sale un checklist: debe decir "ok".
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0049.

begin;

-- 0049 · Interruptor del correo de descarte (16 dic 2026)
--
-- Pedido del usuario: por ahora no avisar al candidato cuando se le descarta. En Configuración → Mensajes
-- el admin prende o apaga "Enviar correo de descarte" y edita el texto (es correo, no plantilla de
-- WhatsApp). Arranca APAGADO, también en la base que ya tenía el texto: el valor por omisión de la
-- columna nueva se aplica a la fila existente. Volver a correr el archivo no lo cambia.
--
-- Apagado: la ficha no ofrece la casilla "Avisar por correo", el servidor no encola el correo y la cola
-- tampoco manda uno que ya estuviera pendiente. El aviso de descarte por WhatsApp no se manda desde el
-- 4 dic 2026 (plan §12.22) y no cambia.

alter table public.message_templates
  add column if not exists enabled boolean not null default false;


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
