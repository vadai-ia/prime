# Plan técnico · Sistema de reclutamiento Prime HR Innovation

Borrador v1 · 14 de septiembre de 2026 · VADAI
Fuentes: demo interactiva (`PropuestaPrime.jsx`) y propuesta VAD-COT-2026-PRM01.
Stack fijado: Next.js 16.3 (App Router, Turbopack), React 19, TypeScript, Tailwind 4, Supabase (Postgres, Auth, Storage, RLS), Vercel, API de Anthropic, Whaapy, Fireflies, Microsoft 365 (Outlook y Teams vía Microsoft Graph), Resend.

---

## 0. Cómo lo veo

**Lo que ya está resuelto.** La demo es la especificación funcional. El modelo clientes → perfiles → candidatos → etapas, las reglas de prefiltro, los pesos del CV, los mínimos psicométricos, los tres correos y los tres roles están definidos. Las tablas de la sección 3 salen casi 1:1 de ahí, y la lógica de `scoreCV`, `prefiltro` y `psicoFit` se porta tal cual a funciones puras con tests.

**Lo que la propuesta subestima o deja abierto.** Hay que resolverlo en la semana 0 y 1, no en la 6.

1. **Entrada de candidatos.** Pandape, Facebook y LinkedIn no exponen API de postulantes. Sin teléfono no hay agente de WhatsApp. Opciones: carga manual o masiva de CV (PDF) + teléfono + canal desde la app; importación CSV/Excel de Pandape; buzón de correo que reciba las notificaciones de Pandape con el CV adjunto. Recomendación MVP: carga desde la app (individual y masiva). Buzón de correo en fase 2.
2. **Primer contacto por WhatsApp.** El candidato nunca ha escrito al número de Prime, así que el primer mensaje tiene que ser un template aprobado por Meta (ventana de 24 h). La aprobación tarda días: mandar los templates en la semana 1. Lo mismo aplica a recordatorios de psicométrico y de documentos cuando pasan más de 24 h sin respuesta.
3. **Quién es "Vale".** Whaapy trae su propio agente de IA (colme-2) con tools y MCP. Dos formas de armarlo:
   - **A. Orquestación propia.** Whaapy es transporte. Cada `message.received` llega a nuestro webhook, cargamos el estado de la conversación, llamamos a Claude con las reglas del perfil y contestamos por la API de Whaapy.
   - **B. Agente nativo de Whaapy + MCP nuestro.** Whaapy conversa y consulta o escribe en nuestra base vía un servidor MCP (`/api/mcp`).
   - **Recomendación: A para el MVP.** El prefiltro es una máquina de estados atada a las reglas del perfil y a nuestra base; cada respuesta se guarda contra un criterio; el mismo motor sirve para agenda, psicométrico y documentos; y se prueba sin WhatsApp. B queda como evolución si Prime quiere que Vale también resuelva preguntas libres. En cualquier caso la IA nativa de Whaapy debe estar apagada en ese número (o pausada por conversación) para que no contesten dos agentes.
4. **Psicotest no tiene API pública conocida.** Flujo realista: el reclutador crea la evaluación en el panel de Psicotest y pega el enlace en el sistema; el agente lo envía; el PDF de resultados se sube a mano (o llega por correo) y Claude lo lee. Confirmar con Prime si Psicotest ofrece API o exportación.
5. **Videollamada y Fireflies.** Prime contrata Microsoft 365 Empresa Básico para esto (§12.19; sus correos siguen en cPanel): las entrevistas son reuniones de **Teams** creadas en el calendario de **Outlook** del reclutador vía Microsoft Graph (decisión del 19 oct 2026; sustituye a Google Calendar y Meet). Fireflies se invita al evento y entra a la reunión de Teams. Zoom y Meet: fuera del MVP.
6. **Datos personales (LFPDPPP).** INE, CURP, RFC, NSS y domicilio son datos sensibles: buckets privados, URLs firmadas de corta vida, RLS estricto, aviso de privacidad en el primer mensaje del agente, bitácora de quién abre qué y política de borrado de descartados. Es requisito, no extra.
7. **Edad y sexo como criterios de descarte automático** son legalmente delicados (discriminación laboral, LFT art. 3 y 133). El sistema debe permitir configurarlos como alerta y no como bloqueo, y registrar quién decide. Hablarlo con Prime antes de programar reglas duras.
8. **Diez semanas son viables** si las integraciones riesgosas (template de Meta, webhook de Whaapy, Teams + Fireflies) se prueban como spikes en la semana 1.

---

## 1. Arquitectura

```
Pandape / Facebook / LinkedIn ──(carga manual · CSV · correo)──▶ Next.js 16 en Vercel
                                                                    │
Whaapy (WhatsApp)  ◀── webhooks + REST ─────────────────────────────┤──▶ Supabase: Postgres + Auth + Storage
Fireflies          ◀── webhook + GraphQL ───────────────────────────┤──▶ Anthropic API (Claude Opus 5.5)
Microsoft Graph    ◀── Entra ID + REST (Outlook, Teams) ────────────┤──▶ Resend (correo saliente)
Vercel Cron        ── /api/cron/tick diario 8:00 ──────────────────┘
```

Principios:

- Toda lectura y escritura de la app pasa por Supabase con RLS activo y la sesión del usuario. El service role se usa solo en webhooks, cron y jobs.
- Server Components para leer; Server Actions para mutar. Cada action verifica sesión y rol antes de tocar datos (los actions son endpoints POST públicos).
- Integraciones externas entran por webhooks idempotentes (`webhook_events`) y salen por tareas programadas (`scheduled_tasks`) que ejecuta un cron. Nada de lógica de negocio dentro del handler del webhook: el handler valida firma, guarda el evento y encola.
- IA = funciones con entrada y salida tipadas (zod), prompts versionados en el repo y registro en `ai_runs` (tokens, costo, latencia).
- Lógica de dominio (`scoreCV`, `prefiltro`, `psicoFit`, transiciones de etapa) en `src/lib/domain/` como funciones puras con tests. Es lo que ya existe en la demo.

Decisiones de Next 16 que aplican aquí:

- `proxy.ts` (antes `middleware.ts`) solo para redirecciones optimistas por sesión y rol. La autorización real vive en el DAL.
- `cacheComponents` apagado en el MVP: todas las vistas son por usuario y cambian a cada minuto. Se puede activar después para el portal.
- `after()` de `next/server` para trabajo posterior a la respuesta (por ejemplo el debounce de mensajes de WhatsApp).
- `@supabase/ssr` con `cookies()` asíncrono; un cliente por contexto (`server`, `client`, `admin`).

---

## 2. Roles y seguridad

### 2.1 Roles

| Rol | Quién | Ve | Hace |
|---|---|---|---|
| `admin` | Andrea Lugo y dirección de Prime | Todo, incluida inteligencia interna, clientes, candidatos inactivos y lista negra | Alta de usuarios y clientes, crear vacantes, asignar reclutadores a cada vacante, exportar, y todas las acciones del reclutador |
| `recruiter` | Reclutadores de Prime | Solo las vacantes que un admin le asignó, los clientes de esas vacantes y todos los candidatos de esas vacantes. Tablero, entrevistas y reportes salen de ese mismo universo (sin BI) | Avanzar/descartar, agendar, enviar psicométrico, validar documentos, enviar al cliente, capturar levantamientos y candidatos en sus vacantes. No exporta ni se asigna solo |
| `client` | Contacto de cada empresa cliente | Portal: sus vacantes, candidatos que ya pasaron entrevista Prime, reporte semanal | Vo.Bo. o "no continuar" en etapa entrevista cliente |

### 2.2 Implementación

- **Supabase Auth.** Los tres roles entran con correo y contraseña. Sin registro público: todas las cuentas las crea un admin desde Configuración, con contraseña temporal (sin correo) o por invitación por correo. Decisión del 16 sep 2026: se descartó el magic link para el cliente.
- **Contraseña olvidada** (decisión del 26 oct 2026). Si el login falla, el mensaje depende del correo: si no existe, "No hay una cuenta con ese correo"; si es de un admin, aparece "Olvidé mi contraseña" y Supabase le manda el enlace de recuperación (entra por `/auth/confirmar`, que canjea el token solo con el botón (POST) para que los escáneres de correo como Safe Links no lo gasten, y de ahí a `/cuenta/password`); si es de un reclutador o un cliente, "Pide a un administrador que te pase o te reinicie tu contraseña". El admin restablece la de reclutadores y clientes desde Configuración → Usuarios → Ver con una temporal (las contraseñas no se pueden ver: están cifradas); la de otro admin no. En la misma ficha cambia el rol de reclutadores y clientes (nunca el de otro admin ni el propio); al dejar de ser reclutador, la base lo saca de sus vacantes y deja de ver sus candidatos. Cada quien cambia la suya en Mi cuenta. El login lee el rol del correo con service role (`src/actions/auth.ts`). Revelar si un correo tiene cuenta es aceptado por Prime: es un sistema interno.
- **Rol y `client_id` en `app_metadata`** del usuario (solo se escribe con service role). Viajan en el JWT y las políticas RLS los leen con helpers SQL: `app.role()`, `app.client_id()`, `app.is_staff()`. Tabla `users` espejo para nombre, avatar y joins, creada por trigger en `auth.users`.
- **Next:** `proxy.ts` redirige sin sesión a `/login` y a los `client` a `/portal`. `src/lib/dal.ts` expone `verifySession()` y `requireRole()` con `React.cache`; los usan layouts, páginas y actions.
- **Decisiones del cliente** (Vo.Bo., no continuar) van por función SQL `client_decide_application(application_id, decision)` `SECURITY DEFINER` que valida rol, `client_id` y etapa. El cliente nunca hace `UPDATE` directo sobre `applications`.
- **Storage:** todos los buckets privados; acceso por URL firmada de 60 s generada en el servidor tras verificar rol. El cliente no descarga documentos del expediente ni el PDF psicométrico (por confirmar con Prime).
- **Auditoría:** `application_stage_events` para cada cambio de etapa, `audit_log` para lecturas de documentos y descargas, y `job_profile_assignment_events` para cada cambio de asignación de reclutadores.
- **Asignación por vacante** (junta del 11 sep 2026). Prime trabaja unas 100 vacantes de 25 clientes con 5 reclutadores que rotan seguido. Un admin marca en el perfil qué reclutadores lo trabajan (checklist, RPC `set_profile_recruiters`) y lo cambia cuando quiera; el reclutador nunca se asigna solo. La visibilidad se hace cumplir en la base: los helpers `app.assigned_profile_ids()`, `app.assigned_client_ids()`, `app.can_access_profile()`, `app.can_access_client()`, `app.can_access_application()` y `app.can_access_candidate()` leen la tabla de asignaciones (no el JWT), así que un cambio aplica en la siguiente consulta, sin volver a entrar. Toda tabla nueva que cuelgue de una vacante o de un candidato usa esos helpers.
- **Un responsable por postulante** (decisión del 2 dic 2026, migración 0037; sustituye a "la vacante es la unidad" del 27 oct, 0029). Una vacante puede tener varios reclutadores, pero cada postulación tiene un responsable (`applications.assigned_recruiter_id`) y solo él y los admins la ven; dos reclutadores de la misma vacante no ven los postulantes del otro. Al responsable lo elige **solo un admin** (select en la ficha y en el alta), entre quienes trabajan la vacante; si un reclutador da de alta a alguien, queda él. Sin reparto automático: lo que entra sin responsable (WhatsApp, sugeridos, alta de un admin que no eligió) solo lo ve el admin hasta que lo asigne. **Única excepción** (7 dic 2026, §12.32): los contactos de Facebook (tag `fb` en Whaapy) cuya frase inicial está asociada a una vacante, o que traen un tag de Whaapy asociado a una vacante (`ventas telasist`, 8 dic, 0039) y no tienen reclutador, entran con responsable parejo entre quienes la trabajan. Quitar a un reclutador de una vacante o desactivarlo deja sin responsable a sus postulantes en proceso. Una vacante sin reclutadores solo la ve el admin. Los avisos de un candidato llegan a los admins y a su responsable. Detalle en §12.31.
- **Permisos solo de admin:** exportar o descargar bases (Excel, PDF), ver la base de candidatos inactivos y ver la lista negra. `app.has_permission()` en SQL y `src/lib/auth/permissions.ts` (`can`, `requirePermission`, `assertPermission`) en la app; los módulos que vengan consultan ahí. `log_audit('export')` rechaza a quien no sea admin.

### 2.3 Matriz RLS (resumen)

"Asignado" = la vacante está en `job_profile_assignments` para ese reclutador. "Suyo" = la postulación tiene `assigned_recruiter_id` = el reclutador **y** la vacante sigue asignada a él. Vigente desde las migraciones 0014 y 0015; sustituye la regla original de que el reclutador veía todo.

| Tabla | admin | recruiter | client |
|---|---|---|---|
| `clients` | CRUD | R (solo clientes con una vacante asignada) | R (solo el propio) |
| `job_intakes` | CRUD | CRU (los que capturó o los de sus vacantes) | — |
| `job_profiles` | CRUD | RU (asignadas). Crear vacantes es de admin | R (propios) |
| `job_profile_ai_configs` | CRUD | CRU (vacantes asignadas) | — |
| `job_profile_assignments` | CRUD (checklist vía `set_profile_recruiters`) | R (solo sus propias filas) | — |
| `job_profile_assignment_events` | R (escribe el trigger) | — | — |
| `candidates` | CRUD | CRU (suyos; crea, y lo ve en cuanto lo postula). Borrar es de admin | R vía `applications` visibles |
| `applications` | CRUD | CRU (suyas; alta solo en vacantes asignadas, y queda él de responsable) | R (propias con etapa ≥ `psychometric`); decisión vía RPC |
| `application_stage_events`, `prefilter_answers` | CRUD | CR (de postulaciones suyas) | R (de applications visibles) |
| `wa_conversations`, `wa_messages` | CRUD | CRU (de candidatos suyos) | — |
| `wa_templates` | CRUD | R | — |
| `interviews` | CRUD | CRUD (de postulaciones suyas) | R (visibles) |
| `interview_transcripts` | R | R (de postulaciones suyas) | — |
| `psychometric_tests` | CRUD | CRUD (de postulaciones suyas) | R (visibles, sin archivo) |
| `candidate_documents` | CRUD | CRUD (de candidatos suyos) | R solo estado, sin archivo |
| `placement_followups` | CRUD | CRUD (de postulaciones suyas) | R (visibles) |
| `import_batches` | CRUD | CRUD (vacantes asignadas) | — |
| `report_runs` | R | R (clientes de sus vacantes; el diario interno es de admin) | R (propios) |
| `ai_insights` | R | — | — |
| `ai_runs`, `webhook_events`, `scheduled_tasks`, `audit_log` | R | — | — (escribe solo service role) |
| `users` | CRUD | R (staff y contactos de sus clientes) | R (self) |
| `notifications` | R/U propias | R/U propias | R/U propias |

Permisos que no dependen de la asignación (`app.has_permission`, `src/lib/auth/permissions.ts`), todos solo de admin: `manage_assignments`, `export`, `view_inactive_candidates`, `view_blacklist`.

Las vistas `v_pipeline` y `v_bi_*` son `security_invoker` y heredan lo anterior: el tablero, el kanban y los reportes de un reclutador salen solo de sus candidatos. `v_portal_*` son `security definer` y filtran por `app.client_id()` o `app.can_access_application()`.

---

## 3. Modelo de datos

Convenciones: identificadores en inglés `snake_case` (evita acentos y ñ en tipos generados y en libs), etiquetas en español en la UI. `id uuid primary key default gen_random_uuid()`, `created_at` y `updated_at timestamptz` con trigger. Fechas en `timestamptz`; la zona de negocio es `America/Mexico_City`.

### 3.1 Enums

```sql
user_role          admin | recruiter | client
profile_status     intake | active | paused | closed
application_stage  new | prefilter | cv_review | prime_interview | psychometric | documents | client_interview | hired | discarded
source_channel     pandape | facebook | linkedin | prime_pool | referral | other
prefilter_status   pending | in_progress | passed | failed | exception
interview_type     prime | client
interview_status   scheduled | confirmed | completed | no_show | cancelled | recorded | transcribed | analyzed
psych_status       pending | sent | completed | parsed | failed
psych_verdict      fit | fit_with_reservations | not_recommended
doc_status         pending | received | in_review | validated | rejected
wa_direction       inbound | outbound
wa_flow            prefilter | scheduling | psychometric | documents | reminder | manual
actor_type         agent | recruiter | client | system
task_status        pending | running | done | failed | cancelled
assignment_action  assigned | unassigned
assignment_source  manual | user_deactivated | role_changed
```

Mapa de etapas contra la demo: `nuevo→new`, `prefiltro→prefilter`, `cv→cv_review`, `entrevista_prime→prime_interview`, `psico→psychometric`, `expediente→documents`, `entrevista_cliente→client_interview`, `contratado→hired`, `descartado→discarded`.

### 3.2 Identidad

```
users                       -- espejo de auth.users
  id (= auth.users.id), email, full_name, role user_role, client_id → clients (null si staff),
  phone, avatar_url, is_active bool, last_seen_at
```

### 3.3 Clientes y perfiles de puesto

```
clients
  id, name, industry, address, city, contact_name, contact_title, contact_email, contact_phone,
  client_since date, daily_report_time time, weekly_report_dow smallint, weekly_report_time time,
  portal_enabled bool, is_active bool

job_intakes                 -- levantamiento (secciones I–VI del Excel), se conserva para auditoría y regeneración
  id, client_id → clients (null hasta alta), profile_id → job_profiles (null hasta generar),
  form jsonb, status (draft | generated), created_by → users

job_profiles                -- descriptivo de puesto (D.P.)
  id, client_id → clients, intake_id → job_intakes, title, status profile_status, openings int,
  unit, work_zone, objective, reports_to, prepared_by → users, prepared_at date,
  specs jsonb            -- {age, sex, marital_status, children, residence}
  requirements jsonb     -- {education, experience, knowledge, languages, systems}
  activities text[],
  conditions jsonb       -- {salary, benefits, schedule, modality, travel, staff_in_charge, tools}
  relations jsonb        -- [{with, purpose}]
  competencies jsonb     -- {functional:[{name,level}], leadership:[{name,level}], labor:[string]}
  selection_process text[], posting_text text, published_channels source_channel[]

job_profile_assignments     -- qué reclutadores trabajan cada vacante (N:M). Solo admin escribe.
  profile_id → job_profiles, recruiter_id → users (rol recruiter, activo), PK (profile_id, recruiter_id),
  assigned_by → users, assigned_at (turn_seq y last_candidate_at quedan sin uso desde 0029)

job_profile_assignment_events   -- historial: quién asignó o quitó a quién y cuándo (lo escribe un trigger)
  id, profile_id, recruiter_id, action assignment_action, source assignment_source,
  actor_user_id → users (null = sistema), created_at

job_profile_ai_configs      -- 1:1 con job_profiles; lo que usa la IA. Versionado.
  profile_id PK → job_profiles, version int,
  age_min, age_max, age_is_blocking bool, commute_max_min, experience_min_months,
  salary_expectation_max numeric, schedule_text, requires_saturdays bool, education_min,
  cv_weights jsonb       -- [{key, label, weight}]  (suma 100)
  cv_threshold int,
  prefilter_questions jsonb  -- [{order, key, text, rule_key, answer_type}]
  psych_minimums jsonb   -- [{scale, min}]
  psych_blocking jsonb   -- [{scale, min}]  (por ejemplo tolerancia a la presión en Cobranza)
  generated_by_ai bool, generated_at, prompt_version
```

### 3.4 Candidatos

Se separa la **persona** (`candidates`) de la **postulación** (`applications`). Un candidato puede aplicar a varias vacantes, ir a la bolsa de Prime y reutilizar sus documentos. La etapa vive en la postulación.

