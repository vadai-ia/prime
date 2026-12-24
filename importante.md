# Importante · estado del proyecto y lo que falta

**Leer al empezar cada sesión** (junto con `tomorrow.md`). Escrito el 27 nov 2026; avance estimado **~88 %**. Al terminar algo, tacharlo aquí.

Lo que falta es sobre todo configuración externa (sistemas de Prime) y la IA que necesita datos reales.

## 1. Programación (Claude)

**Para cerrar lo que ya existe:**

1. ✅ **Reportes por Outlook en lugar de Resend** (plan §12.29). Programado el 27 nov, sin probar. Sale solo cuando sistemas haga el paso 6b de `microsoft365-pasos.md` (§2) y se pongan `REPORTS_MAILBOX` y `MICROSOFT_TENANT_ID` en Vercel. Se prueba con Configuración → Integraciones → "Mandarme un correo de prueba".
2. **Que la app se entere si una entrevista se mueve o se cancela en Outlook.** Suscripción de Graph al calendario de cada reclutador (`/api/webhooks/microsoft`, renovación cada ~3 días en `recurring.ts`), actualizar `interviews` y avisar con `app.notify_application()`.
3. **SMTP para invitaciones y "Olvidé mi contraseña".** Hoy Supabase usa su SMTP de prueba, con límite muy bajo. Un buzón compartido no sirve porque no tiene contraseña: hace falta una cuenta con licencia y SMTP AUTH.
4. **"Olvidé mi contraseña" en el portal del cliente.** Hoy solo lo tienen los admins.
5. **IA del CV:** alerta "Sin fechas de inicio y fin" en el prompt de `cv_score`, subir `PROMPT_VERSION` y recalificar.

**IA y WhatsApp:**

6. **Análisis de la entrevista con IA** a partir de la transcripción de Teams (`interview_analysis`).
7. **WhatsApp:**
   - Abrir desde la ficha los archivos que manda el candidato (URL firmada + `log_audit`).
   - Aviso al reclutador cuando el candidato contesta.
   - Agente de prefiltro (`prefilter_reply`). Es lo más grande que queda.
8. ✅ **Psicotest:** leer el PDF de resultados con IA (`psych_parse`, 16 dic, plan §12.40). Falta probarlo con 3 o 4 PDF reales.
9. **Revisión de documentos con IA** (`doc_check`: INE, comprobantes) y **resumen semanal interno** (`weekly_insights`).

## 2. Sistemas de Prime (Microsoft 365 / Entra ID)

Todo se puede hacer en una sola sesión. Pasos detallados en `microsoft365-pasos.md`.

- [ ] Crear el **buzón compartido `reportes@primehrinnovation.com.mx`**. Es gratis: no lleva licencia hasta 50 GB.
- [ ] **Permiso de aplicación `Mail.Send` restringido solo a `reportes@`** con RBAC for Applications de Exchange (comandos en `microsoft365-pasos.md` paso 6b.2). **No** darlo como permiso de aplicación en Entra ID, porque valdría para todos los buzones. Sin esto no salen los reportes. Después, en Vercel: `REPORTS_MAILBOX=reportes@primehrinnovation.com.mx` y `MICROSOFT_TENANT_ID` con el id del inquilino.
- [ ] `Mail.Send` **delegado** con consentimiento de admin, para el correo al reclutador cuando agenda. Después, `OUTLOOK_MAIL_SEND=1` en Vercel.
- [ ] `OnlineMeetings.ReadWrite` y `OnlineMeetingTranscript.Read.All` con consentimiento de admin, para las transcripciones de Teams. Después, `TEAMS_TRANSCRIPTS=1`.
- [ ] **Una cuenta con licencia por reclutador**, y que cada uno conecte su Outlook en Mi cuenta. Falta confirmar a Xavier, Edwin y Ulises.
- [ ] Revisar que la **licencia de Nancy** incluya Teams.

## 3. El usuario

- [ ] **Un responsable por postulante (2 dic, plan §12.31), sin aplicar en producción.** En este orden:
  1. Correr `supabase/manual/24_responsable_por_postulante.sql` en el SQL Editor (6 filas en ok; la fila 7 dice cuántas postulaciones en proceso quedan sin responsable) y desplegar el código junto.
  2. Como admin, en Candidatos → filtro "Sin responsable", abrir cada ficha y elegir al responsable. **Hasta entonces los reclutadores no ven esas postulaciones.**
  3. Probar con un reclutador: solo ve a los suyos; al darlo de alta él, queda él de responsable.
  4. Avisarle a Prime del cambio, y revisar quién debe ser admin (hoy son 7 de 12 usuarios y el admin ve todo).
