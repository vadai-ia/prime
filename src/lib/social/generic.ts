import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { whatsappToE164 } from "@/lib/domain/phone";
import { addContactTags, getContact, hasTag, searchContacts, type WhaapyContact } from "@/lib/integrations/whaapy";
import { firstInbound } from "./leads";
import { GENERIC_TAG, isGenericMessage, SOCIAL_TAG } from "./phrases";

// Marcar los contactos que ya llegaron con un mensaje genérico ("¡Hola! Quiero más información"): lee en
// Whaapy sus primeros mensajes y les pone el tag sin_vacante. Lo corre la tarea social_generic_tag de la
// cola, que encola el admin desde Captación. Con service role: aquí no hay sesión.
//
// Se puede repetir: se salta a quien ya trae el tag y a quien ya tiene su mensaje inicial guardado en
// social_leads (ese se decide sin llamar a Whaapy). El mensaje que se lee aquí se guarda ahí para que
// Captación lo muestre y la próxima vuelta no lo vuelva a pedir.

type Admin = ReturnType<typeof createAdminClient>;

const CONCURRENCY = 4;

export type GenericTagOutcome = { checked: number; tagged: number; pending: number; failed: number };

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>, until: number): Promise<number> {
  const queue = [...items];
  let done = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, queue.length) }, async () => {
      for (let next = queue.shift(); next !== undefined && Date.now() < until; next = queue.shift()) {
        await fn(next);
        done++;
      }
    }),
  );
  return done;
}

/** Guarda el mensaje inicial sin pisar lo que haya hecho el reparto automático. */
async function rememberFirstMessage(admin: Admin, contact: WhaapyContact, first: string): Promise<void> {
  const { data: prev } = await admin.from("social_leads").select("first_message").eq("whaapy_contact_id", contact.id).maybeSingle();
  if (prev) {
    if (!prev.first_message) await admin.from("social_leads").update({ first_message: first.slice(0, 1000) }).eq("whaapy_contact_id", contact.id);
    return;
  }
  // Sin fila: solo se crea para quien no trae "fb" (con "fb" la crea el reparto, con su estado real).
  if (hasTag(contact, SOCIAL_TAG)) return;
  await admin.from("social_leads").insert({
    whaapy_contact_id: contact.id,
    phone_e164: whatsappToE164(contact.phone_number),
    contact_name: contact.name?.trim() || null,
    first_message: first.slice(0, 1000),
    status: "no_tag",
  });
}

/** Revisa hasta que se acabe el tiempo; `pending` dice cuántos faltaron para la siguiente vuelta. */
export async function tagGenericContacts(admin: Admin, opts: { budgetMs: number }): Promise<GenericTagOutcome> {
  const until = Date.now() + opts.budgetMs;
  const { contacts } = await searchContacts({ maxPages: 50 });
  const todo = contacts.filter((c) => !hasTag(c, GENERIC_TAG));

  // El mensaje inicial que ya conocemos (lo guardó el reparto o una vuelta anterior).
  const known = new Map<string, string | null>();
  for (let i = 0; i < todo.length; i += 200) {
    const { data, error } = await admin
      .from("social_leads")
      .select("whaapy_contact_id, first_message")
      .in("whaapy_contact_id", todo.slice(i, i + 200).map((c) => c.id));
    if (error) throw new Error(`No se pudo leer la captación: ${error.message}`);
    for (const l of data ?? []) if (l.first_message) known.set(l.whaapy_contact_id, l.first_message);
  }

  let tagged = 0;
  let failed = 0;
  const tag = async (id: string) => {
    try {
      await addContactTags(id, [GENERIC_TAG]);
      tagged++;
    } catch (e) {
      failed++;
      console.error("[captacion] tag sin_vacante", id, e);
    }
  };

  // Los que ya se pueden decidir sin pedir mensajes a Whaapy.
  const withKnown = todo.filter((c) => known.has(c.id));
  for (const c of withKnown) if (isGenericMessage(known.get(c.id))) await tag(c.id);

  const unknown = todo.filter((c) => !known.has(c.id));
  const checked = await pool(
    unknown,
    CONCURRENCY,
    async (c) => {
      try {
        const found = await getContact(c.id);
        if (!found) return;
        const messages = await firstInbound(found.conversationIds);
        if (messages[0]) await rememberFirstMessage(admin, found.contact, messages[0]);
        if (messages.some(isGenericMessage)) await tag(c.id);
      } catch (e) {
        failed++;
        console.error("[captacion] revisar mensaje inicial", c.id, e);
      }
    },
    until,
  );

  return { checked: withKnown.length + checked, tagged, pending: unknown.length - checked, failed };
}
