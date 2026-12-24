# Próxima sesión · Prime HR Innovation

Escrito el 29 de octubre de 2026; actualizado el **18 de noviembre**. **Léelo primero.** Después: **`siguientes_pasos.md`** (18 nov: qué sigue, plantillas y Psicotest), **`microsoft365-pasos.md`** (guía para la reunión con sistemas de Prime, 12 nov), `junta.md` (junta del 30 oct), **`variables.md`** (variables de Vercel y SMTP de Supabase), `pendientes_revision.md` (qué probar: §11 a §19 son lo más reciente), `tasks.md` (hecho, falta y qué pedir a Prime), `plan.md` §12.14 a §12.18, `requerimientos_estado.md`, `datos_errores.md` y `CLAUDE.md` (reglas).

**No se commitea ni se pushea**: lo hace el usuario. Último commit `0326d34 llaves microsoft` (12 nov), con todo lo anterior.


> Lista de pendientes al día: **`importante.md`**.

## 24 dic: etapa "En espera de respuesta cliente" (sin commit, sin aplicar en producción)

- Columna nueva entre Entrevista cliente y Contratado; el cliente la ve y decide desde ella (plan §12.43). `supabase/manual/37_etapa_respuesta_cliente.sql` corrido el 24 dic; falta desplegar.

## 24 dic: TELASIST, Ventas o Retención (sin commit, SQL ya corrido, falta desplegar)

- Quien ya se postuló a una de las dos no entra a la otra (plan §12.42, migración 0052). `supabase/manual/36_telasist_ventas_o_retencion.sql` corrido el 24 dic: reconoce las dos vacantes reales; 9 personas ya estaban en las dos y se quedan así.

## 22 dic: IA de Whaapy apagada en general (sin commit, sin aplicar en producción)

- Si un admin la apaga en Configuración → Integraciones → Whaapy, en la ficha el botón queda deshabilitado con la explicación (plan §12.41).
- **Correr `supabase/manual/35_ia_whaapy_general.sql`**, revisar que la llave tenga `agent:write` y dar clic una vez en "Apagar para todos" o "Encender para todos": hasta entonces está "Sin definir" y no bloquea nada.
- Nunca probado contra Whaapy real.

## 16 dic (cierre): pendientes de la reunión con Prime (sin commit, sin aplicar en producción)

- Todo lo de código de la reunión (plan §12.40): sin duplicados para el reclutador, filtro "Reasignados", "Pendientes de responder" y orden por última actividad en Candidatos, detalle obligatorio al descartar, "Ver todos" en el Tablero, enlace de Psicotest opcional y comparativo del PDF con IA, fotografía opcional, evaluación de la vacante solo admin, Reportes → Por reclutador y "Traer de Whaapy" con todo el historial.
- Migración 0050. **Correr `supabase/manual/34_pendientes_reunion_16dic.sql` antes de desplegar** (Candidatos lee las columnas nuevas de `v_pipeline`).
- Probar con PDF reales de Psicotest la lectura con IA, y "Traer de Whaapy" con una conversación larga.
- Typecheck, eslint, `db:rls-lite` (18 suites), `test:domain` y build pasan.

## 16 dic (noche): correo de descarte apagado (sin commit)

- Los SQL 24 a 32 ya están corridos (el usuario corrió además el 0047 suelto; se arregló con `drop view v_notifications` antes del 28).
- Interruptor "Enviar correo de descarte" en Configuración → Mensajes, apagado (0049). **Correr `supabase/manual/33_interruptor_correo_descarte.sql`.** WhatsApp de descarte ya no salía desde el 4 dic.

## 16 dic (tarde): filtros guardados, adjuntos en el chat y fecha por mensaje (sin commit, sin aplicar en producción)

- Vacantes: búsqueda por puesto/zona y "Mis filtros" (cada quien los suyos, 0048). **Correr `supabase/manual/32_filtros_guardados.sql` antes de desplegar.**
- Chat de la ficha: botón "Adjuntar archivo" (PDF, Word, Excel, JPG/PNG, MP4) por Whaapy `/media/v1`. Nunca probado contra Whaapy real.
- Chat de la ficha y de Captación: separador por día y fecha + hora en cada mensaje.
- Typecheck, eslint, `db:rls-lite` y build pasan.

## 16 dic: correo repetido, "Pendiente de responder" y filtro por vacante (sin commit, sin aplicar en producción)

- Mismo teléfono ya no se duplicaba; ahora también se avisa (sin bloquear) si el correo ya es de otra persona con otro teléfono, en el alta individual y la carga masiva (plan §12.36). La carga masiva avisa de filas repetidas en el mismo lote.
- WhatsApp sin contestar: "Pendiente de responder" en campana, historial, encabezado de la ficha y pestaña WhatsApp. Notificaciones filtra además por vacante y por pendientes.
- Migración 0047. **Correr `supabase/manual/31_correo_repetido_filtros_notificaciones.sql` antes de desplegar.**
- Typecheck, eslint, `db:rls-lite` y build pasan.

