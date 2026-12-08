import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { TablesInsert } from "@/lib/db/types";
import { toE164Mx } from "@/lib/domain/phone";
import { addContactTags, getContact, hasTag, listMessages } from "@/lib/integrations/whaapy";
import { GENERIC_TAG, isGenericMessage, matchPhrase, SOCIAL_TAG } from "./phrases";

// Captación por redes sociales (migración 0038, plan §2.3). Lo corre la tarea social_lead de la cola,
// que encola el webhook de Whaapy al llegar contact.created. Con service role: aquí no hay sesión.
//
// 1. ¿El contacto tiene el tag "fb"? Si no, termina (queda no_tag).
// 2. Sus primeros mensajes contra las frases asociadas a una vacante. Sin coincidencia: no_match, y
//    el admin lo ve en Captación.
// 3. Lista negra, candidato (se reutiliza por teléfono), postulación en esa vacante con canal
//    Facebook y responsable parejo (pick_social_recruiter). El aviso al responsable lo manda el
//    trigger de applications (0037).

type Admin = ReturnType<typeof createAdminClient>;
type LeadStatus = "no_tag" | "no_match" | "assigned" | "no_recruiter" | "already_applied" | "blacklisted" | "error";
type Lead = TablesInsert<"social_leads"> & { status: LeadStatus };

/** Estados con los que el contacto ya quedó resuelto: otro aviso del mismo contacto no lo repite. */
const FINAL: readonly LeadStatus[] = ["assigned", "no_recruiter", "already_applied", "blacklisted"];

/** Cuántos mensajes de entrada del inicio se comparan con las frases (el prellenado del anuncio es el primero). */
const FIRST_INBOUND = 3;

export type SocialLeadOutcome = { status: LeadStatus; detail: string };

