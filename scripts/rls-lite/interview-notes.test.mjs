// Entrevistas presencial / llamada y notas internas (migración 0036): las notas solo las ve el equipo
// de Prime con acceso a la postulación; el cliente ve la entrevista pero nunca sus notas.
import { boot, as, createUser, check, failed, errorOf } from "./harness.mjs";

const db = await boot();
const q = (sql, params) => db.query(sql, params).then((r) => r.rows);

const CX = "a0000000-0000-4000-8000-000000000001";
const PX = "b0000000-0000-4000-8000-000000000001";
const PY = "b0000000-0000-4000-8000-000000000002";
await db.exec(`
  insert into public.clients (id, name) values ('${CX}', 'Cliente X');
  insert into public.job_profiles (id, client_id, title, status) values ('${PX}', '${CX}', 'Vacante X', 'active'), ('${PY}', '${CX}', 'Vacante Y', 'active');
`);
const admin = await createUser(db, { email: "admin@t", role: "admin" });
const A = await createUser(db, { email: "a@t", role: "recruiter" });
const B = await createUser(db, { email: "b@t", role: "recruiter" });
const cliente = await createUser(db, { email: "cx@t", role: "client", client_id: CX });
await as(db, admin, () => q(`select public.set_profile_recruiters($1, $2)`, [PX, [A.id]]).then(() => q(`select public.set_profile_recruiters($1, $2)`, [PY, [B.id]])));

const svc = (sql, params) => as(db, "service", () => q(sql, params));
const [c] = await svc(`insert into public.candidates (full_name, phone_e164) values ('Ana', '+524493100001') returning id`);
const [app] = await svc(`insert into public.applications (candidate_id, profile_id, assigned_recruiter_id) values ($1, $2, $3) returning id`, [c.id, PX, A.id]);
// con cliente: así la postulación ya la ve el cliente en su portal
await svc(`update public.applications set stage = 'client_interview' where id = $1`, [app.id]);

// --- presencial con dirección, por el responsable del postulante
const [iv] = await as(db, A, () =>
  q(`insert into public.interviews (application_id, type, scheduled_at, platform, location) values ($1, 'client', now() + interval '1 day', 'in_person', 'Av. Siempre Viva 123') returning id, platform, location`, [app.id]),
);
check("el reclutador agenda una presencial con dirección", iv?.platform === "in_person" && iv?.location === "Av. Siempre Viva 123", JSON.stringify(iv));
const [call] = await as(db, A, () => q(`insert into public.interviews (application_id, type, scheduled_at, platform) values ($1, 'prime', now() + interval '2 day', 'phone') returning platform`, [app.id]));
check("y una por llamada", call?.platform === "phone");

// --- notas internas
const [n] = await as(db, A, () => q(`insert into public.interview_notes (interview_id, notes, updated_by) values ($1, 'Preguntar por montacargas', $2) returning notes`, [iv.id, A.id]));
check("el responsable escribe notas", n?.notes === "Preguntar por montacargas");
check("el admin las ve", (await as(db, admin, () => q(`select notes from public.interview_notes where interview_id = $1`, [iv.id]))).length === 1);
check("otro reclutador no las ve", (await as(db, B, () => q(`select notes from public.interview_notes`))).length === 0);
const bErr = await as(db, B, () => errorOf(() => q(`insert into public.interview_notes (interview_id, notes) values ($1, 'x') on conflict (interview_id) do update set notes = excluded.notes`, [iv.id])));
check("ni las escribe", !!bErr, bErr ?? "sin error");

const seen = await as(db, cliente, () => q(`select id, location from public.interviews where id = $1`, [iv.id]));
check("el cliente ve la entrevista con su dirección", seen.length === 1 && seen[0].location === "Av. Siempre Viva 123", JSON.stringify(seen));
check("pero no sus notas", (await as(db, cliente, () => q(`select notes from public.interview_notes`))).length === 0);
const cErr = await as(db, cliente, () => errorOf(() => q(`insert into public.interview_notes (interview_id, notes) values ($1, 'x')`, [iv.id])));
check("ni las escribe", !!cErr, cErr ?? "sin error");

const empty = await as(db, A, () => errorOf(() => q(`update public.interview_notes set notes = '' where interview_id = $1`, [iv.id])));
check("una nota vacía no se guarda (se borra la fila)", !!empty, empty ?? "sin error");

await svc(`delete from public.interviews where id = $1`, [iv.id]);
check("al borrar la entrevista se borran sus notas", (await svc(`select 1 from public.interview_notes where interview_id = $1`, [iv.id])).length === 0);

console.log(failed() === 0 ? "\nTodas las verificaciones pasaron." : `\n${failed()} verificaciones fallaron.`);
process.exit(failed() === 0 ? 0 : 1);
