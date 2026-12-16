"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { assertStaff, UnauthorizedError } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { MOCK_PIPELINE as MOCK, MOCK_WRITE_ERROR } from "@/lib/mock";
import { STAGES } from "@/lib/labels";
import type { Enums } from "@/lib/db/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { discardEmailKey } from "@/lib/email/discard";
import { emailEnabled, emailStatus } from "@/lib/email/send";
import { enqueueOnce } from "@/lib/whatsapp/system-send";
import { runTaskNow } from "@/lib/queue/run";
import { getDiscardEmailEnabled } from "@/lib/queries/settings";

export type ActionState = { error?: string; ok?: boolean; warning?: string } | undefined;

const DISCARD_KEYS = ["age", "commute", "salary", "schedule", "experience", "education", "no_response", "invalid_phone", "cv_score", "interview", "psychometric", "documents", "client_rejected", "withdrew", "other"] as const;

const schema = z.object({
  applicationId: z.string().min(1),
  stage: z.enum(STAGES as [Enums<"application_stage">, ...Enums<"application_stage">[]]),
  reason: z.string().trim().max(500).optional(),
  discardKey: z.enum(DISCARD_KEYS).optional(),
  notifyEmail: z.boolean(),
});

/** Mover de etapa (avanzar, descartar, reabrir). Va por la RPC para que quede motivo y actor en la línea de tiempo. */
export async function setStage(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    await assertStaff();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  const parsed = schema.safeParse({
    applicationId: formData.get("applicationId"),
    stage: formData.get("stage"),
    reason: formData.get("reason") || undefined,
    discardKey: formData.get("discardKey") || undefined,
    notifyEmail: formData.get("notifyEmail") === "on",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  // Descartar a mano pide el motivo: sin él, el filtro por motivo de Candidatos y los reportes no sirven.
  if (parsed.data.stage === "discarded" && !parsed.data.discardKey) return { error: "Elige el motivo del descarte" };
  // Reunión del 16 dic: todo descarte lleva el detalle de por qué (queda en el historial y en discard_reason).
  if (parsed.data.stage === "discarded" && (parsed.data.reason?.length ?? 0) < 5) return { error: "Escribe el detalle u observaciones del descarte" };
  if (MOCK) return { error: MOCK_WRITE_ERROR };

  const supabase = await createClient();
  const { error } = await supabase.rpc("set_application_stage", {
    p_application_id: parsed.data.applicationId,
    p_to_stage: parsed.data.stage,
    p_reason: parsed.data.reason,
    p_discard_reason_key: parsed.data.stage === "discarded" ? parsed.data.discardKey : undefined,
  });
  if (error) return { error: error.message };

  // Mover de etapa no manda WhatsApp (4 dic 2026, plan §12.22): ni la solicitud de documentos ni el aviso de descarte.
  // Al descartar desde la ficha con "Avisar por correo", sale el texto general de descarte (plan §12.34),
  // solo si el admin tiene prendido "Enviar correo de descarte" (0049): apagado, ni se encola.
  const warning = parsed.data.stage === "discarded" && parsed.data.notifyEmail ? await queueDiscardEmail(supabase, parsed.data.applicationId) : undefined;

  revalidatePath("/candidatos");
  revalidatePath(`/candidatos/${parsed.data.applicationId}`);
  revalidatePath("/tablero");
  return { ok: true, warning };
}

/**
 * Encola el correo de descarte y lo intenta al responder. El descarte ya quedó guardado: si algo falla
 * aquí, se devuelve el aviso para la pantalla y no se deshace nada.
 */
async function queueDiscardEmail(supabase: Awaited<ReturnType<typeof createClient>>, applicationId: string): Promise<string | undefined> {
  if (!(await getDiscardEmailEnabled())) return undefined;
  if (!emailEnabled()) return `El descarte quedó guardado, pero no se mandó el correo: ${emailStatus().detail}.`;
  // Con la sesión (RLS): quien descarta ve esta postulación
  const { data: app } = await supabase.from("applications").select("id, discarded_at, candidates!applications_candidate_id_fkey(email)").eq("id", applicationId).maybeSingle();
  if (!app?.discarded_at) return "El descarte quedó guardado, pero no se pudo preparar el correo.";
  if (!app.candidates?.email) return "El descarte quedó guardado. El candidato no tiene correo, así que no se le avisó.";
  try {
    const admin = createAdminClient();
    const taskId = await enqueueOnce(admin, "email_discard", { application_id: app.id, discarded_at: app.discarded_at }, discardEmailKey(app.id, app.discarded_at), 3);
    if (taskId) after(() => runTaskNow(taskId).then(() => undefined, (e) => console.error("[email] descarte", taskId, e)));
    return undefined;
  } catch (e) {
    console.error("[email] no se pudo encolar el descarte", e);
    return "El descarte quedó guardado, pero no se pudo encolar el correo. Revisa Configuración → Tareas automáticas.";
  }
}
