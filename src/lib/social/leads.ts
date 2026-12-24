import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { TablesInsert } from "@/lib/db/types";
import { whatsappToE164 } from "@/lib/domain/phone";
import { addContactTags, getContact, hasTag, listMessages } from "@/lib/integrations/whaapy";
import { GENERIC_TAG, isGenericMessage, matchPhrase, matchTags, SOCIAL_TAG } from "./phrases";

// Captación por redes sociales (migración 0038, plan §2.3). Lo corre la tarea social_lead de la cola,
// que encola el webhook de Whaapy al llegar contact.created. Con service role: aquí no hay sesión.
//
// 1. ¿El contacto tiene el tag "fb" o un tag asociado a una vacante (social_tags, 0039: "ventas
//    telasist", "retencion telasist", los pone la IA de Whaapy cuando contesta cuál le interesa)? Si
//    no, termina (queda no_tag).
// 2. La vacante: la del tag; si no trae, sus primeros mensajes contra las frases. Sin coincidencia:
//    no_match, y el admin lo ve en Captación.
//    Por tag no se toca a quien ya tiene reclutador en alguna postulación; si ya estaba en la vacante
//    sin responsable, se le asigna.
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

/** Cuántas veces (cada 5 s) esperar el tag de vacante de quien llegó sin vacante y ya contestó. */
const GENERIC_TAG_RETRIES = 2;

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

  // Reglas de vacantes no cerradas: tags (0039) y frases del mensaje inicial (0038).
  const [{ data: tagRows, error: tagsError }, { data: phraseRows, error: phrasesError }] = await Promise.all([
    admin.from("social_tags").select("id, tag_normalized, profile_id, job_profiles!inner(status)").neq("job_profiles.status", "closed"),
    admin.from("social_phrases").select("id, phrase_normalized, profile_id, job_profiles!inner(status)").neq("job_profiles.status", "closed"),
  ]);
  if (tagsError) throw new Error(tagsError.message);
  if (phrasesError) throw new Error(phrasesError.message);
  const tagRules = tagRows ?? [];
  const phrases = phraseRows ?? [];
  // Entra a la automatización con el tag "fb" o con un tag asociado a una vacante ("ventas telasist").
  const qualifies = (c: { tags: string[] }) => hasTag(c, SOCIAL_TAG) || matchTags(c.tags, tagRules).length > 0;

  let found = await getContact(contactId);
  for (let i = 0; i < (opts.tagRetries ?? 0) && found && !qualifies(found.contact); i++) {
    await sleep(5_000);
    found = await getContact(contactId);
  }
  if (!found) return { status: "error", detail: `Whaapy no tiene el contacto ${contactId}` };
  let { contact } = found;
  const { conversationIds } = found;
  const phone = whatsappToE164(contact.phone_number);
  const base = { whaapy_contact_id: contactId, phone_e164: phone, contact_name: contact.name?.trim() || null };

  if (!qualifies(contact)) {
    // Sin el tag termina el flujo. Solo se anota si no había nada (no pisa un no_match o error previo).
    if (!prev) await save(admin, { ...base, status: "no_tag" });
    return { status: "no_tag", detail: `Sin tag "${SOCIAL_TAG}" ni tag de vacante` };
  }
  if (!phone) {
    await save(admin, { ...base, status: "error", detail: `Teléfono no válido: ${contact.phone_number}` });
    return { status: "error", detail: `Teléfono no válido: ${contact.phone_number}` };
  }

  const messages = await firstInbound(conversationIds);
  const withMessage = { ...base, first_message: messages[0]?.slice(0, 1000) ?? null };

  // ¿A qué vacante? Primero el tag (lo pone la IA de Whaapy cuando contesta cuál le interesa); si no,
  // la primera frase que aparezca en sus primeros mensajes.
  let tagged = matchTags(contact.tags, tagRules);
  // Llegó con mensaje genérico y ya contestó: la IA pone el tag unos segundos después de su respuesta.
  for (let i = 0; i < GENERIC_TAG_RETRIES && !tagged.length && !opts.tagRetries && hasTag(contact, GENERIC_TAG) && messages.length > 1; i++) {
    await sleep(5_000);
    const again = await getContact(contactId);
    if (!again) break;
    contact = again.contact;
    tagged = matchTags(contact.tags, tagRules);
  }
  if (tagged.length > 1) {
    await save(admin, { ...withMessage, tag_id: tagged[0].id, status: "no_match", detail: "Trae tags de dos vacantes distintas: lo asigna un admin" });
    return { status: "no_match", detail: "Tags de dos vacantes" };
  }
  const tagRule = tagged[0] ?? null;
  let phraseRule: (typeof phrases)[number] | null = null;
  for (const m of tagRule ? [] : messages) {
    phraseRule = matchPhrase(m, phrases);
    if (phraseRule) break;
  }
  const profileId = tagRule?.profile_id ?? phraseRule?.profile_id;
  if (!profileId) {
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
  const matched = { ...withMessage, profile_id: profileId, phrase_id: phraseRule?.id ?? null, tag_id: tagRule?.id ?? null };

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

  if (candidateId && tagRule) {
    // Por tag solo se toca a quien no tiene responsable: si ya tiene reclutador en alguna postulación, se deja.
    const { data: owned, error: ownedError } = await admin.from("applications").select("id").eq("candidate_id", candidateId).not("assigned_recruiter_id", "is", null).limit(1);
    if (ownedError) throw new Error(ownedError.message);
    if (owned?.length) {
      await save(admin, { ...matched, status: "already_applied", application_id: owned[0].id, detail: "Ya tiene reclutador: no se cambia" });
      return { status: "already_applied", detail: "Ya tiene reclutador" };
    }
  }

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

  const { data: already } = await admin.from("applications").select("id, assigned_recruiter_id").eq("candidate_id", candidateId).eq("profile_id", profileId).maybeSingle();
  if (already && !(tagRule && !already.assigned_recruiter_id)) {
    await save(admin, { ...matched, status: "already_applied", application_id: already.id, detail: "Ya estaba postulado a esta vacante" });
    return { status: "already_applied", detail: already.id };
  }

  const { data: recruiterId, error: pickError } = await admin.rpc("pick_social_recruiter", { p_profile_id: profileId });
  if (pickError) throw new Error(pickError.message);
  const noRecruiterDetail = "La vacante no tiene reclutadores: lo asigna un admin";

  if (already) {
    // Por tag: ya estaba en la vacante pero sin responsable; se le pone (solo si sigue sin él).
    if (recruiterId) {
      const { error: assignError } = await admin.from("applications").update({ assigned_recruiter_id: recruiterId }).eq("id", already.id).is("assigned_recruiter_id", null);
      if (assignError) throw new Error(`No se asignó el responsable: ${assignError.message}`);
    }
    const status: LeadStatus = recruiterId ? "assigned" : "no_recruiter";
    await save(admin, { ...matched, status, application_id: already.id, detail: recruiterId ? "Ya estaba en la vacante: se le asignó responsable" : noRecruiterDetail });
    return { status, detail: already.id };
  }

  const { data: application, error: appError } = await admin
    .from("applications")
    .insert({ candidate_id: candidateId, profile_id: profileId, source_channel: "facebook", assigned_recruiter_id: recruiterId ?? null })
    .select("id")
    .single();
  if (appError) {
    if (appError.message === "candidate_blacklisted") {
      await save(admin, { ...matched, status: "blacklisted", detail: "En lista negra" });
      return { status: "blacklisted", detail: "En lista negra" };
    }
    if (appError.message === "telasist_line_conflict") {
      await save(admin, { ...matched, status: "already_applied", detail: "Ya se postuló a la otra vacante de TELASIST (Ventas o Retención)" });
      return { status: "already_applied", detail: "Ya se postuló a la otra vacante de TELASIST" };
    }
    if (appError.code === "23505") {
      await save(admin, { ...matched, status: "already_applied", detail: "Ya estaba postulado a esta vacante" });
      return { status: "already_applied", detail: "Ya estaba postulado" };
    }
    throw new Error(`No se creó la postulación: ${appError.message}`);
  }

  const status: LeadStatus = recruiterId ? "assigned" : "no_recruiter";
  await save(admin, { ...matched, status, application_id: application.id, detail: recruiterId ? null : noRecruiterDetail });
  return { status, detail: application.id };
}
