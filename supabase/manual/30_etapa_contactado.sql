-- Prime HR · migración 0046 para pegar en el SQL Editor (después de 29_*.sql).
-- Etapa "Contactado" entre Nuevo y Prefiltro: columna propia en el tablero de Candidatos.
--
-- Correr ANTES de desplegar el código nuevo: la app ya mueve candidatos a 'contacted'.
-- SE PUEDE CORRER MÁS DE UNA VEZ y no toca datos (nadie cambia de etapa). Al final sale un checklist.
--
-- Generado por scripts/build-manual.py a partir de supabase/migrations/0046.

begin;

-- 0046 · Etapa "Contactado" entre Nuevo y Prefiltro (15 dic 2026)
--
-- Pedido de Prime: una columna aparte para los candidatos que ya se contactaron, para que no se junten
-- con los Nuevos. Va después de 'new' en el enum: app.stage_order() usa el orden del enum, así que el
-- embudo, los regresos de etapa y "avanzar" la toman en su lugar sin tocar nada más.
--
-- Va sola: un valor de enum nuevo no se puede usar en la misma transacción que lo crea.

alter type public.application_stage add value if not exists 'contacted' after 'new';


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
