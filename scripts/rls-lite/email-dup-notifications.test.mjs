// 0047: candidate_history_by_email avisa de otra persona con el mismo correo (no de la misma por teléfono)
// sin abrir sus postulaciones; v_notifications trae la vacante y si un WhatsApp sigue pendiente de responder.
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
await as(db, admin, () => q(`select public.set_profile_recruiters($1, $2)`, [PX, [A.id, B.id]]));

const [c1] = await svc(`insert into public.candidates (full_name, phone_e164, email) values ('Ana López', '+525500000041', 'Ana@Correo.com') returning id`);
const [app1] = await svc(`insert into public.applications (candidate_id, profile_id, assigned_recruiter_id) values ($1, $2, $3) returning id`, [c1.id, PX, A.id]);

// --- Correo repetido
const byEmail = (user, email, phone = null) => as(db, user, () => q(`select * from public.candidate_history_by_email($1, $2)`, [email, phone]));
const seenB = await byEmail(B, " ana@correo.COM ", "+525500000099");
check("otro reclutador se entera del correo repetido (sin importar mayúsculas)", seenB.length === 1 && seenB[0].candidate_id === c1.id && seenB[0].phone_last4 === "0041", JSON.stringify(seenB));
check("ve la vacante pero no puede abrirla", seenB[0]?.profile_title === "Ventas" && seenB[0]?.is_mine === false, JSON.stringify(seenB[0]));
check("el responsable sí puede abrirla", (await byEmail(A, "ana@correo.com"))[0]?.is_mine === true);
check("con el mismo teléfono es la misma persona: no avisa", (await byEmail(B, "ana@correo.com", "+525500000041")).length === 0);
check("correo vacío no trae nada", (await byEmail(B, "  ")).length === 0);
const anon = await errorOf(() => as(db, null, () => q(`select * from public.candidate_history_by_email('ana@correo.com')`)));
check("sin sesión no se puede consultar", !!anon, anon ?? "sin error");
const [c2] = await svc(`insert into public.candidates (full_name, phone_e164, email) values ('Sin postular', '+525500000042', 'solo@correo.com') returning id`);
const lone = await byEmail(A, "solo@correo.com");
check("avisa aunque la persona no tenga postulaciones", lone.length === 1 && lone[0].candidate_id === c2.id && lone[0].application_id === null && lone[0].is_mine === false, JSON.stringify(lone));

// --- Notificaciones: vacante y pendiente de responder
await svc(`delete from public.notifications`);
await svc(`select public.notify_wa_inbound($1, 'Hola')`, [c1.id]);
await svc(`insert into public.notifications (user_id, kind, title, entity_type, entity_id) values ($1, 'other', 'Otro aviso', 'application', $2)`, [A.id, app1.id]);
const view = (user) => as(db, user, () => q(`select kind, profile_id, profile_title, wa_pending from public.v_notifications order by kind`));

const [conv] = await svc(`insert into public.wa_conversations (candidate_id, application_id, phone_e164, last_inbound_at) values ($1, $2, '+525500000041', now()) returning id`, [c1.id, app1.id]);
let rows = await view(A);
const wa = () => rows.find((r) => r.kind === "wa_message");
check("la vista trae la vacante del aviso", rows.length === 2 && rows.every((r) => r.profile_id === PX && r.profile_title === "Ventas"), JSON.stringify(rows));
check("WhatsApp sin contestar: pendiente de responder", wa()?.wa_pending === true, JSON.stringify(wa()));
check("los demás avisos no llevan ese estado", rows.find((r) => r.kind === "other")?.wa_pending === null);

await svc(`update public.wa_conversations set last_outbound_at = last_inbound_at + interval '1 minute' where id = $1`, [conv.id]);
rows = await view(A);
check("ya contestado: deja de estar pendiente", wa()?.wa_pending === false, JSON.stringify(wa()));

await svc(`update public.wa_conversations set last_inbound_at = now() + interval '1 hour' where id = $1`, [conv.id]);
rows = await view(admin);
check("el admin ve el estado en los avisos del reclutador", wa()?.wa_pending === true && wa()?.profile_title === "Ventas", JSON.stringify(rows));

// B no tiene acceso a la postulación: si le llegara un aviso de ella, sale sin vacante ni estado.
await svc(`insert into public.notifications (user_id, kind, title, entity_type, entity_id) values ($1, 'wa_message', 'Ajeno', 'application', $2)`, [B.id, app1.id]);
rows = await view(B);
check("la vista respeta RLS: sin acceso no hay vacante ni estado", rows.length === 1 && rows[0].profile_id === null && rows[0].wa_pending === null, JSON.stringify(rows));

console.log(failed() === 0 ? "\nTodas las verificaciones pasaron." : `\n${failed()} verificaciones fallaron.`);
process.exit(failed() === 0 ? 0 : 1);