## 15 dic (tarde): etapa Contactado y arreglo de /notificaciones (sin commit)

- Etapa `contacted` entre Nuevo y Prefiltro (0046, plan §12.35): columna propia en el tablero de Candidatos. **Correr `supabase/manual/30_etapa_contactado.sql` antes de desplegar.**
- `/notificaciones` tronaba (probable: falta `v_notifications` porque no se ha corrido el 28). Ahora no truena y avisa; igual hay que correr el 28.

## 15 dic: respuesta del candidato en Outlook y correo de descarte (sin commit, sin aplicar en producción)

- Pedido del usuario: avisar si el candidato confirma o cancela, proponer reagendar si pospone, y descarte por correo con texto general editable (plan §12.34).
- Suscripción de Graph al calendario de cada reclutador → `/api/webhooks/microsoft` → `interview_response`: aceptó = Confirmada + campana; rechazó = Cancelada (también en Outlook) + campana + correo; propuso hora = campana + correo + botón "Reagendar a esa hora" en la ficha. Renovación y respaldo en `outlook_sync` (8:00). Eventos nuevos con `allowNewTimeProposals: true`.
- Descarte: casilla "Avisar por correo" en la ficha (marcada); texto en Configuración → Mensajes (solo admin), con `{nombre}` y `{vacante}`. Correos desde `reportes@`.
- Migraciones 0044 y 0045. **Correr `supabase/manual/29_respuestas_outlook_correo_descarte.sql` antes de desplegar.** Nunca probado contra Microsoft real.
- Typecheck, eslint, `db:rls-lite` y build pasan.

## 14 dic: historial de notificaciones (sin commit, sin aplicar en producción)

- Pedido de Prime: apartado "Notificaciones" en el menú (plan §12.33). Reclutador: sus avisos con filtro por periodo y por candidato. Admin: además elige de quién verlos (por omisión los suyos; los ajenos solo lectura). "Ver todas" en la campana.
- Migración 0043: el admin lee todas las notificaciones y vista `v_notifications` con el candidato. **Correr `supabase/manual/28_historial_notificaciones.sql` antes de desplegar.**
- Pendiente de Prime, sin empezar: mensaje de seguimiento al cancelar y aviso al reclutador cuando el candidato confirma o cancela. Se decidió detectarlo por la respuesta del candidato a la invitación de Outlook (aceptar/rechazar, leída con Graph), no con botones de WhatsApp; solo sirve si el candidato dio correo y se agendó con Outlook conectado.
- Typecheck, eslint, `db:rls-lite` y build pasan.

## 3 dic: subir descriptivo en Editar vacante e IA de Whaapy (push hecho por el usuario; falta probar en producción)

- **Probar ya desplegado:** (1) mandar un texto desde la ficha y ver que la tarjeta "IA de Whaapy" pase a Apagada; si dice "Enviado, pero no se pudo apagar la IA…", a la llave le falta `conversations:write`. (2) Botón Encender/Apagar IA. (3) Una plantilla no debe apagarla. (4) Subir un descriptivo real en Editar vacante → paso 2. El usuario tiene un prompt completo para pegar en Whaapy → Agente IA (horarios fijos, sin inventar datos).

- Editar vacante → paso 2 (Puesto): mismo "Subir descriptivo" del levantamiento. La IA lee el PDF o Word y, a diferencia del levantamiento (que solo llena lo vacío), **reemplaza lo capturado** en los pasos 2 a 7 (pedido por el usuario); lo que el documento no trae se queda igual. Lista "Se actualizó" (con lo que había antes) y "Se llenó". No guarda hasta "Guardar cambios". Sin migración. Archivos: `profile-edit-form.tsx`, `job-description-upload.tsx` y `updatePosition` en `intake-form-data.ts`.
- **La "IA" que contesta por WhatsApp es la de Whaapy, no Claude** (conversación de Ana Paola, vacante Auxiliar de Producción): está encendida sin instrucciones y responde genérico. El agente de prefiltro propio sigue sin programar.
- **Si contesta un reclutador, la IA de Whaapy se apaga en esa conversación** (sin commit, sin probar en producción): solo con **texto** de persona, desde la ficha (`deliver` en `actions/whatsapp.ts`) o desde el inbox de Whaapy (`onSent` en `ingest.ts`), con `setConversationAi`. Ninguna plantilla la apaga (ficha, sistema o automatización de Whaapy). Botón "Apagar IA / Encender IA" en la pestaña WhatsApp de la ficha (`whatsapp-ai-toggle.tsx`). Probar: que la llave tenga `conversations:write` (si no, la ficha dice "Enviado, pero no se pudo apagar la IA…" y Configuración → Logs lo registra). Como `ai_paused` ahora se prende con cada texto de reclutador, la IA apagada **ya no cuenta para "Requiere tu atención"** (`attention.ts`, decidido por el usuario el 3 dic); en kanban y lista la etiqueta pasó de roja "IA pausada" a neutra "IA apagada" y se quitó el punto rojo.
- Nombre de `admin@prime.com` → Xavier Rebolledo: se le dio el SQL al usuario; no confirmó si lo corrió.
- Typecheck, eslint, `db:rls-lite` y build pasan.