```
candidates
  id, full_name, first_name, phone_e164 unique, email, birth_date, age_reported int, gender,
  zone, municipality, education_level, cv_file_path, cv_text, cv_summary,
  privacy_consent_at, privacy_consent_via, whaapy_contact_id, in_prime_pool bool, notes

applications
  id, candidate_id → candidates, profile_id → job_profiles, unique(candidate_id, profile_id)
  stage application_stage, stage_changed_at, source_channel, applied_at,
  assigned_recruiter_id → users, assigned_at,        -- responsable del postulante: decide quién lo ve (0037, §12.31)
  commute_minutes int, experience_months int, salary_expectation numeric, available bool, availability_notes,
  prefilter_status, prefilter_result jsonb,           -- [{criterion, answer, ok, required}]
  cv_score int, cv_score_breakdown jsonb, cv_score_version int, cv_scored_at, cv_ai_rationale,
  ai_note text,                                       -- la "Nota de la IA" de la ficha
  discard_reason, discarded_by actor_type, discarded_at,
  hired_at, agreed_salary, confirmation_sheet_path, confirmation_signed_at

application_stage_events    -- línea de tiempo y BI de tiempos por etapa
  id, application_id, from_stage, to_stage, actor_type, actor_user_id → users, reason, created_at

prefilter_answers           -- una fila por pregunta; alimenta "motivos de descarte"
  id, application_id, question_key, question_text, answer_raw, answer_parsed jsonb,
  passes bool, rule_snapshot jsonb, answered_at
```

### 3.5 WhatsApp

```
wa_conversations
  id, candidate_id, application_id (null si es conversación general), phone_e164,
  whaapy_conversation_id, flow wa_flow, flow_state jsonb,   -- {question_index, awaiting, retries}
  status (open | closed_success | closed_rule | handoff | expired),
  ai_paused bool, paused_by → users, last_inbound_at, last_outbound_at, window_expires_at

wa_messages
  id, conversation_id, direction wa_direction, whaapy_message_id, wamid,
  type (text | image | document | audio | template | interactive), body, interactive_payload jsonb,
  media_path, media_mime, status (queued | sent | delivered | read | failed), error,
  sent_by actor_type, sent_by_user_id → users, ai_run_id → ai_runs, created_at

wa_templates                -- catálogo de templates aprobados por Meta
  id, name, language, purpose (first_contact | interview_confirm | psych_link | docs_request | reminder | courtesy_close),
  variables jsonb, meta_status, is_active bool
```

### 3.6 Entrevistas

```
interviews
  id, application_id, type interview_type, status interview_status,
  scheduled_at timestamptz, duration_min, platform (teams | meet | zoom), meeting_url,
  calendar_event_id (id del evento de Outlook), calendar_owner_id → users, interviewer_user_id → users, client_interviewer_name,
  fireflies_meeting_id, summary, score int, findings jsonb,   -- [{criterion, ok, evidence, quote, at}]
  analyzed_at, analysis_version, ai_run_id → ai_runs

interview_transcripts       -- separada para que el cliente no la lea
  interview_id PK → interviews, fireflies_transcript_id, language, text, sentences jsonb, duration_sec, received_at
```

### 3.7 Psicométrico

```
psychometric_tests
  id, application_id, provider (psicotest), test_link, sent_at, reminder_sent_at, due_at, completed_at,
  report_file_path, status psych_status,
  parsed jsonb,          -- {iq, iq_level, coleibor:[{scale,score}], cibain_high[], cibain_low[], inceval:{trust,honesty,ethics}, cacter, ciesman_low[]}
  fit_rows jsonb, fit_pct int, verdict psych_verdict, parsed_at, ai_run_id → ai_runs
```

### 3.8 Expediente

```
document_types              -- semilla con los 10 documentos de la demo
  key PK, label, required bool, sort_order, accepts text[] (image | pdf), validation_hints

candidate_documents         -- pertenece a la persona; application_id da contexto
  id, candidate_id, application_id, document_type_key → document_types,
  file_path, mime, size_bytes, status doc_status, received_via (whatsapp | upload),
  ai_check jsonb,        -- {legible, name_matches, extracted:{curp, rfc, nss, address}, issues[]}
  rejected_reason, validated_by → users, validated_at, ai_run_id → ai_runs
```

### 3.9 Reportes e inteligencia

```
report_runs
  id, type (daily_internal | daily_client | weekly_client), client_id, period_start, period_end,
  recipients text[], subject, html_path, pdf_path, sent_at, status, error, resend_message_id

ai_insights                 -- áreas de mejora generadas cada lunes
  id, client_id (null = global), week_start date, items jsonb, ai_run_id → ai_runs
```

### 3.10 Sistema

```
ai_runs                     -- observabilidad y costo de cada llamada a Claude
  id, kind (profile_generation | cv_score | prefilter_reply | interview_analysis | psych_parse | doc_check | weekly_insights),
  entity_type, entity_id, model, prompt_version, effort, input_tokens, output_tokens,
  cache_read_tokens, cost_usd, latency_ms, status, error, output jsonb, created_at

webhook_events              -- idempotencia y replay
  id, source (whaapy | fireflies | resend | google | microsoft), event_type, external_id unique, payload jsonb,
  received_at, processed_at, error, attempts

scheduled_tasks             -- cola simple sobre Postgres
  id, type, payload jsonb, run_at, status task_status, attempts, max_attempts, locked_at, locked_by,
  last_error, created_at, finished_at
  índice (status, run_at)

user_integrations           -- tokens OAuth cifrados (Outlook de cada reclutador, §4.4 opción B)
  id, user_id → users, provider (google | microsoft), access_token_enc, refresh_token_enc, expires_at, scopes text[], account_email

audit_log
  id, user_id, action (view_document | download_document | view_psych_report | export), entity_type, entity_id, ip, created_at
```

### 3.11 Vistas

- `v_pipeline`: application + candidate + profile + client + `cv_score` + conteo de documentos + veredicto psicométrico + score de entrevista + días en etapa + reclutador asignado. Es lo que pintan el kanban, la lista y el tablero.
- `v_portal_applications`: subconjunto de `v_pipeline` filtrado por `app.client_id()` y etapa ≥ `psychometric`, sin columnas internas.
- `v_bi_funnel`, `v_bi_channel`, `v_bi_stage_durations`, `v_bi_discard_reasons`: agregados para reportes e inteligencia interna, calculados desde `application_stage_events` y `prefilter_answers`.

### 3.12 Storage (buckets privados)

| Bucket | Contenido | Quién lee |
|---|---|---|
| `cvs` | CV en PDF | staff |
| `documents` | INE, CURP, RFC, NSS, domicilio, acta, estudios, cartas, hoja de confirmación | staff; URL firmada 60 s; se registra en `audit_log` |
| `psychometrics` | PDF de Psicotest | staff |
| `wa-media` | Media entrante sin clasificar (antes de asignarse a un documento) | staff |
| `reports` | HTML y PDF de reportes enviados | staff y cliente propio |

Rutas: `{bucket}/{candidate_id}/{document_type_key}/{uuid}.{ext}`.

---

## 4. Integraciones

El detalle operativo de cada servicio, llave, tarea de IA y tarea de la cola está en `tasks.md`.

### 4.1 Whaapy (WhatsApp Business API)

- Base `https://api.whaapy.com`, `Authorization: Bearer wha_…`.
- **Enviar texto:** `POST /messages/v1` con `{to, content}`. Solo funciona dentro de la ventana de 24 h desde el último mensaje del candidato; fuera de ella responde error `131047` y hay que mandar template.
- **Template:** `POST /messages/v1` con `type: "template"`, `template.name`, `template.language: "es_MX"`, `components[].parameters`. Se usa para primer contacto, recordatorios y cierres.
- **Botones:** `type: "interactive"` con hasta 3 botones `reply` (`id` regresa en el webhook). Útil para "Sí / No" y para elegir horario de entrevista sin texto libre.
- **Webhooks:** se dan de alta en el panel de Whaapy (o `POST /user-webhooks`) hacia `https://app.primehrinnovation.com.mx/api/webhooks/whaapy` con los 5 eventos `message.*` y `conversation.created`, `reopened`, `assigned`, `unassigned` y `closed` (no hay `conversation.handoff`: la toma humana es `conversation.assigned`). Firma HMAC-SHA256 en `X-Webhook-Signature` con el `secret` que devuelve al crear el webhook (se ve una sola vez). `X-Webhook-ID` es el id del webhook, no del aviso: la idempotencia va por el id del mensaje (`webhook_events.external_id` = `evento:id`). Whaapy reintenta 3 veces y apaga el webhook tras 10 fallos seguidos. El `message.sent` de la IA de Whaapy llega incompleto (solo `message_id`, `conversation_id` y `status`, sin `content` ni `sent_by_ai`; visto el 13 nov 2026): el webhook lo completa con `GET /conversations/v1/{id}/messages` y, si no puede, lo trata como de la IA (no pausa a Vale).
- **Media entrante:** el webhook trae `media_url` con token de 24 h. Descargar de inmediato a Storage y guardar el path; nunca guardar la URL.
- **Límites:** imagen 5 MB, documento 100 MB.
- **Convivencia con humanos:** IA nativa de Whaapy apagada para el número (o pausada por conversación vía la API de control). Cuando un reclutador contesta desde el inbox de Whaapy, nuestro orquestador pausa la conversación (`wa_conversations.ai_paused`) al detectar un `message.sent` que no originó nuestra API, o un `conversation.handoff`.
- **Leer:** `GET /conversations/v1/by-phone/{tel}` y `GET /conversations/v1/{id}/messages` (100 por página, más recientes primero); plantillas aprobadas en `GET /templates/v1`.
- **Batching:** al recibir `message.received`, esperar 6 a 8 s con `after()` y contestar solo si no llegó otro mensaje después (`last_inbound_at`).
- **Templates que hay que crear y mandar a aprobación (semana 1):** `prime_primer_contacto`, `prime_confirmacion_entrevista`, `prime_enlace_psicometrico`, `prime_recordatorio`, `prime_solicitud_documentos`, `prime_cierre_cortes`. Variables: nombre, vacante, fecha/hora, enlace.

### 4.2 API de Anthropic (Claude)

- SDK `@anthropic-ai/sdk`. Modelo por defecto `claude-opus-5-5` (desde el 19 oct 2026; antes `claude-opus-5`, misma familia y más barato); thinking adaptativo (siempre encendido en este modelo); `output_config.effort` como palanca de costo: `low` o `medium` para respuestas de WhatsApp y verificación de documentos, `high` para análisis de entrevista, generación de perfil e insights semanales. Streaming para salidas largas (perfil, insights).
- **Salidas estructuradas** con `client.messages.parse()` + esquemas zod. Cada tarea de IA tiene su esquema: perfil generado, score de CV con desglose y razonamiento, hallazgos de entrevista con cita y marca de tiempo, parse de Psicotest, verificación de documento.
- **PDF e imágenes:** CV y PDF de Psicotest se mandan como bloques `document` en base64 (Claude los lee directo, sin extracción de texto previa; límite 32 MB por request). INE y comprobantes como bloques `image`.
- **Prompt caching:** el system prompt y el perfil de puesto (D.P. + config de IA) van primero con `cache_control`; lo variable (candidato, transcripción, mensaje) al final. Un prefiltro de 10 turnos reutiliza el mismo prefijo.
- `fallbacks: "default"` activado para manejar `stop_reason: "refusal"` sin tumbar el flujo.
- Todo se registra en `ai_runs`. Prompts en `src/lib/ai/prompts/*.ts` con `PROMPT_VERSION`.

Costo estimado con Opus 5 (orden de magnitud, tarifas de lista; Opus 5.5 cuesta 20 % menos por token):

| Tarea | Tokens aprox. (entrada / salida) | USD aprox. |
|---|---|---|
| Prefiltro por WhatsApp, 7 a 10 turnos con caché | 25k / 2k | 0.17 |
| Score de CV (PDF de 2 páginas) | 8k / 1k | 0.07 |
| Análisis de entrevista de 30 min | 15k / 3k | 0.15 |
| Lectura de PDF de Psicotest (~15 páginas) | 30k / 2k | 0.20 |
| Verificación de 10 documentos | 20k / 2k | 0.15 |
| Candidato que llega a expediente | | ≈ 0.75 |
| Candidato descartado en prefiltro | | ≈ 0.10 a 0.20 |

Con el volumen de Telasist (unos 130 postulantes al mes, 10 que llegan a expediente) el consumo ronda 30 a 50 USD al mes. Si Prime quiere bajarlo, la primera palanca es `effort`, no cambiar de modelo.

### 4.3 Fireflies

- GraphQL en `https://api.fireflies.ai/graphql`, `Authorization: Bearer <API key>` de la cuenta de Prime.
- **Que se una a la llamada:** Fireflies entra a reuniones de Teams igual que a Meet. Invitar `fred@fireflies.ai` al evento de Outlook (auto-join) o mutation `addToLiveMeeting(meeting_link)` al momento de la cita. Recomendación: invitación en el evento, con `addToLiveMeeting` como respaldo si no se unió.
- **Webhook** de transcripción completada configurado en la cuenta de Fireflies hacia `/api/webhooks/fireflies` con `meetingId`. Luego query `transcript(id)` → `sentences {speaker_name, text, start_time}` y `summary` → `interview_transcripts` → tarea `interview_analyze`.
- **Sala de espera de Teams:** el bot de Fireflies y el candidato son externos a la organización de Prime. Si la política de Teams los manda a la sala de espera, el reclutador tiene que admitirlos; conviene que la reunión deje entrar sin espera (`lobbyBypassSettings`) o ajustar la política de reuniones en el centro de administración de Teams. También tiene que estar permitido que usuarios anónimos se unan a reuniones.
- **Alternativa sin Fireflies:** Teams transcribe solo y Graph expone la transcripción (`/onlineMeetings/{id}/transcripts`, permiso `OnlineMeetingTranscript.Read.All`). Si la licencia de Prime lo incluye y se puede activar al crear la reunión, se ahorra Fireflies. Se decide con el spike de la semana 1.
- Verificar en semana 1: firma del webhook (Fireflies admite secret), idioma español en la cuenta, cómo empatar `meetingId` con nuestra `interviews.meeting_url` (por título del evento o por `fireflies_meeting_id` guardado al agendar).

### 4.4 Microsoft 365: Outlook y Teams (Microsoft Graph)

Decisión del 19 oct 2026: Prime usa Outlook (clásico y nuevo) y Teams. Da igual qué Outlook use cada quien: los dos leen el mismo buzón de Exchange Online. Requisito: que cada reclutador tenga un buzón en Microsoft 365, no en un Exchange propio ni en POP/IMAP. **Corrección del 30 oct 2026:** Prime no tenía Microsoft 365; ver §12.19.

- **Registro de la app** en Microsoft Entra ID (lo hace el admin de Microsoft 365 de Prime): una app de un solo inquilino con secreto de cliente. Variables `MICROSOFT_TENANT_ID`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`. El secreto vence (máximo 24 meses): anotar la fecha para renovarlo.
- **Conexión elegida (20 oct 2026): opción B, cada reclutador conecta su cuenta.** OAuth delegado con PKCE (`openid email offline_access User.Read Calendars.ReadWrite`) desde **Mi cuenta → Conectar Outlook** (`/api/integrations/microsoft/connect` y `/callback`). Tokens cifrados con AES-256-GCM (`src/lib/crypto.ts`, `ENCRYPTION_KEY`) en `user_integrations` con `provider = 'microsoft'`; la fila la escribe el propio usuario (RLS "cada quien la suya"). El token se refresca solo; si Microsoft lo revoca, la app pide reconectar. Quien no conecte sigue pegando el enlace de Teams a mano.
- **Service role para tokens:** leer y refrescar el token del dueño del calendario (`interviews.calendar_owner_id`) se hace con service role en `src/lib/integrations/microsoft-graph.ts`, porque quien mueve o cancela puede ser otra persona (un admin). Solo toca `user_integrations`, nunca datos de candidatos.
- **Lo que pone Prime:** registrar la app en su Entra ID (permisos delegados, URI de redirección `https://<dominio>/api/integrations/microsoft/callback` y `http://localhost:3000/...` para pruebas) y dar el **consentimiento del administrador** una vez; si no, a cada reclutador le sale "Se necesita aprobación del administrador". Cada reclutador necesita licencia con Teams y buzón de Exchange Online.
- *Opción A (descartada por ahora):* permiso de aplicación con client credentials, acotado con RBAC for Applications a un grupo. Nadie conecta nada, pero pide más trabajo al admin de Prime. El código de Graph cambiaría solo en cómo se obtiene el token.
- **Crear:** `POST /me/events` con el token de quien agenda con `isOnlineMeeting: true` y `onlineMeetingProvider: "teamsForBusiness"` → `onlineMeeting.joinUrl` = `meeting_url`, `id` = `calendar_event_id`. Invitados: candidato (si tiene correo) y `fred@fireflies.ai`. Exchange manda la invitación desde el buzón del reclutador. Sin correo del candidato, el enlace le llega por WhatsApp (template `prime_confirmacion_entrevista`).
- **Mover:** `PATCH /me/events/{id}` con el token del dueño del calendario; si el evento ya no existe (se canceló), se crea otro. **Cancelar:** `POST /me/events/{id}/cancel` (manda el aviso a los invitados). `transactionId` = id de la entrevista para que un reintento no duplique el evento.
- **Sin Outlook conectado** el enlace se pega a mano. Si Outlook falla, el reclutador puede desconectarlo en Mi cuenta y agendar a mano.
- **Correos automáticos (opcional):** podrían salir de un buzón de Prime con `Mail.Send` en lugar de Resend; se decide con Prime (§4.5).
- Zoom y Google Meet: fuera del MVP.

### 4.5 Resend (correo)

- Dominio de Prime verificado (SPF, DKIM, DMARC), de preferencia en un subdominio (`notificaciones.…`). Plantillas como componentes de React con estilos en línea en `src/lib/email/templates.tsx` (sin `react-email`); los datos salen de funciones puras en `src/lib/email/data.ts`. La vista previa vive en Reportes → "Vista previa de correos" desde el 25 sep 2026; al conectar Resend se mandan las mismas plantillas con `renderToStaticMarkup`. El resumen interno llega completo a los admins y a cada reclutador solo con lo suyo.
- Tres correos: resumen diario interno, candidatos que avanzaron (por cliente), reporte semanal (por cliente) con PDF adjunto generado con `@react-pdf/renderer` y guardado en `reports`.
- Fase 2: buzón entrante `candidatos@…` para las notificaciones de Pandape con CV adjunto (Resend Inbound o Postmark) → crea `candidates` + `applications` en etapa `new`.

### 4.6 Psicotest

- Sin API. Enlace pegado a mano por el reclutador; PDF subido a mano o recibido por correo; lectura con Claude. Si Prime confirma que existe API o exportación, se agrega en fase 3.

### 4.7 Cron y cola de tareas

- Vercel Cron `* * * * *` → `GET /api/cron/tick` protegido con `CRON_SECRET`. Toma hasta N tareas de `scheduled_tasks` con `run_at <= now()` usando `FOR UPDATE SKIP LOCKED`, las ejecuta y reintenta con backoff (`attempts`, `run_at = now() + 2^attempts min`).
- Vercel Cron `0 * * * *` → `GET /api/cron/schedule-reports` agenda los correos diarios y semanales según `clients.daily_report_time` y `weekly_report_dow` en `America/Mexico_City`.
- Tipos de tarea: `wa_send`, `wa_first_contact`, `wa_reminder`, `interview_confirm`, `cv_score`, `interview_analyze`, `psych_parse`, `doc_check`, `report_daily_internal`, `report_daily_client`, `report_weekly_client`, `weekly_insights`, `fireflies_fetch_transcript`.
- Cada tarea corre en menos de 60 s (límite de una función de Vercel con Fluid Compute es mayor, pero conviene diseñar así). Si más adelante hacen falta flujos durables con esperas largas, Inngest o Trigger.dev se conectan sin cambiar el modelo.

---

## 5. Estructura del proyecto