- [ ] **Captación redes sociales (7 dic, plan §12.32), sin aplicar en producción.** En este orden:
  1. ✅ `supabase/manual/25_captacion_redes_sociales.sql` corrido el 7 dic (5 filas en ok). Falta desplegar el código.
  2. ✅ El webhook de Whaapy ya manda `message.received` (el disparador real; `contact.created` está suscrito pero Whaapy no lo entrega).
  3. Que el texto prellenado de cada anuncio diga la vacante, y en Captación → "Frases/Tags" (sección Frases) asociar ese texto (o un pedazo, ej. "vacante Retención") a su vacante.
  4. Revisar que las vacantes tengan reclutadores asignados; si no, el contacto entra sin responsable.
  5. Probar con un teléfono propio: escribir con la frase, que la automatización ponga `fb` y ver el resultado en Captación → Registro.
- [ ] **Captación por tag de vacante (8 dic, 0039).** Correr `supabase/manual/26_captacion_tags.sql` (3 filas en ok) **antes** de desplegar; desplegar; en Captación → "Frases/Tags" (sección Tags) asociar `ventas telasist` → Ejecutivo Telefónico de Ventas y `retencion telasist` → Ejecutivo Telefónico de Retención (TELASIST); pulsar "Asignar los que ya traen tag de vacante". A quien ya tiene reclutador no lo toca.
- [ ] **Aviso en la campana por mensaje de WhatsApp y campana en tiempo real (8 dic, 0040-0042).** ✅ `supabase/manual/27_aviso_mensaje_whatsapp.sql` corrido el 8 dic (3 filas en ok, Realtime activo). Falta desplegar el código **antes** de desplegar: el webhook ya llama `notify_wa_inbound` (si falta, solo se registra el error y el mensaje se guarda igual).
- [ ] **Historial de notificaciones (14 dic, plan §12.33, 0043).** Correr `supabase/manual/28_historial_notificaciones.sql` (3 filas en ok) **antes** de desplegar: la página Notificaciones lee `v_notifications`. Probar como reclutador (solo los suyos, filtro por fecha y candidato) y como admin (selector de quién; los ajenos no se marcan como leídos).
- [ ] **Etapa "En espera de respuesta cliente" (24 dic, plan §12.43, 0053-0054).** ✅ `supabase/manual/37_etapa_respuesta_cliente.sql` corrido el 24 dic (3 filas en ok). Falta desplegar.
- [ ] **TELASIST: Ventas o Retención, no las dos (24 dic, plan §12.42, 0052).** ✅ `supabase/manual/36_telasist_ventas_o_retencion.sql` corrido el 24 dic (5 filas en ok; 9 personas ya estaban en las dos y no se tocaron). Falta desplegar.
- [ ] **Pendientes de la reunión del 16 dic (plan §12.40, 0050).** ✅ `supabase/manual/34_pendientes_reunion_16dic.sql` corrido el 16 dic (7 filas en ok). Falta desplegar y probar: un reclutador intenta dar de alta a una persona de otro (bloqueado); filtro "Reasignados" tras reasignar a alguien; "Pendientes de responder"; descarte sin detalle (no deja); subir 3 o 4 PDF reales de Psicotest; "Traer de Whaapy" en una conversación larga; Reportes → Por reclutador.
- [ ] **Correo de descarte apagado (16 dic, plan §12.38, 0049).** Correr `supabase/manual/33_interruptor_correo_descarte.sql` (3 filas; la 3 dice "apagado"). Se puede correr antes o después de desplegar. Para volver a mandarlo: Configuración → Mensajes → "Enviar correo de descarte".
- [ ] **Filtros guardados en Vacantes y adjuntos en el chat (16 dic, plan §12.37, 0048).** Correr `supabase/manual/32_filtros_guardados.sql` (2 filas en ok) **después del 31 y antes** de desplegar (sin la tabla, Vacantes funciona pero no muestra "Mis filtros"). Probar mandar un PDF y una foto desde la ficha a un teléfono propio con la ventana de 24 h abierta: si Whaapy rechaza la subida con 401/403, a la llave le falta permiso de media.
- [ ] **Correo repetido en el alta y filtros de notificaciones (16 dic, plan §12.36, 0047).** Correr `supabase/manual/31_correo_repetido_filtros_notificaciones.sql` (3 filas en ok) **después del 28 y antes** de desplegar. Si se despliega antes, la app no truena: no avisa del correo repetido y Notificaciones pide correr el archivo. Probar: alta con un correo ya registrado y otro teléfono (avisa); campana con un WhatsApp sin contestar ("Pendiente de responder") y que cambie a "Respondido" al contestar.
- [ ] **Etapa "Contactado" (15 dic, plan §12.35, 0046).** Correr `supabase/manual/30_etapa_contactado.sql` (1 fila en ok) **antes** de desplegar; si se despliega antes, mover a Contactado falla.
- [ ] **Respuesta del candidato en Outlook y correo de descarte editable (15 dic, plan §12.34, 0044-0045), sin aplicar en producción.** En este orden:
  1. Correr `supabase/manual/29_respuestas_outlook_correo_descarte.sql` (5 filas en ok) **antes** de desplegar.
  2. Desplegar. Revisar que `NEXT_PUBLIC_APP_URL` sea la de producción con https (Graph manda los avisos ahí).
  3. Cada reclutador con Outlook ya conectado: no tiene que hacer nada; la suscripción se crea en el barrido de las 8:00 del día siguiente (o al volver a conectar Outlook en Mi cuenta).
  4. Configuración → Mensajes: revisar el texto del descarte y "Mandarme una prueba" (necesita `reportes@` listo, igual que los reportes).
  5. Probar con un correo propio de candidato: agendar con Outlook conectado; desde ese correo (1) aceptar → Confirmada y aviso; (2) en otra, proponer otra hora → aviso, correo y botón "Reagendar a esa hora"; (3) en otra, rechazar → Cancelada, aviso y correo. Descartar a ese candidato con la casilla marcada y ver que llegue el correo.
  - Pendiente: WhatsApp de seguimiento al rechazar (plantilla en Whaapy).
