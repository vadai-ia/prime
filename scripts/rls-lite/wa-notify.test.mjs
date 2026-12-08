// Aviso en la campana cuando un candidato escribe por WhatsApp (0041): le llega solo a su reclutador
// responsable, no al admin ni a otro reclutador de la vacante; varios mensajes seguidos actualizan el
// mismo aviso sin leer; solo lo llama el servidor.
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

const [c1] = await svc(`insert into public.candidates (full_name, phone_e164) values ('Ana López', '+525500000021') returning id`);
const [app1] = await svc(`insert into public.applications (candidate_id, profile_id, assigned_recruiter_id) values ($1, $2, $3) returning id`, [c1.id, PX, A.id]);
const waNotes = (user) => svc(`select id, title, body, href, read_at from public.notifications where kind = 'wa_message' and user_id = $1 order by created_at`, [user.id]);

const rec = await as(db, A, () => errorOf(() => q(`select public.notify_wa_inbound($1, 'hola')`, [c1.id])));
check("un usuario no puede mandar el aviso", !!rec, rec ?? "sin error");

const [{ n }] = await svc(`select public.notify_wa_inbound($1, 'Hola, ¿sigue la vacante?') as n`, [c1.id]);
check("avisa a una persona", n === 1, String(n));
const [noteA] = await waNotes(A);
check("le llega a su responsable", noteA?.title === "WhatsApp de Ana López" && noteA.body === "Hola, ¿sigue la vacante?", JSON.stringify(noteA));
check("con liga a la conversación", noteA?.href === `/candidatos/${app1.id}?tab=whatsapp`, noteA?.href);
check("no al otro reclutador de la vacante", (await waNotes(B)).length === 0);
check("ni al admin", (await waNotes(admin)).length === 0);

await svc(`select public.notify_wa_inbound($1, 'Ya mandé mi CV')`, [c1.id]);
const afterSecond = await waNotes(A);
check("varios mensajes seguidos: un solo aviso con el último", afterSecond.length === 1 && afterSecond[0].body === "Ya mandé mi CV", JSON.stringify(afterSecond));
await svc(`update public.notifications set read_at = now() where user_id = $1`, [A.id]);
await svc(`select public.notify_wa_inbound($1, 'Otra pregunta')`, [c1.id]);
check("ya leído: el siguiente abre uno nuevo", (await waNotes(A)).length === 2);

const [c2] = await svc(`insert into public.candidates (full_name, phone_e164) values ('Sin dueño', '+525500000022') returning id`);
await svc(`insert into public.applications (candidate_id, profile_id) values ($1, $2)`, [c2.id, PX]);
const [{ n: none }] = await svc(`select public.notify_wa_inbound($1, 'hola') as n`, [c2.id]);
check("sin responsable: nadie", none === 0, String(none));

await svc(`update public.applications set stage = 'discarded' where id = $1`, [app1.id]);
const [{ n: discarded }] = await svc(`select public.notify_wa_inbound($1, 'hola') as n`, [c1.id]);
check("descartado: no avisa", discarded === 0, String(discarded));

// --- lectura: cada quien solo sus avisos (lo mismo aplica a Realtime, que usa la misma política)
const readAs = (user) => as(db, user, () => q(`select user_id from public.notifications`));
const seenByA = await readAs(A);
check("A lee sus avisos", seenByA.length > 0 && seenByA.every((r) => r.user_id === A.id), JSON.stringify(seenByA));
check("B no lee los avisos de A", (await readAs(B)).every((r) => r.user_id === B.id));
check("ni el admin lee los avisos de A", (await readAs(admin)).every((r) => r.user_id === admin.id));
const stolen = await as(db, B, () => q(`update public.notifications set read_at = now() where user_id = $1 returning id`, [A.id]));
check("B no puede marcar como leídos los de A", stolen.length === 0, String(stolen.length));

console.log(failed() === 0 ? "\nTodas las verificaciones pasaron." : `\n${failed()} verificaciones fallaron.`);
process.exit(failed() === 0 ? 0 : 1);
