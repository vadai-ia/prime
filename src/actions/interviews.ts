"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertStaff, UnauthorizedError } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { MOCK_PIPELINE as MOCK, MOCK_WRITE_ERROR } from "@/lib/mock";
import { INTERVIEW_MODES, STAGES } from "@/lib/labels";
import { zonedToUtcIso } from "@/lib/domain/time";
import { after } from "next/server";
import {
  cancelEvent,
  createTeamsEvent,
  enableAutoRecording,
  getAccessToken,
  getEventJoinUrl,
  MicrosoftGraphError,
  moveEvent,
  outlookMailEnabled,
  teamsAllowedInCalendar,
  teamsTranscriptsEnabled,
} from "@/lib/integrations/microsoft-graph";
import { interviewConfirmationKey } from "@/lib/interviews/confirmation";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchInterviewTranscript } from "@/lib/teams/transcripts";
import { enqueueOnce } from "@/lib/whatsapp/system-send";
import { runTaskNow } from "@/lib/queue/run";
import { enqueueInterviewConfirmation } from "@/lib/whatsapp/interview-reminder";
import { triggerWhatsApp } from "@/lib/whatsapp/trigger";

// Entrevistas por Teams con Outlook (plan §4.4, opción B). Si quien agenda conectó su Outlook en
// Mi cuenta, el evento siempre se crea en su calendario con reunión de Teams e invita al candidato
// (si tiene correo), al entrevistador y a Fireflies. Sin Outlook conectado, el enlace se pega a mano. Mover y cancelar siguen al evento con el token del dueño del
// calendario (interviews.calendar_owner_id), aunque lo haga otra persona.
// Presencial o Llamada (0036): el evento va sin Teams (presencial, con la dirección como ubicación), sin
// grabación ni transcripción, y no pide enlace. Las notas internas van en interview_notes (el cliente no las ve).