- [ ] **Reactivar el WhatsApp automático al descartar (pedido 14 dic).** *(15 dic: el descarte ya sale por correo con texto editable, §12.34; esto queda solo si además se quiere por WhatsApp.)* Se retiró el 4 dic (plan §12.22): `setStage` ya no encola `wa_discard`, pero el handler, `enqueueDiscardNotice` y `sendDiscardNotice` siguen en el código. Hay que (1) dar de alta en Whaapy la plantilla `descarte_simple_utility` (Utilidad, es_MX, 2 variables: nombre y vacante; texto abajo), (2) cuando Meta la apruebe, poner `WHAAPY_TEMPLATE_DISCARD=descarte_simple_utility` en Vercel y (3) volver a encolar `wa_discard` desde `setStage` al descartar. **Por decidir:** si sale siempre o con la casilla "Avisar por WhatsApp" que había (recomendado: casilla marcada por omisión, para poder no avisar en duplicados o lista negra). Texto: *"Hola {{1}}, gracias por tu interés en la vacante de {{2}}. En esta ocasión no continuarás en el proceso. Te deseamos mucho éxito."* Ejemplo para Meta: Ana, Ejecutivo de cobranza.
- [ ] **Probar en producción lo del 27 nov:**
  - sugeridos ("Correlacionar candidatos de otra vacante")
  - WhatsApp `confirmacion_entrevista_utility` y correo al agendar, con un teléfono propio
  - fecha de la entrevista en la tarjeta del kanban
  - distintivo de contratado y los modales de contratar y de sacar de Contratados
  - reportes por fecha y "Día de envío" en la vista previa
- [ ] **Cerrar las 2 entrevistas viejas sin enlace** (17 y 25 nov). Salen en ámbar "sin cerrar".
- [ ] Dar de alta en Whaapy: `primer_contacto_aviso_utility` y `solicitud_documentos_utility` (texto en `siguientes_pasos.md` §4).
- [ ] **Rotar la API key de Whaapy**, que se pegó en el chat el 13 nov.
- [ ] Copiar `supabase/templates/invite.html` y `recovery.html` al panel de Supabase (Authentication → Email Templates).

## 4. Prime debe

- Destinatarios de los reportes de cada cliente (Clientes → cliente → Editar → correos de reportes).
- Acceso a Psicotest y PDF de resultados reales.
- CV reales y el Excel histórico de candidatos.
- Correcciones de `datos_errores.md`, Grupo Huerta y Chela Chupas.

## Orden recomendado

1. Sistemas hace los consentimientos (§2). Con eso se prende casi todo lo que ya está programado.
2. Reportes por Outlook (§1.1). Es lo que el cliente ve cada semana.
3. Prueba de punta a punta con un candidato de prueba: alta → WhatsApp → entrevista → psicométrico → documentos → Vo.Bo. → contratado.
4. Después, la IA: análisis de entrevista, prefiltro por WhatsApp y Psicotest.

## Ya hecho el 27 nov (para no repetirlo)

Logos · sugeridos de otras vacantes (0032) · correo al reclutador al agendar · enlace de Teams que faltaba · WhatsApp al agendar · entrevistas próximas en los reportes · reportes por fecha (0033) · fecha de la entrevista en el kanban · distintivo de contratado con confirmación al entrar y salir (0034). SQL 19, 20 y 21 corridos en producción.