```
src/
  proxy.ts                          # redirecciones optimistas por sesión y rol
  app/
    (auth)/login/page.tsx
    auth/callback/route.ts          # intercambio de código PKCE; token_hash se manda a /auth/confirmar
    auth/confirmar/page.tsx         # botón que canjea token_hash por POST (escáneres de correo)
    (prime)/                        # layout con sidebar; requireRole(['admin','recruiter'])
      layout.tsx
      tablero/page.tsx
      clientes/page.tsx  clientes/[clientId]/page.tsx  clientes/nuevo/page.tsx
      perfiles/page.tsx  perfiles/[profileId]/page.tsx  perfiles/levantamiento/page.tsx
      candidatos/page.tsx  candidatos/[applicationId]/page.tsx  (drawer con intercepting route @drawer/(.)candidatos/[id])
      entrevistas/page.tsx
      reportes/page.tsx
      configuracion/page.tsx        # usuarios, templates, integraciones (admin)
    (portal)/portal/                # layout de cliente; requireRole(['client'])
      layout.tsx  page.tsx  candidatos/page.tsx  candidatos/[applicationId]/page.tsx  semanal/page.tsx
    api/
      webhooks/whaapy/route.ts
      webhooks/fireflies/route.ts
      cron/tick/route.ts
      cron/schedule-reports/route.ts
      files/[...path]/route.ts      # URL firmada tras verificar rol + audit_log
  actions/                          # Server Actions por módulo ('use server')
    clients.ts  profiles.ts  intakes.ts  candidates.ts  applications.ts  interviews.ts
    psychometrics.ts  documents.ts  reports.ts  users.ts
  lib/
    supabase/{server,client,admin}.ts
    dal.ts                          # verifySession, requireRole, getUser (React.cache)
    domain/                         # funciones puras portadas de la demo + tests
      scoring.ts  prefilter.ts  psych-fit.ts  stages.ts  docs.ts
    ai/
      client.ts  run.ts             # wrapper: parse() + ai_runs + caché
      schemas/*.ts                  # zod por tarea
      prompts/*.ts                  # versionados
      tasks/{generate-profile,score-cv,prefilter-reply,analyze-interview,parse-psych,check-document,weekly-insights}.ts
    integrations/
      whaapy.ts  fireflies.ts  microsoft-graph.ts  resend.ts  crypto.ts
    tasks/                          # ejecutores de scheduled_tasks
      registry.ts  handlers/*.ts
    format.ts                       # fechas es-MX, moneda, iniciales
  components/
    ui/                             # Pill, Btn, Card, Stat, Ring, Bar, Avatar, Field, Input, Toast (portados de la demo)
    layout/                         # Sidebar, Header, RoleBadge
    pipeline/                       # Kanban, Lista, Filtros
    candidate/                      # Drawer y sus tabs: Resumen, WhatsApp, Entrevista, Psicométrico, Expediente
    profile/                        # Descriptivo, EvaluaciónIA, Levantamiento
    charts/                         # Recharts con tokens de color
    emails/                         # react-email: DailyInternal, DailyClient, WeeklyClient
supabase/
  config.toml
  migrations/                       # 0001_enums, 0002_identity, 0003_clients_profiles, 0004_candidates, ...
  seed.sql                          # datos de la demo (3 clientes, 5 perfiles, 29 candidatos, 8 entrevistas)
  functions/                        # vacío en el MVP; todo corre en Next
docs/
  demo/PropuestaPrime.jsx           # la demo como referencia visual y funcional
  plan.md                           # este documento (mover aquí cuando arranque el código)
```

Convenciones de UI:

- Portar los tokens `T` de la demo a variables CSS en `globals.css` con `@theme` de Tailwind 4 (`--color-forest`, `--color-leaf`, …). Fuente IBM Plex Sans con `next/font`.
- **Colores de marca y tema claro/oscuro (24 oct 2026):** turquesa brillante #18F5DE, verde turquesa #00B09E, negro, gris oscuro #171717, gris claro #EDEDED y blanco, en los mismos tokens de `globals.css` (`forest` = primario). En claro el primario es #007A6E (#00B09E no da contraste con texto blanco); en oscuro es #18F5DE con texto negro (`on-forest`). Menú lateral negro en los dos temas (`chrome`). Selector Claro / Oscuro / Sistema en el menú, la barra del celular y el portal; la preferencia vive en `localStorage` y un script en el layout raíz la aplica antes de pintar (`src/lib/theme.ts`). Las gráficas leen las variables CSS; los correos usan la paleta clara.
- Componentes primitivos de la demo se reescriben con Tailwind, mismos nombres y props, para que la maqueta sea fiel a lo que Prime ya vio.
- `'use client'` solo en kanban, drawer, formularios, gráficas y el switch de vista. Todo lo demás es Server Component.
- Recharts para gráficas, lucide-react para iconos.

Dependencias a instalar:

```
@supabase/supabase-js @supabase/ssr @anthropic-ai/sdk zod lucide-react recharts
resend react-email @react-email/components @react-pdf/renderer
date-fns date-fns-tz             # Microsoft Graph con fetch y client credentials, sin SDK
-D supabase vitest @testing-library/react
```

---

## 6. Flujos clave

### 6.1 Alta de candidato → prefiltro → score de CV

1. Reclutador sube CV (PDF), teléfono, canal y vacante (uno o en lote). Se crea `candidates` + `applications` en `new`. La ven todos los reclutadores de la vacante (0029); si la captura un reclutador a mano, queda registrado como quien la capturó. Pendiente de rediseño: la junta del 11 sep pidió entrada por WhatsApp inbound (el candidato escribe primero y el agente pide el CV).
2. Se encola `cv_score` (Claude lee el PDF contra `job_profile_ai_configs`). El alta no manda WhatsApp (desde el 4 dic 2026, §12.22).
3. El candidato responde → `message.received` → `webhook_events` → tarea `prefilter_reply`: carga `flow_state`, valida la respuesta contra la regla, guarda `prefilter_answers`, decide siguiente pregunta o cierre.
4. Al terminar: todas las reglas pasan → etapa `cv_review` y se ofrece agenda; una regla bloqueante falla → `discarded` con mensaje cortés; una regla en modo alerta falla → `prefilter_status = exception` y aparece en "Requiere tu atención".
5. Con `cv_score ≥ cv_threshold` y prefiltro aprobado, el reclutador agenda (o se agenda solo si Prime lo autoriza).

### 6.2 Entrevista Prime

1. Reclutador elige fecha en el drawer → Server Action crea el evento en el Outlook del reclutador con reunión de Teams, invita a Fireflies, crea `interviews`, manda template de confirmación por WhatsApp, agenda `interview_confirm` para el día anterior.
2. Termina la llamada → webhook de Fireflies → `fireflies_fetch_transcript` → `interview_transcripts` → `interview_analyze` (hallazgos con cita, score) → etapa `psychometric` si el reclutador confirma.

### 6.3 Psicométrico

1. Reclutador pega el enlace de Psicotest → `psychometric_tests` en `sent` → el agente lo manda por WhatsApp con fecha límite → `wa_reminder` a las 12 h si no hay respuesta.
2. Llega el PDF (subida manual o correo) → `psych_parse` → `fit_rows`, `fit_pct`, `verdict` → etapa `documents` si el reclutador confirma.

### 6.4 Expediente

1. El agente pide los 10 documentos por WhatsApp uno por uno. Cada media entrante se descarga a `wa-media`, `doc_check` la clasifica (qué documento es, legibilidad, nombre coincide, CURP/RFC válidos) y la mueve a `documents` como `candidate_documents` en `received` o `in_review`.
2. El reclutador valida o rechaza; al rechazar, el agente pide la foto de nuevo. Con los 10 en `validated` se genera la hoja de confirmación (PDF) y el botón "Enviar a cliente" pasa a `client_interview`.

### 6.5 Portal y decisión del cliente

1. El contacto del cliente entra con la cuenta que le creó Prime. Ve `v_portal_applications` y el reporte semanal.
2. En etapa `client_interview` decide Vo.Bo. o no continuar vía `client_decide_application`. Vo.Bo. → `hired`, `hired_at`, notificación a Prime y al agente (mensaje de felicitación y siguiente paso).

### 6.6 Reportes

- 18:00 diario: `report_daily_internal` (todas las vacantes activas, pendientes del reclutador, agenda de mañana) y `report_daily_client` por cliente con vacantes activas (solo candidatos con etapa ≥ `psychometric`).
- Semanal según `weekly_report_dow`: `report_weekly_client` con embudo, canal, perfil contratado y siguientes pasos, HTML + PDF.
- Lunes 7:00: `weekly_insights` (Claude sobre `v_bi_*`) → `ai_insights` → pestaña Inteligencia interna.

---

## 7. Prerrequisitos antes de maquetar (semana 0)

**Cuentas y accesos**

- [ ] Proyecto Supabase (región `us-east-1`), Postgres 17. Guardar `SUPABASE_URL`, `ANON_KEY`, `SERVICE_ROLE_KEY`.
- [ ] Proyecto en Vercel ligado al repo; dominio `app.primehrinnovation.com.mx` (o el que defina Prime).
- [ ] API key de Anthropic con límite de gasto mensual configurado.
- [ ] Número de WhatsApp de Prime dado de alta en Whaapy, API key `wha_…`, IA nativa apagada en ese número. Templates enviados a aprobación de Meta.
- [ ] Cuenta Fireflies de Prime (plan con API) y API key. Webhook apuntando a la URL de preview.
- [ ] App registrada en Microsoft Entra ID por el admin de Microsoft 365 de Prime, con `Calendars.ReadWrite` (aplicación) acotado al grupo de reclutadores (§4.4).
- [ ] Resend: dominio de Prime verificado (SPF, DKIM, DMARC).
- [ ] Psicotest: confirmar si hay API. Tres o cuatro PDFs reales para calibrar el parser.

**Repositorio**

- [ ] `supabase init`, `supabase start` (Docker) para desarrollo local; migraciones versionadas; `supabase gen types typescript` en un script `db:types`.
- [ ] Migraciones 0001 a 0008 con enums, tablas, helpers `app.*`, políticas RLS, buckets y vistas. Seed con los datos de la demo.
- [ ] `proxy.ts`, clientes de Supabase, `dal.ts`, layout `(prime)` con sidebar y selector de rol de prueba (solo en desarrollo).
- [ ] Tokens de diseño en `globals.css`, primitivas de UI portadas, `next/font` con IBM Plex Sans.
- [ ] `src/lib/domain/*` con `scoreCV`, `prefilter`, `psychFit` y sus tests (los casos de la demo son los fixtures).
- [ ] `.env.local` y `.env.example`; variables en Vercel para preview y producción.
- [ ] Guardar `PropuestaPrime.jsx` en `docs/demo/` como referencia.

**Spikes de la semana 1 (medio día cada uno, antes de programar módulos)**

- [ ] Whaapy: recibir `message.received` firmado en un handler de Next, contestar con `POST /messages/v1`, descargar un `media_url` a Storage.
- [ ] Teams + Fireflies: crear un evento de Outlook con Teams desde Graph, que Fireflies se una (sala de espera incluida), recibir el webhook y traer la transcripción. Probar también la transcripción nativa de Teams.
- [ ] Claude: score de un CV real en PDF y parse de un PDF de Psicotest real con `messages.parse()`; validar que los campos salen bien.

**Decisiones que hay que cerrar con Prime**

- [ ] Cómo entran hoy los postulantes de Pandape (correo con CV adjunto, exportación, panel).
- [ ] Edad y sexo: alerta o bloqueo.
- [ ] Qué ve el cliente del psicométrico y del expediente.
- [x] Videollamada: Teams con Outlook (19 oct 2026).
- [ ] Texto del aviso de privacidad y plazo de conservación de datos de descartados.
- [ ] Quién contesta desde el inbox de Whaapy cuando el agente escala.

---

## 8. Fases (10 semanas)

| Fase | Semanas | Entregable | Criterio de aceptación |
|---|---|---|---|
| 0. Base | 0 | Repo, Supabase con migraciones y seed, auth con 3 roles, layout y navegación, primitivas de UI, spikes de integración | Andrea, Roberto y Verónica entran con su rol y ven la navegación de la demo con datos semilla. Los tres spikes pasaron. |
| 1. Clientes, perfiles y levantamiento | 1 y 2 | Alta de clientes, levantamiento (secciones I a VI), generación del D.P. y de la config de IA con Claude, vista de perfil con sus tres pestañas | Se levanta Diseñador Industrial desde el formulario y sale el perfil completo con reglas, pesos, preguntas y mínimos. Se cargan las tres vacantes de Telasist. |
| 2. Candidatos, agente y CV | 3 a 5 | Alta manual y masiva de candidatos, pipeline kanban y lista, drawer con Resumen y WhatsApp, agente de prefiltro en producción con el número de Prime, score de CV, "Requiere tu atención" | Un postulante real recibe el template, contesta las 7 preguntas, queda evaluado y aparece en la etapa correcta sin intervención. El reclutador resuelve una excepción desde el drawer. |
| 3. Entrevistas, psicométrico y expediente | 6 a 8 | Agenda con Teams + Fireflies, análisis de entrevista, envío y lectura de Psicotest, captura y validación de documentos por WhatsApp, hoja de confirmación | Una entrevista real queda transcrita y analizada en la ficha. Un PDF real de Psicotest da veredicto. Un candidato completa sus 10 documentos por WhatsApp. |
| 4. Reportes, inteligencia y portal | 9 y 10 | Tres correos automáticos, PDF semanal, inteligencia interna con insights de Claude, portal del cliente con Vo.Bo., capacitación, salida a productivo | Telasist recibe su correo diario y semanal sin que nadie lo arme. Verónica da un Vo.Bo. desde el portal y Prime lo ve al instante. |

Cada fase se despliega a producción y Prime la usa con Telasist antes de arrancar la siguiente.

---

## 9. Variables de entorno

```
NEXT_PUBLIC_APP_URL
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY
ANTHROPIC_API_KEY
WHAAPY_API_KEY
WHAAPY_WEBHOOK_SECRET
WHAAPY_PHONE_E164
FIREFLIES_API_KEY
FIREFLIES_WEBHOOK_SECRET
MICROSOFT_TENANT_ID
MICROSOFT_CLIENT_ID
MICROSOFT_CLIENT_SECRET
RESEND_API_KEY
RESEND_FROM
CRON_SECRET
ENCRYPTION_KEY            # AES-256-GCM para tokens en user_integrations
APP_TIMEZONE=America/Mexico_City
```

---

## 10. Riesgos y mitigación

| Riesgo | Impacto | Mitigación |
|---|---|---|
| Templates de Meta rechazados o tardíos | Sin primer contacto no hay agente | Enviar en semana 1 con textos neutros; tener template genérico de respaldo |
| Candidato sin teléfono válido o sin WhatsApp | Se cae el prefiltro | Validar E.164 al capturar; tarea `wa_first_contact` marca `message.failed` y el candidato entra a "Requiere tu atención" para llamada manual |
| Fireflies no se une o transcribe mal en español | Sin análisis de entrevista | Sala de espera de Teams sin espera para externos; `addToLiveMeeting` como respaldo; transcripción nativa de Teams como alternativa; permitir subir transcripción o grabación a mano; el reclutador puede capturar hallazgos |
| Psicotest cambia el formato del PDF | Parser falla | Esquema zod con campos opcionales; `psych_status = failed` visible; fixtures de 3 o 4 PDFs reales en tests |
| Dos agentes contestando (Whaapy nativo + nuestro) | Conversaciones duplicadas | IA nativa apagada en el número; verificación en el spike |
| Reglas de edad/sexo como bloqueo | Riesgo legal para Prime | Modo alerta por defecto; registro de quién decide |
| Fuga de documentos de identidad | Incumplimiento LFPDPPP | Buckets privados, URLs firmadas de 60 s, RLS, `audit_log`, borrado programado |
| Vercel Cron cada minuto no basta para chat | Respuestas lentas | El webhook contesta directo con `after()`; el cron solo corre tareas diferidas |

---

## 11. Fuera del alcance del MVP (queda anotado)

- Publicación automática en Pandape, Facebook y LinkedIn.
- Zoom y Google Meet.
- Firma electrónica del contrato y nómina u Odoo.
- Multi-organización (segunda vertiente de Prime). El modelo actual es una sola organización con muchos clientes; si se necesita, se agrega `org_id` a `clients` y `users` sin rehacer el resto.
- Agente conversacional libre (preguntas fuera del guion). Con la opción B de Whaapy se puede sumar después.

---

## 12. Cambios aplicados en las migraciones (16 de septiembre de 2026)

Deltas respecto al modelo de la sección 3, ya implementados en `supabase/migrations/0001–0012`:

- **Enums nuevos** para todo lo que estaba como texto entre paréntesis (`intake_status`, `wa_conversation_status`, `wa_message_type`, `wa_message_status`, `wa_template_purpose`, `meeting_platform`, `received_via`, `report_type`, `report_status`, `ai_run_kind`, `ai_run_status`, `webhook_source`, `audit_action`, `integration_provider`, `client_decision`, `discard_reason_key`). Así `supabase gen types` produce uniones de TypeScript.
- **`applications`**: se agregan `discard_reason_key` (categorizado, para BI en cualquier etapa), `discarded_from_stage`, `discarded_by_user_id` y `client_decision*` (decisión, fecha, quién, comentario). `unique(candidate_id, profile_id)` se mantiene; reaplicar a la misma vacante implica reabrir la postulación.
- **Línea de tiempo por trigger**: `application_stage_events` se escribe solo desde triggers en `applications` (también al crear). `set_application_stage(id, etapa, motivo, motivo_key, actor)` es la RPC para mover con motivo; `client_decide_application` devuelve `{id, stage}` y no la fila completa.
- **`job_profile_ai_configs`** no guarda historial: una fila por perfil con `version`; el historial queda en `ai_runs.output`.
- **`users`**: `role` y `client_id` solo se escriben vía `app_metadata` (trigger desde `auth.users`; un trigger bloquea el UPDATE directo). Check `(role = 'client') = (client_id is not null)`. Desactivar = `is_active` + ban en Auth (`setUserActive`).
- **`clients`**: `report_recipients text[]` y `timezone`. Recruiter solo lee; admin crea.
- **Índices de negocio**: una conversación `open` por teléfono (`wa_conversations`), un documento vivo por tipo y candidato (`candidate_documents` donde `status <> 'rejected'`), `unique(source, external_id)` en `webhook_events`, `dedupe_key` en `scheduled_tasks`, `unique nulls not distinct` en `ai_insights`.
- **Cola**: RPCs `claim_scheduled_tasks` (FOR UPDATE SKIP LOCKED), `finish_scheduled_task` (backoff 2^attempts min) y `enqueue_task` (dedupe).
- **Vistas**: `v_pipeline` y `v_bi_*` son `security_invoker` y además filtran `app.is_staff()`. `v_portal_applications` y `v_portal_documents` son security definer con filtro por `app.client_id()`: el cliente **no** tiene política sobre `psychometric_tests` ni `candidate_documents`; ve veredicto, % de fit y conteo de documentos solo por esas vistas (sin rutas de archivo). Se agrega `v_bi_prefilter_failures`.
- **Storage**: buckets creados sin políticas para `authenticated`; todo pasa por el servidor (URL firmada de lectura y `createSignedUploadUrl` para subir directo desde el navegador sin pasar el archivo por Vercel).
- **Auth**: acceso con correo y contraseña para los tres roles; cuentas creadas por el admin (contraseña temporal o invitación). Templates de correo con `token_hash` solo para invitación y recuperación (`supabase/templates/*`), `/auth/callback` acepta `code` y manda `token_hash` a `/auth/confirmar`, que solo lo canjea con POST (los escáneres de correo hacen GET); `enable_signup = false`. En producción hay que replicar los dos templates y desactivar el registro en el dashboard.
- **Pendiente de confirmar con Prime**: las 10 claves de `document_types` en `seed.sql` son una propuesta; qué columnas del psicométrico ve el cliente; y si `prefilter_answers` (edad, sexo) debe ser visible para el cliente (hoy sí, según la matriz).

### 12.1 Migración 0013 (16 de septiembre de 2026, cotejo contra el alcance de la propuesta)

- **`candidates`**: `curp`, `rfc`, `nss`, `address_line` (identidad validada desde el expediente, para la hoja de confirmación) y `retention_until` (borrado programado de descartados, plazo por definir con Prime). Índice único sobre CURP.
- **`applications`**: `start_date` (fecha de ingreso) e `import_batch_id`.
- **`placement_followups`**: "permanencia según puntuación". Al contratar se programan tres cortes (30, 90 y 180 días desde `start_date` o `hired_at`) con `outcome` pending | active | left | unknown; los confirma el reclutador o el cliente. Vista `v_bi_retention` cruza score de CV, entrevista y psicométrico con la permanencia.
- **`import_batches`**: cargas masivas (CSV de Pandape o lote de CVs) con conteos y errores por fila.
- **`notifications`**: una fila por destinatario; `notify_staff()` avisa a todo el staff activo y `mark_notifications_read()` marca leídas. `client_decide_application` ahora notifica a Prime al instante (la propuesta lo promete: "Vo.Bo. con notificación a Prime").
- **Filtro por canal** en el pipeline (la propuesta dice "filtros por vacante y canal").
- **`MOCK_DATA`** acepta alcance: `1` todo, `core` solo clientes y vacantes, `pipeline` solo candidatos, reportes y portal. Permite arrancar la fase 1 con datos reales mientras el pipeline sigue en demo.