## 2 dic: un responsable por postulante (sin commit, sin aplicar en producción)

- El usuario notó que los reclutadores de una misma vacante se veían los candidatos entre todos. Se revisó producción con una consulta de solo lectura: la regla de 0029 estaba bien aplicada; lo que pasaba era la regla misma (visibilidad por vacante) y que 7 de los 12 usuarios son admin.
- **Cambio de regla (plan §12.31, migración 0037):** la vacante sigue teniendo varios reclutadores, pero cada postulación la ven solo su responsable y los admins. Decidido por el usuario: sin responsable solo la ve el admin, y solo el admin elige o cambia al responsable.
- **Falta:** correr `supabase/manual/24_responsable_por_postulante.sql`, desplegar y que un admin asigne responsable a lo que quede sin nadie (Candidatos → filtro "Sin responsable"). Pasos en `importante.md` §3.
- Pantallas: select "Responsable" en la ficha (admin), en Nuevo candidato y en Carga masiva (admin); filtro por responsable en Candidatos; Tablero y Entrevistas filtran por responsable.
- `applications.assigned_recruiter_id` vuelve a decidir quién ve al postulante. Lo de "Contexto que sigue vigente" más abajo sobre 0029 ya no aplica.
- Typecheck, eslint, `db:rls-lite` y build pasan.

## 27 nov: logos y sugeridos de otras vacantes (sin commit, sin probar en producción)

- **Logos**: `public/brand/logo.png` (el del usuario) y sus versiones `logo-light.png` (texto blanco, fondos oscuros), `logo-dark.png` (texto oscuro, fondos claros) y `logo-icon.png` (solo el árbol). En login, menú lateral, barra del celular, `/auth/confirmar`, correos diarios y semanales, PDF semanal (`src/lib/email/logo-pdf.png`, incluido con `outputFileTracingIncludes`) y plantillas de Supabase. Pestaña: `src/app/icon.png` y `apple-icon.png`; se borró `favicon.ico`. **Falta**: copiar `invite.html` y `recovery.html` al dashboard de Supabase; las imágenes de los correos solo se ven ya desplegado.
- **Sugeridos de otras vacantes** (plan §12.25, migración 0032, solo admin): pestaña Sugeridos de la vacante → "Buscar candidatos". La IA califica a los 12 CVs más parecidos de otras vacantes de cualquier cliente (sin lista negra, en proceso ni trabajando por Prime); "Agregar a la vacante" crea la postulación con canal Bolsa Prime y manda el primer contacto. `19_sugeridos_otras_vacantes.sql` **ya corrido en producción el 27 nov (5 ok)**. Botón "Correlacionar candidatos de otra vacante" en el menú de la vacante; cada sugerido muestra todas sus postulaciones. Falta: desplegar y probar con una vacante con evaluación de IA. Pendiente con Prime: que el aviso de privacidad cubra ofrecerlos a otros clientes.
- **Correo al agendar** (plan §12.26): a quien agenda le llega la confirmación desde su Outlook. Apagado hasta que sistemas agregue `Mail.Send` con consentimiento de admin y se ponga `OUTLOOK_MAIL_SEND=1` en Vercel. Sin migración.
- **Recordatorio sin enlace** (aviso de `interview_confirm`): Outlook conectado pero el evento salió sin enlace de Teams (se preguntaba una sola vez). Ahora reintenta ~6 s y avisa; el recordatorio y Reagendar recuperan el enlace del evento. Diagnóstico confirmado el 27 nov: 2 entrevistas creadas en Outlook sin enlace (sistemas@ el 17 nov, con el buzón recién creado; nmorales@ el 25 nov para el 26). Las dos ya pasaron: cerrarlas en la ficha (Realizada o Cancelada). Después de desplegar, que Nancy agende una de prueba: si el aviso dice "calendario sin Teams", sistemas revisa que su licencia incluya Teams.
- **Reagendar seguía llegando sin enlace** (lo vio el usuario el 27 nov): el enlace pegado en Reagendar no entraba al cuerpo del correo, y si el evento se recreaba (cancelado o borrado en Outlook) la invitación nueva salía sin enlace. Ahora el cuerpo usa el guardado → el del evento → el pegado, y al recrear se reescribe el cuerpo con el enlace. El correo también trae el enlace en texto. Sin migración. Probar reagendando con un correo propio como candidato.
- **WhatsApp al agendar**: `confirmacion_entrevista_utility` sale al momento de agendar o reagendar, y el recordatorio del día anterior sigue (no se repite si la confirmación salió hace < 18 h). Probar agendando con un teléfono propio.
- Typecheck, eslint, `db:rls-lite` (incluye `suggestions.test.mjs` y caso R) y build pasan.
- **Entrevistas próximas en los reportes** (plan §12.23): interno con "Próximos días", diario al cliente con hoy y mañana, semanal (correo y PDF) con 7 días. Se ve en Reportes → Vista previa de correos. Los reportes siguen sin salir hasta pasarlos a Outlook (`siguientes_pasos.md` prioridad 6).
- **Reportes por fecha** (plan §12.27, migración 0033): Desde/Hasta y atajos en Reportes; "Día de envío" en la vista previa. **Correr `supabase/manual/20_reportes_por_fecha.sql` antes de usar las fechas** (sin fechas la página funciona igual que antes). **Corrido en producción el 27 nov (5 ok).**
- **Entrevista en la tarjeta del kanban** (`src/components/pipeline/kanban.tsx`): en cualquier etapa, "Prime · Mañana 10:00" o "Cliente · Hoy 16:00" si tiene entrevista agendada o confirmada (de `v_pipeline`, sin SQL). Si ya pasó y nadie la cerró, sale en ámbar "sin cerrar".
- **Distintivo de contratado** (plan §12.28, migración 0034): lo pone y lo quita la base; "Contratado · fecha" o "Ya contratado por Prime" en tablero, lista y ficha. Sacar de Contratado (ficha o arrastrando en el tablero) pide confirmación con motivo. SQL 21 **corrido en producción el 27 nov (5 ok)**. Después: confirmación al contratar en la ficha y en el Vo.Bo. del portal (sin commit).
- **Reportes por Outlook** (plan §12.29): `send.ts` manda con Graph desde `REPORTS_MAILBOX` con token de aplicación; Resend solo de respaldo. Botón "Mandarme un correo de prueba" en Configuración → Integraciones. Falta: sistemas hace el paso 6b de `microsoft365-pasos.md`, y en Vercel `REPORTS_MAILBOX` + `MICROSOFT_TENANT_ID`. Sin migración. Nuevo `importante.md` con todo lo que falta.

