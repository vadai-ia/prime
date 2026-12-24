// Los archivos que se pegan en el SQL Editor (supabase/manual/04_*.sql y 05_*.sql) tienen que poder
// correrse más de una vez y sobre una base a medias, sin tocar datos. Aquí se prueba cada caso.
import { readFileSync, existsSync } from "node:fs";
import { boot, as, createUser, check, failed, errorOf } from "./harness.mjs";

const MANUAL = readFileSync(new URL("../../supabase/manual/04_asignacion_reclutadores_y_alcance.sql", import.meta.url), "utf8");
const MANUAL_05 = readFileSync(new URL("../../supabase/manual/05_captura_manual.sql", import.meta.url), "utf8");
const MANUAL_06 = readFileSync(new URL("../../supabase/manual/06_catalogos.sql", import.meta.url), "utf8");
const MANUAL_07 = readFileSync(new URL("../../supabase/manual/07_cancelar_contratacion.sql", import.meta.url), "utf8");
const MANUAL_08 = readFileSync(new URL("../../supabase/manual/08_microsoft_teams.sql", import.meta.url), "utf8");
const MANUAL_09 = readFileSync(new URL("../../supabase/manual/09_lista_negra.sql", import.meta.url), "utf8");
const MANUAL_10 = readFileSync(new URL("../../supabase/manual/10_cola_de_tareas.sql", import.meta.url), "utf8");
const MANUAL_11 = readFileSync(new URL("../../supabase/manual/11_permanencia_inactivos_avisos.sql", import.meta.url), "utf8");
const MANUAL_12 = readFileSync(new URL("../../supabase/manual/12_lectura_de_cv.sql", import.meta.url), "utf8");
const MANUAL_13 = readFileSync(new URL("../../supabase/manual/13_editar_vacante.sql", import.meta.url), "utf8");
const MANUAL_14 = readFileSync(new URL("../../supabase/manual/14_razon_social_cliente.sql", import.meta.url), "utf8");
const MANUAL_15 = readFileSync(new URL("../../supabase/manual/15_editar_candidato.sql", import.meta.url), "utf8");
const MANUAL_16 = readFileSync(new URL("../../supabase/manual/16_reclutador_ve_su_vacante.sql", import.meta.url), "utf8");
const MANUAL_17 = readFileSync(new URL("../../supabase/manual/17_lectura_de_descriptivo.sql", import.meta.url), "utf8");
const MANUAL_18 = readFileSync(new URL("../../supabase/manual/18_canales_bolsas.sql", import.meta.url), "utf8");
const MANUAL_19 = readFileSync(new URL("../../supabase/manual/19_sugeridos_otras_vacantes.sql", import.meta.url), "utf8");
const MANUAL_20 = readFileSync(new URL("../../supabase/manual/20_reportes_por_fecha.sql", import.meta.url), "utf8");
const MANUAL_21 = readFileSync(new URL("../../supabase/manual/21_distintivo_contratado.sql", import.meta.url), "utf8");
const PX = "b0000000-0000-4000-8000-000000000001";

async function fresh() {
  const db = await boot({ upTo: "0013" });
  await db.exec(`
    insert into public.clients (id, name) values ('a0000000-0000-4000-8000-000000000001', 'Telasist');
    insert into public.job_profiles (id, client_id, title, status) values ('${PX}', 'a0000000-0000-4000-8000-000000000001', 'Cobranza', 'active');
  `);
  return db;
}

/** Corre el archivo y devuelve el checklist del final. */
async function runManual(db, sql = MANUAL) {
  const results = await db.exec(sql);
  return results[results.length - 1].rows;
}
const allOk = (rows, min = 16) => rows.length >= min && rows.every((r) => r.estado === "ok");
const missing = (rows) => rows.filter((r) => r.estado !== "ok").map((r) => r.objeto).join(" | ");

// --- A. base en 0013, dos veces seguidas
{
  const db = await fresh();
  const first = await runManual(db);
  check("A · primera corrida sobre 0013: checklist completo", allOk(first), missing(first));
  const again = await errorOf(() => runManual(db));
  check("A · segunda corrida no falla", !again, again ?? "");
  check("A · checklist sigue completo", allOk(await runManual(db)));
}

// --- B. base donde ya se aplicó la primera versión (no re-ejecutable) y ya hay datos
const OLD = process.env.OLD_MANUAL_04;
if (OLD && existsSync(OLD)) {
  const db = await fresh();
  await db.exec(readFileSync(OLD, "utf8"));
  const admin = await createUser(db, { email: "admin@t", role: "admin", full_name: "Admin" });
  const r1 = await createUser(db, { email: "r1@t", role: "recruiter", full_name: "R1" });
  const r2 = await createUser(db, { email: "r2@t", role: "recruiter", full_name: "R2" });
  await as(db, admin, () => db.query(`select public.set_profile_recruiters($1, $2)`, [PX, [r1.id, r2.id]]));
  await as(db, "service", async () => {
    await db.query(`insert into public.candidates (full_name, phone_e164) select 'C' || g, '+52449300000' || g from generate_series(1, 4) g`);
    await db.query(`insert into public.applications (candidate_id, profile_id) select id, $1 from public.candidates`, [PX]);
  });
  const snapshot = () => db.query(`select
      (select count(*)::int from public.job_profile_assignments) as teams,
      (select count(*)::int from public.job_profile_assignment_events) as events,
      (select string_agg(assigned_recruiter_id::text, ',' order by id) from public.applications) as owners,
      (select string_agg(turn_seq::text, ',' order by recruiter_id) from public.job_profile_assignments) as turns`).then((r) => JSON.stringify(r.rows[0]));
  const before = await snapshot();

  const dup = await errorOf(() => db.exec(readFileSync(OLD, "utf8")));
  await db.exec("rollback"); // aquí hay una sola conexión; el SQL Editor descarta la suya y el efecto es el mismo
  check("B · la versión anterior sí falla al repetirse (el error que viste)", /assignment_action.*already exists/.test(dup ?? ""), dup ?? "sin error");
  check("B · y esa corrida fallida no cambió nada", (await snapshot()) === before);

  const rows = await runManual(db);
  check("B · la versión nueva corre encima de la anterior: checklist completo", allOk(rows), missing(rows));
  check("B · asignaciones, historial, reclutador de cada postulación y turnos intactos", (await snapshot()) === before, `${before} → ${await snapshot()}`);
  const seen = await as(db, r1, () => db.query(`select count(*)::int as n from public.applications`));
  check("B · el reclutador sigue viendo solo sus 2 candidatos", seen.rows[0].n === 2, `${seen.rows[0].n}`);
} else {
  console.log("     (caso B omitido: define OLD_MANUAL_04 con la ruta de la versión anterior del archivo)");
}

