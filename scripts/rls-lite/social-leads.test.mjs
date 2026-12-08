// Captación por redes sociales (migración 0038): las frases y el registro de captación son solo del
// admin; el reparto parejo (pick_social_recruiter) solo lo llama el servidor y elige al reclutador de
// la vacante con menos postulantes en proceso.
import { boot, as, createUser, check, failed, errorOf } from "./harness.mjs";

const db = await boot();
const q = (sql, params) => db.query(sql, params).then((r) => r.rows);

const CX = "a0000000-0000-4000-8000-000000000001";
const PX = "b0000000-0000-4000-8000-000000000001";
const PY = "b0000000-0000-4000-8000-000000000002";
await db.exec(`
  insert into public.clients (id, name) values ('${CX}', 'Telasist');
  insert into public.job_profiles (id, client_id, title, status) values ('${PX}', '${CX}', 'Ventas', 'active'), ('${PY}', '${CX}', 'Retención', 'active');
`);
const admin = await createUser(db, { email: "admin@t", role: "admin" });
const A = await createUser(db, { email: "a@t", role: "recruiter" });
const B = await createUser(db, { email: "b@t", role: "recruiter" });
await as(db, admin, () => q(`select public.set_profile_recruiters($1, $2)`, [PX, [A.id, B.id]]));

const svc = (sql, params) => as(db, "service", () => q(sql, params));

// --- frases: solo admin
const [ph] = await as(db, admin, () =>
  q(`insert into public.social_phrases (phrase, phrase_normalized, profile_id, created_by) values ('vacante Ventas', 'vacante ventas', $1, $2) returning id`, [PX, admin.id]),
);
check("el admin asocia una frase a una vacante", !!ph?.id);
const dup = await as(db, admin, () => errorOf(() => q(`insert into public.social_phrases (phrase, phrase_normalized, profile_id) values ('Vacante ventas', 'vacante ventas', $1)`, [PY])));
check("la misma frase no se asocia a dos vacantes", !!dup, dup ?? "sin error");
check("el reclutador no ve las frases", (await as(db, A, () => q(`select id from public.social_phrases`))).length === 0);
const recErr = await as(db, A, () => errorOf(() => q(`insert into public.social_phrases (phrase, phrase_normalized, profile_id) values ('otra frase', 'otra frase', $1)`, [PX])));
check("ni las crea", !!recErr, recErr ?? "sin error");

// --- registro de captación: lo escribe el servidor, lo lee solo el admin
await svc(`insert into public.social_leads (whaapy_contact_id, phone_e164, status) values ('c-1', '+525500000001', 'no_match')`);
check("el admin ve la captación", (await as(db, admin, () => q(`select 1 from public.social_leads`))).length === 1);
check("el reclutador no", (await as(db, A, () => q(`select 1 from public.social_leads`))).length === 0);
const adminWrite = await as(db, admin, () => errorOf(() => q(`insert into public.social_leads (whaapy_contact_id, status) values ('c-2', 'no_tag')`)));
check("ni el admin la escribe a mano", !!adminWrite, adminWrite ?? "sin error");

// --- reparto parejo
const recErrPick = await as(db, A, () => errorOf(() => q(`select public.pick_social_recruiter($1)`, [PX])));
check("un usuario no puede llamar al reparto", !!recErrPick, recErrPick ?? "sin error");
const [c1] = await svc(`insert into public.candidates (full_name, phone_e164) values ('Uno', '+525500000011') returning id`);
const [c2] = await svc(`insert into public.candidates (full_name, phone_e164) values ('Dos', '+525500000012') returning id`);
const [c3] = await svc(`insert into public.candidates (full_name, phone_e164) values ('Tres', '+525500000013') returning id`);
await svc(`insert into public.applications (candidate_id, profile_id, assigned_recruiter_id) values ($1, $2, $3), ($4, $2, $3)`, [c1.id, PX, A.id, c2.id]);
let allB = true;
for (let i = 0; i < 8; i++) {
  const [r] = await svc(`select public.pick_social_recruiter($1) as id`, [PX]);
  if (r.id !== B.id) allB = false;
}
check("le toca al que tiene menos postulantes en proceso", allB);
await svc(`update public.applications set stage = 'discarded' where profile_id = $1`, [PX]);
await svc(`insert into public.applications (candidate_id, profile_id, assigned_recruiter_id) values ($1, $2, $3)`, [c3.id, PX, B.id]);
const [afterDiscard] = await svc(`select public.pick_social_recruiter($1) as id`, [PX]);
check("los descartados no cuentan", afterDiscard.id === A.id, afterDiscard.id);
const seen = new Set();
await svc(`update public.applications set stage = 'discarded' where profile_id = $1`, [PX]);
for (let i = 0; i < 30; i++) seen.add((await svc(`select public.pick_social_recruiter($1) as id`, [PX]))[0].id);
check("entre empatados se sortea", seen.has(A.id) && seen.has(B.id), [...seen].join(","));
const [none] = await svc(`select public.pick_social_recruiter($1) as id`, [PY]);
check("vacante sin reclutadores: nadie", none.id === null);

// --- tags de vacante (0039): solo admin
const [tg] = await as(db, admin, () =>
  q(`insert into public.social_tags (tag, tag_normalized, profile_id, created_by) values ('ventas telasist', 'ventas telasist', $1, $2) returning id`, [PX, admin.id]),
);
check("el admin asocia un tag a una vacante", !!tg?.id);
const dupTag = await as(db, admin, () => errorOf(() => q(`insert into public.social_tags (tag, tag_normalized, profile_id) values ('Ventas Telasist', 'ventas telasist', $1)`, [PY])));
check("el mismo tag no se asocia a dos vacantes", !!dupTag, dupTag ?? "sin error");
check("el reclutador no ve los tags", (await as(db, A, () => q(`select id from public.social_tags`))).length === 0);
const recTag = await as(db, A, () => errorOf(() => q(`insert into public.social_tags (tag, tag_normalized, profile_id) values ('retencion telasist', 'retencion telasist', $1)`, [PY])));
check("ni los crea", !!recTag, recTag ?? "sin error");
await svc(`update public.social_leads set tag_id = $1 where whaapy_contact_id = 'c-1'`, [tg.id]);
check("la captación guarda con qué tag entró", (await svc(`select tag_id from public.social_leads where whaapy_contact_id = 'c-1'`))[0].tag_id === tg.id);

// --- el servidor pone responsable a una postulación que no lo tenía (reparto por tag)
const [c4] = await svc(`insert into public.candidates (full_name, phone_e164) values ('Cuatro', '+525500000014') returning id`);
const [app4] = await svc(`insert into public.applications (candidate_id, profile_id) values ($1, $2) returning id, assigned_recruiter_id`, [c4.id, PX]);
check("entra sin responsable", app4.assigned_recruiter_id === null);
await svc(`update public.applications set assigned_recruiter_id = $1 where id = $2 and assigned_recruiter_id is null`, [A.id, app4.id]);
check("el servidor le pone responsable", (await svc(`select assigned_recruiter_id from public.applications where id = $1`, [app4.id]))[0].assigned_recruiter_id === A.id);

console.log(failed() === 0 ? "\nTodas las verificaciones pasaron." : `\n${failed()} verificaciones fallaron.`);
process.exit(failed() === 0 ? 0 : 1);
