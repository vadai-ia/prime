// Respuesta del candidato en Outlook y correo de descarte (0044, 0045): el texto del descarte lo leen
// los de Prime y solo el admin lo cambia; las suscripciones de Outlook solo las toca el servidor; el
// aviso de respuesta llega a los admins y al responsable, y solo lo puede llamar el servidor.
import { boot, as, createUser, check, failed, errorOf } from "./harness.mjs";

const db = await boot();
const q = (sql, params) => db.query(sql, params).then((r) => r.rows);
const svc = (sql, params) => as(db, "service", () => q(sql, params));

const CX = "a0000000-0000-4000-8000-000000000001";
const PX = "b0000000-0000-4000-8000-000000000001";
await db.exec(`
  insert into public.clients (id, name) values ('${CX}', 'Telasist');
  insert into public.job_profiles (id, client_id, title, status) values ('${PX}', '${CX}', 'Ventas', 'active');
`);
const admin = await createUser(db, { email: "admin@t", role: "admin" });
const A = await createUser(db, { email: "a@t", role: "recruiter" });
const B = await createUser(db, { email: "b@t", role: "recruiter" });
const client = await createUser(db, { email: "c@t", role: "client", client_id: CX });
await as(db, admin, () => q(`select public.set_profile_recruiters($1, $2)`, [PX, [A.id, B.id]]));

// --- Texto del correo de descarte
const [tpl] = await svc(`select subject, body from public.message_templates where key = 'discard_email'`);
check("la migración trae el texto por omisión", !!tpl && tpl.body.includes("{nombre}") && tpl.subject.includes("{vacante}"), JSON.stringify(tpl));
check("el reclutador lo lee (vista previa)", (await as(db, A, () => q(`select key from public.message_templates`))).length === 1);
check("el cliente no lo lee", (await as(db, client, () => q(`select key from public.message_templates`))).length === 0);
const byRecruiter = await as(db, A, () => q(`update public.message_templates set body = 'x' where key = 'discard_email' returning key`));
check("el reclutador no lo cambia", byRecruiter.length === 0, String(byRecruiter.length));
const byAdmin = await as(db, admin, () => q(`update public.message_templates set body = 'Hola {nombre}', updated_by = $1 where key = 'discard_email' returning key`, [admin.id]));
check("el admin lo cambia", byAdmin.length === 1);
const inserted = await errorOf(() => as(db, admin, () => q(`insert into public.message_templates (key, subject, body) values ('discard_email2', 'a', 'b')`)));
check("nadie agrega plantillas desde la app", !!inserted, inserted ?? "");
const empty = await errorOf(() => as(db, admin, () => q(`update public.message_templates set body = '   ' where key = 'discard_email'`)));
check("el texto no puede quedar vacío", !!empty, empty ?? "");

// --- Suscripciones de Outlook
await svc(`insert into public.outlook_subscriptions (user_id, subscription_id, client_state, expires_at) values ($1, 'sub-1', 'secreto', now() + interval '2 days')`, [A.id]);
check("el reclutador no ve su suscripción (ni el secreto)", (await as(db, A, () => q(`select 1 from public.outlook_subscriptions`))).length === 0);
check("el admin tampoco", (await as(db, admin, () => q(`select 1 from public.outlook_subscriptions`))).length === 0);

// --- Aviso de respuesta del candidato
const [c1] = await svc(`insert into public.candidates (full_name, phone_e164, email) values ('Ana López', '+525500000041', 'ana@mail.com') returning id`);
const [app1] = await svc(`insert into public.applications (candidate_id, profile_id, assigned_recruiter_id) values ($1, $2, $3) returning id`, [c1.id, PX, A.id]);
const [iv] = await svc(
  `insert into public.interviews (application_id, type, status, scheduled_at, calendar_owner_id) values ($1, 'prime', 'scheduled', now() + interval '1 day', $2) returning id`,
  [app1.id, A.id],
);
await svc(`delete from public.notifications`);
const denied = await errorOf(() => as(db, A, () => q(`select public.notify_interview_response($1, 'interview_declined', 'x')`, [iv.id])));
check("un usuario no puede llamar el aviso", !!denied, denied ?? "");
const [{ notify_interview_response: n }] = await svc(`select public.notify_interview_response($1, 'interview_declined', 'Ana López no asistirá', 'Rechazó la invitación')`, [iv.id]);
const rows = await svc(`select user_id, href, entity_id from public.notifications order by user_id`);
check("el aviso va al admin y al responsable, no al otro reclutador", n === 2 && rows.some((r) => r.user_id === admin.id) && rows.some((r) => r.user_id === A.id) && !rows.some((r) => r.user_id === B.id), JSON.stringify(rows));
check("el aviso abre la pestaña Entrevista", rows.every((r) => r.href === `/candidatos/${app1.id}?tab=entrevista` && r.entity_id === app1.id), JSON.stringify(rows));

const bad = await errorOf(() => svc(`update public.interviews set candidate_response = 'maybe' where id = $1`, [iv.id]));
check("candidate_response solo acepta accepted, tentative o declined", !!bad, bad ?? "");

console.log(failed() === 0 ? "\nTodas las verificaciones pasaron." : `\n${failed()} verificaciones fallaron.`);
process.exit(failed() === 0 ? 0 : 1);