### 12.2 Migraciones 0014 y 0015 (21 de septiembre de 2026, junta con Prime del 11 sep)

La junta cambió la regla de que el reclutador ve todo. Prime trabaja unas 100 vacantes de 25 clientes con 5 reclutadores; varios trabajan la misma vacante y dirección los rota seguido.

- **0014 · asignación por vacante.** `job_profile_assignments` (N:M) y `job_profile_assignment_events` (historial por trigger, con actor y origen: manual, usuario desactivado, cambio de rol). RPC `set_profile_recruiters(profile, recruiter_ids[])` para el checklist: solo toca diferencias, altas antes que bajas. Solo se asignan usuarios activos con rol `recruiter`. Desactivar a un usuario o cambiarle el rol lo saca de todas sus vacantes (trigger en `users`); `setUserActive` actualiza `is_active` con la sesión del admin para que el historial registre quién fue.
- **0014 · visibilidad.** Helpers `app.assigned_profile_ids()`, `app.assigned_client_ids()`, `app.can_access_profile()`, `app.can_access_client()`. Políticas de `clients`, `job_profiles`, `job_profile_ai_configs`, `job_intakes`, `import_batches`, `report_runs` y `users` pasan de "staff" a "admin, o reclutador asignado". Crear vacantes pasa a ser de admin (quien crea decide quién la trabaja); el reclutador sigue capturando levantamientos.
- **0014 · permisos solo-admin.** `app.has_permission()` con `manage_assignments`, `export`, `view_inactive_candidates`, `view_blacklist`. `log_audit('export')` rechaza a quien no tenga `export`. Todavía no hay nada que exportar ni bases de inactivos o lista negra: la regla queda puesta para que esos módulos la hereden.
- **0015 · candidatos por reclutador.** `applications.assigned_recruiter_id` y `assigned_at`. Entre 0029 y 0037 solo guardó quién capturó al candidato; desde 0037 vuelve a ser el responsable y decide quién lo ve (§12.31).
- **0015 · políticas.** `candidates`, `applications`, `application_stage_events`, `prefilter_answers`, `wa_*`, `interviews`, `interview_transcripts`, `psychometric_tests`, `candidate_documents` y `placement_followups` pasan a `app.can_access_application()` / `app.can_access_candidate()`. Borrar candidatos queda solo para admin (un candidato puede tener postulaciones con otro reclutador). `find_candidate_by_phone()` resuelve el id de un teléfono existente en el alta manual sin exponer al candidato.
- **0015 · huecos cerrados.** `v_portal_applications` y `v_portal_documents` dejaban leer todo a cualquier staff (`or app.is_staff()`); ahora filtran con `app.can_access_application()`. `notify_staff()` era ejecutable por cualquier usuario autenticado (incluido un cliente) y avisaba a todo el staff con el nombre del candidato: se revoca a `authenticated` y la decisión del cliente avisa con `app.notify_application()` solo a los admins y a los reclutadores de su vacante.
- **App.** Pestaña Reclutadores en el perfil (checklist e historial, solo admin), columna de reclutadores en la lista de vacantes, alta de candidato reordenada para RLS acotado, `src/lib/auth/permissions.ts` y `requirePermission` / `assertPermission` en el DAL.
- **Verificación sin Docker.** `npm run db:rls-lite` carga las migraciones en PGlite (Postgres en WASM) con stubs de `auth.*` y corre más de 70 verificaciones de estas reglas. `scripts/rls-check.mjs` quedó actualizado para el stack local.
- **Pendiente de la misma junta** (no está hecho): filtro por reclutador en Tablero y Entrevistas para admin (`v_pipeline` ya trae `assigned_recruiter_id` y `assigned_recruiter_name`), importación de la base histórica de Excel, clientes (~25) y vacantes (~100), detección de duplicados con historial, lista negra, candidatos inactivos con auto-inactivación configurable, entrada por WhatsApp inbound, análisis de entrevista contra el guion de Prime, evaluaciones adicionales (Black Trust, socioeconómico, polígrafo), reporte interno en Excel y PDF, y uso desde el celular.
- **Por confirmar con Prime:** si el reclutador debe ver quién más trabaja su vacante (hoy no).

### 12.3 Migración 0016 y captura manual (21 de septiembre de 2026)

Para operar con datos reales antes de conectar IA, Google Calendar, Fireflies y Whaapy, todo lo que esas integraciones harán solas se puede capturar a mano desde la ficha. Las integraciones entran después en los mismos puntos, sin rehacer pantallas.

- **0016.** `interview_status` gana `completed` (entrevista realizada sin grabación; `recorded → transcribed → analyzed` quedan para Fireflies y la IA). RPC `candidate_history_by_phone(phone)`: todas las postulaciones de la persona con vacante, cliente, etapa, motivo de descarte, reclutador e `is_mine`. Es una divulgación acotada a propósito (la junta pidió "ya se envió a X cliente hace 2 meses"): el reclutador ve que existe una postulación ajena y a qué cliente fue, pero no puede abrirla.
- **Editar cliente** (`/clientes/[id]/editar`, solo admin): los campos del alta, más destinatarios de reportes y baja (`is_active`).
- **Editar vacante** (`/perfiles/[id]/editar`, admin o reclutador asignado): descriptivo completo y estado (activa, pausada, cerrada). Los campos de las secciones II a VII viven en `components/profile/position-fields.tsx` y los comparten el levantamiento y la edición; `lib/domain/intake-form-data.ts` los lee.
- **Expediente**: carga manual por tipo de documento (PDF o imagen según `document_types.accepts`), ver archivo, validar y rechazar con motivo. Un solo documento vigente por tipo; para reemplazar se rechaza primero. Una carga manual no muestra revisión de IA (antes la pantalla afirmaba "legible / nombre coincide" por defecto).
- **Psicométrico**: enlace de Psicotest y fecha límite, PDF del reporte y veredicto con % de ajuste capturados por el reclutador. El veredicto deja la evaluación en `parsed`, que es lo que ve el cliente en el portal; sin escalas leídas, la pantalla lo dice en lugar de pintar una tabla vacía.
- **Entrevistas**: agendar (Prime o cliente; fecha, hora, duración, plataforma, enlace pegado a mano, entrevistador), reagendar, confirmar, no se presentó, cancelar y cerrar como realizada con notas y calificación. Agendar puede mover la postulación a la etapa de esa entrevista. `/entrevistas` enlaza a la ficha en la pestaña Entrevista (`?tab=entrevista`). En `actions/interviews.ts` están marcados los tres puntos `INTEGRACIÓN` (crear, mover, cancelar) donde entran Google Calendar y Fireflies.
- **Historial de la persona**: aviso en la ficha ("esta persona tiene otras N postulaciones") y en el alta al salir del teléfono o cuando el CV lo llena.
- **Archivos**: `lib/uploads.ts` concentra el flujo de tres pasos (boleto firmado → subida directa a Storage → registro) y las URL firmadas de 60 s; las rutas `/candidatos/[id]/documentos/[doc]` y `/candidatos/[id]/psicometrico` leen la fila con la sesión del usuario (RLS), registran en `audit_log` y redirigen. Las fechas se capturan en la zona de la app y se guardan en UTC (`lib/domain/time.ts`).
- **SQL manual**: `supabase/manual/05_captura_manual.sql`, re-ejecutable y con checklist; `scripts/build-manual.py` genera el 04 y el 05. Verificación en `scripts/rls-lite/manual-capture.test.mjs`.
- **Sigue sin construir**: generación y edición de la evaluación automática de la vacante (pesos del CV, preguntas del agente, mínimos psicométricos) y puntuación del CV, que necesitan `ANTHROPIC_API_KEY`; Whaapy; Google Calendar y Fireflies; correos con Resend; pantalla de permanencia (garantía); datos de identidad validados del expediente (CURP, RFC, NSS).

### 12.4 Primera pasada con datos reales (21 de septiembre de 2026)

Lo que salió al probar con Telasist en la base hospedada, y cómo quedó:

- **Migración 0017 · catálogos.** Los 10 tipos de documento del expediente y los 6 templates de WhatsApp vivían solo en `seed.sql`; una base armada con los archivos manuales quedaba sin ellos y la pestaña Expediente salía sin renglones. Ahora son migración (`supabase/manual/06_catalogos.sql`) y `seed.sql` ya no los trae. Si el catálogo falta, la pestaña lo dice en lugar de pintar una tabla vacía. Regla: un dato sin el que una pantalla no funciona va en migración, no en la semilla.
- **Llave de servicio.** `SUPABASE_SERVICE_ROLE_KEY` traía pegadas la llave de demo del stack local y la real ("Invalid API key" en Auth, "Invalid Compact JWS" en Storage). Todo lo que usa `createAdminClient()` no había funcionado nunca contra la base real.
- **Nombres de usuario.** Las cuentas creadas en el dashboard de Supabase llegan sin nombre; Configuración ya permite ponerlo o corregirlo (`setUserName`: Auth y espejo).
- **Tablero arrastrable.** Las tarjetas del kanban se arrastran entre columnas, hacia adelante o hacia atrás (HTML5 nativo, sin dependencias, con `useOptimistic`); usa la misma acción `setStage`, así que queda en la línea de tiempo y RLS decide. Descartar sigue en la ficha (pide motivo) y un contratado no se arrastra.
- **Regresar de etapa.** Botón "Regresar a (etapa anterior)" en la ficha; el motivo queda registrado.
- **Cancelar contratación (0018).** Botón en la ficha, con motivo obligatorio, que regresa a Entrevista cliente. El trigger limpia `hired_at`, `start_date` y la decisión del cliente (puede volver a decidir) y borra los seguimientos pendientes; la línea de tiempo conserva el Vo.Bo. y el regreso. Contratado → Descartado no limpia nada: eso es "se fue", no "se canceló". La columna Contratado del kanban no participa del arrastre en ningún sentido. Archivo `supabase/manual/07_cancelar_contratacion.sql`.

### 12.5 IA: wrapper, evaluación de la vacante y score de CV (19 de octubre de 2026)

Sin migración: todo cabe en las columnas que ya existían (`job_profile_ai_configs`, `applications.cv_*`, `ai_runs`).

- **Wrapper** (`src/lib/ai/client.ts`, `run.ts`). `runAi(task, input)` es la única puerta a Claude: `beta.messages.parse()` con el esquema zod de la tarea, prompt del sistema con `cache_control`, `thinking` adaptativo, `effort` por tarea y `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`) para que un rechazo por política se reintente en otro modelo. Registra cada llamada en `ai_runs` con service role (tokens, costo en USD según el modelo que contestó, latencia, error o rechazo). Nunca lanza: devuelve `ok: false` con un mensaje para la pantalla. Sin `ANTHROPIC_API_KEY` la IA queda apagada y los botones lo dicen.
- **Esquemas sin enums ni rangos** (`src/lib/ai/schemas.ts`). El SDK manda los `z.enum` como texto libre, y un valor fuera de lista tumbaría toda la respuesta. Claude devuelve la forma; `src/lib/domain/scoring.ts` acota y normaliza. Pruebas en `scripts/domain/scoring.test.mjs` (`npm run test:domain`, Node con `--experimental-strip-types`, sin dependencias).
- **`profile_generation`** (`tasks/generate-profile.ts`, prompt `prompts/profile-generation.ts`). Botón "Generar con IA" en la pestaña Evaluación IA de la vacante (admin o reclutador asignado; RLS decide al guardar). Lee el descriptivo de la vacante, no el levantamiento, porque el descriptivo es lo que se edita después. Propone de 4 a 6 criterios del CV con pesos y una guía (`hint`) de qué da puntaje completo o parcial, el umbral, las reglas del prefiltro, de 4 a 7 preguntas para WhatsApp, mínimos psicométricos y lo que faltó en el descriptivo (se muestra al terminar). El código fuerza: pesos enteros que suman 100, `age_is_blocking = false` siempre, rangos válidos, una sola escala bloqueante. Regenerar reemplaza la configuración (pide confirmar) y sube `version`. Por ahora no reescribe el descriptivo: solo la configuración de evaluación.
- **Edición a mano de pesos y umbral** en la misma pestaña (`saveCvWeights`): solo guarda si los pesos suman 100; sube `version` y marca la configuración como manual.
- **`cv_score`** (`tasks/score-cv.ts`). Corre con la sesión del usuario: si RLS no le deja leer la postulación, no se califica. Manda la vacante (requisitos, actividades y criterios con su guía) en caché y el CV como documento PDF (Claude lee tablas y columnas); si el PDF no se puede bajar, usa el texto extraído en el alta. Claude devuelve puntos, evidencia y nota por criterio, un resumen y alertas; `buildCvScore` acota cada criterio a su peso y suma. Se guarda en `cv_score`, `cv_score_breakdown` (con `evidence` y `note`), `cv_score_version`, `cv_scored_at`, `cv_ai_rationale` (resumen) y `ai_note` ("Revisar: …" con las alertas). No mueve de etapa ni descarta.
- **Cuándo corre:** al dar de alta un candidato con CV, en segundo plano con `after()` (el reclutador ya está en la ficha); y con "Calificar CV" o "Recalificar" en la pestaña Resumen. Si la vacante cambió sus pesos después de calificar, la ficha avisa y ofrece recalificar. Cuando exista la cola, el alta encola `cv_score` en lugar de usar `after()`, con la misma función.
- **Sin probar contra la API**: falta la llave. Lo siguiente es correr la generación sobre la vacante de Telasist y dos o tres CV reales, y ajustar los prompts (subiendo `PROMPT_VERSION`).

### 12.6 Videollamadas por Teams y Outlook (19 de octubre de 2026)

Prime usa Microsoft 365 (Outlook clásico y New Outlook, Teams). Sustituye a Google Calendar y Meet en §0.5, §4.3, §4.4, §6.2, §7, §8 y §9.

- Las entrevistas se crean en el calendario de Outlook del reclutador con reunión de Teams, vía Microsoft Graph. Las pantallas no cambian: entra en los tres puntos `INTEGRACIÓN` de `actions/interviews.ts`.
- Fireflies se mantiene (entra a Teams igual que a Meet), con la transcripción nativa de Teams como alternativa a probar.
- Pendiente: migración que agrega `teams` a `meeting_platform` (y lo deja como valor por defecto al agendar) y `microsoft` a `integration_provider` y `webhook_source`; opciones de plataforma en el formulario de entrevista; registro de la app en Entra ID por el admin de Prime. Lista completa en `tasks.md` §6.


### 12.7 Teams y Outlook por reclutador, migraciones 0019 y 0020 (20 de octubre de 2026)

- **Decisión:** opción B de §4.4. Cada reclutador conecta su Outlook en **Mi cuenta** (`/mi-cuenta`, enlace en su nombre abajo del menú). Meet y Zoom salen de la app: el formulario de entrevista ya no pregunta plataforma, todo es Teams, y las entrevistas viejas de Meet o Zoom pasan a Teams (0020; el enlace guardado no cambia).
- **Con Outlook conectado el evento siempre se crea** en su calendario y `fred@fireflies.ai` siempre va invitado; el campo de enlace ni aparece. Sin Outlook conectado, el enlace se pega a mano y el formulario invita a conectar.
- **0019** agrega `teams` a `meeting_platform` y `microsoft` a `integration_provider` y `webhook_source`; **0020** deja `teams` por defecto en `interviews.platform` y pasa a Teams las entrevistas de Meet o Zoom (en otra transacción: Postgres no usa un valor de enum en la transacción que lo crea). Archivo manual `08_microsoft_teams.sql`, en dos transacciones. `meet`, `zoom` y `google` se quedan en los enums por las filas viejas.
- **Código:** `src/lib/crypto.ts`, `src/lib/integrations/microsoft-graph.ts` (OAuth, refresh, crear, mover y cancelar), rutas `/api/integrations/microsoft/connect` y `/callback`, `actions/integrations.ts` (desconectar) y los tres puntos de `actions/interviews.ts`. Configuración → Integraciones muestra "Outlook y Teams" en lugar de Google.
- **Invitados:** el candidato si tiene correo, el entrevistador Prime si no es quien agenda, y siempre `fred@fireflies.ai` (para que entre, el reclutador que organiza tiene que estar en la cuenta de Fireflies de Prime). Al cliente no se le invita (no tenemos su correo): el reclutador le reenvía el evento. Sin correo del candidato, el enlace se le manda por WhatsApp cuando exista `interview_confirm`.
- **Sin probar contra Microsoft:** falta que Prime registre la app. Recorrido en `pendientes_revision.md` §5.
- **Pendiente:** sala de espera de Teams (`lobbyBypassSettings` pide `OnlineMeetings.ReadWrite`; por ahora se ajusta en la política de Teams de Prime), y que el admin vea en Configuración quién ya conectó su Outlook.

### 12.8 Lista negra, migración 0021 (20 de octubre de 2026)

- **Solo admin** (`view_blacklist`): la ve, agrega y quita. El reclutador y el cliente no ven la lista ni el motivo.
- **Tabla `candidate_blacklist`**: candidato, copia de nombre, teléfono, CURP y correo (por si cambian o se borra el candidato), motivo (`blacklist_reason`: robo o faltante, abandono sin aviso, documentos falsos, mala conducta, otro), nota, quién y cuándo; al quitarla, `removed_at`, quién y por qué. RLS: solo lectura para admin; se escribe solo con las RPC `blacklist_candidate` y `unblacklist_candidate`.
- **La base impide postularla:** trigger `applications_block_blacklisted` rechaza cualquier postulación nueva (alta manual, carga masiva, WhatsApp, service role) si coincide candidato, teléfono, CURP o correo. Error `candidate_blacklisted`.
- **Al agregarla** se descartan sus postulaciones abiertas con motivo neutro "Descartado por administración"; las contrataciones no se tocan. **Al quitarla** (0035, pedido el 30 nov 2026; archivo manual `22_quitar_lista_negra_a_nuevo.sql`) las postulaciones que descartó la lista negra regresan a **Nuevo** con motivo "Quitado de la lista negra", solo en vacantes que no estén cerradas; las descartadas por otro motivo y las de vacantes cerradas siguen en Descartado.
- **Alta de candidato:** `is_blacklisted(teléfono, correo)` responde sí o no antes de crear nada. Al reclutador: "No se puede registrar a esta persona. Consulta con tu administrador."; al admin le dice que está en la lista.
- **Pantallas:** Candidatos → **Lista negra** (vigentes y, con `?historial=1`, las quitadas) y en la ficha del candidato, para admin, "Agregar a lista negra" o el aviso con motivo y "Quitar de la lista negra".
- Pruebas en `scripts/rls-lite/blacklist.test.mjs`; archivo manual `09_lista_negra.sql`.
- **Pendiente:** que el agente de WhatsApp no la contacte (cuando exista). El aviso al admin cuando alguien intenta registrarla quedó en §12.10.

### 12.9 Cola de tareas y cron, migración 0022 (20 de octubre de 2026)

