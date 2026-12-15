import "server-only";
import { createHash } from "node:crypto";
import type { createAdminClient } from "@/lib/supabase/admin";
import { cancelEvent, getAccessToken, getEventAttendees, graphUtcToIso, MicrosoftGraphError } from "@/lib/integrations/microsoft-graph";
import { emailEnabled, emailStatus, EmailError, sendEmail } from "@/lib/email/send";
import { fmtDateTime } from "@/lib/format";
import { INTERVIEW_TYPE_LABELS } from "@/lib/labels";
import { enqueueOnce } from "@/lib/whatsapp/system-send";

// Respuesta del candidato a la invitación de Outlook (plan §12.34). Graph avisa al webhook
// (/api/webhooks/microsoft) cuando cambia un evento del calendario del reclutador; aquí se lee la
// respuesta del candidato en el evento y se procesa una sola vez (por la hora de su respuesta):
//
// - aceptó → la entrevista pasa a Confirmada y aviso en la campana;
// - rechazó → Cancelada, se cancela el evento en Outlook, aviso y correo al reclutador;
// - propuso otra hora (con "tal vez" o "rechazar") → se guarda la hora propuesta, aviso y correo; la
//   ficha ofrece "Reagendar a esa hora". La entrevista sigue agendada hasta que el reclutador decida.
//
// Corre con service role desde la cola. Solo entrevistas agendadas o confirmadas, con evento de Outlook
// y con correo del candidato (si no tiene correo no recibió la invitación).

type Admin = ReturnType<typeof createAdminClient>;
type Outcome = { ok: true; detail?: string } | { ok: false; error: string; retry: boolean };
export type ResponseEmailKind = "declined" | "proposed";

const ACTIVE = ["scheduled", "confirmed"] as const;
const appUrl = () => process.env.NEXT_PUBLIC_APP_URL ?? "https://app.primehrinnovation.com.mx";
const short = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);
const iso = (value: string | null | undefined) => (value ? new Date(value).toISOString() : null);
const sameMinute = (a: string | null, b: string | null) => !!a && !!b && Math.abs(new Date(a).getTime() - new Date(b).getTime()) < 60_000;

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Llave para la cola: una revisión pendiente por entrevista (los avisos de Graph llegan en ráfaga). */
export function responseCheckKey(interviewId: string): string {
  return `interview_response:${interviewId}`;
}

/** Encola la revisión de la respuesta. Devuelve el id de la tarea (la pendiente si ya había una). */
export async function enqueueResponseCheck(admin: Admin, interviewId: string): Promise<string> {
  const { data, error } = await admin.rpc("enqueue_task", { p_type: "interview_response", p_payload: { interview_id: interviewId }, p_dedupe_key: responseCheckKey(interviewId) });
  if (error || !data) throw new Error(`No se pudo encolar interview_response: ${error?.message ?? "sin id"}`);
  return data;
}

const MAPPED = { accepted: "accepted", tentativelyAccepted: "tentative", declined: "declined" } as const;

