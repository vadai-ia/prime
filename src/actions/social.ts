"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertAdmin, UnauthorizedError } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { MOCK_CORE, MOCK_WRITE_ERROR } from "@/lib/mock";
import { normalizePhrase, SOCIAL_TAG } from "@/lib/social/phrases";
import { getContact, hasTag, WhaapyError } from "@/lib/integrations/whaapy";
import { createCandidateFromBulk } from "./candidates";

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
  const name = contact.name?.trim() ?? "";

  const result = await createCandidateFromBulk({
    profile_id: d.profile_id,
    source_channel: hasTag(contact, SOCIAL_TAG) ? "facebook" : "other",
    full_name: name.length >= 3 ? name.slice(0, 120) : `WhatsApp ${contact.phone_number}`,
    phone: contact.phone_number,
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