## 24 nov: transcripción de Teams en lugar de Fireflies (sin commit, sin probar)

- El push de lo del 23 nov ya está (`57e1ee8 ultimas`). Prioridades del usuario: `siguientes_pasos.md` arriba.
- **Reagendar no mandaba el enlace de Teams** (lo vio el usuario): ahora el cuerpo del evento lleva el enlace al mover.
- **Fireflies fuera** (graba 1 reunión a la vez, 3 en Business; Prime quiere todas aunque se empalmen). Plan §12.24: grabación automática de Teams al agendar, transcripción a `interview_transcripts`, barrido diario `teams_transcripts`, botón "Traer transcripción de Teams" en la ficha. Apagado hasta `TEAMS_TRANSCRIPTS=1`, que va **después** de que sistemas agregue `OnlineMeetings.ReadWrite` y `OnlineMeetingTranscript.Read.All` con consentimiento de admin.
- Solo `sistemas@` tiene licencia y Outlook conectado; `entrevistas@` no existe y ya no hace falta para Fireflies.
- Correos: el usuario no quiere Resend; propuesta de mandar los reportes por Graph (`Mail.Send` de aplicación) desde un buzón con licencia. Sin programar.
- Falta programar: aviso cuando mueven o cancelan la entrevista en Outlook (suscripción de Graph), reportes por Graph, análisis de la entrevista con IA. (Logos: hecho el 27 nov.)
- Typecheck, eslint, `db:rls-lite` y build pasan.

## 23 nov (2): WhatsApp automático y correos (sin commit, sin probar)

- WhatsApp (plan §12.22): primer contacto con aviso de privacidad al dar de alta, enlace del psicométrico con casilla, recordatorios del psicométrico (12 y 48 h) y de documentos (24 y 48 h), lista de documentos al pasar a Documentos y agradecimiento al descartar (casilla marcada). **Antes de probar:** dar de alta en Whaapy las 2 plantillas nuevas (`siguientes_pasos.md` §4).
- Correos (plan §12.23, **no salen hasta configurar Resend**): resumen diario interno (admins todo, cada reclutador lo suyo), diario a cada cliente y semanal con PDF, todo a las 8:00 con lo de ayer. Cada envío en `report_runs`. Nueva dependencia `@react-pdf/renderer`.
- Checks: typecheck, eslint, `db:rls-lite` y build pasan. Correos y PDF renderizados con datos de demo; no se mandó ningún correo ni WhatsApp real.
- Avance: **~82 %**.

