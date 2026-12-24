"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { assertAdmin, UnauthorizedError } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { enqueue, runTaskNow } from "@/lib/queue/run";
import { genericTagKey, tagAssignKey } from "@/lib/queue/handlers";
import { MOCK_CORE, MOCK_WRITE_ERROR } from "@/lib/mock";
import { GENERIC_TAG, normalizePhrase, SOCIAL_TAG } from "@/lib/social/phrases";
import { getContact, hasTag, renameContact, WhaapyError, whaapyEnabled } from "@/lib/integrations/whaapy";
import { createCandidateFromBulk } from "./candidates";
import { whatsappToE164 } from "@/lib/domain/phone";
import { forgetSocialContactsCache } from "@/lib/queries/social-contacts";
import { loadPhraseContacts, type PhraseContact } from "@/lib/queries/phrase-contacts";

export type SocialPhraseState = { error?: string; ok?: boolean; message?: string } | undefined;

const phraseSchema = z.object({
  phrase: z.string().trim().min(3, "Escribe la frase (mínimo 3 caracteres)").max(300, "Máximo 300 caracteres"),
  profile_id: z.string().uuid("Elige la vacante"),
});

/** Captación (0038): asociar una frase del mensaje inicial a una vacante. Solo admin (RLS lo hace cumplir). */
export async function createSocialPhrase(_prev: SocialPhraseState, formData: FormData): Promise<SocialPhraseState> {
  let session;
  try {
    session = await assertAdmin();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK_CORE) return { error: MOCK_WRITE_ERROR };

  const parsed = phraseSchema.safeParse({ phrase: formData.get("phrase"), profile_id: formData.get("profile_id") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  const normalized = normalizePhrase(parsed.data.phrase);
  if (normalized.length < 3) return { error: "La frase necesita letras o números" };

  const supabase = await createClient();
  const { error } = await supabase
    .from("social_phrases")
    .insert({ phrase: parsed.data.phrase, phrase_normalized: normalized, profile_id: parsed.data.profile_id, created_by: session.userId });
  if (error) return { error: error.code === "23505" ? "Esa frase ya está asociada a una vacante." : error.message };

  revalidatePath("/captacion");
  return { ok: true, message: "Frase asociada." };
}

export async function deleteSocialPhrase(_prev: SocialPhraseState, formData: FormData): Promise<SocialPhraseState> {
  try {
    await assertAdmin();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK_CORE) return { error: MOCK_WRITE_ERROR };

  const id = z.string().uuid().safeParse(formData.get("id"));
  if (!id.success) return { error: "Frase no válida" };
  const supabase = await createClient();
  const { error } = await supabase.from("social_phrases").delete().eq("id", id.data);
  if (error) return { error: error.message };

  revalidatePath("/captacion");
  return { ok: true };
}

export type PhraseContactsResult = { error: string } | { contacts: PhraseContact[] };

/** Captación: quiénes llegaron con una frase (modal "Ver candidatos"). Solo admin. */
export async function fetchPhraseContacts(phraseId: string): Promise<PhraseContactsResult> {
  try {
    await assertAdmin();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK_CORE) return { contacts: [] };
  const id = z.string().uuid().safeParse(phraseId);
  if (!id.success) return { error: "Frase no válida" };
  try {
    return { contacts: await loadPhraseContacts(await createClient(), id.data) };
  } catch (e) {
    return { error: `No se pudo leer la lista: ${e instanceof Error ? e.message : "error desconocido"}` };
  }
}

const tagSchema = z.object({
  tag: z.string().trim().min(1, "Elige el tag").max(100, "Máximo 100 caracteres"),
  profile_id: z.string().uuid("Elige la vacante"),
});

/** Captación (0039): asociar un tag de Whaapy a una vacante. Solo admin (RLS lo hace cumplir). */
export async function createSocialTag(_prev: SocialPhraseState, formData: FormData): Promise<SocialPhraseState> {
  let session;
  try {
    session = await assertAdmin();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK_CORE) return { error: MOCK_WRITE_ERROR };

  const parsed = tagSchema.safeParse({ tag: formData.get("tag"), profile_id: formData.get("profile_id") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  const normalized = normalizePhrase(parsed.data.tag);
  if (!normalized) return { error: "El tag necesita letras o números" };
  if (normalized === normalizePhrase(SOCIAL_TAG) || normalized === normalizePhrase(GENERIC_TAG)) return { error: `"${parsed.data.tag}" no dice la vacante: elige un tag de vacante` };

  const supabase = await createClient();
  const { error } = await supabase
    .from("social_tags")
    .insert({ tag: parsed.data.tag, tag_normalized: normalized, profile_id: parsed.data.profile_id, created_by: session.userId });
  if (error) return { error: error.code === "23505" ? "Ese tag ya está asociado a una vacante." : error.message };

  revalidatePath("/captacion");
  return { ok: true, message: "Tag asociado. Para los que ya lo traen, pulsa “Asignar los que ya traen tag de vacante”." };
}

export async function deleteSocialTag(_prev: SocialPhraseState, formData: FormData): Promise<SocialPhraseState> {
  try {
    await assertAdmin();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK_CORE) return { error: MOCK_WRITE_ERROR };

  const id = z.string().uuid().safeParse(formData.get("id"));
  if (!id.success) return { error: "Tag no válido" };
  const supabase = await createClient();
  const { error } = await supabase.from("social_tags").delete().eq("id", id.data);
  if (error) return { error: error.message };

  revalidatePath("/captacion");
  return { ok: true };
}

export type SocialAssignState = { error?: string; ok?: boolean; message?: string; applicationId?: string } | undefined;

const assignSchema = z.object({
  contact_id: z.string().trim().min(1).max(100),
  profile_id: z.string().uuid("Elige la vacante"),
  recruiter_id: z.string().uuid("Responsable no válido").or(z.literal("")),
});

/**
 * Desde la conversación de Captación: da de alta al contacto en una vacante con el responsable que
 * eligió el admin. Nombre y teléfono se leen de Whaapy (no del formulario) y el alta pasa por el mismo
 * camino que la carga masiva: lista negra, duplicados y que el responsable trabaje la vacante.
 */
export async function assignSocialContact(_prev: SocialAssignState, formData: FormData): Promise<SocialAssignState> {
  try {
    await assertAdmin();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK_CORE) return { error: MOCK_WRITE_ERROR };

  const parsed = assignSchema.safeParse({ contact_id: formData.get("contact_id"), profile_id: formData.get("profile_id"), recruiter_id: formData.get("recruiter_id") ?? "" });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  const d = parsed.data;

  let found;
  try {
    found = await getContact(d.contact_id);
  } catch (e) {
    return { error: e instanceof WhaapyError ? `Whaapy: ${e.message}` : "No se pudo leer el contacto en Whaapy" };
  }
  if (!found) return { error: "Whaapy ya no tiene este contacto" };
  const { contact } = found;
  // Se cuenta por caracteres, como zod (un emoji es 1, no 2): "😊😊" tiene 2 y el alta lo rechazaba.
  const chars = Array.from(contact.name?.trim() ?? "");
  const name = chars.slice(0, 120).join("").trim();
  // Nombre corto ("Al", "😊"): se conserva y se completa con el teléfono para pasar el mínimo de 3.
  const fullName = Array.from(name).length >= 3 ? name : name ? `${name} (WhatsApp ${contact.phone_number})` : `WhatsApp ${contact.phone_number}`;

  const result = await createCandidateFromBulk({
    profile_id: d.profile_id,
    source_channel: hasTag(contact, SOCIAL_TAG) ? "facebook" : "other",
    full_name: fullName,
    // Ya con "+": Whaapy lo guarda sin él y el alta lo leería como número de México.
    phone: whatsappToE164(contact.phone_number) ?? contact.phone_number,
    email: "",
    municipality: "",
    education_level: "",
    age_reported: "",
    birth_date: "",
    cv_path: "",
    recruiter_id: d.recruiter_id,
  });
  if ("error" in result) return { error: result.error };

  revalidatePath("/captacion");
  revalidatePath(`/captacion/contacto/${d.contact_id}`);
  return { ok: true, message: d.recruiter_id ? "Dado de alta y asignado." : "Dado de alta sin responsable.", applicationId: result.applicationId };
}

export type ContactNameState = { error?: string; ok?: boolean } | undefined;

const nameSchema = z.object({
  contact_id: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1, "Escribe el nombre").max(120, "Máximo 120 caracteres"),
});

/**
 * Captación: corrige el nombre del contacto en Whaapy (de ahí lo leen la lista, la conversación y el alta)
 * y en su fila de social_leads (Últimos repartos). No toca al candidato si ya lo es: ese se edita en su ficha.
 */
export async function renameSocialContact(_prev: ContactNameState, formData: FormData): Promise<ContactNameState> {
  try {
    await assertAdmin();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK_CORE) return { error: MOCK_WRITE_ERROR };
  if (!whaapyEnabled()) return { error: "Falta WHAAPY_API_KEY en el servidor." };

  const parsed = nameSchema.safeParse({ contact_id: formData.get("contact_id"), name: formData.get("name") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  const { contact_id, name } = parsed.data;

  try {
    await renameContact(contact_id, name);
    // Se lee de vuelta: si Whaapy ignoró el campo, se dice en lugar de fingir que quedó.
    const found = await getContact(contact_id);
    if (!found) return { error: "Whaapy ya no tiene este contacto" };
    if (found.contact.name?.trim() !== name) return { error: "Whaapy no guardó el nombre. Cámbialo desde el panel de Whaapy." };
  } catch (e) {
    if (e instanceof WhaapyError && e.status === 403) return { error: "La llave de Whaapy no tiene permiso para editar contactos (contacts:write)." };
    return { error: e instanceof WhaapyError ? `Whaapy: ${e.message}` : "No se pudo guardar en Whaapy" };
  }

  // social_leads solo la escribe el service role (0038); quien llega aquí ya es admin.
  const { error } = await createAdminClient().from("social_leads").update({ contact_name: name }).eq("whaapy_contact_id", contact_id);
  if (error) console.error("social_leads contact_name", contact_id, error.message);

  forgetSocialContactsCache();
  revalidatePath("/captacion");
  revalidatePath(`/captacion/contacto/${contact_id}`);
  return { ok: true };
}

export type GenericTagState = { error?: string; ok?: boolean; message?: string } | undefined;

/** Cuánto sigue corriendo la revisión después de responder (la página tiene maxDuration = 60). */
const GENERIC_RUN_BUDGET_MS = 55_000;
/** Lo que dura una vuelta de social_generic_tag (su budgetMs más margen). */
const GENERIC_HOP_MS = 27_000;

/**
 * Captación: revisa el mensaje inicial de los contactos que ya llegaron y pone el tag sin_vacante a los
 * genéricos (tarea social_generic_tag). Corre ya, encadenando vueltas mientras alcance el tiempo; lo que
 * falte lo termina el cron. Solo admin.
 */
export async function startGenericTagging(): Promise<GenericTagState> {
  try {
    await assertAdmin();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK_CORE) return { error: MOCK_WRITE_ERROR };
  if (!whaapyEnabled()) return { error: "Falta WHAAPY_API_KEY en el servidor." };

  // Si quedó una vuelta pendiente de antes, se sigue con esa; si una está corriendo, no se empieza otra.
  const admin = createAdminClient();
  const { data: open } = await admin.from("scheduled_tasks").select("id, status").eq("type", "social_generic_tag").in("status", ["pending", "running"]).order("created_at");
  if (open?.some((t) => t.status === "running")) return { ok: true, message: "Ya se está revisando. Actualiza la página en un minuto." };

  let taskId = open?.[0]?.id;
  if (!taskId) {
    try {
      taskId = await enqueue("social_generic_tag", { hop: 0 }, { dedupeKey: genericTagKey(0) });
    } catch (e) {
      return { error: e instanceof Error ? e.message : "No se pudo iniciar la revisión" };
    }
  }
  const firstTask = taskId;

  after(async () => {
    const started = Date.now();
    try {
      await runTaskNow(firstTask);
      // Las vueltas siguientes que encoló la tarea, mientras alcance el tiempo.
      while (Date.now() - started < GENERIC_RUN_BUDGET_MS - GENERIC_HOP_MS) {
        const { data: next } = await admin.from("scheduled_tasks").select("id").eq("type", "social_generic_tag").eq("status", "pending").order("created_at").limit(1);
        if (!next?.[0]) break;
        await runTaskNow(next[0].id);
      }
    } catch (e) {
      console.error("[captacion] sin_vacante", e);
    }
    revalidatePath("/captacion");
  });

  return { ok: true, message: "Revisando los mensajes iniciales en Whaapy… en un minuto actualiza la página y filtra por “Sin vacante”. Si son muchos contactos, vuelve a pulsar para seguir donde se quedó." };
}

/**
 * Captación: da de alta en su vacante, con responsable, a los contactos que ya traen un tag asociado a una
 * vacante ("ventas telasist", "retencion telasist") y siguen sin reclutador (tarea social_tag_assign). Corre ya;
 * lo que falte lo terminan las vueltas siguientes o el cron. Solo admin.
 */
export async function startTagAssign(): Promise<GenericTagState> {
  try {
    await assertAdmin();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK_CORE) return { error: MOCK_WRITE_ERROR };
  if (!whaapyEnabled()) return { error: "Falta WHAAPY_API_KEY en el servidor." };

  const admin = createAdminClient();
  const { data: open } = await admin.from("scheduled_tasks").select("id, status").eq("type", "social_tag_assign").in("status", ["pending", "running"]).order("created_at");
  if (open?.some((t) => t.status === "running")) return { ok: true, message: "Ya se está revisando. Actualiza la página en un minuto." };

  let taskId = open?.[0]?.id;
  if (!taskId) {
    try {
      taskId = await enqueue("social_tag_assign", { hop: 0 }, { dedupeKey: tagAssignKey(0) });
    } catch (e) {
      return { error: e instanceof Error ? e.message : "No se pudo iniciar la revisión" };
    }
  }
  const firstTask = taskId;

  after(async () => {
    const started = Date.now();
    try {
      await runTaskNow(firstTask);
      while (Date.now() - started < GENERIC_RUN_BUDGET_MS - GENERIC_HOP_MS) {
        const { data: next } = await admin.from("scheduled_tasks").select("id").eq("type", "social_tag_assign").eq("status", "pending").order("created_at").limit(1);
        if (!next?.[0]) break;
        await runTaskNow(next[0].id);
      }
    } catch (e) {
      console.error("[captacion] tag de vacante", e);
    }
    revalidatePath("/captacion");
  });

  return { ok: true, message: "Asignando a los contactos con tag de vacante… En un minuto actualiza la página: abajo, en “Asignados por tag”, verás a quién se asignó, a qué vacante y con qué reclutador. Si son muchos, vuelve a pulsar para seguir donde se quedó." };
}