export async function processInterviewResponse(admin: Admin, interviewId: string): Promise<Outcome> {
  const { data: iv, error } = await admin
    .from("interviews")
    .select(
      "id, type, status, scheduled_at, calendar_event_id, calendar_owner_id, candidate_response, candidate_response_at, applications(id, candidates!applications_candidate_id_fkey(full_name, email))",
    )
    .eq("id", interviewId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message, retry: true };
  if (!iv) return { ok: true, detail: "La entrevista ya no existe" };
  if (!(ACTIVE as readonly string[]).includes(iv.status)) return { ok: true, detail: `Sin revisar: la entrevista está en ${iv.status}` };
  if (!iv.calendar_event_id || !iv.calendar_owner_id) return { ok: true, detail: "Sin evento de Outlook" };
  const candidate = iv.applications?.candidates;
  const email = candidate?.email?.trim().toLowerCase();
  if (!email) return { ok: true, detail: "El candidato no tiene correo: no recibió la invitación" };

  let event: Awaited<ReturnType<typeof getEventAttendees>>;
  let token: string;
  try {
    const t = await getAccessToken(iv.calendar_owner_id);
    if (!t) return { ok: true, detail: "Quien agendó ya no tiene Outlook conectado" };
    token = t;
    event = await getEventAttendees(token, iv.calendar_event_id);
  } catch (e) {
    if (e instanceof MicrosoftGraphError) return { ok: false, error: e.message, retry: e.status !== 401 && e.status !== 403 };
    return { ok: false, error: e instanceof Error ? e.message : String(e), retry: true };
  }
  if (!event) return { ok: true, detail: "El evento ya no existe en Outlook" };

  const attendee = event.attendees.find((a) => a.emailAddress.address?.trim().toLowerCase() === email);
  if (!attendee) return { ok: true, detail: "El candidato no está entre los invitados del evento" };
  const raw = attendee.status?.response ?? null;
  const mapped = raw && raw in MAPPED ? MAPPED[raw as keyof typeof MAPPED] : null;
  if (!mapped) return { ok: true, detail: `Sin respuesta del candidato (${raw ?? "none"})` };
  // Graph pone 0001-01-01 cuando no hay hora de respuesta
  const respondedAt = attendee.status?.time && !attendee.status.time.startsWith("0001") ? iso(attendee.status.time) : null;
  if (mapped === iv.candidate_response && respondedAt === iso(iv.candidate_response_at)) return { ok: true, detail: "Sin cambios" };

  let proposedStart = graphUtcToIso(attendee.proposedNewTime?.start);
  let proposedEnd = graphUtcToIso(attendee.proposedNewTime?.end);
  if (sameMinute(proposedStart, iv.scheduled_at)) proposedStart = proposedEnd = null;

  const outcome = proposedStart ? "proposed" : mapped === "declined" ? "declined" : mapped === "accepted" ? "accepted" : "tentative";
  const nextStatus = outcome === "declined" ? "cancelled" : outcome === "accepted" && iv.status === "scheduled" ? "confirmed" : null;

  // Solo si nadie la procesó entre tanto (dos avisos de Graph casi juntos)
  let update = admin
    .from("interviews")
    .update({
      candidate_response: mapped,
      candidate_response_at: respondedAt,
      proposed_start_at: proposedStart,
      proposed_end_at: proposedEnd,
      ...(nextStatus ? { status: nextStatus } : {}),
    })
    .eq("id", iv.id)
    .in("status", [...ACTIVE]);
  update = iv.candidate_response_at ? update.eq("candidate_response_at", iv.candidate_response_at) : update.is("candidate_response_at", null);
  const { data: saved, error: saveError } = await update.select("id");
  if (saveError) return { ok: false, error: saveError.message, retry: true };
  if (!saved?.length) return { ok: true, detail: "Ya se había procesado" };

  const name = candidate?.full_name ?? "El candidato";
  const when = fmtDateTime(iv.scheduled_at);
  const notes: string[] = [];

  if (outcome === "declined") {
    // El evento queda cancelado también en Outlook: el calendario del reclutador no se queda con una
    // entrevista que no va a pasar, y Reagendar crea un evento nuevo.
    try {
      await cancelEvent(token, iv.calendar_event_id, "Recibimos tu respuesta: no podrás asistir. Si quieres buscar otra fecha, responde a este correo.");
    } catch (e) {
      if (!(e instanceof MicrosoftGraphError && e.status === 404)) notes.push(`no se canceló en Outlook: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const bell =
    outcome === "proposed"
      ? { kind: "interview_proposed" as const, title: `${name} propone otra hora`, body: `Propone ${fmtDateTime(proposedStart)} en lugar de ${when}. Reagenda desde la ficha.` }
      : outcome === "declined"
        ? { kind: "interview_declined" as const, title: `${name} no asistirá a la entrevista`, body: `Rechazó la invitación de Outlook del ${when}. La entrevista quedó cancelada.` }
        : outcome === "accepted"
          ? { kind: "interview_accepted" as const, title: `${name} confirmó la entrevista`, body: `Aceptó la invitación de Outlook del ${when}.` }
          : null;
  if (bell) {
    const { error: notifyError } = await admin.rpc("notify_interview_response", { p_interview_id: iv.id, p_kind: bell.kind, p_title: bell.title, p_body: bell.body });
    if (notifyError) notes.push(`sin aviso en la campana: ${notifyError.message}`);
  }

  if (outcome === "proposed" || outcome === "declined") {
    try {
      const taskId = await enqueueOnce(admin, "interview_response_email", { interview_id: iv.id, kind: outcome }, `interview_response_email:${iv.id}:${outcome}:${short(respondedAt ?? new Date().toISOString())}`, 3);
      if (taskId) {
        // Import dinámico: run.ts importa los handlers, que importan este archivo.
        const { runTaskNow } = await import("@/lib/queue/run");
        await runTaskNow(taskId);
      }
    } catch (e) {
      notes.push(`no se encoló el correo: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return { ok: true, detail: [`${outcome}${nextStatus ? ` → ${nextStatus}` : ""}`, ...notes].join(" · ") };
}

/** Correo al responsable y a quien agendó: el candidato rechazó o propuso otra hora. Sale de reportes@. */
export async function sendInterviewResponseEmail(admin: Admin, interviewId: string, kind: ResponseEmailKind): Promise<Outcome> {
  if (!emailEnabled()) return { ok: false, error: `El correo no está configurado: ${emailStatus().detail}. El aviso quedó en la campana.`, retry: false };
  const { data: iv, error } = await admin
    .from("interviews")
    .select(
      "id, type, status, scheduled_at, proposed_start_at, calendar_owner_id, applications(id, assigned_recruiter_id, candidates!applications_candidate_id_fkey(full_name, phone_e164), job_profiles(title, clients(name)))",
    )
    .eq("id", interviewId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message, retry: true };
  if (!iv) return { ok: true, detail: "La entrevista ya no existe" };
  if (kind === "proposed" && !iv.proposed_start_at) return { ok: true, detail: "No se mandó: ya se reagendó o se descartó la propuesta" };

  const app = iv.applications;
  const ids = [...new Set([app?.assigned_recruiter_id, iv.calendar_owner_id].filter((x): x is string => !!x))];
  if (!ids.length) return { ok: true, detail: "Sin responsable ni quien agendó: solo aviso en la campana" };
  const { data: users, error: usersError } = await admin.from("users").select("email").in("id", ids).eq("is_active", true);
  if (usersError) return { ok: false, error: usersError.message, retry: true };
  const to = [...new Set((users ?? []).map((u) => u.email).filter((e): e is string => !!e))];
  if (!to.length) return { ok: true, detail: "Los destinatarios no tienen correo" };

  const name = app?.candidates?.full_name ?? "El candidato";
  const title = app?.job_profiles?.title ?? "Vacante";
  const client = app?.job_profiles?.clients?.name;
  const vacancy = client ? `${title} · ${client}` : title;
  const kindLabel = INTERVIEW_TYPE_LABELS[iv.type].toLowerCase();
  const when = fmtDateTime(iv.scheduled_at);
  const link = app?.id ? `${appUrl()}/candidatos/${app.id}?tab=entrevista` : null;

  const subject = kind === "proposed" ? `Propone otra hora: ${name} · ${vacancy}` : `No asistirá: ${name} · ${when}`;
  const lead =
    kind === "proposed"
      ? `<p><b>${escapeHtml(name)}</b> no puede a la hora de su ${kindLabel} (${escapeHtml(when)}) y propone:</p>` +
        `<p style="font-size:18px"><b>${escapeHtml(fmtDateTime(iv.proposed_start_at))}</b></p>` +
        `<p>La entrevista sigue agendada a la hora original. En la ficha, pestaña Entrevista, está el botón <b>Reagendar a esa hora</b>.</p>`
      : `<p><b>${escapeHtml(name)}</b> rechazó la invitación de Outlook a su ${kindLabel} del <b>${escapeHtml(when)}</b>.</p>` +
        `<p>La entrevista quedó <b>cancelada</b> en la app y en tu calendario. Si quieres buscar otra fecha, usa Reagendar en la ficha.</p>`;
  const html =
    lead +
    `<p style="color:#525252">Vacante: ${escapeHtml(vacancy)}</p>` +
    (link ? `<p><a href="${link}">Abrir la ficha del candidato</a></p>` : "") +
    `<p style="color:#525252;font-size:12px">Correo automático de Prime HR Innovation.</p>`;

  try {
    await sendEmail({ to, subject, html });
    return { ok: true, detail: `enviado a ${to.join(", ")}` };
  } catch (e) {
    if (e instanceof EmailError) return { ok: false, error: e.message, retry: !e.permanent };
    return { ok: false, error: e instanceof Error ? e.message : String(e), retry: true };
  }
}

/**
 * Respaldo del webhook (barrido diario): revisa las entrevistas próximas con evento de Outlook por si
 * Graph no avisó (suscripción vencida, aviso perdido). Corre en la misma tarea, con límite de tiempo.
 */
export async function sweepInterviewResponses(admin: Admin, budgetMs = 25_000): Promise<{ checked: number; changed: number; failed: number; pending: number }> {
  const started = Date.now();
  const { data, error } = await admin
    .from("interviews")
    .select("id")
    .in("status", [...ACTIVE])
    .not("calendar_event_id", "is", null)
    .gte("scheduled_at", new Date(Date.now() - 12 * 36e5).toISOString())
    .order("scheduled_at")
    .limit(200);
  if (error) throw error;
  const ids = (data ?? []).map((r) => r.id);
  let checked = 0;
  let changed = 0;
  let failed = 0;
  for (const id of ids) {
    if (Date.now() - started > budgetMs) break;
    const r = await processInterviewResponse(admin, id);
    checked++;
    if (!r.ok) failed++;
    else if (r.detail && /^(accepted|declined|proposed|tentative)/.test(r.detail)) changed++;
  }
  return { checked, changed, failed, pending: ids.length - checked };
}
