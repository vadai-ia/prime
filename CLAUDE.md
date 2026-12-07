@AGENTS.md

# Prime HR · reglas del proyecto

**Al empezar cada sesión, leer `importante.md`** (estado, lo que falta y quién lo debe) y `tomorrow.md` (bitácora).

`plan.md` (raíz) es la fuente de verdad; `tasks.md` detalla servicios, llaves y tareas. Si una decisión cambia, se actualiza `plan.md` en el mismo cambio. Identificadores en inglés `snake_case`, etiquetas de UI en español, fechas `timestamptz`, sin `any`.

## Visibilidad y permisos (plan §2.3, migraciones 0014, 0015 y 0037)

Decididas con Prime el 11 sep 2026; desde el 2 dic 2026 cada postulante tiene un responsable (0037, que sustituye a la visibilidad por vacante de 0029). Todo módulo nuevo las hereda; no son opcionales.

- **El reclutador no ve todo.** Solo lee las vacantes que un admin le asignó (`job_profile_assignments`), los clientes detrás de esas vacantes y las postulaciones de las que es **responsable** (`applications.assigned_recruiter_id`) en vacantes que sigue trabajando. Dos reclutadores de la misma vacante no ven los postulantes del otro. Admin ve todo; el cliente no cambia.
- **Se hace cumplir en la base, no en la UI.** La regla vive una vez en SQL: `app.assigned_profile_ids()`, `app.assigned_client_ids()`, `app.can_access_profile()`, `app.can_access_client()`, `app.can_access_application()`, `app.can_access_candidate()`. Una tabla nueva que cuelgue de una vacante, una postulación o un candidato usa esos helpers en sus políticas. Nunca `app.is_staff()` como única condición de lectura sobre datos de candidatos o clientes.
- **RLS desde la primera migración** de cada tabla. Las vistas `security_invoker` heredan; una vista `security definer` filtra explícito con los helpers (ver `v_portal_applications`).
- **Solo un admin cambia asignaciones**: checklist en Perfiles → vacante → Reclutadores (RPC `set_profile_recruiters`) o Configuración → usuario → Ver. El reclutador nunca se asigna solo. Crear vacantes también es de admin. Todo cambio queda en `job_profile_assignment_events`. También **solo un admin elige o cambia al responsable** de un postulante (select en la ficha y en el alta; lo hace cumplir `app.guard_application_reassign`), y solo entre quienes trabajan la vacante.
- **Un responsable por postulante** (0037): si lo da de alta un reclutador, queda él; lo demás (WhatsApp, sugeridos, alta de un admin que no eligió) entra **sin responsable y solo lo ve el admin** hasta que lo asigne. No hay reparto automático, salvo la captación de Facebook (0038, `pick_social_recruiter`): contacto con tag `fb` y frase asociada a una vacante. Quitar a alguien de una vacante o desactivarlo deja sin responsable a sus postulantes en proceso. Una vacante sin reclutadores solo la ve el admin. Un flujo nuevo que dé de alta postulaciones con service role decide si manda `assigned_recruiter_id` (tiene que trabajar la vacante) o lo deja vacío. Filtros y cargas "por reclutador" (Candidatos, Tablero, Entrevistas) van por responsable (`src/lib/owner.ts`).
- **Solo admin**: exportar o descargar bases (Excel, PDF), ver candidatos inactivos, ver la lista negra y ver los sugeridos de otras vacantes (0032). Se consulta `can(role, permiso)` / `requirePermission` / `assertPermission` (`src/lib/auth/permissions.ts`, `src/lib/dal.ts`) en TypeScript y `app.has_permission()` en SQL; los dos mapas van a la par. Todo flujo de exportación registra `log_audit('export')`, que rechaza a quien no sea admin.
- **Service role** solo en webhooks, cron, jobs, Storage, los tokens de `user_integrations` (`microsoft-graph.ts`), la administración de cuentas en Auth (`src/actions/users.ts`) y el login fallido, que lee solo el rol y si la cuenta está activa (`src/actions/auth.ts`). Con service role no hay RLS: quien lo use para leer candidatos o clientes a nombre de un usuario tiene que filtrar por la misma regla.
- **Lista negra** (0021): la base rechaza cualquier postulación de una persona marcada (`candidate_blacklisted`). Un flujo nuevo que dé de alta candidatos (WhatsApp, carga masiva) pregunta antes `is_blacklisted()` y nunca le muestra el motivo a quien no sea admin.
- **Distintivo de contratado** (0034): `candidates.hired_badge_at` / `hired_application_id` los escribe solo el trigger `applications_hired_badge`; el candado `candidates_guard_hired_badge` ignora cualquier escritura a mano. Para corregirlo se cambia la etapa de la postulación (se recalcula solo) o, si quedara desfasado, `select app.refresh_hired_badge('<candidate_id>')`.
- Avisos sobre un candidato: `app.notify_application()` (admins y su responsable). `notify_staff()` es para avisos generales del sistema y solo lo llama el service role.

## Cómo se trabaja aquí

- El SQL se aplica a mano en el SQL Editor del proyecto hospedado: cada migración nueva lleva su copia en `supabase/manual/NN_*.sql`. Sin Docker. El SQL Editor no lleva historial, así que esa copia tiene que ser **re-ejecutable** (`if not exists`, `drop ... if exists` antes de cada `create policy`/`create trigger`, tipos dentro de `do $$ ... exception when duplicate_object`), ir en una transacción y terminar con un checklist de ok/FALTA. `scripts/build-manual.py` las genera desde las migraciones; `scripts/rls-lite/manual-sql.test.mjs` prueba que corren dos veces y sobre una base a medias sin tocar datos.
- Un dato sin el que una pantalla no funciona (catálogos como `document_types`) va en migración, no en `seed.sql`: la base real se arma solo con los archivos manuales.
- `npm run db:rls-lite` prueba las políticas en un Postgres en WASM (PGlite) con las migraciones del repo, sin Docker. Una política nueva lleva su verificación ahí. `db:rls-check` es la misma idea contra Supabase real (necesita el stack local).
- `src/lib/db/types.ts` se regenera con `db:types` (stack local); si no hay, se edita a mano con lo que agregue la migración.
- Archivos (CV, documentos, psicométricos): buckets privados sin políticas. Subir y abrir pasa por `src/lib/uploads.ts`: primero se lee la fila con la sesión del usuario (RLS decide), después se usa service role solo para Storage, y abrir un archivo se registra con `log_audit`.
- **Trabajo en segundo plano va por la cola** (`src/lib/queue/`): un tipo nuevo se registra en `handlers.ts` (payload con zod, `retry: false` si reintentar no sirve) y se encola con `enqueue()`; lo diario va en `recurring.ts`. Nada de `after()` suelto para trabajo que deba reintentarse.
- Mientras una integración no exista, su dato se captura a mano en la misma pantalla (entrevistas, psicométrico, expediente). Al conectar la integración se reutiliza esa acción, no se hace otra pantalla.
- `MOCK_DATA` (`src/lib/mock`) sirve datos de demo; el modo demo no aplica la visibilidad por reclutador.
- Antes de cerrar: `npm run typecheck`, `npx eslint src`, `npm run db:rls-lite`, `npm run build`.
