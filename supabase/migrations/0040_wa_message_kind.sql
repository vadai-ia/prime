-- 0040 · Tipo de aviso "mensaje de WhatsApp" (8 dic 2026)
--
-- Va solo: un valor de enum nuevo no se puede usar en la misma transacción que lo crea. Lo usa 0041.

alter type public.notification_kind add value if not exists 'wa_message';
