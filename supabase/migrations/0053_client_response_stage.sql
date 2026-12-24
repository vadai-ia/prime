-- 0053 · Etapa "En espera de respuesta cliente" entre Entrevista cliente y Contratado (24 dic 2026)
--
-- Pedido de Prime: separar a quien ya tuvo la entrevista con el cliente y solo espera su respuesta. Va antes
-- de 'hired' en el enum: app.stage_order() usa ese orden, así que embudo, regresos y "avanzar" la toman solos.
--
-- Va sola: un valor de enum nuevo no se puede usar en la misma transacción que lo crea (lo usa 0054).

alter type public.application_stage add value if not exists 'client_response' before 'hired';
