// 0050: reasignados (quién lo tenía y cuándo), v_pipeline con pendiente de responder y última actividad,
// fotografía opcional y evaluación de la vacante solo editable por un admin.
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
const admin = await createUser(db, { email: "admin@t", role: "admin", full_name: "Admin" });
const A = await createUser(db, { email: "a@t", role: "recruiter", full_name: "Den" });
const B = await createUser(db, { email: "b@t", role: "recruiter", full_name: "Gaby" });
await as(db, admin, () => q(`select public.set_profile_recruiters($1, $2)`, [PX, [A.id, B.id]]));

const [c1] = await svc(`insert into public.candidates (full_name, phone_e164) values ('Ana López', '+525500000051') returning id`);
const [c2] = await svc(`insert into public.candidates (full_name, phone_e164) values ('Luis Pérez', '+525500000052') returning id`);
const [app1] = await svc(`insert into public.applications (candidate_id, profile_id, assigned_recruiter_id) values ($1, $2, $3) returning id`, [c1.id, PX, A.id]);
const [app2] = await svc(`insert into public.applications (candidate_id, profile_id) values ($1, $2) returning id`, [c2.id, PX]);
const row = (id) => svc(`select assigned_recruiter_id, previous_recruiter_id, reassigned_at from public.applications where id = $1`, [id]).then((r) => r[0]);

// --- Reasignados
check("al darlo de alta no es reasignado", (await row(app1.id)).reassigned_at === null);
await as(db, admin, () => q(`update public.applications set assigned_recruiter_id = $1 where id = $2`, [A.id, app2.id]));
check("asignar por primera vez a uno sin responsable no es reasignar", (await row(app2.id)).reassigned_at === null);
await as(db, admin, () => q(`update public.applications set assigned_recruiter_id = $1 where id = $2`, [B.id, app1.id]));
let r1 = await row(app1.id);
check("de Den a Gaby: reasignado y recuerda a Den", r1.reassigned_at !== null && r1.previous_recruiter_id === A.id && r1.assigned_recruiter_id === B.id, JSON.stringify(r1));
const denied = await errorOf(() => as(db, B, () => q(`update public.applications set assigned_recruiter_id = $1 where id = $2`, [A.id, app1.id])));
check("un reclutador sigue sin poder reasignar", !!denied, denied ?? "sin error");
// Quitar a Gaby de la vacante lo deja sin responsable; al dárselo a Den cuenta como reasignado.
await svc(`update public.applications set reassigned_at = null where id = $1`, [app1.id]);
await as(db, admin, () => q(`select public.set_profile_recruiters($1, $2)`, [PX, [A.id]]));
r1 = await row(app1.id);
check("al quitar a Gaby queda sin responsable y recuerda a Gaby", r1.assigned_recruiter_id === null && r1.previous_recruiter_id === B.id && r1.reassigned_at === null, JSON.stringify(r1));
await as(db, admin, () => q(`update public.applications set assigned_recruiter_id = $1 where id = $2`, [A.id, app1.id]));
r1 = await row(app1.id);
check("pasar por sin responsable y luego a Den cuenta como reasignado", r1.reassigned_at !== null && r1.previous_recruiter_id === B.id, JSON.stringify(r1));

// --- v_pipeline
const pipe = (user, id) => as(db, user, () => q(`select wa_pending, last_activity_at, stage_changed_at, reassigned_at, previous_recruiter_name from public.v_pipeline where application_id = $1`, [id])).then((r) => r[0]);
let v = await pipe(A, app1.id);
check("Den ve que se lo reasignaron y de quién", v?.reassigned_at !== null && v?.previous_recruiter_name === "Gaby", JSON.stringify(v));
check("sin WhatsApp no está pendiente", v?.wa_pending === false);
await svc(`insert into public.wa_conversations (candidate_id, application_id, phone_e164, last_inbound_at) values ($1, $2, '+525500000051', now() + interval '1 minute')`, [c1.id, app1.id]);
v = await pipe(A, app1.id);
check("escribió y nadie contestó: pendiente", v?.wa_pending === true, JSON.stringify(v));
check("la última actividad es su mensaje", new Date(v.last_activity_at) > new Date(v.stage_changed_at), JSON.stringify(v));
await svc(`update public.wa_conversations set last_outbound_at = now() + interval '2 minutes' where candidate_id = $1`, [c1.id]);
check("ya se le contestó: no pendiente", (await pipe(A, app1.id))?.wa_pending === false);