- **Ejecutor:** `GET /api/cron/tick` (Vercel Cron una vez al día, `0 14 * * *` UTC = 8:00 en México, `vercel.json`; Vercel Hobby no permite más seguido. Decidido el 21 oct 2026. El primer intento de cada tarea corre al momento con `after()`; el cron solo hace reintentos y lo diario. Si algún día hace falta más seguido: Pro o un cron externo contra la misma ruta, `CRON_SECRET` como Bearer, `maxDuration` 60 s). Encola las tareas diarias que ya tocan (`src/lib/queue/recurring.ts`, una por día con llave `tipo:fecha` buscada en toda la cola) y corre la cola de 4 en 4 hasta 45 s (`src/lib/queue/run.ts`). Sin lógica de negocio en la ruta.
- **Handlers** en `src/lib/queue/handlers.ts`: payload validado con zod, `maxAttempts` por tipo, y `retry: false` cuando reintentar no sirve. Un tipo desconocido falla sin reintentar. Corren con service role (no hay sesión).
- **0022:** `claim_scheduled_tasks` recupera tareas colgadas en `running` más de 10 minutos y acepta `p_only` (correr una tarea concreta); `finish_scheduled_task` acepta `p_retry` y, al fallar del todo, avisa a los admins (`task_failed`, enlace a Configuración → Tareas automáticas); `retry_scheduled_task` y `cancel_scheduled_task` (solo admin); `notify_followups_due` y `placement_followups.notified_at`; `followup_due` en `notification_kind`. Archivo manual `10_cola_de_tareas.sql`; pruebas en `scripts/rls-lite/queue.test.mjs`.
- **Tareas hechas:** `cv_score` (el alta la encola y la corre con `after()` sin esperar al cron; 3 intentos; sin CV o sin pesos no reintenta) y `followups_due` (diario 8:00: avisa al reclutador y a los admins cuando vence un corte de permanencia, una vez por corte).
- **Configuración → Tareas automáticas:** pendientes, corriendo, fallidas, terminadas en 24 h, aviso si el cron no está llegando, y Reintentar / Cancelar.
- **Siguientes tipos** (con su integración): `wa_*`, `interview_confirm`, `fireflies_fetch_transcript`, `interview_analyze`, `psych_parse`, `doc_check`, los tres correos y `weekly_insights`.

### 12.10 Permanencia, inactivos, exportar, logs y avisos, migraciones 0023 y 0024 (21 de octubre de 2026)

- **Permanencia** (Candidatos → Permanencia y en la ficha del contratado): cortes por capturar, próximos 30 días y capturados; Sigue / Se fue / No se sabe con fecha y motivo de salida. RPC `record_placement_followup` con la sesión del usuario (RLS decide): "Se fue" cierra también los cortes siguientes; no cambia la etapa (sigue Contratado). El tablero avisa cuando hay cortes por capturar.
- **Inactivos** (solo admin, `view_inactive_candidates`): vista `v_inactive_candidates` = sin postulación en proceso y sin trabajar por Prime (contratado con un "Se fue" cuenta como inactivo); sin la lista negra. La pantalla elige el periodo sin movimiento (1, 3, 6, 12 meses o todos) mientras Prime no fije uno. El reclutador sigue viendo los descartados que él llevó; la base completa solo la ve el admin.
- **Exportar a Excel** (solo admin, `export`): `GET /candidatos/exportar?tipo=candidatos|inactivos|permanencia` con los mismos filtros de la pantalla; `exceljs`. Cada descarga registra `log_audit('export')` con tipo, filtros y filas; sin registro no hay archivo.
- **Logs técnicos** (Configuración → Logs técnicos, solo admin): gasto de IA (24 h, 7 y 30 días), llamadas a la IA con costo, tokens, tiempo y error; tareas de la cola; webhooks; accesos a datos sensibles y exportaciones (`audit_log`). Filtro "Solo errores".
- **Avisos nuevos** (0023 + triggers en 0024): candidato nuevo (a los reclutadores de su vacante), entrevista agendada y documento recibido (admins y su reclutador). `app.notify_application` ya no avisa a quien hizo el cambio. Intento de registrar a alguien de la lista negra: la app llama `report_blacklist_attempt` después del rechazo y avisa a los admins (uno por persona por hora).
- **Outlook**: en Configuración → usuarios, columna Outlook (conectado y con qué correo) por la RPC `list_user_integrations` (solo admin, sin tokens).
- **Celular**: barra superior con menú en pantallas chicas (la lateral solo existe de `md` para arriba).
- Archivo manual `11_permanencia_inactivos_avisos.sql` (dos transacciones: los valores de enum van solos). Pruebas en `scripts/rls-lite/admin-tools.test.mjs` y caso J de `manual-sql.test.mjs`.

### 12.11 Calibración de la IA, formulario por pasos, tema de marca y menú plegable (24 de octubre de 2026)

- **Prueba desde cero** con la vacante Ejecutivo de Cobranza y 3 CV generados por IA: evaluación con 6 criterios (cobranza 35, negociación 20, Excel/CRM 15, campo 10, escolaridad 10, estabilidad 10), umbral 65; scores bueno 100, medio 44, malo 14. El orden y la evidencia son correctos; el medio quedó lejos del umbral con razón (8 meses de cobranza, Excel básico). Ajustes pendientes del prompt en `pendientes_revision.md` §1 a §3.
- **Por diseño**, el score del CV no mira edad ni domicilio (prompt `cv-score.ts`); la edad es alerta del prefiltro. La residencia fuera de zona hoy no la revisa nadie: decisión de Prime (alerta en el CV o pregunta del prefiltro).
- **"Requiere tu atención"** solo cuenta el CV bajo umbral en la etapa Revisión de CV (`lib/attention.ts`); un candidato en Nuevo aparece hasta los 2 días como "Sin primer contacto".
- **El CV se sube solo en PDF** (texto o escaneado); Word se rechaza.
- **Levantamiento y edición de vacante por pasos** (`src/components/profile/form-stepper.tsx`): barra de avance fija, pestañas 1 a 7 con palomita o punto ámbar, anterior/siguiente; las secciones ocultas se envían igual. Obligatorios con `*`: nombre del puesto (bloquea) y sueldo, horario, zona, edad, experiencia y escolaridad (avisan). Ejemplos con "Ej.:". En el levantamiento nuevo, sexo, estado civil e hijos traen "Indistinto"; al elegir un cliente existente se llenan nombre, ciudad y contacto (no giro, correo ni teléfono). El select de cliente no es controlado: el `onInput` del formulario llega antes que su `onChange` y lo regresaba.
- **Tema claro / oscuro con colores de marca** (ver §5): tokens en `globals.css`, script en `<head>` antes de pintar y `ThemeSync` que lo vuelve a poner si una página falla la hidratación y React repinta `<html>`. Selector en el menú, la barra del celular, el portal y el login.
- **Login con la composición de la tarjeta de marca**: panel negro con franja turquesa y logo provisional ("P" en cuadro turquesa), formulario con marca de agua. Falta el logotipo real de Prime.
- **Menú lateral plegable** a barra de íconos (`src/components/layout/sidebar.tsx`), fijo a la altura de la pantalla; cuenta, tema y Cerrar sesión justo debajo de Configuración. Lo plegado se recuerda en la cookie `sidebar` y el layout la lee para no parpadear.
- **Prompts de IA** (Configuración → Prompts de IA, solo admin): muestra el texto de cada prompt, su versión, esfuerzo y archivo, y el uso por versión (llamadas, errores, costo, tiempo) de los últimos 90 días. Los prompts siguen en el código (`src/lib/ai/prompts/`), no en la base: cambiarlos es editar, subir `PROMPT_VERSION` y desplegar. El `effort` de cada tarea vive junto a su prompt (`EFFORT`).
- **Carga masiva de CV** (Candidatos → Carga masiva, migración 0025, archivo manual `12_lectura_de_cv.sql`): hasta 30 PDF por carga para una vacante y un canal. Cada PDF se sube directo a Storage y la IA (`cv_extract`, esfuerzo bajo) copia nombre, teléfono, correo, municipio, escolaridad, fecha de nacimiento y edad solo si el CV la dice; tres a la vez. Tabla editable con avisos (falta nombre o teléfono, ya registrado, no parece CV). "Dar de alta" usa el mismo núcleo que el alta individual (`registerCandidate` en `src/actions/candidates.ts`): lista negra, duplicados por teléfono, CV adjunto y score por la cola. Sin IA configurada usa el lector de texto (`src/lib/cv/parse.ts`). Probado contra la API el 24 oct: unos 5 s y 0.014 USD por CV.

### 12.12 Edad del CV con Claude y edición completa de la vacante, migración 0026 (26 de octubre de 2026)

- **Edad mínima 18** (decisión del 26 oct): la app no registra menores. El límite vive en `AGE_MIN` / `AGE_MAX` (`src/lib/cv/parse.ts`) y lo usan el alta individual, la carga masiva, la lectura con IA y el lector de texto; la base sigue aceptando 14 a 99, así que no lleva migración. Si el CV dice una edad fuera de 18 a 80, no se llena y se le avisa al reclutador.
- **El alta individual lee el CV con Claude** (`cv_extract`, igual que la carga masiva), que lee PDF de texto y escaneados sin OCR aparte. Si la IA no está configurada o falla, cae al lector de texto y lo dice. El campo Edad ya no es numérico con flechitas: el 15 del candidato de prueba salía de la rueda del mouse o la flechita sobre `min: 15`.
- **Log técnico de la lectura:** cada lectura queda en `ai_runs` y en Configuración → Logs técnicos → IA muestra qué campos encontró y la edad tal como la leyó (sin los demás valores). Al dar de alta, la lectura se pasa de `cv_upload` a la postulación (`relinkAiRuns`) y se puede abrir la ficha desde el log.
- **Edición completa de la vacante:** el descriptivo suma competencias funcionales y de liderazgo ("Nombre: nivel" por línea) y un paso 8 con relaciones de trabajo, proceso de selección, canales de publicación y texto de la vacante. En Evaluación IA se editan a mano reglas del prefiltro, preguntas (texto, regla, tipo de respuesta y orden) y mínimos psicométricos con su bloqueante; la edad sigue siendo solo alerta.
- **`cv_version`** (migración 0026): cada edición sube `version`, pero solo generar con IA o cambiar pesos y umbral mueve `cv_version`, y la ficha compara el score contra esa. Editar preguntas o reglas ya no pide recalificar los CV.
- **`salary_is_blocking`**: el sueldo arriba del máximo puede ser bloqueo (por defecto, como hasta hoy) o solo alerta, mientras Prime decide (`tasks.md` §9). Lo aplicará el prefiltro de WhatsApp.
- **Cada edición de la vacante queda en `audit_log`** con `edit_profile` y la sección y versión (`src/lib/audit.ts`); se ve en Logs técnicos → Accesos y cambios.


### 12.13 Clientes de Prime, contraseñas y Configuración, migración 0027 (26 de octubre de 2026)

- **Razón social y nombre comercial del cliente** (migración 0027, `clients.legal_name` y `trade_name`): la ficha de clientes de Prime trae cliente, razón social, nombre comercial, giro, domicilio, responsable, puesto, teléfono, correo y reclutador asignado. `name` sigue siendo el nombre corto que se ve en todo el sistema. El "reclutador asignado" del cliente no se guarda: los reclutadores se asignan por vacante (§2.2).
- **Carga inicial de clientes por SQL** (26 oct): 8 clientes nuevos (BURGUER BAR JOINT, SCORPION, ORANGE, DEL FRUTO, GRAFICOS LA CENTRAL, PRIME HR, MC2 ARQUITECTOS, BIG DATA) y el Telasist de prueba actualizado con los datos de la lista (mismo id; sus vacantes y candidatos de prueba siguen ahí). Grupo Huerta (3 razones sociales) queda para después. Correos no válidos se dejaron vacíos. Lo que Prime tiene que corregir está en `datos_errores.md`. El Excel original vive en `excel/` y **no está en `.gitignore`** (trae correos y teléfonos).
- **Contraseña olvidada y restablecer** (§2.2): el login fallido dice si el correo existe y qué hacer según el rol; el admin pide su enlace de recuperación; el admin restablece la de reclutadores y clientes con una temporal.
- **Configuración rediseñada:** pestañas Usuarios, Integraciones y Tareas automáticas; "Crear usuario" en un modal con contraseña temporal generada (el aviso muestra la de la cuenta recién creada); tabla con filas de color por rol (admin azul, reclutador verde, cliente naranja), leyenda que filtra y buscador; **Ver** abre la ficha de reclutadores y clientes (datos, contraseña, rol, vacantes asignadas, acceso). Desde la ficha del reclutador se eligen sus vacantes (checklist por cliente, `setRecruiterProfiles`): es la misma asignación de Perfiles → Reclutadores vista desde el otro lado, con los mismos triggers (solo reclutadores activos e historial). Los admins no tienen ficha. `setUserRole` rechaza cambiar a otro admin o a uno mismo; al dejar de ser reclutador, la base lo saca de sus vacantes (`users_release_assignments`). Modal reutilizable en `src/components/ui/modal.tsx`.

### 12.14 Periodo en el Tablero (27 de octubre de 2026)

- **Selector de periodo** arriba del Tablero, para admin y reclutador (`src/components/filters/date-range-picker.tsx`): atajos que aplican con un clic (Hoy, últimos 7, 30 y 90 días, Este mes, Mes pasado, Este año) y calendario para un rango propio (día inicial, día final, Aplicar), con dos meses en pantalla ancha, uno en celular (hoja desde abajo) y navegación con teclado. No deja elegir días futuros ni rangos de más de tres años. Predeterminado: últimos 30 días.
- **URL:** `?periodo=7d` o `?desde=2026-10-01&hasta=2026-10-15`; se combina con `reclutador` (cada filtro conserva el otro). Los días son calendario de `APP_TIMEZONE` (`src/lib/date-range.ts`, mismos enteros que `dayIndex`).
- **Qué cambia con el periodo:** postulaciones, entrevistas realizadas y contratados (con la comparación contra el mismo número de días anteriores), la tendencia (por día hasta un mes, por semana hasta seis meses, por mes arriba), indicadores, conversión entre etapas (de las postulaciones recibidas en el periodo) y contratados en la carga por reclutador. **Qué no cambia:** lo que hay ahora (en prefiltro, psicométricos, expedientes, requiere atención, estancados, vacantes activas, agenda y los resúmenes diarios). Las tarjetas de "ahora" lo dicen en su texto.
- Sin dependencias nuevas; los datos siguen saliendo de `v_pipeline` con RLS, así que el reclutador solo ve el periodo de sus candidatos.

### 12.15 Editar los datos del candidato, migración 0028 (27 de octubre de 2026)

- **Botón "Editar datos"** en la ficha del candidato, debajo de sus datos (`src/components/candidate/edit-candidate.tsx`, acción `updateCandidate` en `src/actions/candidates.ts`). Corrige nombre, teléfono, correo, edad (18 a 80), fecha de nacimiento, municipio, zona, escolaridad, notas e identidad (CURP, RFC, NSS y domicilio, que hasta hoy no tenían pantalla). Los datos son de la persona: el cambio se ve en todas sus postulaciones.
- **Quién:** lo deciden las políticas de 0015 (admin, o el reclutador con una postulación asignada de esa persona). La acción usa la sesión del usuario; sin service role.
- **Reglas:** el teléfono sigue siendo la identidad y es único (si ya es de otra persona, no deja); la CURP también es única. Un teléfono o correo nuevo pasa por `is_blacklisted` como en el alta: al reclutador no se le dice el motivo y al admin le llega el aviso de intento. CURP y RFC se guardan en mayúsculas sin espacios; NSS solo con dígitos.
- **Registro:** cada edición queda en `audit_log` con `edit_candidate` (migración 0028, archivo `supabase/manual/15_editar_candidato.sql`) contra la postulación desde la que se editó, con los campos que cambiaron y sin sus valores. Se ve en Configuración → Logs técnicos → Accesos y cambios.
- Pendiente para cuando exista WhatsApp: si cambia el teléfono de alguien con conversación abierta, el contacto de Whaapy (`whaapy_contact_id`) sigue apuntando al número viejo.
- Desde 0037 lo edita solo el responsable del postulante (y los admins); entre 0029 y 0037 podía cualquier reclutador de la vacante (§12.31).

### 12.16 El reclutador ve toda su vacante, migración 0029 (27 de octubre de 2026)

> **Sustituida el 2 dic 2026 por §12.31** (un responsable por postulante, migración 0037). Se conserva como historia.

Decisión del usuario: no se asigna reclutador a cada persona; quien trabaja una vacante ve a todos sus postulantes.

- **Base** (`supabase/migrations/0029_vacancy_scope.sql`, archivo `supabase/manual/16_reclutador_ve_su_vacante.sql`): `app.can_access_application` y `app.can_access_candidate` preguntan "¿la vacante es mía?"; las políticas `applications_select_recruiter` y `applications_update_recruiter` usan `app.assigned_profile_ids()`. Todo lo que cuelga de la postulación o del candidato (entrevistas, psicométrico, documentos, WhatsApp, historial, portal, BI) hereda la regla sin cambios.
- **Funciones de 0015 apagadas:** `app.next_recruiter_for_profile` devuelve null, `app.distribute_unassigned_applications` no hace nada y quitar a un reclutador no toca las postulaciones. El trigger de alta sigue guardando como `assigned_recruiter_id` al reclutador que captura a mano. Los valores anteriores de esa columna se quedan como dato histórico; no deciden nada.
- **Avisos:** `notify_application` va a admins y a los reclutadores de la vacante. El aviso de candidato nuevo ("Nuevo candidato: …", `candidate_assigned`) llega a todos los reclutadores de la vacante menos a quien lo capturó; en una carga masiva llega uno por CV.
- **App:** se quitó "Reclutador asignado" de la ficha (la acción `assignApplicationRecruiter` y `components/candidate/assigned-recruiter.tsx` quedan sin pantalla), el nombre del reclutador en el historial de la persona, los conteos por reclutador y el aviso de "sin reclutador" de la pestaña Reclutadores, y los avisos viejos de Configuración y de la carga masiva. El filtro por reclutador y la "Carga por reclutador" del Tablero, y el filtro de Entrevistas, cuentan por las vacantes que trabaja cada uno (`listRecruiterProfiles`, `inRecruiterScope` en `src/lib/queries/assignments.ts`); dos reclutadores de la misma vacante cuentan los mismos candidatos. "Sin asignar" pasó a "Vacantes sin reclutador".
- **Pruebas:** `scripts/rls-lite/candidates.test.mjs` reescrito para la regla nueva; `admin-tools` y `manual-capture` ajustados; prueba O en `manual-sql.test.mjs`.
- La exportación a Excel conserva la columna "Reclutador" (quien lo capturó; en postulaciones anteriores al 27 oct, el que tenía asignado).

### 12.17 Reclutadores al crear la vacante y levantamiento desde el descriptivo, migración 0030 (28 de octubre de 2026)

- **Reclutadores al crear:** el levantamiento (Perfiles → Nuevo levantamiento y el "+" de Vacantes en la ficha del cliente) muestra a un admin la lista de reclutadores activos (`listActiveRecruiters`). Con "Guardar y crear vacante", `saveIntake` asigna a los marcados con la misma RPC `set_profile_recruiters` (queda el historial). Guardar borrador no asigna. "Crear vacante" desde un borrador sigue sin selector: se asigna en la pestaña Reclutadores. Si la RPC falla, la vacante ya existe y se sigue a su ficha (el error va a los logs del servidor).
- **Subir descriptivo:** arriba del levantamiento, "Subir descriptivo" manda el D.P. del cliente (PDF, también escaneado, o Word .docx, hasta 4 MB) a la acción `readJobDescription` (`src/actions/intakes.ts`, admin o reclutador). Claude lee el PDF directo; del Word se saca el texto con `mammoth`. La tarea `intake_extract` (`src/lib/ai/tasks/extract-intake.ts`, prompt `src/lib/ai/prompts/intake-extract.ts`, esfuerzo medio) devuelve las secciones II a VII y las notas; no toca la sección I (la empresa se elige del catálogo). El .doc antiguo se rechaza con instrucción de guardarlo como .docx o PDF.
- **No pisa lo capturado:** el formulario junta lo leído con lo que ya tiene (`fillEmptyPosition`, `src/lib/domain/intake-form-data.ts`): solo llena lo vacío; "Indistinto" cuenta como vacío y las plazas se toman del documento si el formulario tiene 1. Remonta los pasos 2 a 7 y lleva al paso 2 a revisar. No se guarda nada hasta que quien captura guarde el levantamiento, y el archivo no se conserva.
- **Base** (`supabase/migrations/0030_intake_extract_kind.sql`, archivo `supabase/manual/17_lectura_de_descriptivo.sql`): valor `intake_extract` en `ai_run_kind`. Cada lectura queda en `ai_runs` con `entity_type = 'intake_upload'` (todavía no hay levantamiento). Prueba P en `manual-sql.test.mjs`. Aparece en Logs técnicos como "Lectura de descriptivo" y en Configuración → Prompts de IA.
- `next.config.ts`: `serverActions.bodySizeLimit = "5mb"` para que el archivo llegue por acción del servidor (Vercel acepta hasta 4.5 MB por petición) y `mammoth` en `serverExternalPackages`.

### 12.18 Canales Indeed, OCC y Computrabajo, migración 0031 (28 de octubre de 2026)