export type InterviewActionState = { error?: string; ok?: boolean; warning?: string } | undefined;

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** Mensaje para la pantalla. Lo que no es respuesta de Graph (cifrado, red, timeout) se registra y se nombra. */
function graphMessage(e: unknown): string {
  if (e instanceof MicrosoftGraphError) return e.message;
  console.error("[microsoft] interviews", e);
  if (e instanceof Error && e.name === "TimeoutError") return "Outlook tardó demasiado en responder; inténtalo de nuevo.";
  if (e instanceof Error && /unable to authenticate data|formato desconocido|ENCRYPTION_KEY/i.test(e.message)) {
    return "No se pudo leer tu conexión con Outlook (¿cambió ENCRYPTION_KEY?). Desconéctala y vuelve a conectarla en Mi cuenta.";
  }
  return `No se pudo hablar con Outlook (${e instanceof Error ? e.message : String(e)}).`;
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

type EventDetails = { subject: string; bodyHtml: (joinUrl?: string | null) => string; attendees: { email: string; name?: string | null }[] };

/** Asunto, cuerpo e invitados del evento. Lee candidato y vacante con la sesión del usuario (RLS). */
async function eventDetails(
  supabase: Supabase,
  iv: { application_id: string; type: "prime" | "client"; interviewer_user_id: string | null; owner_id: string; platform: string; location: string | null; invite_candidate?: boolean },
): Promise<EventDetails> {
  const { data: app } = await supabase.from("applications").select("candidates!applications_candidate_id_fkey(full_name, email), job_profiles(title)").eq("id", iv.application_id).maybeSingle();
  const candidate = app?.candidates;
  const title = app?.job_profiles?.title ?? "vacante";

  const attendees: { email: string; name?: string | null }[] = [];
  // "Avisar por email" desmarcada: el evento queda en el calendario sin invitar al candidato.
  if (candidate?.email && iv.invite_candidate !== false) attendees.push({ email: candidate.email, name: candidate.full_name });
  if (iv.interviewer_user_id && iv.interviewer_user_id !== iv.owner_id) {
    const { data: interviewer } = await supabase.from("users").select("email, full_name").eq("id", iv.interviewer_user_id).maybeSingle();
    if (interviewer?.email) attendees.push({ email: interviewer.email, name: interviewer.full_name });
  }

  // El candidato ve el asunto y el cuerpo: nada interno (cliente, score, notas)
  const who = candidate?.full_name ?? "Candidato";
  const kind = iv.type === "prime" ? "Entrevista" : "Entrevista con la empresa";
  return {
    subject: `${kind} · ${title} · ${who}`,
    bodyHtml: (joinUrl) =>
      `<p>Hola ${escapeHtml(who.split(" ")[0])}:</p><p>Te esperamos en tu ${kind.toLowerCase()} para la vacante <b>${escapeHtml(title)}</b>. ` +
      (iv.platform === "in_person"
        ? `Es presencial; te esperamos unos minutos antes en:</p><p><b>${escapeHtml(iv.location ?? "")}</b></p>`
        : iv.platform === "phone"
          ? `Es por llamada: te llamaremos al teléfono que registraste a la hora de la cita. Ten tu teléfono a la mano.</p>`
          : joinUrl
            ? `Únete unos minutos antes con este enlace de Teams (no necesitas cuenta):</p>` +
              `<p><a href="${escapeHtml(joinUrl)}"><b>Unirse a la reunión de Teams</b></a></p>` +
              // el enlace también en texto, por si el cliente de correo no muestra el botón
              `<p style="font-size:12px;color:#525252">Si el botón no abre, copia este enlace en tu navegador:<br>${escapeHtml(joinUrl)}</p>`
            : `Únete con el enlace de Teams de esta invitación unos minutos antes.</p>`) +
      `<p>Prime HR Innovation</p>`,
    attendees,
  };
}

/** Crea el evento de la entrevista en Outlook: con reunión de Teams, o sin ella si es presencial o por llamada. */
async function createCalendarEvent(
  supabase: Supabase,
  token: string,
  iv: { id: string; application_id: string; type: "prime" | "client"; scheduled_at: string; duration_min: number; interviewer_user_id: string | null; owner_id: string; platform: string; location: string | null; invite_candidate?: boolean },
): Promise<{ eventId: string; joinUrl: string | null; recordingWarning?: string }> {
  const details = await eventDetails(supabase, iv);
  const teams = iv.platform === "teams";
  const event = await createTeamsEvent(token, {
    transactionId: iv.id,
    subject: details.subject,
    bodyHtml: details.bodyHtml(),
    startIso: iv.scheduled_at,
    durationMin: iv.duration_min,
    attendees: details.attendees,
    inviteFireflies: teams,
    online: teams,
    location: iv.platform === "in_person" ? iv.location : null,
  });
  return { ...event, recordingWarning: teams ? await recordAutomatically(token, event.joinUrl) : undefined };
}

/**
 * Grabación y transcripción automáticas en Teams (plan §12.24). Si falla, la entrevista queda igual:
 * el aviso pide grabar a mano al empezar.
 */
async function recordAutomatically(token: string, joinUrl: string | null): Promise<string | undefined> {
  if (!teamsTranscriptsEnabled()) return undefined;
  const manual = "Al empezar la reunión, dale a Grabar y transcribir en Teams.";
  if (!joinUrl) return `Outlook no devolvió el enlace de Teams, así que no se activó la grabación automática. ${manual}`;
  try {
    if (await enableAutoRecording(token, joinUrl)) return undefined;
    return `Teams no encontró la reunión para activar la grabación automática. ${manual}`;
  } catch (e) {
    console.error("[microsoft] grabación automática", e);
    return `No se pudo activar la grabación automática (${graphMessage(e)}). ${manual}`;
  }
}

/**
 * Correo de "entrevista agendada" a quien la agendó, desde su Outlook (plan §12.26). Sale al responder;
 * si falla, la cola reintenta. La entrevista ya quedó guardada: un fallo aquí no la deshace.
 */
async function queueConfirmation(interviewId: string): Promise<void> {
  if (!outlookMailEnabled()) return;
  try {
    const taskId = await enqueueOnce(createAdminClient(), "interview_confirm_email", { interview_id: interviewId }, interviewConfirmationKey(interviewId), 3);
    if (taskId) after(() => runTaskNow(taskId).then(() => undefined, (e) => console.error("[microsoft] confirmación", taskId, e)));
  } catch (e) {
    console.error("[microsoft] no se pudo encolar la confirmación", e);
  }
}

/** Encola la búsqueda de la transcripción y la intenta al responder; si aún no está, la cola reintenta. */
async function queueTranscript(interviewId: string): Promise<void> {
  if (!teamsTranscriptsEnabled()) return;
  try {
    const taskId = await enqueueOnce(createAdminClient(), "teams_transcript", { interview_id: interviewId }, `teams_transcript:${interviewId}:${new Date().toISOString().slice(0, 10)}`, 4);
    if (taskId) after(() => runTaskNow(taskId).then(() => undefined, (e) => console.error("[microsoft] transcripción", taskId, e)));
  } catch (e) {
    console.error("[microsoft] no se pudo encolar la transcripción", e);
  }
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha no válida");
const time = z.string().regex(/^\d{2}:\d{2}$/, "Hora no válida");
const url = z.string().trim().url("El enlace de la reunión no es válido").or(z.literal(""));
const mode = z.enum(INTERVIEW_MODES, "Elige Teams, Presencial o Llamada").default("teams");
const location = z.string().trim().max(300, "La dirección es muy larga (máximo 300 caracteres)");
const notes = z.string().trim().max(4000, "Las notas son muy largas (máximo 4000 caracteres)");

/** Notas internas de la entrevista (solo Prime, tabla interview_notes). Vacías = se borran. */
async function saveNotes(supabase: Supabase, interviewId: string, text: string, userId: string): Promise<string | null> {
  const { error } = text
    ? await supabase.from("interview_notes").upsert({ interview_id: interviewId, notes: text, updated_by: userId })
    : await supabase.from("interview_notes").delete().eq("interview_id", interviewId);
  return error?.message ?? null;
}

/**
 * WhatsApp al candidato en el momento de agendar o reagendar (plantilla confirmacion_entrevista_utility,
 * plan §12.21). El recordatorio del día anterior lo sigue mandando el barrido de las 8:00. La entrevista
 * ya quedó guardada: un fallo aquí no la deshace; la tarea queda en Configuración → Logs.
 */
async function confirmByWhatsApp(interview: { id: string; scheduled_at: string }) {
  await triggerWhatsApp("confirmación de entrevista", (admin) => enqueueInterviewConfirmation(admin, interview));
}

function done(applicationId: string): InterviewActionState {
  revalidatePath(`/candidatos/${applicationId}`);
  revalidatePath("/candidatos");
  revalidatePath("/entrevistas");
  revalidatePath("/tablero");
  return { ok: true };
}

const scheduleSchema = z.object({
  application_id: z.string().uuid(),
  type: z.enum(["prime", "client"]),
  date,
  time,
  duration_min: z.coerce.number().int().min(10, "Duración mínima de 10 minutos").max(240, "Duración máxima de 4 horas").default(30),
  meeting_url: url,
  interviewer_user_id: z.string().uuid().or(z.literal("")),
  client_interviewer_name: z.string().trim().max(120),
  advance: z.boolean(),
  notify_whatsapp: z.boolean(),
  notify_email: z.boolean(),
  platform: mode,
  location,
  notes,
});

/** Agendar una entrevista Prime o con cliente. Si se pide, mueve la postulación a la etapa de esa entrevista. */
export async function scheduleInterview(_prev: InterviewActionState, formData: FormData): Promise<InterviewActionState> {
  let session;
  try {
    session = await assertStaff();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK) return { error: MOCK_WRITE_ERROR };
  const parsed = scheduleSchema.safeParse({
    application_id: formData.get("application_id"),
    type: formData.get("type"),
    date: formData.get("date"),
    time: formData.get("time"),
    duration_min: formData.get("duration_min") || 30,
    meeting_url: formData.get("meeting_url") ?? "",
    interviewer_user_id: formData.get("interviewer_user_id") ?? "",
    client_interviewer_name: formData.get("client_interviewer_name") ?? "",
    advance: formData.get("advance") === "on",
    notify_whatsapp: formData.get("notify_whatsapp") === "on",
    notify_email: formData.get("notify_email") === "on",
    platform: formData.get("platform") || undefined,
    location: formData.get("location") ?? "",
    notes: formData.get("notes") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  const d = parsed.data;
  const scheduledAt = zonedToUtcIso(d.date, d.time);
  if (!scheduledAt) return { error: "Fecha u hora no válida" };
  const teams = d.platform === "teams";
  const place = d.platform === "in_person" ? d.location || null : null;
  if (d.platform === "in_person" && !place) return { error: "Escribe la dirección de la entrevista presencial." };

  const supabase = await createClient();
  const { data: application } = await supabase.from("applications").select("id, stage").eq("id", d.application_id).maybeSingle();
  if (!application) return { error: "Candidato no encontrado" };

  const interviewId = randomUUID();
  const interviewerId = d.type === "prime" ? d.interviewer_user_id || session.userId : null;

  // Outlook conectado: el evento lo crea el sistema, con Teams si es por Teams (un enlace pegado se ignora)
  let meetingUrl = teams ? d.meeting_url || null : null;
  let eventId: string | null = null;
  let token: string | null = null;
  let recordingWarning: string | undefined;
  try {
    token = await getAccessToken(session.userId);
    if (token) {
      const event = await createCalendarEvent(supabase, token, {
        id: interviewId,
        application_id: application.id,
        type: d.type,
        scheduled_at: scheduledAt,
        duration_min: d.duration_min,
        interviewer_user_id: interviewerId,
        owner_id: session.userId,
        platform: d.platform,
        location: place,
        invite_candidate: d.notify_email,
      });
      eventId = event.eventId;
      meetingUrl = event.joinUrl;
      recordingWarning = event.recordingWarning;
    }
  } catch (e) {
    return { error: `No se pudo crear la entrevista en Outlook: ${graphMessage(e)} Si sigue fallando, desconecta Outlook en Mi cuenta y agenda pegando el enlace de Teams.` };
  }
  // Sin Outlook, sin enlace el candidato no puede entrar y el recordatorio de WhatsApp no tiene qué mandarle.
  if (teams && !meetingUrl && !eventId) return { error: "Pega el enlace de Teams de la reunión (o conecta tu Outlook en Mi cuenta para que se genere solo)." };
  // Con Outlook, el evento ya existe: se guarda igual y se avisa. El recordatorio vuelve a pedir el enlace al evento.
  if (teams && !meetingUrl && token) {
    const allowed = await teamsAllowedInCalendar(token);
    const why =
      allowed === false
        ? "Tu calendario de Outlook no tiene Teams habilitado (revisa con sistemas que tu licencia incluya Teams)."
        : "Teams tardó en generar la reunión.";
    recordingWarning = `La entrevista quedó en tu Outlook, pero sin enlace de Teams. ${why} Abre el evento en Outlook, actívale "Reunión de Teams" y pega el enlace en Reagendar (misma fecha y hora).`;
  }

  const { error } = await supabase.from("interviews").insert({
    id: interviewId,
    application_id: application.id,
    type: d.type,
    status: "scheduled",
    scheduled_at: scheduledAt,
    duration_min: d.duration_min,
    platform: d.platform,
    location: place,
    meeting_url: meetingUrl,
    calendar_event_id: eventId,
    calendar_owner_id: session.userId,
    interviewer_user_id: interviewerId,
    client_interviewer_name: d.type === "client" ? d.client_interviewer_name || null : null,
  });
  if (error) {
    // que no quede un evento huérfano en el calendario
    if (token && eventId) await cancelEvent(token, eventId, "Se canceló al agendar.").catch(() => undefined);
    return { error: error.message };
  }
  if (d.notes) {
    const notesError = await saveNotes(supabase, interviewId, d.notes, session.userId);
    if (notesError) recordingWarning = [recordingWarning, `La entrevista quedó agendada, pero no se guardaron las notas: ${notesError}`].filter(Boolean).join(" ");
  }
  // "Avisar por WhatsApp" desmarcada (ya le confirmó por su cuenta): el recordatorio del día anterior sale igual.
  if (d.notify_whatsapp) await confirmByWhatsApp({ id: interviewId, scheduled_at: scheduledAt });
  // Solo con Outlook conectado: el correo sale de su buzón
  if (eventId) await queueConfirmation(interviewId);

  const target = d.type === "prime" ? "prime_interview" : "client_interview";
  const open = application.stage !== "discarded" && application.stage !== "hired";
  if (d.advance && open && STAGES.indexOf(application.stage) < STAGES.indexOf(target)) {
    const { error: stageError } = await supabase.rpc("set_application_stage", { p_application_id: application.id, p_to_stage: target, p_reason: "Entrevista agendada" });
    if (stageError) return { error: `La entrevista quedó agendada, pero no se pudo mover de etapa: ${stageError.message}` };
  }
  return { ...done(application.id), warning: recordingWarning };
}

const rescheduleSchema = z.object({ application_id: z.string().uuid(), interview_id: z.string().uuid(), date, time, meeting_url: url, location, notify_whatsapp: z.boolean() });

/** Reagendar: nueva fecha y hora (y enlace, si cambió). La entrevista vuelve a "Agendada". */
export async function rescheduleInterview(_prev: InterviewActionState, formData: FormData): Promise<InterviewActionState> {
  try {
    await assertStaff();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK) return { error: MOCK_WRITE_ERROR };
  const parsed = rescheduleSchema.safeParse({
    application_id: formData.get("application_id"),
    interview_id: formData.get("interview_id"),
    date: formData.get("date"),
    time: formData.get("time"),
    meeting_url: formData.get("meeting_url") ?? "",
    location: formData.get("location") ?? "",
    notify_whatsapp: formData.get("notify_whatsapp") === "on",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  const d = parsed.data;
  const scheduledAt = zonedToUtcIso(d.date, d.time);
  if (!scheduledAt) return { error: "Fecha u hora no válida" };

  const supabase = await createClient();
  const { data: found } = await supabase
    .from("interviews")
    .select("id, application_id, type, status, duration_min, meeting_url, calendar_event_id, calendar_owner_id, interviewer_user_id, platform, location")
    .eq("id", d.interview_id)
    .maybeSingle();
  if (!found) return { error: "Entrevista no encontrada" };
  const teams = found.platform !== "in_person" && found.platform !== "phone";
  // Presencial: la dirección se puede corregir al reagendar (y va en el evento y la invitación).
  const place = found.platform === "in_person" ? d.location || found.location : null;
  if (found.platform === "in_person" && !place) return { error: "Escribe la dirección de la entrevista presencial." };
  const current = { ...found, location: place };

  // Mover el evento en el Outlook de quien la agendó; si se había cancelado (Outlook lo borra), se crea otro
  let calendar: { calendar_event_id?: string; meeting_url?: string } = {};
  let warning: string | undefined;
  const ownerId = current.calendar_owner_id;
  if (current.calendar_event_id && ownerId) {
    try {
      const token = await getAccessToken(ownerId);
      if (!token) {
        warning = "La fecha quedó guardada, pero el Outlook de quien agendó ya no está conectado: mueve el evento a mano en su calendario.";
      } else {
        const recreate = async () => {
          const event = await createCalendarEvent(supabase, token, {
            id: randomUUID(),
            application_id: current.application_id,
            type: current.type,
            scheduled_at: scheduledAt,
            duration_min: current.duration_min,
            interviewer_user_id: current.interviewer_user_id,
            owner_id: ownerId,
            platform: current.platform,
            location: place,
          });
          calendar = { calendar_event_id: event.eventId, ...(event.joinUrl ? { meeting_url: event.joinUrl } : {}) };
          warning = event.recordingWarning;
          // La invitación nueva sale sin el enlace en el cuerpo (Teams lo genera después de crear el evento):
          // se reescribe el cuerpo con el enlace para que el correo que reciben los invitados lo traiga.
          const joinUrl = teams ? event.joinUrl ?? (d.meeting_url || null) : null;
          if (joinUrl) {
            const details = await eventDetails(supabase, { ...current, owner_id: ownerId });
            await moveEvent(token, event.eventId, scheduledAt, current.duration_min, details.bodyHtml(joinUrl)).catch((e) =>
              console.error("[microsoft] enlace en el cuerpo del evento", e),
            );
          }
        };
        if (current.status === "cancelled") await recreate();
        else {
          const eventId = current.calendar_event_id;
          const move = async () => {
            // La actualización a los invitados lleva el enlace de Teams en el cuerpo (si no, puede llegar sin él).
            // Orden: el guardado, el que tenga el evento en Outlook y, si el evento se quedó sin Teams, el pegado aquí.
            const joinUrl = teams ? (current.meeting_url ?? (await getEventJoinUrl(token, eventId)) ?? (d.meeting_url || null)) : null;
            const details = await eventDetails(supabase, { ...current, owner_id: ownerId });
            await moveEvent(token, eventId, scheduledAt, current.duration_min, details.bodyHtml(joinUrl), place);
            if (joinUrl && !current.meeting_url) calendar = { meeting_url: joinUrl };
          };
          await move().catch((e) => {
            if (e instanceof MicrosoftGraphError && e.status === 404) return recreate();
            throw e;
          });
        }
      }
    } catch (e) {
      return { error: `No se pudo mover el evento en Outlook: ${graphMessage(e)}` };
    }
  }

  const { data, error } = await supabase
    .from("interviews")
    // El enlace pegado vale si no hay evento de Outlook o si el evento se quedó sin enlace; el de Outlook (calendar) manda.
    .update({
      scheduled_at: scheduledAt,
      status: "scheduled",
      // la hora que propuso el candidato ya se atendió (plan §12.34)
      proposed_start_at: null,
      proposed_end_at: null,
      ...(teams && d.meeting_url && (!current.calendar_event_id || !current.meeting_url) ? { meeting_url: d.meeting_url } : {}),
      ...(place ? { location: place } : {}),
      ...calendar,
    })
    .eq("id", d.interview_id)
    .select("id")
    .maybeSingle();
  if (error) return { error: error.message };
  if (!data) return { error: "Entrevista no encontrada" };
  if (d.notify_whatsapp) await confirmByWhatsApp({ id: d.interview_id, scheduled_at: scheduledAt });
  return { ...done(d.application_id), warning };
}

const closeSchema = z.object({
  application_id: z.string().uuid(),
  interview_id: z.string().uuid(),
  status: z.enum(["confirmed", "completed", "no_show", "cancelled"]),
  summary: z.string().trim().max(4000),
  score: z.coerce.number().int().min(0, "La calificación va de 0 a 100").max(100, "La calificación va de 0 a 100").or(z.literal("")),
});

/** Confirmar, cancelar, marcar que no se presentó, o cerrar como realizada con notas y calificación del entrevistador. */
export async function setInterviewStatus(_prev: InterviewActionState, formData: FormData): Promise<InterviewActionState> {
  try {
    await assertStaff();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK) return { error: MOCK_WRITE_ERROR };
  const parsed = closeSchema.safeParse({
    application_id: formData.get("application_id"),
    interview_id: formData.get("interview_id"),
    status: formData.get("status"),
    summary: formData.get("summary") ?? "",
    score: formData.get("score") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  const d = parsed.data;

  const supabase = await createClient();

  // Cancelar en Outlook (Exchange avisa a los invitados). Si falla, la entrevista se cancela igual aquí.
  let warning: string | undefined;
  if (d.status === "cancelled") {
    const { data: current } = await supabase.from("interviews").select("calendar_event_id, calendar_owner_id").eq("id", d.interview_id).maybeSingle();
    if (current?.calendar_event_id && current.calendar_owner_id) {
      try {
        const token = await getAccessToken(current.calendar_owner_id);
        if (token) await cancelEvent(token, current.calendar_event_id, "La entrevista se canceló.");
        else warning = "Cancelada aquí, pero el Outlook de quien agendó ya no está conectado: borra el evento a mano.";
      } catch (e) {
        if (!(e instanceof MicrosoftGraphError && e.status === 404)) warning = `Cancelada aquí, pero no en Outlook: ${graphMessage(e)}`;
      }
    }
  }

  const notes = d.status === "completed" ? { summary: d.summary || null, score: d.score === "" ? null : d.score } : {};
  const { data, error } = await supabase.from("interviews").update({ status: d.status, ...notes }).eq("id", d.interview_id).select("id, platform").maybeSingle();
  if (error) return { error: error.message };
  if (!data) return { error: "Entrevista no encontrada" };
  // Solo las de Teams tienen grabación que traer
  if (d.status === "completed" && data.platform === "teams") await queueTranscript(d.interview_id);
  return { ...done(d.application_id), warning };
}

const proposalSchema = z.object({ application_id: z.string().uuid(), interview_id: z.string().uuid() });

/** "Descartar" la hora que propuso el candidato en Outlook (plan §12.34). La entrevista sigue igual. */
export async function dismissProposedTime(_prev: InterviewActionState, formData: FormData): Promise<InterviewActionState> {
  try {
    await assertStaff();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK) return { error: MOCK_WRITE_ERROR };
  const parsed = proposalSchema.safeParse({ application_id: formData.get("application_id"), interview_id: formData.get("interview_id") });
  if (!parsed.success) return { error: "Datos no válidos" };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("interviews")
    .update({ proposed_start_at: null, proposed_end_at: null })
    .eq("id", parsed.data.interview_id)
    .eq("application_id", parsed.data.application_id)
    .select("id")
    .maybeSingle();
  if (error) return { error: error.message };
  if (!data) return { error: "Entrevista no encontrada" };
  return done(parsed.data.application_id);
}

const notesSchema = z.object({ application_id: z.string().uuid(), interview_id: z.string().uuid(), notes });

/** Notas internas de la entrevista (solo Prime). RLS decide quién: admin o quien ve la postulación. */
export async function saveInterviewNotes(_prev: InterviewActionState, formData: FormData): Promise<InterviewActionState> {
  let session;
  try {
    session = await assertStaff();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK) return { error: MOCK_WRITE_ERROR };
  const parsed = notesSchema.safeParse({ application_id: formData.get("application_id"), interview_id: formData.get("interview_id"), notes: formData.get("notes") ?? "" });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  const d = parsed.data;

  const supabase = await createClient();
  const { data: iv } = await supabase.from("interviews").select("id").eq("id", d.interview_id).eq("application_id", d.application_id).maybeSingle();
  if (!iv) return { error: "Entrevista no encontrada" };
  const error = await saveNotes(supabase, iv.id, d.notes, session.userId);
  if (error) return { error };
  revalidatePath(`/candidatos/${d.application_id}`);
  return { ok: true };
}

const transcriptSchema = z.object({ application_id: z.string().uuid(), interview_id: z.string().uuid() });

/** Botón "Traer transcripción de Teams" de la ficha. La entrevista se lee con la sesión (RLS decide). */
export async function fetchTranscriptNow(_prev: InterviewActionState, formData: FormData): Promise<InterviewActionState> {
  try {
    await assertStaff();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK) return { error: MOCK_WRITE_ERROR };
  const parsed = transcriptSchema.safeParse({ application_id: formData.get("application_id"), interview_id: formData.get("interview_id") });
  if (!parsed.success) return { error: "Datos no válidos" };
  const d = parsed.data;

  const supabase = await createClient();
  const { data: iv } = await supabase.from("interviews").select("id").eq("id", d.interview_id).eq("application_id", d.application_id).maybeSingle();
  if (!iv) return { error: "Entrevista no encontrada" };

  // Service role solo después de que RLS confirmó que el usuario ve esta entrevista.
  const result = await fetchInterviewTranscript(createAdminClient(), iv.id);
  if (!result.ok) return { error: result.error };
  return done(d.application_id);
}
