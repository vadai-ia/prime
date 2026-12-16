import "server-only";
import { z } from "zod";
import type { createAdminClient } from "@/lib/supabase/admin";
import { aiEnabled } from "@/lib/ai/client";
import { scoreApplicationCv } from "@/lib/ai/tasks/score-cv";
import { parsePsychReport } from "@/lib/ai/tasks/parse-psych";
import { scoreSuggestion, searchSuggestions } from "@/lib/ai/tasks/suggestions";
import { downloadMedia, WhaapyError, whaapyEnabled } from "@/lib/integrations/whaapy";
import { sendInterviewReminder, sweepTomorrowInterviews } from "@/lib/whatsapp/interview-reminder";
import {
  sendDiscardNotice,
  sendDocsReminder,
  sendDocsRequest,
  sendFirstContact,
  sendPsychLink,
  sendPsychReminder,
  sweepWhatsAppReminders,
} from "@/lib/whatsapp/candidate-flows";
import { runDailyClient, runDailyInternal, runWeeklyClient } from "@/lib/email/reports";
import { fetchInterviewTranscript, sweepTeamsTranscripts } from "@/lib/teams/transcripts";
import { sendInterviewConfirmation } from "@/lib/interviews/confirmation";
import { processInterviewResponse, sendInterviewResponseEmail, sweepInterviewResponses } from "@/lib/interviews/responses";
import { ensureAllSubscriptions, ensureSubscription } from "@/lib/integrations/outlook-subscriptions";
import { MicrosoftGraphError } from "@/lib/integrations/microsoft-graph";
import { sendDiscardEmail } from "@/lib/email/discard";
import { enqueueOnce } from "@/lib/whatsapp/system-send";
import { processSocialContact } from "@/lib/social/leads";
import { tagGenericContacts } from "@/lib/social/generic";
import { assignTaggedContacts } from "@/lib/social/tagged";

const MEDIA_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

function extensionFor(mime: string): string {
  return MEDIA_EXT[mime.split(";")[0]!.trim()] ?? "bin";
}

// Qué hace cada tipo de tarea de la cola (scheduled_tasks.type, tasks.md §3). Cada handler recibe el
// payload ya validado y el cliente con service role (aquí no hay sesión: corre desde el cron).
// Un tipo que no esté aquí falla sin reintentar: las integraciones pendientes (Whaapy, Resend,
// Fireflies) se agregan cuando existan, con el mismo patrón.

type Admin = ReturnType<typeof createAdminClient>;

/** ok: terminó. retry: false cuando volver a intentar no sirve (falta un dato, no un error de red). */
export type TaskOutcome = { ok: true; detail?: string } | { ok: false; error: string; retry: boolean };

type Handler<S extends z.ZodType> = {
  label: string;
  payload: S;
  /** Intentos antes de darla por fallida (con espera de 2^intentos minutos entre uno y otro). */
  maxAttempts?: number;
  run: (payload: z.infer<S>, admin: Admin) => Promise<TaskOutcome>;
};

function handler<S extends z.ZodType>(h: Handler<S>) {
  return h;
}

/** Una calificación por sugerencia; la llave evita dos pendientes iguales, pero deja reintentar una que falló. */
export async function enqueueSuggestionScore(admin: Admin, suggestionId: string): Promise<string> {
  const { data, error } = await admin.rpc("enqueue_task", {
    p_type: "suggestion_score",
    p_payload: { suggestion_id: suggestionId },
    p_dedupe_key: suggestionScoreKey(suggestionId),
  });
  if (error || !data) throw new Error(`No se pudo encolar suggestion_score: ${error?.message ?? "sin id"}`);
  await admin.from("scheduled_tasks").update({ max_attempts: 3 }).eq("id", data).eq("status", "pending");
  return data;
}

export function suggestionScoreKey(suggestionId: string): string {
  return `suggestion_score:${suggestionId}`;
}