## 23 nov: recordatorio de entrevista por WhatsApp (sin commit, sin probar)

- `interview_confirm` + barrido diario `interview_reminders` (plan §12.21): a las 8:00 se le manda a cada candidato con entrevista mañana la plantilla `confirmacion_entrevista_utility` (ya aprobada en Whaapy). Si se agenda o reagenda después de las 8:00 para hoy o mañana, sale en el momento. No se duplica y no sale si la entrevista se canceló o cambió de hora.
- Typecheck, eslint, `db:rls-lite` y build pasan. Sin migración ni SQL manual. Falta probarlo en producción con un teléfono propio.
- **Pandapé descartado** por el usuario: sale del alcance y del avance.
- Avance recalculado: **~76 %** (ver abajo).

## 18 nov: agendar entrevista ya funciona en producción

- El usuario creó una entrevista desde la ficha con Outlook conectado y **le llegó el correo de invitación**. Falta revisar en ese mismo recorrido: que el evento traiga enlace de Teams, que el candidato entre sin cuenta, reagendar, cancelar, que no haya eventos duplicados y que el token se refresque pasada una hora (`pendientes_revision.md`, Outlook).
- Siguiente en código: correos automáticos (`sendEmail()` + `report_*`), luego Fireflies (webhook + `interview_analysis`) cuando haya API key, y lo que falta de WhatsApp (abrir archivos, aviso al reclutador, `interview_confirm`).

## 13 nov: WhatsApp por Whaapy programado (sin commit, sin probar)

- Hecho (plan §12.20): `src/lib/integrations/whaapy.ts`, `src/lib/whatsapp/ingest.ts`, `/api/webhooks/whaapy`, tarea `wa_media_fetch`, `src/actions/whatsapp.ts` y la caja de la ficha (`whatsapp-composer.tsx`: texto, plantilla, "Traer de Whaapy"). Sin migración ni SQL manual.
- El usuario va a probar en producción. Orden: `WHAAPY_API_KEY` en Vercel y `.env` → desplegar → crear el webhook en Whaapy con la URL `https://app.primehrinnovation.com.mx/api/webhooks/whaapy` (5 de `message.*` y 5 de `conversation.*`) → copiar el `secret` a `WHAAPY_WEBHOOK_SECRET` → volver a desplegar.
- **13 nov: código desplegado y webhook creado en Whaapy.** Push de este cambio para que el despliegue tome `WHAAPY_WEBHOOK_SECRET`. Siguiente: escribir al número de Prime desde un teléfono dado de alta como candidato y revisar la ficha y Configuración → Logs.
- **La API key se pegó en el chat el 13 nov: hay que rotarla** después de probar.
- Revisar en Configuración → Logs los avisos que lleguen (columna error = lo que no se pudo guardar). Un número sin candidato se registra y no se guarda.
- Pendiente: abrir archivos desde la ficha (URL firmada + `log_audit`), aviso al reclutador cuando contesta el candidato, reanudar a Vale, agente de prefiltro.

## 12 nov: Microsoft 365 contratado, falta conectarlo

- ~~Correo (Resend) hecho~~ **Corregido el 23 nov: Resend NO está configurado** (el usuario solo tiene Supabase y Outlook; no hay `RESEND_*` en `.env`). Falta todo: cuenta, DNS en cPanel, clave, variables en Vercel y SMTP de Supabase (`junta.md` pasos 5 a 7 y 9.2).
- **Prime contrató Microsoft 365 Empresa Básico.** La cuenta maestra es **`sistemas@primehrinnovation.onmicrosoft.com`** (no `admin@`; ya se cambió en `junta.md`). Es solo de administración: sin licencia, no agenda ni se conecta en la app.
- **Outlook y Teams todavía no están conectados.** Falta lo de `microsoft365-pasos.md`, que hace sistemas con `sistemas@`:
  1. Confirmar que `sistemas@` es **Administrador global** y que hay 7 licencias.
  2. Crear `entrevistas@` y una cuenta `@primehrinnovation.onmicrosoft.com` por reclutador, con licencia. Propuesta: Gabriela, Eduardo, Mauricio, Patricia Denisse, Diego y Nancy, con el mismo usuario que tienen en cPanel. Falta confirmar Xavier, Edwin y Ulises.
  3. Reenvío de cada buzón onmicrosoft a su correo de cPanel (Defender, directiva de salida, más el reenvío por usuario).
  4. Teams: anónimos, omitir la sala de espera para todos, transcripción.
  5. Entra ID: registrar la app (Web, un solo inquilino) con las URI de redirección `https://app.primehrinnovation.com.mx/api/integrations/microsoft/callback` y `http://localhost:3000/api/integrations/microsoft/callback`. Permisos delegados `openid email offline_access User.Read Calendars.ReadWrite` (y opcional `OnlineMeetingTranscript.Read.All`), consentimiento de admin y secreto a 24 meses.
  6. Fireflies con `entrevistas@`.
  7. Que nos manden el inquilino, el cliente, el valor del secreto y su vencimiento.
