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
  add column enabled boolean not null default false;