export const HANDLERS = {
  /** Lectura con IA del reporte de Psicotest al subir el PDF (reunión del 16 dic). La encola registerPsychReport. */
  psych_parse: handler({
    label: "Lectura del psicométrico",
    payload: z.object({ test_id: z.string().uuid() }),
    maxAttempts: 2,
    async run({ test_id }) {
      if (!aiEnabled()) return { ok: false, error: "La IA no está configurada (falta ANTHROPIC_API_KEY).", retry: false };
      const result = await parsePsychReport(test_id);
      if (result.ok) return { ok: true, detail: result.fitPct === null ? "sin mínimos comparables" : `ajuste ${result.fitPct}%` };
      return { ok: false, error: result.error, retry: !result.permanent };
    },
  }),

  /** Score del CV al dar de alta un candidato (tasks.md §2). Lo encola createCandidate. */
  cv_score: handler({
    label: "Score del CV",
    payload: z.object({ application_id: z.string().uuid() }),
    maxAttempts: 3,
    async run({ application_id }, admin) {
      if (!aiEnabled()) return { ok: false, error: "La IA no está configurada (falta ANTHROPIC_API_KEY).", retry: false };
      const result = await scoreApplicationCv(admin, application_id);
      if (result.ok) return { ok: true, detail: `score ${result.score}` };
      return { ok: false, error: result.error, retry: !result.permanent };
    },
  }),

  /**
   * Candidatos sugeridos de otras vacantes (plan §12.25): arma la lista y encola la calificación de
   * cada uno. La encola el admin desde la vacante (pestaña Sugeridos) y corre al momento.
   */
  profile_suggestions: handler({
    label: "Buscar sugeridos de otras vacantes",
    payload: z.object({ profile_id: z.string().uuid() }),
    maxAttempts: 3,
    async run({ profile_id }, admin) {
      if (!aiEnabled()) return { ok: false, error: "La IA no está configurada (falta ANTHROPIC_API_KEY).", retry: false };
      const result = await searchSuggestions(admin, profile_id);
      if (!result.ok) return { ok: false, error: result.error, retry: !result.permanent };
      for (const id of result.toScore) await enqueueSuggestionScore(admin, id);
      return { ok: true, detail: `${result.created} nuevos · ${result.toScore.length} por calificar` };
    },
  }),

  /** Califica una sugerencia contra los criterios del CV de la vacante. */
  suggestion_score: handler({
    label: "Calificar sugerido",
    payload: z.object({ suggestion_id: z.string().uuid() }),
    maxAttempts: 3,
    async run({ suggestion_id }, admin) {
      if (!aiEnabled()) return { ok: false, error: "La IA no está configurada (falta ANTHROPIC_API_KEY).", retry: false };
      const result = await scoreSuggestion(admin, suggestion_id);
      if (result.ok) return { ok: true, detail: result.score === null ? "sin cambios" : `score ${result.score}` };
      return { ok: false, error: result.error, retry: !result.permanent };
    },
  }),

  /**
   * Archivo que mandó un candidato por WhatsApp: se baja de Whaapy (la URL dura 24 h) al bucket
   * wa-media y se guarda el path, nunca la URL. Lo encola el webhook y lo corre en el momento.
   */
  wa_media_fetch: handler({
    label: "Archivo de WhatsApp",
    payload: z.object({ message_id: z.string().uuid(), url: z.string().url() }),
    maxAttempts: 4,
    async run({ message_id, url }, admin) {
      const { data: message } = await admin.from("wa_messages").select("id, media_path, media_mime, conversation_id").eq("id", message_id).maybeSingle();
      if (!message) return { ok: false, error: "El mensaje ya no existe", retry: false };
      if (message.media_path) return { ok: true, detail: "ya estaba guardado" };
      const { data: conv } = await admin.from("wa_conversations").select("candidate_id").eq("id", message.conversation_id).single();
      if (!conv) return { ok: false, error: "La conversación ya no existe", retry: false };

      let file: Awaited<ReturnType<typeof downloadMedia>>;
      try {
        file = await downloadMedia(url);
      } catch (e) {
        // 4xx: el token venció o el archivo ya no está; reintentar no sirve.
        const permanent = e instanceof WhaapyError && e.status >= 400 && e.status < 500;
        return { ok: false, error: e instanceof Error ? e.message : String(e), retry: !permanent };
      }
      const mime = message.media_mime ?? file.mime;
      const path = `${conv.candidate_id}/whatsapp/${message.id}.${extensionFor(mime)}`;
      const { error: uploadError } = await admin.storage.from("wa-media").upload(path, file.bytes, { contentType: mime, upsert: true });
      if (uploadError) return { ok: false, error: uploadError.message, retry: true };
      const { error } = await admin.from("wa_messages").update({ media_path: path, media_mime: mime }).eq("id", message.id);
      if (error) return { ok: false, error: error.message, retry: true };
      return { ok: true, detail: path };
    },
  }),

  /** Barrido diario (8:00): encola un recordatorio por cada entrevista de mañana. */
  interview_reminders: handler({
    label: "Recordatorios de entrevista",
    payload: z.object({}).passthrough(),
    async run(_payload, admin) {
      return sweepTomorrowInterviews(admin);
    },
  }),

  /**
   * Entrevista por WhatsApp (plantilla con fecha, hora y enlace de Teams). "scheduled": la encolan
   * scheduleInterview / rescheduleInterview y sale en el momento; "reminder" (o sin kind, las tareas
   * viejas): la encola el barrido del día anterior.
   */
  interview_confirm: handler({
    label: "WhatsApp: entrevista",
    payload: z.object({ interview_id: z.string().uuid(), scheduled_at: z.string(), kind: z.enum(["scheduled", "reminder"]).optional() }),
    maxAttempts: 3,
    async run({ interview_id, scheduled_at, kind }, admin) {
      return sendInterviewReminder(admin, interview_id, scheduled_at, kind ?? "reminder");
    },
  }),

  /**
   * Transcripción de Teams de una entrevista (plan §12.24). La encolan el barrido diario, cerrar la
   * entrevista como realizada y el botón de la ficha. Reintenta mientras Teams no la tenga.
   */
  teams_transcript: handler({
    label: "Transcripción de Teams",
    payload: z.object({ interview_id: z.string().uuid() }),
    maxAttempts: 4,
    run: ({ interview_id }, admin) => fetchInterviewTranscript(admin, interview_id),
  }),

  /** Correo a quien agendó la entrevista, desde su Outlook (plan §12.26). Lo encola scheduleInterview. */
  interview_confirm_email: handler({
    label: "Correo: entrevista agendada",
    payload: z.object({ interview_id: z.string().uuid() }),
    maxAttempts: 3,
    run: ({ interview_id }, admin) => sendInterviewConfirmation(admin, interview_id),
  }),

  /**
   * Respuesta del candidato a la invitación de Outlook (plan §12.34): aceptó, rechazó o propuso otra
   * hora. La encola el webhook de Microsoft cuando cambia el evento de una entrevista.
   */
  interview_response: handler({
    label: "Outlook: respuesta del candidato",
    payload: z.object({ interview_id: z.string().uuid() }),
    maxAttempts: 3,
    run: ({ interview_id }, admin) => processInterviewResponse(admin, interview_id),
  }),

  /** Correo al reclutador: el candidato rechazó la entrevista o propuso otra hora. Sale de reportes@. */
  interview_response_email: handler({
    label: "Correo: respuesta del candidato",
    payload: z.object({ interview_id: z.string().uuid(), kind: z.enum(["declined", "proposed"]) }),
    maxAttempts: 3,
    run: ({ interview_id, kind }, admin) => sendInterviewResponseEmail(admin, interview_id, kind),
  }),

  /** Crea o renueva la suscripción de Graph de un usuario. La encolan conectar Outlook y el webhook. */
  outlook_subscription: handler({
    label: "Outlook: suscripción al calendario",
    payload: z.object({ user_id: z.string().uuid() }),
    maxAttempts: 3,
    async run({ user_id }, admin) {
      try {
        return { ok: true, detail: await ensureSubscription(admin, user_id) };
      } catch (e) {
        const permanent = e instanceof MicrosoftGraphError && (e.status === 401 || e.status === 403);
        return { ok: false, error: e instanceof Error ? e.message : String(e), retry: !permanent };
      }
    },
  }),

  /**
   * Barrido diario (8:00): renueva las suscripciones de Graph (vencen en ~3 días) y revisa las respuestas
   * de las entrevistas próximas, por si algún aviso del webhook no llegó.
   */
  outlook_sync: handler({
    label: "Outlook: suscripciones y respuestas",
    payload: z.object({}).passthrough(),
    async run(_payload, admin) {
      const subs = await ensureAllSubscriptions(admin);
      const r = await sweepInterviewResponses(admin);
      const detail = `suscripciones ${subs.ok} · revisadas ${r.checked} · con cambio ${r.changed} · fallaron ${r.failed} · faltan ${r.pending}`;
      if (subs.failed.length) return { ok: false, error: `${detail}. Suscripciones que fallaron: ${subs.failed.join("; ")}`, retry: false };
      return { ok: true, detail };
    },
  }),

  /** Correo de descarte al candidato con el texto general (Configuración → Mensajes). Lo encola setStage. */
  email_discard: handler({
    label: "Correo: aviso de descarte",
    payload: z.object({ application_id: z.string().uuid(), discarded_at: z.string() }),
    maxAttempts: 3,
    run: ({ application_id, discarded_at }, admin) => sendDiscardEmail(admin, application_id, discarded_at),
  }),

  /** Barrido diario (8:00): busca la transcripción de las entrevistas de los últimos 3 días. */
  teams_transcripts: handler({
    label: "Transcripciones de Teams",
    payload: z.object({}).passthrough(),
    run: (_payload, admin) =>
      sweepTeamsTranscripts(admin, async (id) => !!(await enqueueOnce(admin, "teams_transcript", { interview_id: id }, `teams_transcript:${id}:${new Date().toISOString().slice(0, 10)}`, 4))),
  }),

  /** Primer contacto con aviso de privacidad. Desde el 4 dic 2026 nadie lo encola (ni el alta ni Sugeridos); queda para el agente de prefiltro. */
  wa_first_contact: handler({
    label: "WhatsApp: primer contacto",
    payload: z.object({ application_id: z.string().uuid() }),
    maxAttempts: 3,
    run: ({ application_id }, admin) => sendFirstContact(admin, application_id),
  }),

  /** Enlace del psicométrico. Lo encola savePsychSent cuando el reclutador deja la casilla marcada. */
  wa_psych_link: handler({
    label: "WhatsApp: enlace del psicométrico",
    payload: z.object({ test_id: z.string().uuid(), link: z.string().url() }),
    maxAttempts: 3,
    run: ({ test_id, link }, admin) => sendPsychLink(admin, test_id, link),
  }),

  wa_psych_reminder: handler({
    label: "WhatsApp: recordatorio del psicométrico",
    payload: z.object({ test_id: z.string().uuid(), link: z.string().url(), n: z.number().int() }),
    maxAttempts: 3,
    run: ({ test_id, link, n }, admin) => sendPsychReminder(admin, test_id, link, n),
  }),

  /** Lista de documentos que faltan. Desde el 4 dic 2026 nadie lo encola (ni su recordatorio): mover a Documentos ya no manda WhatsApp. */
  wa_docs_request: handler({
    label: "WhatsApp: solicitud de documentos",
    payload: z.object({ application_id: z.string().uuid() }),
    maxAttempts: 3,
    run: ({ application_id }, admin) => sendDocsRequest(admin, application_id),
  }),

  wa_docs_reminder: handler({
    label: "WhatsApp: recordatorio de documentos",
    payload: z.object({ application_id: z.string().uuid(), n: z.number().int() }),
    maxAttempts: 3,
    run: ({ application_id }, admin) => sendDocsReminder(admin, application_id),
  }),

  /** Agradecimiento al descartar. Desde el 4 dic 2026 nadie lo encola: descartar ya no manda WhatsApp. */
  wa_discard: handler({
    label: "WhatsApp: aviso de descarte",
    payload: z.object({ application_id: z.string().uuid() }),
    maxAttempts: 3,
    run: ({ application_id }, admin) => sendDiscardNotice(admin, application_id),
  }),

  /** Barrido diario (8:00): recordatorios del psicométrico que ya tocan (los de documentos se retiraron el 4 dic 2026). */
  wa_reminders: handler({
    label: "WhatsApp: recordatorios del día",
    payload: z.object({}).passthrough(),
    run: (_payload, admin) => sweepWhatsAppReminders(admin),
  }),

  /** Resumen diario interno (8:00, del día anterior): admins todo, cada reclutador sus vacantes. */
  report_daily_internal: handler({
    label: "Correo: resumen diario interno",
    payload: z.object({}).passthrough(),
    maxAttempts: 3,
    run: (_payload, admin) => runDailyInternal(admin),
  }),

  /** Correo diario a cada cliente con candidatos desde Psicométrico (8:00, del día anterior). */
  report_daily_client: handler({
    label: "Correo: diario a clientes",
    payload: z.object({}).passthrough(),
    maxAttempts: 3,
    run: (_payload, admin) => runDailyClient(admin),
  }),

  /** Reporte semanal con PDF, a cada cliente en su día (clients.weekly_report_dow), a las 8:00. */
  report_weekly_client: handler({
    label: "Correo: reporte semanal a clientes",
    payload: z.object({}).passthrough(),
    maxAttempts: 3,
    run: (_payload, admin) => runWeeklyClient(admin),
  }),

  /**
   * Captación por redes sociales (0038): contacto nuevo de Whaapy. Si trae el tag "fb" y sus primeros
   * mensajes coinciden con una frase, lo postula a esa vacante con responsable parejo. La encola el
   * webhook (contact.created) y corre en seguida.
   */
  social_lead: handler({
    label: "Captación redes sociales",
    payload: z.object({ contact_id: z.string().min(1), tag_retries: z.number().int().min(0).max(4).optional() }),
    maxAttempts: 3,
    async run({ contact_id, tag_retries }, admin) {
      if (!whaapyEnabled()) return { ok: false, error: "Falta WHAAPY_API_KEY en el servidor", retry: false };
      const r = await processSocialContact(admin, contact_id, { tagRetries: tag_retries });
      if (r.status === "error") return { ok: false, error: r.detail, retry: false };
      return { ok: true, detail: `${r.status}: ${r.detail}` };
    },
  }),

  /**
   * Captación: pone el tag sin_vacante a los contactos que ya llegaron con un mensaje genérico. La encola
   * el admin desde Captación. Si no termina en una vuelta, encola la siguiente (hasta MAX_GENERIC_HOPS); el cron diario corre las que queden.
   */
  social_generic_tag: handler({
    label: "Captación: marcar mensajes sin vacante",
    payload: z.object({ hop: z.number().int().min(0).default(0) }),
    maxAttempts: 2,
    async run({ hop }, admin) {
      if (!whaapyEnabled()) return { ok: false, error: "Falta WHAAPY_API_KEY en el servidor", retry: false };
      const r = await tagGenericContacts(admin, { budgetMs: 22_000 });
      const detail = `revisados ${r.checked} · con tag ${r.tagged} · faltan ${r.pending} · fallaron ${r.failed}`;
      if (r.checked > 0 && r.failed === r.checked) return { ok: false, error: `Whaapy rechazó todos (¿la llave tiene contacts:write?): ${detail}`, retry: false };
      if (r.pending > 0 && hop < MAX_GENERIC_HOPS) {
        const { error } = await admin.rpc("enqueue_task", { p_type: "social_generic_tag", p_payload: { hop: hop + 1 }, p_dedupe_key: genericTagKey(hop + 1) });
        if (error) return { ok: false, error: `No se encoló la siguiente vuelta: ${error.message} (${detail})`, retry: true };
      }
      return { ok: true, detail };
    },
  }),

  /**
   * Captación: pasa por el reparto a los contactos que ya traen un tag de vacante ("ventas telasist") y
   * siguen sin postulación. La encola el admin desde Captación y el cron una vez al día. Si no termina en
   * una vuelta, encola la siguiente (hasta MAX_TAG_ASSIGN_HOPS).
   */
  social_tag_assign: handler({
    label: "Captación: asignar por tag de vacante",
    payload: z.object({ hop: z.number().int().min(0).default(0) }).passthrough(),
    maxAttempts: 2,
    async run({ hop }, admin) {
      if (!whaapyEnabled()) return { ok: false, error: "Falta WHAAPY_API_KEY en el servidor", retry: false };
      const r = await assignTaggedContacts(admin, { budgetMs: 22_000 });
      const detail = `revisados ${r.checked} · asignados ${r.assigned} · faltan ${r.pending} · fallaron ${r.failed}`;
      if (r.pending > 0 && hop < MAX_TAG_ASSIGN_HOPS) {
        const { error } = await admin.rpc("enqueue_task", { p_type: "social_tag_assign", p_payload: { hop: hop + 1 }, p_dedupe_key: tagAssignKey(hop + 1) });
        if (error) return { ok: false, error: `No se encoló la siguiente vuelta: ${error.message} (${detail})`, retry: true };
      }
      return { ok: true, detail };
    },
  }),

  /** Avisos de permanencia: cortes de 30, 90 y 180 días que vencieron (una vez al día). */
  followups_due: handler({
    label: "Avisos de permanencia",
    payload: z.object({}).passthrough(),
    async run(_payload, admin) {
      const { data, error } = await admin.rpc("notify_followups_due");
      if (error) return { ok: false, error: error.message, retry: true };
      return { ok: true, detail: `${data} avisos` };
    },
  }),
} as const;

export type TaskType = keyof typeof HANDLERS;

/** Vueltas máximas de social_generic_tag (unos 25 s cada una) antes de parar. */
const MAX_GENERIC_HOPS = 40;

/** Vueltas máximas de social_tag_assign antes de parar. */
const MAX_TAG_ASSIGN_HOPS = 20;

export function tagAssignKey(hop: number): string {
  return `social_tag_assign:${hop}`;
}

export function genericTagKey(hop: number): string {
  return `social_generic_tag:${hop}`;
}

export function isTaskType(type: string): type is TaskType {
  return Object.hasOwn(HANDLERS, type);
}

export function taskLabel(type: string): string {
  return isTaskType(type) ? HANDLERS[type].label : type;
}