// --- Fotografía opcional
const [foto] = await svc(`select required from public.document_types where key = 'fotografia'`);
check("fotografía reciente opcional", foto?.required === false, JSON.stringify(foto));

// --- Evaluación de la vacante
const upd = await as(db, A, () => q(`update public.job_profile_ai_configs set cv_threshold = 10 where profile_id = $1 returning profile_id`, [PX]));
check("el reclutador no cambia la evaluación", upd.length === 0);
const ins = await errorOf(() => as(db, A, () => q(`insert into public.job_profile_ai_configs (profile_id) values ($1)`, [PX])));
check("el reclutador no crea la evaluación", !!ins, ins ?? "sin error");
await as(db, admin, () => q(`insert into public.job_profile_ai_configs (profile_id, cv_threshold) values ($1, 60)`, [PX]));
const seen = await as(db, A, () => q(`select cv_threshold from public.job_profile_ai_configs where profile_id = $1`, [PX]));
check("el reclutador sí la lee", seen.length === 1 && seen[0].cv_threshold === 60, JSON.stringify(seen));

// --- Sin duplicados (el reclutador no da de alta a alguien de otro; el admin sí)
await as(db, admin, () => q(`select public.set_profile_recruiters($1, $2)`, [PX, [A.id, B.id]]));
const PY = "b0000000-0000-4000-8000-000000000002";
await svc(`insert into public.job_profiles (id, client_id, title, status) values ($1, $2, 'Cobranza', 'active')`, [PY, CX]);
await as(db, admin, () => q(`select public.set_profile_recruiters($1, $2)`, [PY, [A.id, B.id]]));
await svc(`update public.candidates set email = 'ana@correo.com' where id = $1`, [c1.id]);
// c1 lo lleva Den (A). Gaby (B) intenta postularlo a otra vacante.
const dupOwner = await errorOf(() => as(db, B, () => q(`insert into public.applications (candidate_id, profile_id) values ($1, $2)`, [c1.id, PY])));
check("Gaby no puede postular a la persona de Den", dupOwner?.includes("duplicate_candidate_owner"), dupOwner ?? "sin error");
const ownOk = await errorOf(() => as(db, A, () => q(`insert into public.applications (candidate_id, profile_id) values ($1, $2)`, [c1.id, PY])));
check("Den sí postula a su persona a otra de sus vacantes", !ownOk, ownOk ?? "");
const dupEmail = await errorOf(() => as(db, B, () => q(`insert into public.candidates (full_name, phone_e164, email) values ('Ana L.', '+525500000099', 'ANA@correo.com ')`)));
check("Gaby no crea a otra persona con el mismo correo", dupEmail?.includes("duplicate_candidate_email"), dupEmail ?? "sin error");
const newOk = await errorOf(() => as(db, B, () => q(`insert into public.candidates (full_name, phone_e164, email) values ('Nuevo', '+525500000098', 'nuevo@correo.com')`)));
check("Gaby sí crea a alguien nuevo", !newOk, newOk ?? "");
const adminEmail = await errorOf(() => as(db, admin, () => q(`insert into public.candidates (full_name, phone_e164, email) values ('Ana hermana', '+525500000097', 'ana@correo.com')`)));
check("el admin sí puede (correo compartido)", !adminEmail, adminEmail ?? "");
const [c3] = await svc(`select id from public.candidates where phone_e164 = '+525500000097'`);
const adminApp = await errorOf(() => as(db, admin, () => q(`insert into public.applications (candidate_id, profile_id, assigned_recruiter_id) values ($1, $2, $3)`, [c2.id, PY, B.id])));
check("el admin sí agrega a la persona de otro a una vacante", !adminApp, adminApp ?? "");
check("(persona del admin creada)", !!c3);

console.log(failed() === 0 ? "\nTodas las verificaciones pasaron." : `\n${failed()} verificaciones fallaron.`);
process.exit(failed() === 0 ? 0 : 1);