async function save(admin: Admin, lead: Lead): Promise<void> {
  const { error } = await admin.from("social_leads").upsert(lead, { onConflict: "whaapy_contact_id" });
  if (error) throw new Error(`No se guardó la captación: ${error.message}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Los primeros mensajes que mandó el contacto, del más viejo al más nuevo. */
export async function firstInbound(conversationIds: string[]): Promise<string[]> {
  const texts: { at: string; content: string }[] = [];
  for (const id of conversationIds.slice(0, 3)) {
    const { messages } = await listMessages(id, { limit: 100 });
    for (const m of messages) if (m.direction === "inbound" && m.content?.trim()) texts.push({ at: m.timestamp || m.createdAt, content: m.content.trim() });
  }
  return texts.sort((a, b) => a.at.localeCompare(b.at)).slice(0, FIRST_INBOUND).map((t) => t.content);
}

/**
 * opts.tagRetries: cuántas veces más revisar el tag si todavía no está (la automatización de Whaapy
 * lo pone al crearse el contacto, a veces unos segundos después del aviso), con 5 s entre una y otra.
 */
export async function processSocialContact(admin: Admin, contactId: string, opts: { tagRetries?: number } = {}): Promise<SocialLeadOutcome> {
  const { data: prev } = await admin.from("social_leads").select("status").eq("whaapy_contact_id", contactId).maybeSingle();
  if (prev && FINAL.includes(prev.status as LeadStatus)) return { status: prev.status as LeadStatus, detail: "Ya se había procesado" };

  let found = await getContact(contactId);
  for (let i = 0; i < (opts.tagRetries ?? 0) && found && !hasTag(found.contact, SOCIAL_TAG); i++) {
    await sleep(5_000);
    found = await getContact(contactId);
  }
  if (!found) return { status: "error", detail: `Whaapy no tiene el contacto ${contactId}` };
  const { contact, conversationIds } = found;
  const phone = toE164Mx(contact.phone_number);
  const base = { whaapy_contact_id: contactId, phone_e164: phone, contact_name: contact.name?.trim() || null };

  if (!hasTag(contact, SOCIAL_TAG)) {
    // Sin el tag termina el flujo. Solo se anota si no había nada (no pisa un no_match o error previo).
    if (!prev) await save(admin, { ...base, status: "no_tag" });
    return { status: "no_tag", detail: `Sin tag "${SOCIAL_TAG}"` };
  }
  if (!phone) {
    await save(admin, { ...base, status: "error", detail: `Teléfono no válido: ${contact.phone_number}` });
    return { status: "error", detail: `Teléfono no válido: ${contact.phone_number}` };
  }

  // ¿A qué vacante? La primera frase que aparezca en sus primeros mensajes (vacantes no cerradas).
  const messages = await firstInbound(conversationIds);
  const { data: phrases, error: phrasesError } = await admin.from("social_phrases").select("id, phrase_normalized, profile_id, job_profiles!inner(status)").neq("job_profiles.status", "closed");
  if (phrasesError) throw new Error(phrasesError.message);
  let rule: (typeof phrases)[number] | null = null;
  for (const m of messages) {
    rule = matchPhrase(m, phrases ?? []);
    if (rule) break;
  }
  const withMessage = { ...base, first_message: messages[0]?.slice(0, 1000) ?? null };
  if (!rule) {
    // Mensaje genérico del anuncio ("Quiero más información"): se marca en Whaapy para que la IA pregunte
    // Retención o Ventas. Si el tag falla, la captación sigue igual.
    let generic = false;
    if (messages.some(isGenericMessage)) {
      generic = true;
      if (!hasTag(contact, GENERIC_TAG)) await addContactTags(contactId, [GENERIC_TAG]).catch((e) => console.error("[captacion] tag sin_vacante", contactId, e));
    }
    const detail = !messages.length ? "Todavía no hay mensajes suyos" : generic ? "Mensaje genérico: no dice la vacante" : "Ninguna frase coincide con sus primeros mensajes";
    await save(admin, { ...withMessage, status: "no_match", detail });
    return { status: "no_match", detail: "Ninguna frase coincide" };
  }
  const matched = { ...withMessage, phrase_id: rule.id, profile_id: rule.profile_id };

  // Lista negra: no se da de alta (la base también lo impediría al postular).
  const { data: blocked, error: blError } = await admin.rpc("is_blacklisted", { p_phone: phone });
  if (blError) throw new Error(blError.message);
  if (blocked) {
    await save(admin, { ...matched, status: "blacklisted", detail: "En lista negra" });
    return { status: "blacklisted", detail: "En lista negra" };
  }

  // El teléfono es la identidad del candidato: si ya existe se reutiliza.
  const { data: existing } = await admin.from("candidates").select("id").eq("phone_e164", phone).maybeSingle();
  let candidateId = existing?.id;
  if (!candidateId) {
    const fullName = base.contact_name ?? phone;
    const { data: created, error } = await admin
      .from("candidates")
      .insert({ full_name: fullName, first_name: base.contact_name?.split(/\s+/)[0] ?? null, phone_e164: phone, whaapy_contact_id: contactId })
      .select("id")
      .single();
    if (error) throw new Error(`No se creó el candidato: ${error.message}`);
    candidateId = created.id;
  }

  const { data: already } = await admin.from("applications").select("id").eq("candidate_id", candidateId).eq("profile_id", rule.profile_id).maybeSingle();
  if (already) {
    await save(admin, { ...matched, status: "already_applied", application_id: already.id, detail: "Ya estaba postulado a esta vacante" });
    return { status: "already_applied", detail: already.id };
  }

  const { data: recruiterId, error: pickError } = await admin.rpc("pick_social_recruiter", { p_profile_id: rule.profile_id });
  if (pickError) throw new Error(pickError.message);

  const { data: application, error: appError } = await admin
    .from("applications")
    .insert({ candidate_id: candidateId, profile_id: rule.profile_id, source_channel: "facebook", assigned_recruiter_id: recruiterId ?? null })
    .select("id")
    .single();
  if (appError) {
    if (appError.message === "candidate_blacklisted") {
      await save(admin, { ...matched, status: "blacklisted", detail: "En lista negra" });
      return { status: "blacklisted", detail: "En lista negra" };
    }
    if (appError.code === "23505") {
      await save(admin, { ...matched, status: "already_applied", detail: "Ya estaba postulado a esta vacante" });
      return { status: "already_applied", detail: "Ya estaba postulado" };
    }
    throw new Error(`No se creó la postulación: ${appError.message}`);
  }

  const status: LeadStatus = recruiterId ? "assigned" : "no_recruiter";
  await save(admin, { ...matched, status, application_id: application.id, detail: recruiterId ? null : "La vacante no tiene reclutadores: lo asigna un admin" });
  return { status, detail: application.id };
}
