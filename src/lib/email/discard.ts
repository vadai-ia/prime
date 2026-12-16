import "server-only";
import { createHash } from "node:crypto";
import type { createAdminClient } from "@/lib/supabase/admin";
import { emailEnabled, emailStatus, EmailError, sendEmail } from "./send";
import { fillTemplate, greetingName, textToHtml } from "./template-text";

// Correo de descarte al candidato (plan §12.34). Texto general que edita el admin en Configuración →
// Mensajes (message_templates, key 'discard_email'), con {nombre} y {vacante}. Sale desde reportes@
// (mismo envío que los reportes) cuando el reclutador descarta desde la ficha con "Avisar por correo"
// marcada, y solo si el admin tiene prendido "Enviar correo de descarte" (0049; arranca apagado).
// Antes de mandar se relee: si se reabrió (o se volvió a descartar) o se apagó el interruptor, no sale.

type Admin = ReturnType<typeof createAdminClient>;
type Outcome = { ok: true; detail?: string } | { ok: false; error: string; retry: boolean };

const short = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);

/** `discardedAt` distingue un descarte de otro: si se reabre y se vuelve a descartar, vuelve a salir. */
export function discardEmailKey(applicationId: string, discardedAt: string): string {
  return `email_discard:${applicationId}:${short(new Date(discardedAt).toISOString())}`;
}

export async function loadDiscardTemplate(admin: Admin): Promise<{ subject: string; body: string; enabled: boolean } | null> {
  const { data, error } = await admin.from("message_templates").select("subject, body, enabled").eq("key", "discard_email").maybeSingle();
  // Sin la columna (falta supabase/manual/33_*.sql) se trata como apagado.
  if (error?.code === "42703") return null;
  if (error) throw new Error(error.message);
  return data;
}

export async function sendDiscardEmail(admin: Admin, applicationId: string, discardedAt: string): Promise<Outcome> {
  if (!emailEnabled()) return { ok: false, error: `El correo no está configurado: ${emailStatus().detail}`, retry: false };
  const { data: app, error } = await admin
    .from("applications")
    .select("id, stage, discarded_at, candidates!applications_candidate_id_fkey(full_name, email), job_profiles(title)")
    .eq("id", applicationId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message, retry: true };
  if (!app) return { ok: true, detail: "La postulación ya no existe" };
  if (app.stage !== "discarded") return { ok: true, detail: "No se mandó: la postulación se reabrió" };
  if (!app.discarded_at || new Date(app.discarded_at).getTime() !== new Date(discardedAt).getTime()) return { ok: true, detail: "No se mandó: es de un descarte anterior" };
  const email = app.candidates?.email?.trim();
  if (!email) return { ok: false, error: "El candidato no tiene correo", retry: false };

  let template: Awaited<ReturnType<typeof loadDiscardTemplate>>;
  try {
    template = await loadDiscardTemplate(admin);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), retry: true };
  }
  if (!template) return { ok: true, detail: "No se mandó: el correo de descarte está apagado" };
  if (!template.enabled) return { ok: true, detail: "No se mandó: el correo de descarte está apagado (Configuración → Mensajes)" };

  const vars = { nombre: greetingName(app.candidates?.full_name), vacante: app.job_profiles?.title ?? "la vacante" };
  try {
    await sendEmail({ to: [email], subject: fillTemplate(template.subject, vars), html: textToHtml(fillTemplate(template.body, vars)) });
    return { ok: true, detail: `enviado a ${email}` };
  } catch (e) {
    if (e instanceof EmailError) return { ok: false, error: e.message, retry: !e.permanent };
    return { ok: false, error: e instanceof Error ? e.message : String(e), retry: true };
  }
}
