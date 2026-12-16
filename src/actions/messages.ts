"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertAdmin, UnauthorizedError } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { MOCK_PIPELINE as MOCK, MOCK_WRITE_ERROR } from "@/lib/mock";
import { emailEnabled, emailStatus, sendEmail } from "@/lib/email/send";
import { EXAMPLE_VARS, fillTemplate, textToHtml } from "@/lib/email/template-text";

// Configuración → Mensajes (plan §12.34): el texto general del correo de descarte. Solo admin; RLS de
// message_templates lo vuelve a exigir en la base.

export type MessageTemplateState = { error?: string; message?: string } | undefined;

const schema = z.object({
  subject: z.string().trim().min(1, "Escribe el asunto").max(200, "El asunto es muy largo (máximo 200 caracteres)"),
  body: z.string().trim().min(1, "Escribe el mensaje").max(5000, "El mensaje es muy largo (máximo 5000 caracteres)"),
});

function read(formData: FormData) {
  return schema.safeParse({ subject: formData.get("subject") ?? "", body: formData.get("body") ?? "" });
}

export async function saveDiscardTemplate(_prev: MessageTemplateState, formData: FormData): Promise<MessageTemplateState> {
  let session;
  try {
    session = await assertAdmin();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK) return { error: MOCK_WRITE_ERROR };
  const parsed = read(formData);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("message_templates")
    .update({ subject: parsed.data.subject, body: parsed.data.body, updated_by: session.userId, updated_at: new Date().toISOString() })
    .eq("key", "discard_email")
    .select("key")
    .maybeSingle();
  if (error) return { error: error.message };
  if (!data) return { error: "No se encontró el mensaje de descarte. Corre supabase/manual/29_*.sql." };
  revalidatePath("/configuracion/mensajes");
  return { message: "Guardado. Los próximos descartes ya salen con este texto." };
}

/** Manda el texto tal como está en el formulario (aunque no se haya guardado) al admin en sesión, con datos de ejemplo. */
export async function sendDiscardTemplateTest(_prev: MessageTemplateState, formData: FormData): Promise<MessageTemplateState> {
  let email: string | null;
  try {
    ({ email } = await assertAdmin());
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (!email) return { error: "Tu cuenta no tiene correo." };
  if (!emailEnabled()) return { error: emailStatus().detail };
  const parsed = read(formData);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  try {
    await sendEmail({ to: [email], subject: `[Prueba] ${fillTemplate(parsed.data.subject, EXAMPLE_VARS)}`, html: textToHtml(fillTemplate(parsed.data.body, EXAMPLE_VARS)) });
    return { message: `Prueba enviada a ${email}.` };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Interruptor "Enviar correo de descarte" (0049). Solo admin; RLS de message_templates lo vuelve a exigir. */
export async function setDiscardEmailEnabled(enabled: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  let session;
  try {
    session = await assertAdmin();
  } catch (e) {
    return { ok: false, error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK) return { ok: false, error: MOCK_WRITE_ERROR };
  if (typeof enabled !== "boolean") return { ok: false, error: "Valor no válido" };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("message_templates")
    .update({ enabled, updated_by: session.userId, updated_at: new Date().toISOString() })
    .eq("key", "discard_email")
    .select("key")
    .maybeSingle();
  if (error) return { ok: false, error: error.code === "42703" ? "Falta actualizar la base: corre supabase/manual/33_interruptor_correo_descarte.sql." : error.message };
  if (!data) return { ok: false, error: "No se encontró el mensaje de descarte. Corre supabase/manual/29_*.sql." };
  revalidatePath("/configuracion/mensajes");
  revalidatePath("/candidatos", "layout");
  return { ok: true };
}