- **Decidido el 12 nov: primero las claves, las licencias después.** Sistemas hace solo el paso 6 (Entra ID) con `sistemas@` y nos manda los datos; probamos "Conectar Outlook" con `sistemas@`. Sin licencia, conectar funciona (el callback solo lee `/me`), pero **agendar falla** porque `/me/events` necesita buzón de Exchange. Para probar agendar y Teams hace falta 1 licencia (a `sistemas@` temporal o a `entrevistas@`).
- **12 nov: app registrada en Entra ID** ("Prime HR Reclutamiento", Web, un inquilino, las 2 URI, 5 permisos delegados con consentimiento de admin). El secreto **vence alrededor del 12 nov 2028**: recordatorio en oct 2028. Variables en `.env` y en Vercel: `MICROSOFT_*`, `ENCRYPTION_KEY`, `NEXT_PUBLIC_APP_URL`, `CRON_SECRET`. Desplegado en el commit `0326d34 llaves microsoft` (ya incluye `FIREFLIES_INVITEE`). **"Conectar Outlook" probado en producción y funciona** con `sistemas@`, desde un usuario de la app con rol reclutador y sin vacantes (el encargado de sistemas). Desactivar ese usuario si no se va a usar. **Agendar aún no probado:** `sistemas@` ya tiene licencia, pero el 12 nov Microsoft seguía "preparando el buzón" (pestaña Correo) y Graph respondía 503 en `POST /me/events`. Cambios del 12 nov en `microsoft-graph.ts` (timeout de Graph de 40 s, paso nombrado en el error, 503 sin texto) e `interviews.ts` (error real en logs `[microsoft]`), más `maxDuration = 60` en la ficha. Cuando outlook.office.com abra con `sistemas@`, reintentar y revisar que no haya eventos duplicados. Falta también `entrevistas@` y `FIREFLIES_INVITEE` (sin la variable se invita a `fred@fireflies.ai`).
- **Qué buzón se usa:** la invitación de Teams sale del buzón onmicrosoft del reclutador; las respuestas llegan ahí y se reenvían a cPanel. El correo de todos los días sigue en cPanel. Teams no necesita registro ni permiso aparte: el evento se crea con `isOnlineMeeting` y `Calendars.ReadWrite`.
- **Al recibir los datos:** commit y despliegue de `FIREFLIES_INVITEE`; en Vercel `MICROSOFT_TENANT_ID`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `ENCRYPTION_KEY` y `FIREFLIES_INVITEE=entrevistas@primehrinnovation.onmicrosoft.com`; volver a desplegar y hacer la prueba del paso 9 de `microsoft365-pasos.md`. Sin `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` y `ENCRYPTION_KEY`, la app no habilita "Conectar Outlook" (`microsoft-graph.ts:42`).

## 30 oct: junta con Prime

Todo lo hace **el encargado de sistemas de Prime** (admin de Microsoft 365 y del DNS), guiado en la llamada con `junta.md` (pasos 0 a 8). Orden: revisar licencias → crear `entrevistas@` con licencia → ajustar Teams → registrar la app en Entra ID → Fireflies con `entrevistas@` → Resend con `entrevistas@` → pegar DNS → clave de Resend → mandarnos los datos.

Decidido el 29 oct:

- **Una sola cuenta nueva:** `entrevistas@primehrinnovation.com.mx` con licencia Business Basic. Fireflies entra con ella y es la dueña de la cuenta de Resend.
- **Resend y no el correo de Supabase:** el de Supabase solo manda invitación y reset, con límite de pocos por hora. Resend manda los reportes y, como SMTP de Supabase, también la invitación y el reset.
- **El remitente no es una cuenta nueva:** Resend verifica el dominio; se manda desde una dirección que ya exista (`recursoshumanos@` o `contacto@`). Sus registros DNS van en `send` y `resend._domainkey` y no tocan los de Microsoft 365.
- **Site URL de Supabase corregido** por el usuario (tenía `localhost`): el reset de contraseña ya lleva a producción.

## Lo que el usuario me tiene que pasar después de la junta

