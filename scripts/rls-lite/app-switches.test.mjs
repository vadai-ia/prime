// Estado general de la IA de Whaapy (0051): todo el staff lo lee, solo el admin lo cambia.
import { boot, as, createUser, check, failed, errorOf } from "./harness.mjs";

const db = await boot();
const q = (sql, params) => db.query(sql, params).then((r) => r.rows);

const admin = await createUser(db, { email: "admin@t", role: "admin" });
const A = await createUser(db, { email: "a@t", role: "recruiter" });
await db.exec(`insert into public.clients (id, name) values ('a0000000-0000-4000-8000-000000000001', 'Telasist')`);
const client = await createUser(db, { email: "c@t", role: "client", client_id: "a0000000-0000-4000-8000-000000000001" });

const read = (user) => as(db, user, () => q(`select enabled from public.app_switches where key = 'whaapy_ai'`));
const set = (user, enabled) => as(db, user, () => q(`update public.app_switches set enabled = $1, updated_by = $2 where key = 'whaapy_ai' returning key`, [enabled, user.id]));

const initial = await read(A);
check("arranca sin definir", initial.length === 1 && initial[0].enabled === null, JSON.stringify(initial));
check("el admin lo apaga", (await set(admin, false)).length === 1);
check("el reclutador lo lee apagado", (await read(A))[0]?.enabled === false);
check("el reclutador no lo cambia", (await set(A, true)).length === 0 && (await read(admin))[0]?.enabled === false);
check("el portal del cliente no lo ve", (await read(client)).length === 0);
const inserted = await errorOf(() => as(db, A, () => q(`insert into public.app_switches (key, enabled) values ('whaapy_ai', true)`)));
check("nadie inserta interruptores desde la app", !!inserted, inserted ?? "sin error");

console.log(failed() === 0 ? "\nTodas las verificaciones pasaron." : `\n${failed()} verificaciones fallaron.`);
process.exit(failed() === 0 ? 0 : 1);