- `source_channel` suma `indeed`, `occ` y `computrabajo` (`supabase/migrations/0031_job_board_channels.sql`, archivo `supabase/manual/18_canales_bolsas.sql`, prueba Q en `manual-sql.test.mjs`). Son las tres bolsas con más postulantes de Prime; antes quedaban como "Otro" o "Pandape".
- La app los toma de `CHANNEL_LABELS` (alta, carga masiva, canales publicados de la vacante, filtros, Reportes, exportación) y les da color en `channel-dot.tsx`. Los canales por omisión del descriptivo no cambian (Pandapé multipublica en esas bolsas).
- Las postulaciones viejas guardadas como "Otro" no se reclasifican solas.

### 12.19 Microsoft 365 Empresa Básico con `onmicrosoft.com` (30 de octubre de 2026)

- En la junta se confirmó que Prime no tiene Microsoft 365: sus correos y su DNS están en cPanel, con Neolo. La integración de Outlook y Teams necesita un buzón de Exchange Online, así que se contrata **Microsoft 365 Empresa Básico** con Teams incluido: 6 reclutadores y `entrevistas@`, 7 licencias. No sirve Teams Essentials; E1 funciona, pero no aporta nada que se use.
- Las cuentas son `@primehrinnovation.onmicrosoft.com`. No se conecta el dominio ni se cambian los MX; el correo de cPanel sigue igual y las respuestas de Microsoft se reenvían ahí. `admin@` administra y no lleva licencia. El dominio propio se puede conectar después a las mismas licencias.
- Fireflies entra con `entrevistas@primehrinnovation.onmicrosoft.com` (`FIREFLIES_INVITEE`). Resend sigue con `primehrinnovation.com.mx`, se abre con `contacto@` y sus registros van en el Zone Editor de cPanel.
- Sin confirmar: si una cuenta de Fireflies graba reuniones simultáneas. Pasos en `junta.md`.

### 12.20 WhatsApp por Whaapy: envío manual y webhook (13 de noviembre de 2026)

- `src/lib/integrations/whaapy.ts`: cliente (texto, plantilla, conversación por teléfono, historial, plantillas, descarga de archivos y firma del webhook). Envía la plantilla en formato Meta con `language.code`.
- `/api/webhooks/whaapy` guarda cada aviso en `webhook_events` y lo procesa con `src/lib/whatsapp/ingest.ts` (service role). Un número que no es de ningún candidato no abre conversación ni da de alta a nadie (la lista negra no entra en juego). Un `message.sent` que no salió de Prime (inbox de Whaapy) apaga la IA de Whaapy en esa conversación (3 dic: `PATCH /conversations/v1/{id}/ai` con `aiEnabled: false`, permanente); `conversation.assigned` pasa la conversación a "Con reclutador".
- Los archivos entrantes se bajan a `wa-media/{candidate_id}/whatsapp/{message_id}.{ext}` con la tarea `wa_media_fetch`, que el webhook corre en el momento (la URL de Whaapy dura 24 h).
- Ficha → WhatsApp: caja para mandar texto (ventana de 24 h) o una plantilla aprobada en Whaapy, y "Traer de Whaapy" para copiar los últimos 100 mensajes. Todo con la sesión del usuario: RLS (`can_access_candidate`) decide. **Cambiado el 3 dic:** un texto que manda un reclutador (ficha o inbox de Whaapy) apaga la IA de Whaapy en esa conversación (`setConversationAi`, `ai_paused = true`); no vuelve sola. Las plantillas no la apagan: ni las de la ficha, ni las del sistema (`system-send.ts`), ni las de automatizaciones de Whaapy. Botón "Apagar IA / Encender IA" en el panel de la conversación (`whatsapp-ai-toggle.tsx`, acción `setWhatsAppAi`). La llave necesita el scope `conversations:write`; si falla, el mensaje sale igual y la ficha avisa.
- Sin migración: las tablas son de 0006 y sus políticas de 0015.
- Pendiente: abrir los archivos desde la ficha (URL firmada con `log_audit`), aviso al reclutador cuando el candidato contesta (hecho el 8 dic con `notify_wa_inbound`, ver §12.32), botón para reanudar a Vale, y el agente de prefiltro con `wa_first_contact`.

### 12.21 Recordatorio de entrevista por WhatsApp un día antes (23 de noviembre de 2026)

- Plantilla aprobada en Whaapy: `confirmacion_entrevista_utility` (es_MX): {{1}} nombre, {{2}} vacante, {{3}} fecha y hora ("martes 24 de noviembre a las 10:30 (hora del centro de México)"), {{4}} enlace de Teams. Se puede cambiar con `WHAAPY_TEMPLATE_INTERVIEW`. La fila `prime_confirmacion_entrevista` de `wa_templates` (0017) no se usa.
- `interview_reminders` (diaria, 8:00 en `recurring.ts`, la misma hora del cron) encola un `interview_confirm` por cada entrevista `scheduled` o `confirmed` de mañana (día local). Si se agenda o reagenda cuando ese barrido ya pasó (hoy para mañana o para hoy), `scheduleInterview` / `rescheduleInterview` lo encolan y sale en el momento.
- Llave `interview_confirm:{interview_id}:{scheduled_at}`, buscada en pendientes, corriendo y terminadas: no se manda dos veces, y reagendar a otra hora deja salir uno nuevo. Antes de mandar se relee la entrevista: si se canceló, cambió de hora o ya empezó, no se manda. Sin teléfono o sin enlace falla sin reintentar (queda en Logs).
- El mensaje se guarda en `wa_messages` con `sent_by = 'system'` en la conversación más reciente del candidato (o una nueva), y se ve en la ficha.
- `runDueTasks` ya no corta cuando un lote viene incompleto: las tareas que encola el barrido corren en el mismo cron.
- Lógica en `src/lib/whatsapp/interview-reminder.ts`. Sin migración (`scheduled_tasks.type` es texto).
- **Desde el 18 dic 2026** (pedido de Denisse): agendar lleva dos casillas marcadas, "Avisar por WhatsApp de la entrevista" (`notify_whatsapp`) y "Avisar por email de la entrevista" (`notify_email`, solo con Outlook conectado). Sin WhatsApp no se encola la confirmación del momento; el recordatorio del día anterior a las 8:00 sale igual. Sin email el evento se crea en el calendario sin invitar al candidato (el entrevistador interno sí va). Reagendar solo muestra la de WhatsApp: el evento ya existe y Outlook avisa a quienes ya invitó. "Reagendar a esa hora" (propuesta del candidato) manda la confirmación siempre.

### 12.22 WhatsApp automático al candidato (23 de noviembre de 2026)

Decidido con el usuario el 23 nov: primer contacto automático al dar de alta (**retirado el 4 dic 2026: ni el alta ni Sugeridos mandan nada por WhatsApp**), casilla marcada al descartar (**retirada el 4 dic 2026 junto con la solicitud de documentos**), aviso de privacidad en `https://catch-your-talent-sa-cv.pandape.computrabajo.com/Privacy` (`PRIVACY_NOTICE_URL`). Pandapé (la integración del ATS) queda fuera del alcance.

- `src/lib/whatsapp/system-send.ts`: `sendSystemTemplate()` manda una plantilla del sistema (service role), la guarda en `wa_messages` con `sent_by = 'system'` en la conversación más reciente del candidato y valida que la plantilla esté aprobada y tenga las variables esperadas. Nombres por variable de entorno (`variables.md`).
- `src/lib/whatsapp/candidate-flows.ts`, tareas de la cola:
  - `wa_first_contact`: **desde el 4 dic 2026 nadie lo encola**: ni el alta (`registerCandidate`, individual y carga masiva) ni "Agregar a la vacante" desde Sugeridos (`src/actions/suggestions.ts`). El handler y `enqueueFirstContact` se conservan para el agente de prefiltro. El aviso de privacidad ya no le llega solo al candidato.
  - `wa_psych_link`: lo encola `savePsychSent` con la casilla "Mandar el enlace por WhatsApp" (marcada). Una vez por enlace; si se corrige el enlace, sale el nuevo. Sin fecha límite capturada pone 2 días y la guarda.
  - `wa_psych_reminder`: a las 12 h y a las 48 h de mandar el enlace, mientras no tenga resultado ni haya pasado la fecha límite. Reusa `enlace_psicometrico_utility`.
  - **Retirados el 4 dic 2026** (a pedido del usuario): `wa_docs_request`, `wa_docs_reminder` y `wa_discard`. `setStage` ya no encola nada de WhatsApp, se quitó la casilla "Avisar por WhatsApp" del descarte y el barrido diario ya no manda recordatorios de documentos (tampoco a quienes ya se les habían pedido). Los handlers se conservan sin uso. Lo de abajo describe cómo funcionaban.
  - `wa_docs_request`: al pasar a Documentos (`setStage`, desde la ficha o el tablero) manda la lista de obligatorios que faltan (`document_types.required`; recibido, en revisión o validado ya cuentan).
  - `wa_docs_reminder`: a las 24 h y a las 48 h de pedirlos, mientras siga en Documentos y falte algo. Reusa `solicitud_documentos_utility`.
  - `wa_discard`: al descartar con "Avisar por WhatsApp" marcada. Si se reabre antes de que salga, no sale.
  - `wa_reminders` (diaria, 8:00) encola los recordatorios que ya tocan. Con un solo cron al día, un recordatorio "de 12 h" sale en el primer cron después de cumplirse.
- Todo se relee justo antes de mandar; las llaves de la cola (`wa_*:{id}`) se buscan también en tareas terminadas, así que nada sale dos veces. Si la plantilla todavía no está aprobada en Whaapy, la tarea falla sin reintentar y queda en Logs.
- Plantillas nuevas para dar de alta en Whaapy: `siguientes_pasos.md` §4.

### 12.23 Correos automáticos por Resend (23 de noviembre de 2026)

Decidido con el usuario el 23 nov: todo sale con el cron de las 8:00 (plan Hobby) y cuenta el día que terminó ayer. `clients.daily_report_time` y `weekly_report_time` quedan sin uso; `weekly_report_dow` sí decide el día del semanal.

- `src/lib/email/send.ts`: Resend por su API REST (sin SDK), `RESEND_API_KEY` y `RESEND_FROM`.
- `src/lib/email/reports.ts`, tareas diarias en `recurring.ts`:
  - `report_daily_internal`: los admins reciben todo en un correo; cada reclutador activo con vacantes, su versión solo con esas vacantes (misma regla que `app.assigned_profile_ids()`, filtrada a mano porque corre con service role).
  - `report_daily_client`: a cada cliente con vacantes activas y candidatos desde Psicométrico; sin candidatos no se manda. Destinatarios: `report_recipients` o, si está vacío, `contact_email`.
  - `report_weekly_client`: a los clientes cuyo `weekly_report_dow` es hoy, con el PDF adjunto (`src/lib/email/weekly-pdf.tsx`, `@react-pdf/renderer`, en `serverExternalPackages`). El PDF se guarda en el bucket `reports` (`{client_id}/{report_run_id}.pdf`).
- Cada envío queda en `report_runs`. Antes de mandar se busca el mismo tipo, cliente, periodo y destinatarios ya enviado: reintentar no duplica correos.
- `src/lib/email/schedule.ts`: `reportReferenceNow()` (ayer a las 23:59) lo usan el envío y la vista previa de Reportes, que ahora muestra exactamente lo que sale. Textos: "Entrevistas de hoy", "Avanzó ayer".
- `/api/cron/tick` se vuelve a llamar solo (hasta 6 vueltas, `?hop=`) si la cola no terminó en sus 60 s.
- **Entrevistas próximas (27 nov):** `upcomingInterviews()` en `src/lib/email/data.ts` lista las agendadas o confirmadas como "Mañana a las 10:00 · candidato · vacante · con quién". El diario interno agrega "Próximos días" (de mañana a 7 días, con tipo y cliente). El diario al cliente agrega las suyas de hoy y mañana, y el semanal (correo y PDF) las de los próximos 7 días. Al cliente solo le salen las entrevistas con el cliente, nunca las de Prime.

### 12.24 Transcripción de Teams en lugar de Fireflies (24 de noviembre de 2026)

Decidido con el usuario el 24 nov: Fireflies graba como máximo 1 reunión a la vez (3 en Business) y Prime quiere grabar **todas**, aunque se empalmen. Se usa la grabación y transcripción de Teams, que vienen en la licencia de cada reclutador. Fireflies queda fuera salvo que se ponga `FIREFLIES_INVITEE` (ya no se invita a `fred@fireflies.ai` por omisión).

- Permisos delegados nuevos con consentimiento de admin: `OnlineMeetings.ReadWrite` y `OnlineMeetingTranscript.Read.All`. Se piden solo con `TEAMS_TRANSCRIPTS=1`: sin el consentimiento, pedirlos haría fallar el refresh del token y con él agendar.
- Al agendar (y al recrear al reagendar), `enableAutoRecording()` busca la reunión por su enlace (`/me/onlineMeetings?$filter=JoinWebUrl eq …`) y le pone `recordAutomatically` y `allowTranscription`. Si falla, la entrevista queda agendada y el aviso pide grabar a mano.
- `src/lib/teams/transcripts.ts`: lee las transcripciones de la reunión con el token del organizador (`calendar_owner_id`), convierte el WebVTT en intervenciones y guarda `interview_transcripts` (`text`, `sentences`, `duration_sec`) con service role. Sin migración: la tabla ya existía; `fireflies_transcript_id` queda vacío.
- Tareas: `teams_transcript` (una entrevista, 4 intentos) y `teams_transcripts` (barrido diario 8:00, entrevistas de los últimos 3 días sin transcripción). Cerrar la entrevista como realizada la encola y la intenta al momento; la ficha tiene "Traer transcripción de Teams".
- Ficha → Entrevista: la transcripción por persona y minuto, solo staff (RLS de `interview_transcripts`). El estado de la entrevista no cambia.
- Reagendar reescribe el cuerpo del evento con el enlace de Teams: la actualización que manda Exchange no siempre conservaba el bloque de Teams.
- Siguiente: `interview_analysis` con la transcripción (hallazgos en `interviews.findings`).

### 12.25 Candidatos sugeridos de otras vacantes, migración 0032 (27 de noviembre de 2026)

Decidido con el usuario el 27 nov: la IA puede proponer para una vacante a personas que ya pasaron por Prime en **otras vacantes, de cualquier cliente** (p. ej. alguien de Telasist para otro cliente). Se descartó una "Bolsa Prime" curada a mano: entran todos para tener más opciones, menos las exclusiones de abajo.

- **Solo admin** (`suggest_candidates`, en `app.has_permission()` y `permissions.ts`): las sugerencias muestran personas de vacantes que el reclutador no trabaja, así que no se abren a reclutadores (§2.3). El cliente no ve nada de esto.
- **Quién entra** (`public.suggestion_pool`, solo service role): todos, menos lista negra, quien sigue en proceso en alguna vacante, quien trabaja por Prime (contratado sin seguimiento "se fue"), quien ya está postulado a la vacante y quien ya fue sugerido para ella (también los descartados con "No me sirve"). Los "inactivos" (§12.10) **sí** entran: son justo la gente libre.
- **Cómo se elige**: columna `candidates.cv_tsv` (texto del CV en español, índice GIN) contra el puesto (pesa doble), requisitos y actividades de la vacante. Los 12 más parecidos pasan a la IA, que los califica con el mismo prompt y pesos del score del CV (`scoreCvAgainstProfile` en `tasks/score-cv.ts`; `ai_runs` con `entity_type = 'profile_suggestion'`). Un CV sin texto extraído (PDF escaneado) no entra.
- **Cola**: `profile_suggestions` arma la lista y encola un `suggestion_score` por sugerido. El botón **"Correlacionar candidatos de otra vacante"** del menú de la vacante (solo admin) abre la pestaña **Sugeridos** y corre todo al responder (6 a la vez, `maxDuration = 60`); lo que no alcance lo retoma la cola. La lista se refresca sola mientras califica. Requiere la evaluación de IA de la vacante.
- Cada sugerido muestra **todas sus postulaciones** en Prime (vacante, cliente, etapa o motivo de descarte y fecha), con enlace a cada ficha.
- **Agregar a la vacante**: postulación nueva con canal "Bolsa Prime" (`prime_pool`) y el score ya calculado; no se le manda WhatsApp (el primer contacto se retiró el 4 dic 2026, §12.22). La postulación original no cambia. Desde ese momento la ven los reclutadores de la vacante.
- Tabla `profile_candidate_suggestions` (RLS: solo admin lee y actualiza; la cola inserta). Archivo manual `19_sugeridos_otras_vacantes.sql`. Pruebas en `scripts/rls-lite/suggestions.test.mjs` y caso R de `manual-sql.test.mjs`.
- **Pendiente con Prime**: confirmar que el aviso de privacidad cubre ofrecer al candidato en vacantes de otros clientes (LFPDPPP). Desde el 4 dic 2026 ya no sale el primer contacto por WhatsApp, así que el aviso no le llega con la vacante nueva.

### 12.26 Correo de confirmación al agendar una entrevista (27 de noviembre de 2026)

Decidido con el usuario el 27 nov: a **quien agenda** la entrevista le llega un correo "quedó agendada correctamente", **desde su propio Outlook** (no Resend). El entrevistador, si es otra persona, ya recibe la invitación de Outlook; el candidato no ve este correo.

- Permiso delegado nuevo `Mail.Send` con consentimiento de admin en Entra ID. Se pide solo con `OUTLOOK_MAIL_SEND=1` (mismo cuidado que `TEAMS_TRANSCRIPTS`: sin el consentimiento, pedirlo haría fallar el refresh del token y con él agendar).
- Tarea `interview_confirm_email` (3 intentos; 401/403 no se reintenta). La encola `scheduleInterview` solo si el evento se creó en Outlook y corre al responder. `src/lib/interviews/confirmation.ts` arma el correo: candidato, teléfono, vacante y cliente, fecha y hora, duración, entrevistador, enlace de Teams y enlace a la ficha. `/me/sendMail` sin guardar en Enviados.
- Reagendar y cancelar no mandan correo (Outlook ya actualiza el calendario). Sin migración.
- **Entrevistas sin enlace de Teams** (27 nov; aviso "falló una tarea automática" de `interview_confirm`). Con Outlook conectado, Outlook a veces crea el evento y la reunión de Teams llega segundos después: antes se preguntaba una sola vez y la entrevista quedaba sin enlace. Ahora `createTeamsEvent` reintenta ~6 s; si aun así no llega, la entrevista se guarda y el aviso dice por qué (calendario sin Teams habilitado, `allowedOnlineMeetingProviders`, o Teams tardó). El recordatorio vuelve a pedir el enlace al evento y lo guarda; reagendar también lo recupera, y un enlace pegado en Reagendar ahora sí se guarda cuando el evento de Outlook no tiene. Sin Outlook conectado, el enlace es obligatorio al agendar.
- **WhatsApp al agendar** (27 nov, decidido con el usuario): la plantilla `confirmacion_entrevista_utility` sale **en el momento** de agendar o reagendar (tarea `interview_confirm` con `kind: "scheduled"`, llave `interview_scheduled:{id}:{hora}`), además del recordatorio del día anterior a las 8:00 (`kind: "reminder"`). El recordatorio no sale si la confirmación salió hace menos de 18 h. Ya no hace falta el "si el barrido ya pasó" (`sweepAlreadyPassed`, quitado). El candidato con correo recibe además la invitación de Outlook; el reclutador, el correo de §12.26.

### 12.27 Reportes por fecha, migración 0033 (27 de noviembre de 2026)

Pedido por el usuario el 27 nov: poder elegir fechas en Reportes.

- **Desde y Hasta** en los filtros de Reportes (con atajos: últimos 7 y 30 días, este mes, mes pasado). Son días locales de México: de las 00:00 de "desde" a las 24:00 de "hasta".
- Sin fechas se leen las vistas `v_bi_*` como antes. Con fechas, `src/lib/queries/reports.ts` llama a las funciones `bi_funnel`, `bi_channel`, `bi_stage_durations`, `bi_discard_reasons` y `bi_prefilter_failures` (migración 0033). Devuelven las mismas columnas. Son `security invoker`, así que aplican la misma RLS (el reclutador, solo sus vacantes); anon no las puede llamar.
- Qué fecha cuenta: embudo y canales, la postulación (`applied_at`); tiempos por etapa, cuando empezó la estancia; descartes, `discarded_at`; prefiltro, `answered_at`. "Correos enviados" filtra por `report_runs.created_at`.
- **Vista previa de correos:** "Día de envío" arma el correo como saldría ese día a las 8:00. Sirve para ver las entrevistas de un día futuro. Las etapas de los candidatos son las de hoy.
- SQL manual: `supabase/manual/20_reportes_por_fecha.sql`. Pruebas: `scripts/rls-lite/bi-range.test.mjs` y caso S de `manual-sql.test.mjs`.

