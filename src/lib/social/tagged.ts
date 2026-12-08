import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { listContactTags, searchContacts } from "@/lib/integrations/whaapy";
import { processSocialContact } from "./leads";
import { normalizePhrase } from "./phrases";

// Pasar por el reparto automático a los contactos que ya traen un tag asociado a una vacante (social_tags,
// 0039: "ventas telasist", "retencion telasist") y siguen sin reclutador. A quien ya tiene reclutador no
// se le toca (lo decide processSocialContact). Lo corre la tarea social_tag_assign de la cola: la encola
// el admin desde Captación y el cron una vez al día, por si la IA de Whaapy puso el tag después del
// último mensaje del contacto. Con service role.
//
// Se puede repetir: se salta a quien ya quedó resuelto en social_leads (el reparto no lo vuelve a tocar).

type Admin = ReturnType<typeof createAdminClient>;

const RESOLVED = ["assigned", "no_recruiter", "already_applied", "blacklisted"];

export type TagAssignOutcome = { checked: number; assigned: number; pending: number; failed: number };

export async function assignTaggedContacts(admin: Admin, opts: { budgetMs: number }): Promise<TagAssignOutcome> {
  const until = Date.now() + opts.budgetMs;
  const { data: rules, error } = await admin.from("social_tags").select("tag_normalized, job_profiles!inner(status)").neq("job_profiles.status", "closed");
  if (error) throw new Error(error.message);
  const wanted = new Set((rules ?? []).map((r) => r.tag_normalized));
  if (!wanted.size) return { checked: 0, assigned: 0, pending: 0, failed: 0 };
  const tags = (await listContactTags()).filter((t) => wanted.has(normalizePhrase(t.name)));

  const ids = new Set<string>();
  for (const t of tags) for (const c of (await searchContacts({ tag: t.name, maxPages: 10 })).contacts) ids.add(c.id);

  // Los que ya quedaron resueltos no se vuelven a revisar.
  const todo = [...ids];
  const done = new Set<string>();
  for (let i = 0; i < todo.length; i += 200) {
    const { data, error: leadsError } = await admin.from("social_leads").select("whaapy_contact_id").in("whaapy_contact_id", todo.slice(i, i + 200)).in("status", RESOLVED);
    if (leadsError) throw new Error(`No se pudo leer la captación: ${leadsError.message}`);
    for (const l of data ?? []) done.add(l.whaapy_contact_id);
  }
  const pendingIds = todo.filter((id) => !done.has(id));

  let checked = 0;
  let assigned = 0;
  let failed = 0;
  for (const id of pendingIds) {
    if (Date.now() >= until) break;
    try {
      const r = await processSocialContact(admin, id);
      if (r.status === "assigned" || r.status === "no_recruiter") assigned++;
      if (r.status === "error") failed++;
    } catch (e) {
      failed++;
      console.error("[captacion] tag de vacante", id, e);
    }
    checked++;
  }
  return { checked, assigned, pending: pendingIds.length - checked, failed };
}