| Dato | De dónde (`junta.md`) | Dónde va |
|---|---|---|
| Id. de directorio (inquilino) | Paso 3.3 | Vercel `MICROSOFT_TENANT_ID` |
| Id. de aplicación (cliente) | Paso 3.3 | Vercel `MICROSOFT_CLIENT_ID` |
| Valor del secreto y su fecha de vencimiento | Paso 3.3 | Vercel `MICROSOFT_CLIENT_SECRET`; anotar el vencimiento en `tasks.md` |
| ¿Se creó `entrevistas@`? | Paso 1 | Vercel `FIREFLIES_INVITEE` |
| ¿Dominio "Verified" en Resend? Clave `re_…` | Pasos 6 y 7 | Vercel `RESEND_API_KEY` y SMTP de Supabase |
| Remitente elegido | Paso 0 | Vercel `RESEND_FROM` y SMTP de Supabase |
| Respuestas de Fireflies (API y webhook, reuniones al mismo tiempo, horas, precio) | Paso 4 | Decide si se paga y qué se programa |
| ¿Se activó el permiso opcional `OnlineMeetingTranscript.Read.All`? | Paso 3.2 | Si sí, se puede probar la transcripción de Teams |
| Destinatarios de los correos (interno, por cliente, horas, firma) | "Lo que tiene que decidir Prime" | Contactos de cada cliente en la app; necesario para programar los reportes |

Las claves las pega el usuario (no por chat): Vercel → Settings → Environment Variables, más `ENCRYPTION_KEY` generada con `openssl rand -base64 32`, y volver a desplegar. SMTP en Supabase → Authentication → SMTP Settings (`junta.md` 9.2).

## Si en la junta no se consiguió algo, qué pedir

- **No estaba el admin de M365:** que nos den su nombre y una fecha; sin él no se prueba nada de Outlook ni Teams.
- **No se creó el secreto o se perdió el valor:** se crea otro (paso 3.3); no hay que repetir lo demás.
- **Resend no verifica:** pedir captura del panel del DNS; casi siempre el nombre quedó como `send.primehrinnovation.com.mx.primehrinnovation.com.mx`.
- **Faltaron destinatarios o contactos de clientes:** pedirlos por escrito; no bloquean la prueba de Outlook.
- Además: `datos_errores.md`, API de Pandapé, aviso de privacidad y consentimientos, CV reales, PDF de Psicotest, guion de entrevista, logotipo.

## Qué va a funcionar al pegar las variables (y qué no)

| Qué | ¿Funciona solo con las variables? | Nota |
|---|---|---|
| Conectar Outlook en Mi cuenta | **Sí**, programado (20 oct) | **Nunca probado contra Microsoft real**: el primer recorrido puede sacar errores. La URI de redirección registrada debe ser exacta y el consentimiento de admin dado |
| Agendar, reagendar y cancelar con evento de Teams | **Sí**, programado | Igual: sin probar. Aviso si el Outlook del dueño se desconectó |
| Fireflies entra a la entrevista | **Sí**, sin código nuestro | Depende de la configuración de Fireflies en `entrevistas@` (auto-join) y de la sala de espera de Teams |
| La transcripción llega sola a la ficha | **No** | Falta el webhook de Fireflies (o la lectura de Teams) y `interview_analysis`. Hoy se ve solo en Fireflies |
| Invitación y "Olvidé mi contraseña" por Resend | **Sí**, sin código | Solo el SMTP de Supabase |
| Los tres reportes automáticos | **No** | Falta `sendEmail()`, las tareas `report_*`, sus horarios en `recurring.ts` y el PDF semanal. Hoy solo hay plantillas y vista previa |

## Siguiente: código sin dependencias, en este orden

1. **Correos automáticos** (se puede empezar antes de que verifique el dominio): `sendEmail()` con Resend, handlers `report_daily_internal`, `report_daily_client`, `report_weekly_client`, horarios en `recurring.ts`, PDF semanal con `@react-pdf/renderer`, registro en `reports`. Destinatarios desde la app (admins y reclutadores; contacto y hora de cada cliente).
2. **Calibrar la IA del CV:** alerta "Sin fechas de inicio y fin" en el prompt de `cv_score`, subir `PROMPT_VERSION` y recalificar.
3. **"Olvidé mi contraseña" en el portal del cliente** (hoy solo admins).
4. Con la API key de Fireflies (o la decisión de usar Teams): webhook de transcripción e `interview_analysis`.

Descartado el 29 oct: **importar vacantes desde Excel en la app**; ya se cargaron por SQL y las nuevas se crean con el levantamiento o "Subir descriptivo". Grupo Huerta y Chela Chupas se cargan por SQL cuando lleguen.

## Pendientes del usuario que siguen vigentes

