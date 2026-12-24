// 0052: en TELASIST una persona se postula a Ventas o a Retención, no a las dos. Solo ese caso.
import { boot, as, createUser, check, failed, errorOf } from "./harness.mjs";

const db = await boot();
const q = (sql, params) => db.query(sql, params).then((r) => r.rows);
const svc = (sql, params) => as(db, "service", () => q(sql, params));

const id = (p, n) => `${p}0000000-0000-4000-8000-00000000000${n}`;
const [T, O] = [id("a", 1), id("a", 2)];
const [VENTAS, RETENCION, COBRANZA, OTRA_VENTAS, OTRA_RET] = [1, 2, 3, 4, 5].map((n) => id("b", n));
await db.exec(`
  insert into public.clients (id, name) values ('${T}', 'TELASIST'), ('${O}', 'Otro cliente');
  insert into public.job_profiles (id, client_id, title, status) values
    ('${VENTAS}', '${T}', 'Ejecutivo Telefónico de Ventas', 'active'),
    ('${RETENCION}', '${T}', 'Ejecutivo Telefónico de Retención', 'active'),
    ('${COBRANZA}', '${T}', 'Ejecutivo de Cobranza', 'active'),
    ('${OTRA_VENTAS}', '${O}', 'Ejecutivo de Ventas', 'active'),
    ('${OTRA_RET}', '${O}', 'Ejecutivo de Retención', 'active');
`);
const admin = await createUser(db, { email: "admin@t", role: "admin" });
const A = await createUser(db, { email: "a@t", role: "recruiter" });
for (const p of [VENTAS, RETENCION, COBRANZA]) await as(db, admin, () => q(`select public.set_profile_recruiters($1, $2)`, [p, [A.id]]));

let n = 10;
const person = async () => (await svc(`insert into public.candidates (full_name, phone_e164, cv_text) values ('Persona', $1, 'ejecutivo telefónico de ventas y retención') returning id`, [`+5255000000${n++}`]))[0].id;
const apply = (who, c, p) => errorOf(() => as(db, who, () => q(`insert into public.applications (candidate_id, profile_id) values ($1, $2)`, [c, p])));
const blocked = (e) => Boolean(e?.includes("telasist_line_conflict"));

for (const [name, who] of [["reclutador", A], ["admin", admin], ["servidor", "service"]]) {
  for (const [from, to, label] of [[VENTAS, RETENCION, "Ventas → Retención"], [RETENCION, VENTAS, "Retención → Ventas"]]) {
    const c = await person();
    const first = await apply(who, c, from);
    check(`${name}: la primera entra (${label})`, !first, first ?? "");
    const second = await apply(who, c, to);
    check(`${name}: la segunda se bloquea (${label})`, blocked(second), second ?? "sin error");
  }
}

const c1 = await person();
await apply("service", c1, VENTAS);
await svc(`update public.applications set stage = 'discarded' where candidate_id = $1`, [c1]);
check("también cuenta si la descartaron", blocked(await apply(admin, c1, RETENCION)));
for (const [p, label] of [[COBRANZA, "otra vacante de TELASIST"], [OTRA_RET, "Retención de otro cliente"], [OTRA_VENTAS, "Ventas de otro cliente"]]) {
  const e = await apply(admin, c1, p);
  check(`sí se puede: ${label}`, !e, e ?? "");
}
const c2 = await person();
await apply(admin, c2, OTRA_VENTAS);
const e2 = await apply(admin, c2, RETENCION);
check("Ventas de otro cliente no bloquea Retención de TELASIST", !e2, e2 ?? "");

// --- sugeridos: no se propone a quien no se podría agregar
const [free, taken] = [await person(), await person()];
await apply("service", free, COBRANZA);
await apply("service", taken, VENTAS);
await svc(`update public.applications set stage = 'discarded' where candidate_id = any($1)`, [[free, taken]]);
const pool = (await svc(`select candidate_id from public.suggestion_pool($1, 50)`, [RETENCION])).map((r) => r.candidate_id);
check("sugeridos de Retención: sale quien viene de otra vacante", pool.includes(free));
check("sugeridos de Retención: no sale quien ya se postuló a Ventas", !pool.includes(taken) && !pool.includes(c1));

console.log(failed() === 0 ? "\nTodas las verificaciones pasaron." : `\n${failed()} verificaciones fallaron.`);
process.exit(failed() === 0 ? 0 : 1);
