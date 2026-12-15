// Historial de notificaciones (0043): el admin lee las de todos pero solo marca las suyas; el reclutador
// solo las suyas; v_notifications agrega el candidato si quien lee tiene acceso a la postulación.
import { boot, as, createUser, check, failed } from "./harness.mjs";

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

const [c1] = await svc(`insert into public.candidates (full_name, phone_e164) values ('Ana López', '+525500000031') returning id`);
const [app1] = await svc(`insert into public.applications (candidate_id, profile_id, assigned_recruiter_id) values ($1, $2, $3) returning id`, [c1.id, PX, A.id]);
// Al asignar se crea "Te asignaron a…"; se borra para contar solo los avisos de la prueba.
await svc(`delete from public.notifications`);
const note = (user, title, entity) =>
  svc(`insert into public.notifications (user_id, kind, title, entity_type, entity_id) values ($1, 'other', $2, $3, $4) returning id`, [user.id, title, entity ? "application" : null, entity ?? null]).then((r) => r[0].id);
const nA = await note(A, "Aviso de A", app1.id);
await note(B, "Aviso de B", app1.id);
await note(admin, "Aviso del admin", null);

const read = (user, sql = `select user_id from public.notifications`) => as(db, user, () => q(sql));

const seenAdmin = await read(admin);
check("el admin lee las de todos", seenAdmin.length === 3, JSON.stringify(seenAdmin));
const seenA = await read(A);
check("A solo lee las suyas", seenA.length === 1 && seenA[0].user_id === A.id, JSON.stringify(seenA));
check("B no lee las de A", (await read(B)).every((r) => r.user_id === B.id));

const marked = await as(db, admin, () => q(`update public.notifications set read_at = now() where id = $1 returning id`, [nA]));
check("el admin no marca como leídas las de A", marked.length === 0, String(marked.length));
await as(db, admin, () => q(`select public.mark_notifications_read()`));
const [{ read_at }] = await svc(`select read_at from public.notifications where id = $1`, [nA]);
check("marcar todas del admin no toca las de A", read_at === null, String(read_at));

const viewA = await read(A, `select title, candidate_id, candidate_name from public.v_notifications`);
check("la vista trae el candidato a su responsable", viewA.length === 1 && viewA[0].candidate_name === "Ana López" && viewA[0].candidate_id === c1.id, JSON.stringify(viewA));
const viewB = await read(B, `select title, candidate_name from public.v_notifications`);
check("la vista respeta RLS: B no ve el candidato que no es suyo", viewB.length === 1 && viewB[0].candidate_name === null, JSON.stringify(viewB));
const viewAdmin = await read(admin, `select user_id, candidate_name from public.v_notifications order by title`);
check("la vista del admin trae todas con candidato", viewAdmin.length === 3 && viewAdmin.filter((r) => r.candidate_name === "Ana López").length === 2, JSON.stringify(viewAdmin));

console.log(failed() === 0 ? "\nTodas las verificaciones pasaron." : `\n${failed()} verificaciones fallaron.`);
process.exit(failed() === 0 ? 0 : 1);