// --- C. base a medias: solo existen los tipos y una tabla
{
  const db = await fresh();
  await db.exec(`
    create type public.assignment_action as enum ('assigned', 'unassigned');
    create type public.assignment_source as enum ('manual', 'user_deactivated', 'role_changed');
    create table public.job_profile_assignments (
      profile_id uuid not null references public.job_profiles (id) on delete cascade,
      recruiter_id uuid not null references public.users (id) on delete cascade,
      assigned_by uuid references public.users (id) on delete set null,
      assigned_at timestamptz not null default now(),
      primary key (profile_id, recruiter_id)
    );
  `);
  const rows = await runManual(db);
  check("C · base a medias: la corrida la completa", allOk(rows), missing(rows));
}

// --- D. archivo 05 (captura manual): dos veces, y avisa si se corre sin el 04
{
  const db = await fresh();
  await runManual(db);
  const first = await runManual(db, MANUAL_05);
  check("D · 05 sobre una base con el 04: checklist completo", allOk(first, 4), missing(first));
  const again = await errorOf(() => runManual(db, MANUAL_05));
  check("D · 05 por segunda vez no falla", !again, again ?? "");
  const iv = await errorOf(() => db.query(`select 'completed'::public.interview_status`));
  check("D · el estado completed ya existe", !iv, iv ?? "");

  const bare = await fresh();
  const rows = await runManual(bare, MANUAL_05).catch((e) => e.message);
  check("D · 05 sin el 04: no deja nada roto y el checklist lo dice", typeof rows === "string" || rows.some((r) => r.estado === "FALTA"), typeof rows === "string" ? rows : missing(rows));
}

// --- E. archivo 06 (catálogos): una base armada solo con archivos manuales no trae la semilla
{
  const db = await boot({ upTo: "0013" });
  await runManual(db);
  await runManual(db, MANUAL_05);
  const before = await db.query(`select count(*)::int as n from public.document_types`);
  check("E · sin el 06 el catálogo del expediente está vacío (lo que pasó en la base real)", before.rows[0].n === 0, `${before.rows[0].n}`);
  const first = await runManual(db, MANUAL_06);
  check("E · 06: checklist completo", allOk(first, 3), missing(first));
  await db.query(`update public.document_types set label = 'INE editada' where key = 'ine'`);
  const again = await runManual(db, MANUAL_06);
  const ine = await db.query(`select label from public.document_types where key = 'ine'`);
  const total = await db.query(`select (select count(*) from public.document_types)::int as docs, (select count(*) from public.wa_templates)::int as tpl`);
  check("E · 06 por segunda vez: mismo catálogo, sin duplicar", allOk(again, 3) && total.rows[0].docs === 10 && total.rows[0].tpl === 6 && ine.rows[0].label.startsWith("INE ("), JSON.stringify(total.rows[0]));
}

// --- F. archivo 07 (cancelar contratación): dos veces
{
  const db = await boot({ upTo: "0013" });
  await runManual(db);
  await runManual(db, MANUAL_05);
  await runManual(db, MANUAL_06);
  const first = await runManual(db, MANUAL_07);
  check("F · 07: checklist completo", allOk(first, 2), missing(first));
  const again = await errorOf(() => runManual(db, MANUAL_07));
  check("F · 07 por segunda vez no falla", !again, again ?? "");
}

// --- G. archivo 08 (Teams y Microsoft): dos veces, y la entrevista nueva sale en Teams
{
  const db = await fresh();
  await runManual(db);
  await runManual(db, MANUAL_05);
  await runManual(db, MANUAL_06);
  await runManual(db, MANUAL_07);
  await db.exec(`
    insert into public.candidates (id, full_name, phone_e164) values ('c0000000-0000-4000-8000-000000000001', 'Ana', '+524493000001');
    insert into public.applications (id, candidate_id, profile_id) values ('d0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', '${PX}');
    insert into public.interviews (application_id, type) values ('d0000000-0000-4000-8000-000000000001', 'prime');
  `);
  const first = await runManual(db, MANUAL_08);
  check("G · 08: checklist completo", allOk(first, 4), missing(first));
  const again = await errorOf(() => runManual(db, MANUAL_08));
  check("G · 08 por segunda vez no falla", !again, again ?? "");
  await db.exec(`insert into public.interviews (application_id, type) values ('d0000000-0000-4000-8000-000000000001', 'client')`);
  const platforms = await db.query(`select string_agg(platform::text, ',' order by created_at, type) as p from public.interviews`);
  check("G · la entrevista vieja de Meet pasa a Teams y la nueva sale en Teams", platforms.rows[0].p === "teams,teams", platforms.rows[0].p);
  const user = await createUser(db, { email: "r@t", role: "recruiter", full_name: "R" });
  const saved = await errorOf(() => db.query(`insert into public.user_integrations (user_id, provider, access_token_enc) values ($1, 'microsoft', 'x')`, [user.id]));
  check("G · user_integrations acepta microsoft", !saved, saved ?? "");
}

