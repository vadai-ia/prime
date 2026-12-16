// Filtros guardados (0048): cada quien lee, cambia y borra solo los suyos; ni el admin ve los de otro.
import { boot, as, createUser, check, failed, errorOf } from "./harness.mjs";

const db = await boot();
const q = (sql, params) => db.query(sql, params).then((r) => r.rows);

const admin = await createUser(db, { email: "admin@t", role: "admin" });
const A = await createUser(db, { email: "a@t", role: "recruiter" });
const B = await createUser(db, { email: "b@t", role: "recruiter" });
await db.exec(`insert into public.clients (id, name) values ('a0000000-0000-4000-8000-000000000001', 'Telasist')`);
const client = await createUser(db, { email: "c@t", role: "client", client_id: "a0000000-0000-4000-8000-000000000001" });

const save = (user, name, query = "status=active") => as(db, user, () => q(`insert into public.saved_filters (page, name, query) values ('perfiles', $1, $2) returning id, user_id`, [name, query]));
const [fa] = await save(A, "Activas");
check("se guarda a nombre de quien lo crea", fa.user_id === A.id, JSON.stringify(fa));
await save(B, "Activas");
await save(admin, "Todas cerradas", "status=closed");

const mine = (user) => as(db, user, () => q(`select name, user_id from public.saved_filters`));
check("A solo ve los suyos", (await mine(A)).length === 1);
check("el admin tampoco ve los de otros", (await mine(admin)).every((r) => r.user_id === admin.id));

const forged = await errorOf(() => as(db, A, () => q(`insert into public.saved_filters (user_id, page, name) values ($1, 'perfiles', 'Ajeno')`, [B.id])));
check("no se puede guardar a nombre de otro", !!forged, forged ?? "sin error");
const dup = await errorOf(() => save(A, "Activas"));
check("no se repite el nombre en la misma página", !!dup, dup ?? "sin error");
const deleted = await as(db, A, () => q(`delete from public.saved_filters where user_id = $1 returning id`, [B.id]));
check("no borra los de otro", deleted.length === 0);
const renamed = await as(db, admin, () => q(`update public.saved_filters set name = 'x' where user_id = $1 returning id`, [A.id]));
check("el admin no cambia los de otro", renamed.length === 0);
const portal = await errorOf(() => save(client, "Cliente"));
check("un usuario del portal no guarda filtros", !!portal, portal ?? "sin error");
const bad = await errorOf(() => save(A, "Otra", "x".repeat(1001)));
check("filtro demasiado largo se rechaza", !!bad, bad ?? "sin error");

console.log(failed() === 0 ? "\nTodas las verificaciones pasaron." : `\n${failed()} verificaciones fallaron.`);
process.exit(failed() === 0 ? 0 : 1);
