// 0053 y 0054: etapa "En espera de respuesta cliente". El cliente la ve en su portal y decide desde ella.
import { boot, as, createUser, check, failed, errorOf } from "./harness.mjs";

const db = await boot();
const q = (sql, params) => db.query(sql, params).then((r) => r.rows);
const svc = (sql, params) => as(db, "service", () => q(sql, params));
const CX = "a0000000-0000-4000-8000-000000000001";
const PX = "b0000000-0000-4000-8000-000000000001";
await db.exec(`
  insert into public.clients (id, name) values ('${CX}', 'Cliente');
  insert into public.job_profiles (id, client_id, title, status) values ('${PX}', '${CX}', 'Cobranza', 'active');
`);
const admin = await createUser(db, { email: "admin@t", role: "admin" });
const A = await createUser(db, { email: "a@t", role: "recruiter" });
const client = await createUser(db, { email: "c@t", role: "client", client_id: CX });
await as(db, admin, () => q(`select public.set_profile_recruiters($1, $2)`, [PX, [A.id]]));

const order = (await svc(`select unnest(enum_range(null::public.application_stage))::text as s`)).map((r) => r.s);
check("va entre Entrevista cliente y Contratado", order.join().includes("client_interview,client_response,hired"), order.join());

let n = 10;
const make = async () => {
  const [c] = await svc(`insert into public.candidates (full_name, phone_e164) values ('Persona', $1) returning id`, [`+5255000000${n++}`]);
  return (await svc(`insert into public.applications (candidate_id, profile_id, assigned_recruiter_id) values ($1, $2, $3) returning id`, [c.id, PX, A.id]))[0].id;
};
const move = (who, id, stage) => as(db, who, () => q(`select (public.set_application_stage($1, $2::public.application_stage)).stage`, [id, stage]));
const visible = async (id) => (await as(db, client, () => q(`select stage from public.v_portal_applications where application_id = $1`, [id]))).length === 1;
const decide = (id, d) => as(db, client, () => q(`select public.client_decide_application($1, $2::public.client_decision)`, [id, d]));
const stageOf = async (id) => (await svc(`select stage, discarded_from_stage from public.applications where id = $1`, [id]))[0];

const [yes, no, early] = [await make(), await make(), await make()];
for (const id of [yes, no]) {
  await move(A, id, "client_interview");
  await move(A, id, "client_response");
}
check("el reclutador mueve a la etapa nueva", (await stageOf(yes)).stage === "client_response");
check("el cliente lo sigue viendo", await visible(yes));
await decide(yes, "approve");
check("Vo.Bo. desde la etapa nueva: contratado", (await stageOf(yes)).stage === "hired");
await decide(no, "reject");
const out = await stageOf(no);
check("no continuar desde la etapa nueva: descartado", out.stage === "discarded" && out.discarded_from_stage === "client_response", JSON.stringify(out));
check("y el cliente ve su propio descarte", await visible(no));
await move(A, early, "documents");
const e = await errorOf(() => decide(early, "approve"));
check("en Expediente todavía no puede decidir", !!e, e ?? "sin error");

console.log(failed() === 0 ? "\nTodas las verificaciones pasaron." : `\n${failed()} verificaciones fallaron.`);
process.exit(failed() === 0 ? 0 : 1);