// --- H. archivo 09 (lista negra): dos veces, con un registro de por medio
{
  const db = await fresh();
  for (const sql of [MANUAL, MANUAL_05, MANUAL_06, MANUAL_07, MANUAL_08]) await runManual(db, sql);
  const first = await runManual(db, MANUAL_09);
  check("H · 09: checklist completo", allOk(first, 5), missing(first));
  const admin = await createUser(db, { email: "admin9@t", role: "admin", full_name: "Admin" });
  const [c] = (await db.query(`insert into public.candidates (full_name, phone_e164) values ('Vetada', '+524493000009') returning id`)).rows;
  await as(db, admin, () => db.query(`select public.blacklist_candidate($1, 'other')`, [c.id]));
  const again = await errorOf(() => runManual(db, MANUAL_09));
  check("H · 09 por segunda vez no falla", !again, again ?? "");
  const kept = await db.query(`select count(*)::int as n from public.candidate_blacklist where removed_at is null`);
  check("H · 09 por segunda vez conserva la lista", kept.rows[0].n === 1, `${kept.rows[0].n}`);
}

// --- I. archivo 10 (cola de tareas): dos veces, con tareas en la cola de por medio
{
  const db = await fresh();
  for (const sql of [MANUAL, MANUAL_05, MANUAL_06, MANUAL_07, MANUAL_08, MANUAL_09]) await runManual(db, sql);
  await db.exec(`insert into public.scheduled_tasks (type) values ('cv_score'), ('followups_due')`);
  const first = await runManual(db, MANUAL_10);
  check("I · 10: checklist completo", allOk(first, 5), missing(first));
  const again = await errorOf(() => runManual(db, MANUAL_10));
  check("I · 10 por segunda vez no falla", !again, again ?? "");
  check("I · 10 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_10), 5));
  const kept = await db.query(`select count(*)::int as n from public.scheduled_tasks where status = 'pending'`);
  check("I · las tareas que ya estaban se quedan", kept.rows[0].n === 2, `${kept.rows[0].n}`);
}

// --- J. archivo 11 (permanencia, inactivos y avisos): dos veces, con un seguimiento capturado de por medio
{
  const db = await fresh();
  for (const sql of [MANUAL, MANUAL_05, MANUAL_06, MANUAL_07, MANUAL_08, MANUAL_09, MANUAL_10]) await runManual(db, sql);
  const first = await runManual(db, MANUAL_11);
  check("J · 11: checklist completo", allOk(first, 5), missing(first));
  const [c] = (await db.query(`insert into public.candidates (full_name, phone_e164) values ('Contratada', '+524493000011') returning id`)).rows;
  const [a] = (await db.query(`insert into public.applications (candidate_id, profile_id) values ($1, $2) returning id`, [c.id, PX])).rows;
  await db.query(`update public.applications set stage = 'hired', hired_at = now() where id = $1`, [a.id]);
  await db.query(`update public.placement_followups set outcome = 'active', notes = 'sigue' where application_id = $1 and checkpoint_days = 30`, [a.id]);
  const again = await errorOf(() => runManual(db, MANUAL_11));
  check("J · 11 por segunda vez no falla", !again, again ?? "");
  check("J · 11 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_11), 5));
  const kept = await db.query(`select outcome, notes from public.placement_followups where application_id = $1 and checkpoint_days = 30`, [a.id]);
  check("J · el seguimiento capturado se queda", kept.rows[0]?.outcome === "active" && kept.rows[0]?.notes === "sigue", JSON.stringify(kept.rows));
}

// --- K. archivo 12 (lectura de CV con IA): dos veces, con una llamada registrada de por medio
{
  const db = await fresh();
  for (const sql of [MANUAL, MANUAL_05, MANUAL_06, MANUAL_07, MANUAL_08, MANUAL_09, MANUAL_10, MANUAL_11]) await runManual(db, sql);
  const first = await runManual(db, MANUAL_12);
  check("K · 12: checklist completo", allOk(first, 1), missing(first));
  await db.exec(`insert into public.ai_runs (kind, model, status) values ('cv_extract', 'claude-opus-5-5', 'ok')`);
  const again = await errorOf(() => runManual(db, MANUAL_12));
  check("K · 12 por segunda vez no falla", !again, again ?? "");
  check("K · 12 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_12), 1));
  const kept = await db.query(`select count(*)::int as n from public.ai_runs where kind = 'cv_extract'`);
  check("K · la llamada registrada se queda", kept.rows[0].n === 1, `${kept.rows[0].n}`);
}

// --- L. archivo 13 (editar la vacante): dos veces; cv_version arranca en la versión vigente y no se pisa
{
  const db = await fresh();
  for (const sql of [MANUAL, MANUAL_05, MANUAL_06, MANUAL_07, MANUAL_08, MANUAL_09, MANUAL_10, MANUAL_11, MANUAL_12]) await runManual(db, sql);
  await db.exec(`insert into public.job_profile_ai_configs (profile_id, version) values ('${PX}', 3)`);
  const first = await runManual(db, MANUAL_13);
  check("L · 13: checklist completo", allOk(first, 3), missing(first));
  const start = await db.query(`select cv_version, salary_is_blocking from public.job_profile_ai_configs where profile_id = $1`, [PX]);
  check("L · los scores existentes siguen vigentes (cv_version = version)", start.rows[0]?.cv_version === 3 && start.rows[0]?.salary_is_blocking === true, JSON.stringify(start.rows));
  // después se editan las preguntas: sube version, los pesos se quedan en la 3
  await db.exec(`update public.job_profile_ai_configs set version = 5, salary_is_blocking = false where profile_id = '${PX}'`);
  await db.exec(`select public.log_audit('edit_profile', 'job_profile', '${PX}', null, '{"section":"prefilter_questions"}'::jsonb)`);
  const again = await errorOf(() => runManual(db, MANUAL_13));
  check("L · 13 por segunda vez no falla", !again, again ?? "");
  check("L · 13 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_13), 3));
  const kept = await db.query(`select cv_version, version, salary_is_blocking from public.job_profile_ai_configs where profile_id = $1`, [PX]);
  check("L · no pisa cv_version ni la regla del sueldo", kept.rows[0]?.cv_version === 3 && kept.rows[0]?.version === 5 && kept.rows[0]?.salary_is_blocking === false, JSON.stringify(kept.rows));
  const logged = await db.query(`select count(*)::int as n from public.audit_log where action = 'edit_profile'`);
  check("L · el registro de la edición se queda", logged.rows[0].n === 1, `${logged.rows[0].n}`);
}

// --- M. 14 (razón social y nombre comercial): dos veces, sin tocar los datos capturados
{
  const db = await fresh();
  for (const sql of [MANUAL, MANUAL_05, MANUAL_06, MANUAL_07, MANUAL_08, MANUAL_09, MANUAL_10, MANUAL_11, MANUAL_12, MANUAL_13]) await runManual(db, sql);
  const first = await runManual(db, MANUAL_14);
  check("M · 14: checklist completo", allOk(first, 2), missing(first));
  await db.exec(`update public.clients set legal_name = 'Telasist S.A. de C.V.', trade_name = 'Telasist' where name = 'Telasist'`);
  const again = await errorOf(() => runManual(db, MANUAL_14));
  check("M · 14 por segunda vez no falla", !again, again ?? "");
  check("M · 14 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_14), 2));
  const kept = await db.query(`select legal_name, trade_name from public.clients where name = 'Telasist'`);
  check("M · no pisa la razón social capturada", kept.rows[0]?.legal_name === "Telasist S.A. de C.V." && kept.rows[0]?.trade_name === "Telasist", JSON.stringify(kept.rows));
}

// --- N. 15 (edición del candidato): dos veces, y el registro de una edición se queda
{
  const db = await fresh();
  for (const sql of [MANUAL, MANUAL_05, MANUAL_06, MANUAL_07, MANUAL_08, MANUAL_09, MANUAL_10, MANUAL_11, MANUAL_12, MANUAL_13, MANUAL_14]) await runManual(db, sql);
  const first = await runManual(db, MANUAL_15);
  check("N · 15: checklist completo", allOk(first, 1), missing(first));
  await db.exec(`select public.log_audit('edit_candidate', 'application', '${PX}', null, '{"fields":["phone_e164"]}'::jsonb)`);
  const again = await errorOf(() => runManual(db, MANUAL_15));
  check("N · 15 por segunda vez no falla", !again, again ?? "");
  check("N · 15 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_15), 1));
  const logged = await db.query(`select count(*)::int as n from public.audit_log where action = 'edit_candidate'`);
  check("N · el registro de la edición se queda", logged.rows[0].n === 1, `${logged.rows[0].n}`);
}

// --- O. 16 (0029): el reclutador ve toda su vacante; dos veces sin tocar datos
{
  const db = await fresh();
  for (const sql of [MANUAL, MANUAL_05, MANUAL_06, MANUAL_07, MANUAL_08, MANUAL_09, MANUAL_10, MANUAL_11, MANUAL_12, MANUAL_13, MANUAL_14, MANUAL_15]) await runManual(db, sql);
  await db.exec(`
    insert into public.candidates (id, full_name, phone_e164) values ('c0000000-0000-4000-8000-000000000001', 'Ana', '+524491000001');
    insert into public.applications (candidate_id, profile_id) values ('c0000000-0000-4000-8000-000000000001', '${PX}');
  `);
  const first = await runManual(db, MANUAL_16);
  check("O · 16: checklist completo", allOk(first, 5), missing(first));
  const again = await errorOf(() => runManual(db, MANUAL_16));
  check("O · 16 por segunda vez no falla", !again, again ?? "");
  check("O · 16 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_16), 5));
  const kept = await db.query(`select count(*)::int as n from public.applications`);
  check("O · las postulaciones se quedan", kept.rows[0].n === 1, `${kept.rows[0].n}`);
}

// --- P. 17 (lectura del descriptivo con IA): dos veces, con una llamada registrada de por medio
{
  const db = await fresh();
  for (const sql of [MANUAL, MANUAL_05, MANUAL_06, MANUAL_07, MANUAL_08, MANUAL_09, MANUAL_10, MANUAL_11, MANUAL_12, MANUAL_13, MANUAL_14, MANUAL_15, MANUAL_16]) await runManual(db, sql);
  const first = await runManual(db, MANUAL_17);
  check("P · 17: checklist completo", allOk(first, 1), missing(first));
  await db.exec(`insert into public.ai_runs (kind, model, status) values ('intake_extract', 'claude-opus-5-5', 'ok')`);
  const again = await errorOf(() => runManual(db, MANUAL_17));
  check("P · 17 por segunda vez no falla", !again, again ?? "");
  check("P · 17 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_17), 1));
  const kept = await db.query(`select count(*)::int as n from public.ai_runs where kind = 'intake_extract'`);
  check("P · la llamada registrada se queda", kept.rows[0].n === 1, `${kept.rows[0].n}`);
}

// --- Q. 18 (canales Indeed, OCC y Computrabajo): dos veces, con una postulación de Indeed de por medio
{
  const db = await fresh();
  for (const sql of [MANUAL, MANUAL_05, MANUAL_06, MANUAL_07, MANUAL_08, MANUAL_09, MANUAL_10, MANUAL_11, MANUAL_12, MANUAL_13, MANUAL_14, MANUAL_15, MANUAL_16, MANUAL_17]) await runManual(db, sql);
  const first = await runManual(db, MANUAL_18);
  check("Q · 18: checklist completo", allOk(first, 3), missing(first));
  await db.exec(`
    insert into public.candidates (id, full_name, phone_e164) values ('c0000000-0000-4000-8000-000000000002', 'Beto', '+524491000002');
    insert into public.applications (candidate_id, profile_id, source_channel) values ('c0000000-0000-4000-8000-000000000002', '${PX}', 'indeed');
  `);
  const again = await errorOf(() => runManual(db, MANUAL_18));
  check("Q · 18 por segunda vez no falla", !again, again ?? "");
  check("Q · 18 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_18), 3));
  const kept = await db.query(`select count(*)::int as n from public.applications where source_channel = 'indeed'`);
  check("Q · la postulación de Indeed se queda", kept.rows[0].n === 1, `${kept.rows[0].n}`);
}

// --- R. 19 (sugeridos de otras vacantes): dos veces, con CVs y una sugerencia de por medio
{
  const db = await fresh();
  for (const sql of [MANUAL, MANUAL_05, MANUAL_06, MANUAL_07, MANUAL_08, MANUAL_09, MANUAL_10, MANUAL_11, MANUAL_12, MANUAL_13, MANUAL_14, MANUAL_15, MANUAL_16, MANUAL_17, MANUAL_18]) await runManual(db, sql);
  await db.exec(`
    insert into public.candidates (id, full_name, phone_e164, cv_text) values ('c0000000-0000-4000-8000-000000000003', 'Caro', '+524491000003', 'Vendedora de mostrador');
    insert into public.applications (candidate_id, profile_id, stage) values ('c0000000-0000-4000-8000-000000000003', '${PX}', 'discarded');
  `);
  const first = await runManual(db, MANUAL_19);
  check("R · 19: checklist completo", allOk(first, 5), missing(first));
  const tsv = await db.query(`select cv_tsv::text as v from public.candidates where id = 'c0000000-0000-4000-8000-000000000003'`);
  check("R · el CV que ya estaba queda indexado", (tsv.rows[0]?.v ?? "").includes("vendedor"), tsv.rows[0]?.v ?? "");
  await db.exec(`insert into public.profile_candidate_suggestions (profile_id, candidate_id, status) values ('${PX}', 'c0000000-0000-4000-8000-000000000003', 'scored')`);
  const again = await errorOf(() => runManual(db, MANUAL_19));
  check("R · 19 por segunda vez no falla", !again, again ?? "");
  check("R · 19 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_19), 5));
  const kept = await db.query(`select count(*)::int as n from public.profile_candidate_suggestions`);
  check("R · la sugerencia se queda", kept.rows[0].n === 1, `${kept.rows[0].n}`);
}

// --- S. 20 (reportes por fecha): dos veces; con datos de por medio, nada cambia
{
  const db = await fresh();
  for (const sql of [MANUAL, MANUAL_05, MANUAL_06, MANUAL_07, MANUAL_08, MANUAL_09, MANUAL_10, MANUAL_11, MANUAL_12, MANUAL_13, MANUAL_14, MANUAL_15, MANUAL_16, MANUAL_17, MANUAL_18, MANUAL_19]) await runManual(db, sql);
  const first = await runManual(db, MANUAL_20);
  check("S · 20: checklist completo", allOk(first, 5), missing(first));
  await db.exec(`
    insert into public.candidates (id, full_name, phone_e164) values ('c0000000-0000-4000-8000-000000000004', 'Dani', '+524491000004');
    insert into public.applications (candidate_id, profile_id) values ('c0000000-0000-4000-8000-000000000004', '${PX}');
  `);
  const again = await errorOf(() => runManual(db, MANUAL_20));
  check("S · 20 por segunda vez no falla", !again, again ?? "");
  check("S · 20 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_20), 5));
  const kept = await db.query(`select count(*)::int as n from public.applications`);
  check("S · la postulación se queda", kept.rows[0].n === 1, `${kept.rows[0].n}`);
}

// --- T. 21 (distintivo de contratado): el que ya estaba contratado lo recibe; dos veces sin tocar datos
{
  const db = await fresh();
  for (const sql of [MANUAL, MANUAL_05, MANUAL_06, MANUAL_07, MANUAL_08, MANUAL_09, MANUAL_10, MANUAL_11, MANUAL_12, MANUAL_13, MANUAL_14, MANUAL_15, MANUAL_16, MANUAL_17, MANUAL_18, MANUAL_19, MANUAL_20]) await runManual(db, sql);
  await db.exec(`
    insert into public.candidates (id, full_name, phone_e164) values ('c0000000-0000-4000-8000-000000000005', 'Eva', '+524491000005');
    insert into public.applications (id, candidate_id, profile_id) values ('d0000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000005', '${PX}');
    update public.applications set stage = 'hired' where id = 'd0000000-0000-4000-8000-000000000005';
  `);
  const first = await runManual(db, MANUAL_21);
  check("T · 21: checklist completo", allOk(first, 5), missing(first));
  const b = await db.query(`select hired_application_id from public.candidates where id = 'c0000000-0000-4000-8000-000000000005'`);
  check("T · el que ya estaba contratado recibe el distintivo", b.rows[0].hired_application_id === "d0000000-0000-4000-8000-000000000005");
  const again = await errorOf(() => runManual(db, MANUAL_21));
  check("T · 21 por segunda vez no falla", !again, again ?? "");
  check("T · 21 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_21), 5));
  await db.exec(`update public.applications set stage = 'client_interview' where id = 'd0000000-0000-4000-8000-000000000005'`);
  const gone = await db.query(`select hired_badge_at from public.candidates where id = 'c0000000-0000-4000-8000-000000000005'`);
  check("T · al sacarlo de Contratado se le quita", gone.rows[0].hired_badge_at === null);
}

// --- U. 24 (un responsable por postulante): sobre la base con todo lo anterior, dos veces, sin tocar datos
{
  const db = await boot({ upTo: "0036" });
  const MANUAL_24 = readFileSync(new URL("../../supabase/manual/24_responsable_por_postulante.sql", import.meta.url), "utf8");
  const REC = "e0000000-0000-4000-8000-000000000001";
  await db.exec(`
    insert into public.clients (id, name) values ('a0000000-0000-4000-8000-000000000001', 'Telasist');
    insert into public.job_profiles (id, client_id, title, status) values ('${PX}', 'a0000000-0000-4000-8000-000000000001', 'Cobranza', 'active');
    insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values ('${REC}', 'a@t', '{"role":"recruiter"}', '{"full_name":"A"}');
    insert into public.job_profile_assignments (profile_id, recruiter_id) values ('${PX}', '${REC}');
    insert into public.candidates (id, full_name, phone_e164) values
      ('c0000000-0000-4000-8000-000000000006', 'Con responsable', '+524491000006'),
      ('c0000000-0000-4000-8000-000000000007', 'Sin responsable', '+524491000007');
    insert into public.applications (id, candidate_id, profile_id, assigned_recruiter_id) values
      ('d0000000-0000-4000-8000-000000000006', 'c0000000-0000-4000-8000-000000000006', '${PX}', '${REC}'),
      ('d0000000-0000-4000-8000-000000000007', 'c0000000-0000-4000-8000-000000000007', '${PX}', null);
  `);
  const okRows = (rows) => rows.filter((r) => r.orden <= 6);
  const first = await runManual(db, MANUAL_24);
  check("U · 24: checklist completo", allOk(okRows(first), 6), missing(okRows(first)));
  check("U · informa cuántas quedan sin responsable", first.find((r) => r.orden === 7)?.estado === "1", JSON.stringify(first.find((r) => r.orden === 7)));
  const again = await errorOf(() => runManual(db, MANUAL_24));
  check("U · 24 por segunda vez no falla", !again, again ?? "");
  check("U · 24 por segunda vez sigue completo", allOk(okRows(await runManual(db, MANUAL_24)), 6));
  const kept = await db.query(`select assigned_recruiter_id from public.applications order by id`);
  check("U · no cambia responsables", kept.rows[0].assigned_recruiter_id === REC && kept.rows[1].assigned_recruiter_id === null, JSON.stringify(kept.rows));
  const mine = await as(db, { id: REC, role: "recruiter" }, () => db.query(`select id from public.applications`));
  check("U · el reclutador ve solo la suya", mine.rows.length === 1 && mine.rows[0].id === "d0000000-0000-4000-8000-000000000006", `${mine.rows.length}`);
}

// --- V. 25 (captación por redes sociales): sobre la base con todo lo anterior, dos veces, sin tocar datos
{
  const db = await boot({ upTo: "0037" });
  const MANUAL_25 = readFileSync(new URL("../../supabase/manual/25_captacion_redes_sociales.sql", import.meta.url), "utf8");
  await db.exec(`
    insert into public.clients (id, name) values ('a0000000-0000-4000-8000-000000000001', 'Telasist');
    insert into public.job_profiles (id, client_id, title, status) values ('${PX}', 'a0000000-0000-4000-8000-000000000001', 'Ventas', 'active');
  `);
  const first = await runManual(db, MANUAL_25);
  check("V · 25: checklist completo", allOk(first, 5), missing(first));
  await db.exec(`insert into public.social_phrases (phrase, phrase_normalized, profile_id) values ('vacante Ventas', 'vacante ventas', '${PX}')`);
  const again = await errorOf(() => runManual(db, MANUAL_25));
  check("V · 25 por segunda vez no falla", !again, again ?? "");
  check("V · 25 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_25), 5));
  const kept = await db.query(`select count(*)::int as n from public.social_phrases`);
  check("V · no borra frases", kept.rows[0].n === 1, JSON.stringify(kept.rows));
}

// --- W. 26 (captación por tag): sobre la base con todo lo anterior, dos veces, sin tocar datos
{
  const db = await boot({ upTo: "0038" });
  const MANUAL_26 = readFileSync(new URL("../../supabase/manual/26_captacion_tags.sql", import.meta.url), "utf8");
  await db.exec(`
    insert into public.clients (id, name) values ('a0000000-0000-4000-8000-000000000001', 'Telasist');
    insert into public.job_profiles (id, client_id, title, status) values ('${PX}', 'a0000000-0000-4000-8000-000000000001', 'Ventas', 'active');
    insert into public.social_leads (whaapy_contact_id, status) values ('c-1', 'no_tag');
  `);
  const first = await runManual(db, MANUAL_26);
  check("W · 26: checklist completo", allOk(first, 3), missing(first));
  await db.exec(`insert into public.social_tags (tag, tag_normalized, profile_id) values ('ventas telasist', 'ventas telasist', '${PX}')`);
  const again = await errorOf(() => runManual(db, MANUAL_26));
  check("W · 26 por segunda vez no falla", !again, again ?? "");
  check("W · 26 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_26), 3));
  const kept = await db.query(`select (select count(*)::int from public.social_tags) as tags, (select count(*)::int from public.social_leads) as leads`);
  check("W · no borra tags ni captación", kept.rows[0].tags === 1 && kept.rows[0].leads === 1, JSON.stringify(kept.rows));
}

// --- X. 27 (aviso de mensaje de WhatsApp): sobre la base con todo lo anterior, dos veces, sin tocar datos
{
  const db = await boot({ upTo: "0039" });
  const MANUAL_27 = readFileSync(new URL("../../supabase/manual/27_aviso_mensaje_whatsapp.sql", import.meta.url), "utf8");
  // En Supabase la publicación de Realtime ya existe; aquí se crea vacía.
  await db.exec(`create publication supabase_realtime`);
  const first = await runManual(db, MANUAL_27);
  check("X · 27: checklist completo", allOk(first, 3), missing(first));
  const again = await errorOf(() => runManual(db, MANUAL_27));
  check("X · 27 por segunda vez no falla", !again, again ?? "");
  check("X · 27 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_27), 3));
}

// --- Y. 28 (historial de notificaciones): sobre la base con todo lo anterior, dos veces, sin tocar datos
{
  const db = await boot({ upTo: "0042" });
  const MANUAL_28 = readFileSync(new URL("../../supabase/manual/28_historial_notificaciones.sql", import.meta.url), "utf8");
  const first = await runManual(db, MANUAL_28);
  check("Y · 28: checklist completo", allOk(first, 3), missing(first));
  const again = await errorOf(() => runManual(db, MANUAL_28));
  check("Y · 28 por segunda vez no falla", !again, again ?? "");
  check("Y · 28 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_28), 3));
}

// --- Z. 29 (respuestas de Outlook y correo de descarte): sobre la base con todo lo anterior, dos veces, sin tocar datos
{
  const db = await boot({ upTo: "0043" });
  const MANUAL_29 = readFileSync(new URL("../../supabase/manual/29_respuestas_outlook_correo_descarte.sql", import.meta.url), "utf8");
  const first = await runManual(db, MANUAL_29);
  check("Z · 29: checklist completo", allOk(first, 5), missing(first));
  await db.exec(`update public.message_templates set body = 'Texto editado {nombre}' where key = 'discard_email'`);
  const again = await errorOf(() => runManual(db, MANUAL_29));
  check("Z · 29 por segunda vez no falla", !again, again ?? "");
  check("Z · 29 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_29), 5));
  const kept = await db.query(`select body from public.message_templates where key = 'discard_email'`);
  check("Z · no regresa el texto que ya editó el admin", kept.rows[0]?.body === "Texto editado {nombre}", JSON.stringify(kept.rows));
}

// --- AA. 30 (etapa Contactado): sobre la base con todo lo anterior, dos veces, sin tocar datos
{
  const db = await boot({ upTo: "0045" });
  const MANUAL_30 = readFileSync(new URL("../../supabase/manual/30_etapa_contactado.sql", import.meta.url), "utf8");
  const first = await runManual(db, MANUAL_30);
  check("AA · 30: checklist completo", allOk(first, 1), missing(first));
  const again = await errorOf(() => runManual(db, MANUAL_30));
  check("AA · 30 por segunda vez no falla", !again, again ?? "");
  check("AA · 30 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_30), 1));
}

// --- AB. 31 (correo repetido y filtros de notificaciones): sobre la base con todo lo anterior, dos veces, sin tocar datos
{
  const db = await boot({ upTo: "0046" });
  const MANUAL_31 = readFileSync(new URL("../../supabase/manual/31_correo_repetido_filtros_notificaciones.sql", import.meta.url), "utf8");
  const first = await runManual(db, MANUAL_31);
  check("AB · 31: checklist completo", allOk(first, 3), missing(first));
  const again = await errorOf(() => runManual(db, MANUAL_31));
  check("AB · 31 por segunda vez no falla", !again, again ?? "");
  check("AB · 31 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_31), 3));
}

// --- AC. 32 (filtros guardados): sobre la base con todo lo anterior, dos veces, sin tocar datos
{
  const db = await boot({ upTo: "0047" });
  const MANUAL_32 = readFileSync(new URL("../../supabase/manual/32_filtros_guardados.sql", import.meta.url), "utf8");
  const first = await runManual(db, MANUAL_32);
  check("AC · 32: checklist completo", allOk(first, 2), missing(first));
  const [u] = (await db.query(`insert into auth.users (email, raw_app_meta_data) values ('x@t', '{"role":"recruiter"}') returning id`)).rows;
  await db.query(`insert into public.saved_filters (user_id, page, name, query) values ($1, 'perfiles', 'Activas', 'status=active')`, [u.id]);
  const again = await errorOf(() => runManual(db, MANUAL_32));
  check("AC · 32 por segunda vez no falla", !again, again ?? "");
  check("AC · 32 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_32), 2));
  const kept = await db.query(`select count(*)::int as n from public.saved_filters`);
  check("AC · no borra filtros guardados", kept.rows[0].n === 1, JSON.stringify(kept.rows));
}

// --- AD. 33 (interruptor del correo de descarte): arranca apagado y volver a correrlo no lo apaga
{
  const db = await boot({ upTo: "0048" });
  const MANUAL_33 = readFileSync(new URL("../../supabase/manual/33_interruptor_correo_descarte.sql", import.meta.url), "utf8");
  await db.exec(`update public.message_templates set body = 'Texto editado {nombre}' where key = 'discard_email'`);
  const first = await runManual(db, MANUAL_33);
  check("AD · 33: checklist completo", allOk(first, 3), missing(first));
  const off = await db.query(`select enabled, body from public.message_templates where key = 'discard_email'`);
  check("AD · arranca apagado y conserva el texto", off.rows[0]?.enabled === false && off.rows[0]?.body === "Texto editado {nombre}", JSON.stringify(off.rows));
  await db.exec(`update public.message_templates set enabled = true where key = 'discard_email'`);
  const again = await errorOf(() => runManual(db, MANUAL_33));
  check("AD · 33 por segunda vez no falla", !again, again ?? "");
  const on = await db.query(`select enabled from public.message_templates where key = 'discard_email'`);
  check("AD · no vuelve a apagar el que ya prendieron", on.rows[0]?.enabled === true, JSON.stringify(on.rows));
}

// --- AE. 34 (pendientes de la reunión del 16 dic): dos veces, sin tocar datos
{
  const db = await boot({ upTo: "0049" });
  const MANUAL_34 = readFileSync(new URL("../../supabase/manual/34_pendientes_reunion_16dic.sql", import.meta.url), "utf8");
  const first = await runManual(db, MANUAL_34);
  check("AE · 34: checklist completo", allOk(first, 7), missing(first));
  const again = await errorOf(() => runManual(db, MANUAL_34));
  check("AE · 34 por segunda vez no falla", !again, again ?? "");
  check("AE · 34 por segunda vez sigue completo", allOk(await runManual(db, MANUAL_34), 7));
}

// --- AF. 35 (estado general de la IA de Whaapy): dos veces, sin cambiar lo que puso el admin
{
  const db = await boot({ upTo: "0050" });
  const MANUAL_35 = readFileSync(new URL("../../supabase/manual/35_ia_whaapy_general.sql", import.meta.url), "utf8");
  const first = await runManual(db, MANUAL_35);
  check("AF · 35: checklist completo", allOk(first, 3), missing(first));
  await db.exec(`update public.app_switches set enabled = false where key = 'whaapy_ai'`);
  const again = await errorOf(() => runManual(db, MANUAL_35));
  check("AF · 35 por segunda vez no falla", !again, again ?? "");
  const kept = await db.query(`select enabled from public.app_switches where key = 'whaapy_ai'`);
  check("AF · conserva el estado", kept.rows[0]?.enabled === false, JSON.stringify(kept.rows));
}

// --- AG. 36 (TELASIST: Ventas o Retención): dos veces, sin tocar a quien ya estaba en las dos
{
  const db = await boot({ upTo: "0051" });
  const MANUAL_36 = readFileSync(new URL("../../supabase/manual/36_telasist_ventas_o_retencion.sql", import.meta.url), "utf8");
  await db.exec(`
    insert into public.clients (id, name) values ('a0000000-0000-4000-8000-000000000009', 'TELASIST');
    insert into public.job_profiles (id, client_id, title, status) values
      ('b0000000-0000-4000-8000-000000000091', 'a0000000-0000-4000-8000-000000000009', 'Ejecutivo Telefónico de Ventas', 'active'),
      ('b0000000-0000-4000-8000-000000000092', 'a0000000-0000-4000-8000-000000000009', 'Ejecutivo Telefónico de Retención', 'active');
    insert into public.candidates (id, full_name, phone_e164) values ('c0000000-0000-4000-8000-000000000009', 'En las dos', '+525500000099');
    insert into public.applications (candidate_id, profile_id) values
      ('c0000000-0000-4000-8000-000000000009', 'b0000000-0000-4000-8000-000000000091'),
      ('c0000000-0000-4000-8000-000000000009', 'b0000000-0000-4000-8000-000000000092');
  `);
  const first = await runManual(db, MANUAL_36);
  check("AG · 36: checklist completo", allOk(first, 5), missing(first));
  const again = await errorOf(() => runManual(db, MANUAL_36));
  check("AG · 36 por segunda vez no falla", !again, again ?? "");
  const kept = await db.query(`select count(*)::int as n from public.applications where candidate_id = 'c0000000-0000-4000-8000-000000000009'`);
  check("AG · no toca a quien ya estaba en las dos", kept.rows[0]?.n === 2, JSON.stringify(kept.rows));
}

// --- AH. 37 (etapa En espera de respuesta cliente): dos veces
{
  const db = await boot({ upTo: "0052" });
  const MANUAL_37 = readFileSync(new URL("../../supabase/manual/37_etapa_respuesta_cliente.sql", import.meta.url), "utf8");
  const first = await runManual(db, MANUAL_37);
  check("AH · 37: checklist completo", allOk(first, 3), missing(first));
  const again = await errorOf(() => runManual(db, MANUAL_37));
  check("AH · 37 por segunda vez no falla", !again, again ?? "");
}

console.log(failed() === 0 ? "\nTodas las verificaciones pasaron." : `\n${failed()} verificaciones fallaron.`);
process.exit(failed() === 0 ? 0 : 1);