1. **Probar en producción** `pendientes_revision.md` §12, §14 a §19. En §11 faltan un PDF escaneado y uno que no sea CV.
2. **Revisar CVs huérfanos:** candidatos con `cv_file_path` sin archivo en `storage.objects` (bucket `cvs`) después de vaciar el bucket.
3. **Llenar descriptivo y Evaluación IA** (Generar con IA) de cada vacante real; sin pesos, la carga masiva no califica.
4. Vercel: confirmar el cron en Settings → Cron Jobs y las variables `CRON_SECRET`, `ANTHROPIC_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_APP_URL=https://app.primehrinnovation.com.mx`.
5. En Supabase → Authentication → URL Configuration, que **Redirect URLs** tenga `https://app.primehrinnovation.com.mx/**` y `http://localhost:3000/**`.

**Cómo se entregan las queries:** el usuario pega en el SQL Editor de Supabase. Escribir el `.sql` en el scratchpad, re-ejecutable y con checklist o protecciones, probarlo dos veces con `boot()` de `scripts/rls-lite/harness.mjs` y darle la ruta completa. Si sale la advertencia de RLS por `supabase_migrations.schema_migrations`, es "Run without RLS". Supabase no deja borrar archivos de Storage por SQL. Leer el Excel (`excel/`) solo si el usuario lo pide. Preguntar antes de cargar o borrar datos.

## Avance estimado (23 nov, tarde): ~82 %

Sin Pandapé. Operación diaria ~95 %, portal ~90 %, tablero ~85 %, Outlook/Teams ~85 %, WhatsApp ~75 % (falta probar, aprobar 4 plantillas, abrir archivos, aviso al reclutador y agente de prefiltro), correos ~85 % (programados; falta probar y los destinatarios de cada cliente; "Olvidé mi contraseña" del portal), Psicotest ~65 % (envío y recordatorios listos; faltan `psych_parse`, acceso y PDF reales), IA ~40 %, Fireflies 0 %.

## Avance estimado (23 nov, mañana): ~76 %

## Avance estimado anterior (29 oct): ~65 %

Operación diaria ~95 %, portal ~90 %, tablero ~85 %, IA ~40 % (cv_score, profile_generation, cv_extract e intake_extract; faltan prefilter_reply, interview_analysis, psych_parse, doc_check, weekly_insights), Outlook/Teams ~60 % sin probar, correos ~20 %, WhatsApp ~5 %, Fireflies y Pandapé 0 %. Lo que más destraba: la junta del 30 oct.

## Contexto que sigue vigente

- **Visibilidad (0037, 2 dic):** cada postulante tiene un responsable y solo él y los admins lo ven; sin responsable, solo el admin. Hay que avisarle a Prime.
- **Los prompts viven en el código** (`src/lib/ai/prompts/`): se edita, se sube `PROMPT_VERSION` y se despliega.
- **El teléfono es la identidad:** un CV con un teléfono existente agrega una postulación a esa persona y solo llena sus datos vacíos.
- `applications.assigned_recruiter_id` es el responsable del postulante; el admin lo cambia en la ficha (`assignApplicationRecruiter`, `components/candidate/assigned-recruiter.tsx`).
- Base hospedada con los archivos manuales **01 a 18** aplicados.
- **Bloqueado por Prime:** lo de `junta.md`, Fireflies con API, número de WhatsApp y Meta, aviso de privacidad y consentimiento, PDF de Psicotest, CV reales, Excel histórico, logotipo, Grupo Huerta, Chela Chupas y `datos_errores.md`.

## 15 dic (noche): columnas de la derecha vacías en Candidatos

- Reporte de una reclutadora: ya no ve la columna con sus candidatos avanzados (entrevista con cliente, en espera de respuesta).
- Causa probable: `listPipeline` pedía `v_pipeline` sin paginar y PostgREST corta en `max_rows = 1000`. Como viene ordenado por etapa, se perdían justo las etapas avanzadas en cuanto alguien veía más de 1000 postulaciones activas. Afectaba también al Tablero y al reporte por correo (`loadPipeline` en `src/lib/email/reports.ts`).
- Arreglo: las dos lecturas piden por bloques de 1000 con `range()` y desempatan por `application_id`. No hace falta SQL.
- Revisado en producción (solo lectura): a ella no le falta nada. Tiene 30 activas (26 Nuevo, 4 Entrevista Prime), sus 5 vacantes siguen asignadas, y de 19 que llegaron a Entrevista Prime, 15 las descartó ella misma entre el 8 y el 15 dic. Lo más probable es que la columna Contactado empujó Entrevista Prime fuera de la pantalla y hay que desplazarse a la derecha. El arreglo de paginación se queda como prevención (no era su causa).
- Se agregaron flechas ← → arriba del Kanban (`kanban.tsx`) para recorrer las columnas; salen solo si el tablero no cabe y se apagan en cada extremo.