### 12.28 Distintivo de contratado, migración 0034 (27 de noviembre de 2026)

Pedido por el usuario el 27 nov: que el contratado lleve un distintivo en la base y que al sacarlo de Contratado salga un aviso y se le quite.

- `candidates.hired_badge_at` (cuándo lo contrataron; null = sin distintivo) y `candidates.hired_application_id` (por qué postulación). Va en la persona para que se vea en cualquier vacante.
- Lo mantiene la base: el trigger `applications_hired_badge` lo pone al entrar a Contratado y lo recalcula al salir (cancelar la contratación, descartar o borrar la postulación). Si tiene otra postulación contratada, se queda con esa. El candado `candidates_guard_hired_badge` impide escribirlo a mano, ni al editar ni al dar de alta. Se expone en `v_pipeline`.
- "Se fue" en los seguimientos no lo quita: la postulación sigue en Contratado.
- UI (`HiredBadge`): en su postulación, "Contratado · 12 nov" (verde). En cualquier otra vacante, "Ya contratado por Prime" (ámbar), sin decir el cliente. Sale en la tarjeta del tablero, la lista de Candidatos y el encabezado de la ficha.
- Sacar de Contratado: en la ficha ("Cancelar contratación") y ahora también arrastrando la tarjeta en el tablero. Las dos abren `LeaveHiredDialog`: "Lo sacarás de Contratados y se le quitará el distintivo de contratado", con motivo obligatorio. En la columna Contratado sigue sin poder soltarse.
- **Confirmación al contratar:** "Avanzar a Contratado" en la ficha abre `HireConfirmDialog` (distintivo, fecha de contratación, seguimientos a 30, 90 y 180 días). El Vo.Bo. del cliente en el portal también pide confirmar. En el tablero no se puede soltar en Contratado.
- **Corregir un error:** el distintivo sigue a la etapa, así que se corrige la etapa. Desde la app, "Cancelar contratación" (o arrastrar fuera de Contratado) lo quita, y volver a contratar lo pone. Desde código o SQL, cualquier cambio de etapa (`set_application_stage`, o un `update applications set stage`) lo recalcula. Si alguna vez quedara desfasado, `select app.refresh_hired_badge('<candidate_id>')` en el SQL Editor lo vuelve a calcular. El candado solo impide escribir las dos columnas a mano: así nunca contradicen la etapa.
- SQL manual: `supabase/manual/21_distintivo_contratado.sql` (los ya contratados reciben su distintivo al correrlo). **Corrido en producción el 27 nov (5 ok).** Pruebas: `scripts/rls-lite/hired-badge.test.mjs` y caso T de `manual-sql.test.mjs`.

### 12.29 Correos automáticos por Outlook en lugar de Resend (27 de noviembre de 2026)

Decidido con el usuario el 27 nov: no se usa Resend. Los tres reportes (diario interno, diario al cliente y semanal con PDF) salen desde el buzón compartido `reportes@primehrinnovation.com.mx`.

- **Sin licencia nueva:** un buzón compartido es gratis hasta 50 GB.
- **Permiso:** `Mail.Send` de aplicación **restringido a ese buzón** con RBAC for Applications de Exchange (`New-ManagementScope` + `New-ManagementRoleAssignment -Role "Application Mail.Send"`). **No** se da `Mail.Send` de aplicación en Entra ID, que valdría para todos los buzones. Pasos en `microsoft365-pasos.md` paso 6b.
- `src/lib/email/send.ts`:
  - Token de aplicación (client credentials con `MICROSOFT_CLIENT_ID`/`SECRET`, `MICROSOFT_TENANT_ID` obligatorio, cacheado en memoria) y `POST /users/{REPORTS_MAILBOX}/sendMail`, con el PDF como `fileAttachment` y copia en Enviados de `reportes@`.
  - No depende de que alguien tenga su Outlook conectado.
  - 403 o buzón inexistente se marcan permanentes, sin reintento, con un mensaje que dice qué falta.
  - Resend queda solo como respaldo si no hay `REPORTS_MAILBOX`.
- `emailStatus()` alimenta Configuración → Integraciones ("Correos automáticos (Outlook)") y el aviso de la cola cuando falta algo.
- **Prueba:** botón "Mandarme un correo de prueba" en esa tarjeta, solo admin (`src/actions/email.ts`).
- Graph no devuelve id del mensaje: `report_runs.resend_message_id` guarda `outlook:<buzón>:<hora>`.
- Sin migración.


### 12.30 Entrevistas presenciales y por llamada, notas internas, migración 0036 (30 de noviembre de 2026)

Pedido por el usuario el 30 nov: no todas las entrevistas son por Teams.

- **Modalidad al agendar:** botones Teams, Presencial o Llamada (`interviews.platform`, valores nuevos `in_person` y `phone`). Teams sigue igual. Presencial pide **dirección** (`interviews.location`, obligatoria, se puede corregir al reagendar). Llamada no pide enlace ni dirección.
- **Outlook:** con Outlook conectado, presencial y llamada también crean el evento e invitan al candidato, pero **sin reunión de Teams** (`createTeamsEvent` con `online: false`); la presencial lleva la dirección como ubicación. Sin grabación, sin Fireflies y sin transcripción (`queueTranscript` solo para Teams).
- **WhatsApp:** la misma plantilla `confirmacion_entrevista_utility` (decidido con el usuario). En {{4}} va el enlace de Teams, "Presencial en <dirección>" o "Te llamaremos a este número a esa hora." (`PHONE_INTERVIEW_TEXT`). Si una presencial no tiene dirección, la tarea falla sin reintentar y lo dice.
- **Notas internas:** tabla `interview_notes` (una por entrevista), solo staff con acceso a la postulación (`app.can_access_application`). Van aparte porque el cliente lee la fila completa de `interviews`. Se capturan al agendar y con "Agregar/Editar notas internas" en cada entrevista; vacías se borran. El resultado de la entrevista (`summary` y `score`, botón "Editar resultado") no cambia.
- Pruebas en `scripts/rls-lite/interview-notes.test.mjs`; archivo manual `23_entrevista_presencial_llamada_notas.sql`.


### 12.31 Un responsable por postulante, migración 0037 (2 de diciembre de 2026)

Pedido por el usuario el 2 dic: notó que los reclutadores de una misma vacante se veían los candidatos entre todos (así quedó en 0029). Quiere seguir metiendo a varios reclutadores a una vacante, pero que cada postulante tenga un responsable, elegido en un select. Dos decisiones suyas del mismo día: lo que entra sin responsable **solo lo ve el admin**, y **solo el admin** elige o cambia al responsable.

- **Base** (`supabase/migrations/0037_candidate_owner.sql`, archivo `supabase/manual/24_responsable_por_postulante.sql`):
  - `app.can_access_application` y `app.can_access_candidate` vuelven a "la postulación es mía y sigo trabajando la vacante" (como en 0015); `applications_select_recruiter` y `applications_update_recruiter` igual. Todo lo que cuelga de la postulación o del candidato (entrevistas y sus notas, psicométrico, documentos, WhatsApp, portal, BI) hereda la regla sin tocar sus políticas.
  - Sin reparto por turno: `next_recruiter_for_profile` sigue devolviendo null. El trigger de alta de 0015 deja de responsable al reclutador que captura; un admin o el service role pueden mandar `assigned_recruiter_id` (se valida que trabaje la vacante, error 23514) o dejarlo vacío.
  - `app.guard_application_reassign` (0015) no cambia: solo admin o service role cambian al responsable, y solo a alguien de la vacante.
  - Quitar a un reclutador de la vacante (o desactivarlo, que borra sus asignaciones) pone en null el responsable de sus postulaciones **en proceso**; contratados y descartados lo conservan como dato, aunque él ya no los ve.
  - Avisos: `notify_application` a admins y al responsable. `candidate_assigned`: "Postulante sin responsable: …" a los admins cuando entra sin nadie; "Te asignaron a …" al responsable cuando se le asigna (no si lo capturó él).
- **La misma persona en dos vacantes:** `can_access_candidate` da acceso a la persona a cada responsable de alguna de sus postulaciones, así que comparten sus datos, documentos y conversación de WhatsApp (el teléfono es la identidad). Lo que es por postulación (etapa, entrevistas, psicométrico) no se comparte. El historial por teléfono sigue mostrando a cualquier reclutador vacante, cliente y etapa de las postulaciones ajenas, sin abrirlas.
- **App:**
  - Ficha: "Responsable" bajo los datos. El admin lo cambia con un select de los reclutadores de la vacante (`AssignedRecruiter` + `assignApplicationRecruiter`); el reclutador solo lo lee.
  - Alta individual y carga masiva: el admin elige al responsable (`OwnerSelect`, filtrado por la vacante elegida; en la carga masiva, uno para todo el lote). Al reclutador no se le muestra: queda él.
  - Candidatos: filtro "Responsable" (con "Sin responsable") y, para el admin, el responsable en cada tarjeta del kanban y en la lista; los que no tienen salen en ámbar. La exportación respeta el filtro y la columna se llama "Responsable".
  - Tablero y Entrevistas: el filtro por reclutador y la "Carga por reclutador" van por responsable (`src/lib/owner.ts`); "Sin responsable" agrupa lo que solo ve el admin. Se quitó `listRecruiterProfiles`.
- **Al aplicarlo en producción:** las postulaciones que hoy no tienen responsable (las que entraron entre el 27 oct y el 2 dic sin que un reclutador las capturara) dejan de verlas los reclutadores hasta que un admin las asigne. El archivo manual termina con una fila que dice cuántas son.
- **Pruebas:** `candidates.test.mjs` reescrito; `admin-tools`, `manual-capture`, `queue`, `suggestions`, `bi-range`, `hired-badge` e `interview-notes` ajustados; caso U en `manual-sql.test.mjs`.

### Buscar candidato en el alta (4 de diciembre de 2026)

Pedido por el usuario para postular a una persona ya registrada a otra vacante (de cualquier cliente) sin recapturarla.

- `Candidatos → Nuevo` abre con "Buscar candidato" (`src/app/(prime)/candidatos/nuevo/candidate-search.tsx`): por nombre, teléfono o correo. Cada resultado desglosa sus postulaciones (vacante, cliente, etapa, motivo de descarte, fecha) y enlaza su CV. "Usar" llena el formulario; al guardar, `registerCandidate` reutiliza a la persona por teléfono y le crea la postulación nueva. La original no cambia.
- `searchCandidates` (`src/actions/candidates.ts`) lee `candidates` con la sesión del usuario: RLS decide (§2.3). El admin encuentra a todos; el reclutador solo a las personas de las que es responsable. El desglose sale de `candidate_history_by_phone` (misma divulgación acotada de 0016) y el CV se abre por `/candidatos/[id]/cv` con una postulación suya.
- Una persona ya registrada con CV se califica (`cv_score`) contra la vacante nueva aunque no se suba otro archivo; antes solo se calificaba si se subía un PDF en el alta.

### Abrir los archivos de WhatsApp desde la ficha (4 de diciembre de 2026)

Cierra el pendiente de §12 ("abrir los archivos desde la ficha"). En la pestaña WhatsApp, cada foto, PDF, audio o video que mandó el candidato y ya está en `wa-media` es un enlace: `/candidatos/[applicationId]/whatsapp/[messageId]` lee el mensaje con la sesión del usuario (RLS decide), registra `log_audit('view_document', 'wa_message')` y redirige a una URL firmada de 60 s. Si el archivo no se pudo bajar de Whaapy (su URL dura 24 h), el globo dice "archivo no disponible".

### 12.32 Captación por redes sociales, migración 0038 (7 de diciembre de 2026)

Pedido por el usuario el 7 dic: un apartado solo para admin, "Captación redes sociales", con los contactos de Whaapy que traen el tag `fb` (lo pone una automatización de Whaapy a quien llega de un anuncio de Facebook), y que esos contactos entren solos a su vacante con responsable repartido parejo. Decisiones suyas: el disparador es `contact.created`; sin tag `fb` el flujo termina; la vacante sale de **frases asociadas a una vacante** que se buscan en el mensaje inicial; el reparto es "al azar parejo" (al que tenga menos, empates al azar).

- **Lo que se vio en los datos reales (7 dic):** el mensaje inicial casi siempre es el prellenado del anuncio, pero los anuncios de entonces mandaban textos genéricos ("¡Hola! Quiero más información", "¿Podrías darme más información de esta vacante?") que no dicen la vacante; por eso el texto de cada anuncio tiene que llevarla (ej. "me interesa la vacante Retención"). El primer mensaje también trae de Meta un `referral` con el id del anuncio (`source_id`); no se usa por ahora. Hasta ese día ningún contacto tenía tags. El webhook de Whaapy ("Crm") sí está suscrito a `contact.created`, pero en sus logs no lo entrega con los contactos que se crean al escribir (100 entregas revisadas el 7 dic: mensajes y `conversation.created`, ningún `contact.*`); por eso el disparador real es el primer `message.received` de un número que no es candidato, que trae `contact_id`.
- **Base** (`supabase/migrations/0038_social_leads.sql`, archivo `supabase/manual/25_captacion_redes_sociales.sql`):
  - `social_phrases`: frase → vacante (`phrase_normalized` único, sin acentos ni signos). Solo admin (RLS).
  - `social_leads`: un registro por contacto de Whaapy con lo que pasó (`no_tag`, `no_match`, `assigned`, `no_recruiter`, `already_applied`, `blacklisted`, `error`). Lo escribe el service role; lo lee solo el admin.
  - `public.pick_social_recruiter(profile_id)`: reclutador activo de la vacante con menos postulaciones en proceso en ella (sin contratados ni descartados), empates con `random()`; null si la vacante no tiene reclutadores. Solo service role. `next_recruiter_for_profile` no cambia.
- **Flujo:** webhook `message.received` de un número que no es candidato (o `contact.created`, si algún día llega) → tarea `social_lead`; cada mensaje vuelve a encolarla mientras el contacto siga en `no_tag`, `no_match` o `error`, así entra si el tag o la frase llegan después (llave `social_lead:<contact_id>`, corre en seguida). `src/lib/social/leads.ts`: lee el contacto en Whaapy (si no trae `fb`, revisa de nuevo hasta 3 veces cada 5 s porque la automatización lo pone después; luego termina), compara sus 3 primeros mensajes con las frases (gana la más larga contenida; vacantes cerradas no cuentan), revisa lista negra, crea o reutiliza al candidato por teléfono, lo postula con canal `facebook` y el responsable de `pick_social_recruiter`. Los avisos los manda el trigger de 0037. Un contacto ya resuelto no se repite.
- **App:** `/captacion` (menú, solo admin), dos pestañas:
  - **Contactos:** los de Whaapy (`POST /contacts/v1/search`; filtros por fecha en que empezó, nombre o teléfono, solo `fb` o todos, con o sin responsable), con lo que hizo el reparto (`social_leads`: mensaje inicial, vacante detectada, "Sin frase") y su **responsable en Prime** buscado por teléfono. En Whaapy nadie tiene agente asignado (0 de 262 contactos al 7 dic; los reclutadores no son agentes ahí), así que el responsable solo existe en Prime; sin él sale "Sin asignar" con botón Asignar. "Sin asignar" es que no tiene vacante y/o asesor (Prime, 10 dic): cuentan sus postulaciones en proceso; si todas están cerradas (contratado o descartado), cuenta el reclutador que tuvo.
  - **Frases/Tags:** una sola pestaña; primero Frases (alta, baja y "Ver candidatos", un modal con quienes llegaron con esa frase: los que el reparto identificó por ella y los que la traen en su primer mensaje aunque hayan entrado por tag o sigan sin alta, con etapa y responsable; de ahí hay liga a todos los de la vacante; `src/lib/queries/phrase-contacts.ts`, 24 dic) y luego Tags (alta, baja y botón "Asignar los que ya traen tag de vacante").
  - **Aviso por mensaje de WhatsApp (8 dic 2026, pedido del usuario; 0040-0041):** cada mensaje de entrada nuevo de un candidato (webhook `message.received`) llama `notify_wa_inbound`: aviso `wa_message` en la campana **solo a su reclutador responsable** de cada postulación no descartada (que siga trabajando la vacante y esté activo), con el texto del mensaje y liga a la conversación (`/candidatos/<id>?tab=whatsapp`). Al admin no, para no llenarle la campana. Si escribe varias veces seguidas se actualiza el mismo aviso sin leer; ya leído, el siguiente abre uno nuevo. Sin responsable, nadie recibe aviso. **La campana se actualiza sola** (0042): escucha `notifications` con Supabase Realtime (filtro `user_id`; Realtime respeta RLS, cada quien recibe solo los suyos), y de respaldo pregunta cada 60 s (`fetchMyNotifications`) y al volver a la pestaña. SQL: `supabase/manual/27_aviso_mensaje_whatsapp.sql` (0040-0042).
  - **Sin vacante (8 dic 2026):** los anuncios también mandan mensajes genéricos que no dicen la vacante ("¿Podrías darme más información de esta vacante?", "¡Hola! Quiero más información"; `GENERIC_MESSAGES` en `src/lib/social/phrases.ts`, comparación completa y normalizada). Esos contactos llevan el tag de Whaapy `sin_vacante` y la IA de Whaapy les pregunta si les interesa Retención o Ventas (prompt en el panel de Whaapy, no en el repo). Lo pone (1) el reparto, cuando un contacto `fb` queda en `no_match` con mensaje genérico; (2) el botón "Marcar los que llegaron sin vacante" para los que ya estaban: tarea `social_generic_tag` (`src/lib/social/generic.ts`), en vueltas de unos 25 s que se encadenan y el cron termina; se salta a quien ya trae el tag y guarda en `social_leads.first_message` el mensaje que lee (fila `no_tag` si el contacto no trae `fb`). Usa `PATCH /contacts/v1/{id}` con `add_tags`: la llave necesita `contacts:write`. Filtro "Sin vacante" en Contactos.
  - **Tag de vacante (8 dic 2026, pedido del usuario; migración 0039):** quien contesta a la IA queda con un tag como `ventas telasist` o `retencion telasist`. En Captación → "Frases/Tags" (sección Tags) el admin asocia un tag de Whaapy a una vacante (`social_tags`, solo admin; `social_leads.tag_id` dice con cuál entró). Un contacto con ese tag entra al reparto **aunque no traiga `fb`** y el tag gana sobre la frase del mensaje (`matchTags`, tag completo normalizado); si sus tags apuntan a dos vacantes queda `no_match` para el admin. **Decisión del usuario: a quien ya tiene reclutador en Prime (cualquier postulación con responsable) no se le toca** (`already_applied`, "Ya tiene reclutador"); si ya estaba en la vacante sin responsable, se le asigna. Si llegó con `sin_vacante` y ya contestó, el reparto espera el tag hasta 2 veces cada 5 s. Para los que ya estaban y los que reciben el tag después de su último mensaje: tarea `social_tag_assign` (`src/lib/social/tagged.ts`), con botón "Asignar los que ya traen tag de vacante" y una vuelta diaria en el cron. SQL: `supabase/manual/26_captacion_tags.sql`.
  - **Filtro por tag (8 dic 2026):** botones con todos los tags de Whaapy y su conteo (`GET /contacts/v1/tags`), además del select; `?contactos=<tag>` acepta cualquier tag (por omisión `fb`). Los tags `msg_*` se pusieron a mano el 8 dic a los 238 contactos que ya habían llegado, según su primer mensaje (`MESSAGE_TAG_LABELS` muestra el mensaje en vez del nombre).
  - **Exportar (8 dic 2026):** "Descargar Excel" y "Descargar CSV" en Contactos, con los filtros de la pantalla (`/captacion/exportar?formato=xlsx|csv`, misma carga que la pantalla en `src/lib/queries/social-contacts.ts`). Solo admin, con `log_audit('export')` (`entity_type = social_contacts`).
  - **Conversación** (`/captacion/contacto/[id]`): mensajes leídos de Whaapy (solo lectura), sus postulaciones con selector de responsable y "Dar de alta y asignar" (vacante → reclutadores que la trabajan con su carga en proceso, el de menos sugerido; acción `assignSocialContact`, que pasa por `createCandidateFromBulk`). "Volver" conserva filtros.

