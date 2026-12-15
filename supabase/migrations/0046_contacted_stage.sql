-- 0046 · Etapa "Contactado" entre Nuevo y Prefiltro (15 dic 2026)
--
-- Pedido de Prime: una columna aparte para los candidatos que ya se contactaron, para que no se junten
-- con los Nuevos. Va después de 'new' en el enum: app.stage_order() usa el orden del enum, así que el
-- embudo, los regresos de etapa y "avanzar" la toman en su lugar sin tocar nada más.
--
-- Va sola: un valor de enum nuevo no se puede usar en la misma transacción que lo crea.

alter type public.application_stage add value if not exists 'contacted' after 'new';
