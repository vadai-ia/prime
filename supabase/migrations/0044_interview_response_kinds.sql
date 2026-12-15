-- 0044 · Tipos de aviso por la respuesta del candidato a la invitación de Outlook (15 dic 2026)
--
-- Van solos: un valor de enum nuevo no se puede usar en la misma transacción que lo crea. Los usa 0045.

alter type public.notification_kind add value if not exists 'interview_accepted';
alter type public.notification_kind add value if not exists 'interview_declined';
alter type public.notification_kind add value if not exists 'interview_proposed';