### 12.33 Historial de notificaciones, migración 0043 (14 de diciembre de 2026)

Pedido de Prime (14 dic): ver todo el historial de notificaciones y filtrarlo por días.

- **Menú:** "Notificaciones" (`/notificaciones`) para admin y reclutador; la campana lleva "Ver todas" al pie. La campana no cambia (últimos 12 avisos propios).
- **Reclutador:** solo sus avisos. Filtros: periodo (el mismo `DateRangePicker` del Tablero; por omisión últimos 30 días) y candidato (búsqueda por nombre, `q`). Abrir un aviso lo marca como leído, como en la campana; "Marcar todas como leídas".
- **Admin:** además, selector "de quién" (`de`): por omisión **sus propios** avisos (decidido con el usuario: así no se mezcla el mismo aviso repetido para él y para el responsable); al elegir a otra persona del staff ve los de ella **solo lectura**, con la hora en que los leyó. No puede marcarlos: le quitaría al reclutador sus avisos sin leer.
- **Base** (`supabase/migrations/0043_notifications_history.sql`, archivo `supabase/manual/28_historial_notificaciones.sql`): política `notifications_select_admin` (el admin lee todas; actualizar sigue siendo solo propio con `notifications_update_own` y `mark_notifications_read`). La campana y su Realtime filtran por `user_id`, así que al admin no le llegan avisos ajenos. Vista `v_notifications` (`security_invoker`) con `candidate_id` y `candidate_name` cuando el aviso apunta a una postulación; hereda RLS: si el reclutador ya no tiene acceso a esa postulación, sale sin candidato.
- Paginado de 50 (`HISTORY_PAGE_SIZE`). El periodo se convierte a instantes con `dayStartIso` (`src/lib/metrics.ts`, zona `APP_TIMEZONE`).
- Los avisos de WhatsApp siguen siendo uno sin leer por postulación que se actualiza (0041): el historial muestra uno por cada vez que se leyó, no uno por mensaje.
- Pruebas: `scripts/rls-lite/notifications-history.test.mjs` y caso Y de `manual-sql.test.mjs`.

### 12.34 Respuesta del candidato en Outlook y correo de descarte editable, migraciones 0044 y 0045 (15 de diciembre de 2026)

Pedido del usuario (14 y 15 dic): que la app avise cuando el candidato confirma, que avise si cancela, que proponga reagendar si pospone, y que el aviso de descarte salga **por correo** con un **texto general editable**.

- **Cómo se entera la app:** suscripción de Microsoft Graph a los cambios de los eventos del calendario de cada reclutador con Outlook conectado (`me/events`, `changeType: updated`; tabla `outlook_subscriptions`, solo service role, con `clientState` por suscripción). Ruta pública `/api/webhooks/microsoft`: contesta el `validationToken`, compara el `clientState`, ignora los eventos que no son entrevistas agendadas o confirmadas y encola `interview_response` (corre en seguida con `after`). La suscripción se crea al conectar Outlook (tarea `outlook_subscription`), se borra al desconectarlo y el barrido diario `outlook_sync` (8:00) la renueva (dura ~70 h) y revisa las respuestas de las entrevistas próximas por si un aviso no llegó. Los avisos de ciclo de vida (`reauthorizationRequired`, `subscriptionRemoved`, `missed`) renuevan o recrean. Solo con `NEXT_PUBLIC_APP_URL` en https (en local no hay suscripción). Sin permiso nuevo: basta `Calendars.ReadWrite`.
- **Qué se lee:** el invitado cuyo correo es el del candidato (`attendees[].status.response`, `status.time`, `proposedNewTime`, en UTC). Cada respuesta se procesa una sola vez: se guarda en `interviews.candidate_response` / `candidate_response_at` y el `update` solo pasa si nadie la procesó antes (dos avisos casi juntos).
  - **Aceptó** → Confirmada (si estaba Agendada) y aviso en la campana (`interview_accepted`).
  - **Rechazó** → Cancelada, se cancela el evento en Outlook (el candidato recibe "no podrás asistir; responde si quieres otra fecha"), aviso (`interview_declined`) y **correo** al responsable y a quien agendó.
  - **Propuso otra hora** (con "tal vez" o "rechazar") → se guarda en `proposed_start_at` / `proposed_end_at`, aviso (`interview_proposed`) y **correo**. La entrevista sigue agendada a la hora original; en la ficha (pestaña Entrevista) sale "El candidato propone otra hora" con **Reagendar a esa hora** (un clic, usa `rescheduleInterview`, que limpia la propuesta) y **Descartar propuesta** (`dismissProposedTime`). Decidido: la hora propuesta la acepta el reclutador, no se reagenda sola.
  - "Tal vez" sin propuesta solo se guarda. La ficha muestra lo que contestó el candidato.
  - Los eventos nuevos se crean con `allowNewTimeProposals: true` (antes `false`: el candidato no podía proponer).
- **Correos al reclutador** (`interview_response_email`): salen de `reportes@` con `sendEmail` (no dependen de `OUTLOOK_MAIL_SEND`). Sin el buzón configurado, la tarea falla sin reintentar y queda el aviso en la campana. Aviso en la campana: `notify_interview_response()` (service role), que llama `app.notify_application` (admins y responsable).
- **Límites:** solo entrevistas agendadas con Outlook conectado y candidatos con correo. Gmail y otros manda aceptar/rechazar a Exchange; proponer otra hora desde fuera de Outlook puede no llegar. No hay WhatsApp de seguimiento al rechazar (necesita plantilla aprobada; pendiente).
- **Correo de descarte:** al descartar desde la ficha, casilla **"Avisar por correo a …"** (marcada por omisión; sin correo del candidato no aparece). Tarea `email_discard` (llave por postulación y `discarded_at`: un re-descarte vuelve a mandar, un reintento no duplica); antes de mandar se relee: si se reabrió, no sale. Sale de `reportes@`. El tablero no descarta (no se puede soltar en Descartado sin motivo), así que no manda nada. El WhatsApp de descarte sigue retirado (§12.22).
- **Texto editable:** Configuración → **Mensajes** (`/configuracion/mensajes`, solo admin): asunto y mensaje con `{nombre}` (primer nombre) y `{vacante}`; vista previa con datos de ejemplo y "Mandarme una prueba" (con el texto del formulario aunque no esté guardado). Tabla `message_templates` (key `discard_email`; staff lee, solo admin cambia; la migración trae el texto por omisión). Al candidato nunca se le dice el cliente. El "Detalle" del descarte es nota interna y no va en el correo.
- Base: `supabase/migrations/0044_interview_response_kinds.sql` (tipos de aviso, va sola) y `0045_interview_responses_discard_email.sql`; archivo manual `supabase/manual/29_respuestas_outlook_correo_descarte.sql`. Código: `src/lib/interviews/responses.ts`, `src/lib/integrations/outlook-subscriptions.ts`, `src/app/api/webhooks/microsoft/route.ts`, `src/lib/email/discard.ts`, `src/lib/email/template-text.ts`, `src/actions/messages.ts`. Pruebas: `scripts/rls-lite/interview-responses.test.mjs` y caso Z de `manual-sql.test.mjs`.

### 12.35 Etapa "Contactado", migración 0046 (15 de diciembre de 2026)

Pedido de Prime: en Candidatos, una columna aparte para los que ya se contactaron, para que no se junten con los Nuevos.

- Etapa nueva `contacted` ("Contactado") entre Nuevo y Prefiltro (`alter type ... add value 'contacted' after 'new'`). `app.stage_order()` usa el orden del enum, así que embudo, regresos y "Avanzar a" la toman en su lugar. El tablero de Candidatos la muestra como columna (arrastrar de Nuevo a Contactado), la ficha avanza Nuevo → Contactado, y el filtro por etapa, el Tablero, los reportes y los correos la incluyen.
- Se mueve a mano (decisión por omisión). "Requiere tu atención" sigue marcando "Sin primer contacto" solo en Nuevo, así que pasar a Contactado lo quita.
- SQL manual: `supabase/manual/30_etapa_contactado.sql`; caso AA de `manual-sql.test.mjs`.

**Notificaciones sin la vista (15 dic):** `/notificaciones` daba error de servidor si en la base faltaba `v_notifications` (archivo 28 sin correr). Ahora lee la tabla directa, sin búsqueda por candidato, y avisa que falta correr el archivo 28.

### 12.36 Correo repetido en el alta y filtros de notificaciones, migración 0047 (16 de diciembre de 2026)

Pedido del usuario: que no se dupliquen contactos; en Notificaciones, ver si un WhatsApp está "Pendiente de responder" y filtrar por vacante.

- **Duplicados.** El teléfono sigue siendo la identidad (único): mismo teléfono = misma persona, se le agrega la postulación. El correo **no** se vuelve único (familias que comparten uno): si ya es de otra persona con otro teléfono, el alta individual y la carga masiva **avisan** (terminación del teléfono y sus postulaciones) y quien captura decide. RPC `candidate_history_by_email` (misma divulgación controlada que `candidate_history_by_phone`). La carga masiva también avisa si dos filas del lote traen el mismo teléfono o el mismo correo.
- **Pendiente de responder.** Un WhatsApp está pendiente si el último mensaje del candidato es más nuevo que el último que se le envió (la respuesta del bot cuenta). Se ve en la campana y en el historial ("Pendiente de responder" / "Respondido"), en el encabezado de la ficha y en la pestaña WhatsApp. `v_notifications.wa_pending` y `src/lib/wa-pending.ts` llevan la misma regla.
- **Filtros de Notificaciones.** Además de persona (admin) y candidato: vacante (las asignadas a quien se está viendo; el admin en lo suyo, todas) y "WhatsApp pendientes de responder". `v_notifications` agrega `profile_id`, `profile_title` y `wa_pending`.
- SQL manual: `supabase/manual/31_correo_repetido_filtros_notificaciones.sql`; pruebas en `scripts/rls-lite/email-dup-notifications.test.mjs` y caso AB de `manual-sql.test.mjs`.

### 12.37 Filtros guardados en Vacantes, adjuntos en el chat y fecha de cada mensaje, migración 0048 (16 de diciembre de 2026)

Pedido del usuario.

- **Filtros guardados (0048, `saved_filters`).** En Vacantes, "Guardar filtros" guarda con un nombre la combinación actual (cliente, estado y la búsqueda nueva por puesto, cliente o zona). Cada quien ve y borra solo los suyos, ni el admin ve los de otros (RLS). Se guarda la parte de la URL con los filtros; al abrirlo la página la valida igual que a mano. También en Candidatos (16 dic): vacante, cliente, etapa, motivo, canal, búsqueda, responsable (admin) y vista Lista. Código: `src/lib/saved-filters.ts`, `src/actions/saved-filters.ts`, `src/components/filters/saved-filters.tsx`.
- **Adjuntar archivo en el chat de la ficha.** PDF, Word, Excel, foto JPG/PNG (5 MB) o video MP4 (16 MB; documentos también a 16 MB porque el servidor los pasa en memoria). El navegador sube a `wa-media` (URL firmada), el servidor revisa con RLS que el candidato sea de quien manda, lo sube a Whaapy (`POST /media/v1`) y lo manda con su id; el texto del cuadro va como pie (máx. 1,024). Solo dentro de la ventana de 24 h, como el texto, y apaga la IA de Whaapy igual que un texto. Queda en `{candidato}/whatsapp/out/{uuid}/{nombre}` y se abre desde el chat como los que llegan.
- **Fecha en el chat.** Separador por día ("Hoy", "Ayer", "lunes 14 de diciembre") y cada mensaje dice fecha y hora ("16 dic, 10:32"), en la ficha y en Captación → contacto.
- SQL manual: `supabase/manual/32_filtros_guardados.sql`; pruebas en `scripts/rls-lite/saved-filters.test.mjs` y caso AC de `manual-sql.test.mjs`.

### 12.38 Interruptor del correo de descarte, migración 0049 (16 de diciembre de 2026)

Pedido del usuario: por ahora no avisarle al candidato cuando se le descarta.

- `message_templates.enabled` (arranca **apagado**). En Configuración → Mensajes, interruptor "Enviar correo de descarte" junto al texto editable (es correo, no plantilla de WhatsApp). Solo admin.
- Apagado: la ficha no ofrece "Avisar por correo", `setStage` no encola el correo y `sendDiscardEmail` tampoco manda uno que ya estuviera en cola. Sin la columna (falta el 33) se trata como apagado.
- El aviso de descarte por WhatsApp sigue sin mandarse (desde el 4 dic, §12.22).
- SQL manual: `supabase/manual/33_interruptor_correo_descarte.sql`; caso AD de `manual-sql.test.mjs`.

### 12.39 Avisos emergentes de notificaciones (16 de diciembre de 2026)

Pedido del usuario: además de la campana, un aviso arriba de la pantalla (a 40 px del borde) cuando llega una notificación ("WhatsApp de Ana López"), que se va solo a los 5 s (se pausa con el puntero encima), con X para cerrar y "Abrir notificación", que la marca como leída y lleva a lo que la detonó (`href`).

- `src/components/layout/notification-toaster.tsx`, montado **una vez** en el layout (no dentro de la campana, que se monta dos veces). Escucha Realtime (0042) filtrado por `user_id`: el admin puede leer las de todos (0043) pero solo le salen las suyas. Inserciones y el aviso de WhatsApp que se actualiza con un mensaje nuevo (0041); marcar como leída no dispara aviso. Máximo 3 a la vez. Sin SQL nuevo.

### 12.40 Pendientes de la reunión con Prime, migración 0050 (16 de diciembre de 2026)

De la reunión del 16 dic se hizo todo lo que era código; lo de Meta, pagos e ideas a futuro sigue fuera.

- **Sin duplicados.** El reclutador ya no puede dar de alta a alguien cuyo teléfono esté a nombre de otro (o sin responsable) ni a una persona nueva con un correo que ya existe: el alta individual y la carga masiva le dicen a nombre de quién está, y no lo dejan guardar. Solo un admin lo reasigna o lo agrega a otra vacante. Sus propios candidatos sí los puede postular a otra de sus vacantes. Al admin no se le bloquea (decide con el aviso, porque hay correos compartidos). Candado en la base: triggers `candidates_guard_duplicate` y `applications_guard_duplicate`, solo para el rol reclutador.
- **Reasignados.** `applications.previous_recruiter_id` y `reassigned_at`, los escribe `app.guard_application_reassign`. Cuenta como reasignado pasar de un reclutador a otro, también si en medio quedó sin responsable (al quitar al anterior de la vacante). Asignar por primera vez a alguien que entró sin responsable no cuenta. Candidatos tiene la casilla "Reasignados" y la tarjeta muestra la marca con el nombre del anterior.
- **Pendientes de responder en Candidatos.** `v_pipeline.wa_pending` (misma regla que `v_notifications`, 0047): marca en la tarjeta y la lista y casilla "Pendientes de responder".
- **Orden por última actividad.** `v_pipeline.last_activity_at` = lo más reciente entre el último mensaje del candidato y el cambio de etapa. Es el orden por omisión dentro de cada etapa (como WhatsApp); "Último cambio de etapa primero" deja el orden anterior. Los filtros nuevos se guardan en "Mis filtros" y salen en Exportar.
- **Descarte:** detalle u observaciones obligatorio (5 caracteres mínimo), en la ficha y en `setStage`.
- **Tablero:** "Requiere tu atención" tiene "Ver todos" (`?atencion=todos`).
- **Psicométrico:** el enlace de Psicotest es opcional. Al subir el PDF se encola `psych_parse`: Claude saca el coeficiente intelectual (COEFI), la integridad (INCEVAL), las escalas y rasgos, y el puntaje de cada mínimo de la vacante; `buildPsychFit` (`src/lib/domain/psych.ts`) arma el comparativo, el % de ajuste y un veredicto sugerido. No pone el veredicto: lo sigue capturando el reclutador. Probado sin PDF real.
- **Expediente:** la fotografía reciente pasa a opcional.
- **Evaluación de la vacante solo admin.** Pesos y umbral del CV, prefiltro y mínimos psicométricos: se quitaron las políticas de insert/update del reclutador (las sigue leyendo) y las acciones piden admin.
- **Reportes → Por reclutador** (el reclutador ve "Mi avance"): vacantes activas, clientes, postulantes en proceso por etapa, contratados, descartados y, de los últimos 6 meses, recibidos · contratados · descartados por mes.
- **"Traer de Whaapy" incompleto.** Solo pedía una página (100 mensajes) de una conversación, y si un mensaje ya estaba guardado en otra conversación toda la sincronización fallaba. Ahora pagina (hasta 2,000 por conversación), junta las conversaciones del número como +52 y +521 y salta los repetidos.
- SQL manual: `supabase/manual/34_pendientes_reunion_16dic.sql`; pruebas en `scripts/rls-lite/meeting-dec16.test.mjs`, caso AE de `manual-sql.test.mjs` y `scripts/domain/psych.test.mjs`.

### 12.41 IA de Whaapy apagada en general, migración 0051 (22 de diciembre de 2026)

Pedido del usuario: si la IA de Whaapy está apagada para todo el negocio, que el reclutador no pueda encenderla en la ficha (no serviría) y que se le diga por qué.

- Whaapy no documenta cómo **leer** el estado general, solo cambiarlo (`POST /agent/v1/toggle`, scope `agent:write`). Por eso el admin lo cambia desde Configuración → Integraciones → Whaapy, que lo aplica en Whaapy y lo guarda en `app_switches` (`whaapy_ai`). Si alguien lo mueve en el panel de Whaapy, Prime no se entera.
- Apagada: en la ficha sale "Apagada en general", el botón queda deshabilitado (también para el admin) y `setWhatsAppAi` rechaza encenderla. Sin definir (`null`): todo sigue como antes.
- SQL manual: `supabase/manual/35_ia_whaapy_general.sql`; pruebas en `scripts/rls-lite/app-switches.test.mjs` y caso AF de `manual-sql.test.mjs`.

### 12.42 TELASIST: Ventas o Retención, no las dos, migración 0052 (24 de diciembre de 2026)

Pedido del usuario: quien ya se postuló a Ventas de TELASIST no se puede postular a Retención, ni al revés. Solo ese caso.

- Candado en la base (`applications_guard_telasist`): vale para reclutador, admin, carga masiva, sugeridos y captación. Cuenta cualquier postulación, también las descartadas. Quien ya estaba en las dos no se toca.
- Las vacantes se reconocen por cliente (TELASIST) y título ("ventas" o "retención"), en `app.telasist_line`, para que siga valiendo si se cierra una y se abre otra igual.
- Sugeridos ya no propone a quien se postuló a la otra. En Captación queda como "Ya estaba postulado", con el motivo.
- SQL manual: `supabase/manual/36_telasist_ventas_o_retencion.sql`; pruebas en `scripts/rls-lite/telasist-line.test.mjs` y caso AG de `manual-sql.test.mjs`.

### 12.43 Etapa "En espera de respuesta cliente", migraciones 0053 y 0054 (24 de diciembre de 2026)

Pedido del usuario: una columna en Candidatos entre Entrevista cliente y Contratado.

- Etapa `client_response`. Se mueve a mano (arrastrar o "Avanzar a" en la ficha). Cuenta como en proceso y como estancada a los 7 días, igual que Entrevista cliente.
- Portal: el cliente sigue viendo al candidato y puede dar Vo.Bo. o no continuar desde ella (`app.client_visible`, `client_decide_application`). Las dos etapas juntas son `WITH_CLIENT_STAGES`: "Pendientes de tu decisión", "Con cliente" y "Listos para ustedes".
- Correos: "En espera de su respuesta" en el diario y en los próximos pasos del semanal.
- Corregido: el embudo del reporte semanal del portal usaba números de etapa fijos, desfasados desde "Contactado" (0046).
- SQL manual: `supabase/manual/37_etapa_respuesta_cliente.sql`; pruebas en `scripts/rls-lite/client-response.test.mjs` y caso AH de `manual-sql.test.mjs`.
