"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertAdmin, UnauthorizedError } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { MOCK_CORE, MOCK_WRITE_ERROR } from "@/lib/mock";
import { normalizePhrase } from "@/lib/social/phrases";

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
