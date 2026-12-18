"use client";

import { useActionState, useState } from "react";
import { CalendarPlus, MapPin, Phone, Video } from "lucide-react";
import { dismissProposedTime, fetchTranscriptNow, rescheduleInterview, saveInterviewNotes, scheduleInterview, setInterviewStatus } from "@/actions/interviews";
import { alertErrorClass, buttonPrimaryClass, inputClass, labelClass } from "@/components/ui/form";
import type { Enums } from "@/lib/db/types";
import { INTERVIEW_MODES, PLATFORM_LABELS, type InterviewMode } from "@/lib/labels";

const MODE_ICON = { teams: Video, in_person: MapPin, phone: Phone } as const;

/** Teams, Presencial o Llamada: botones de una sola opción; el valor viaja en el input oculto "platform". */
function ModePicker({ value, onChange }: { value: InterviewMode; onChange: (m: InterviewMode) => void }) {
  return (
    <div className="sm:col-span-2 lg:col-span-4">
      <span className="text-sm font-medium text-ink">Modalidad</span>
      <input type="hidden" name="platform" value={value} />
      <div role="radiogroup" aria-label="Modalidad" className="mt-1.5 flex flex-wrap gap-2">
        {INTERVIEW_MODES.map((m) => {
          const Icon = MODE_ICON[m];
          const on = m === value;
          return (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onChange(m)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition ${on ? "border-forest bg-mint text-forest" : "border-line bg-surface text-ink hover:bg-canvas"}`}
            >
              <Icon className="h-4 w-4" aria-hidden />
              {PLATFORM_LABELS[m]}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const checkClass = "h-4 w-4 rounded border-line accent-forest";

/**
 * Avisos al candidato (plan §12.21): WhatsApp de confirmación en el momento y, con Outlook conectado,
 * la invitación del evento por correo. `email` = null: no se muestra (reagendar sigue al evento como está).
 */
function NotifyOptions({ email, className = "" }: { email: "on" | "no_outlook" | null; className?: string }) {
  return (
    <fieldset className={`flex flex-wrap gap-x-6 gap-y-2 text-sm text-ink ${className}`}>
      <legend className="sr-only">Avisos al candidato</legend>
      <label className="flex items-center gap-2">
        <input name="notify_whatsapp" type="checkbox" defaultChecked className={checkClass} />
        Avisar por WhatsApp de la entrevista
      </label>
      {email === "on" && (
        <label className="flex items-center gap-2">
          <input name="notify_email" type="checkbox" defaultChecked className={checkClass} />
          Avisar por email de la entrevista
        </label>
      )}
      {email === "no_outlook" && (
        <label className="flex items-center gap-2 text-ink-faint" title="Conecta tu Outlook en Mi cuenta para mandar la invitación por correo">
          <input type="checkbox" disabled className={checkClass} />
          Avisar por email (conecta tu Outlook)
        </label>
      )}
      <span className="w-full text-xs text-ink-faint">El recordatorio por WhatsApp del día anterior sale siempre.</span>
    </fieldset>
  );
}

const NOTES_PLACEHOLDER = "Solo las ve el equipo de Prime: qué preguntar, qué revisar, acuerdos con el cliente.";

export type StaffOption = { id: string; full_name: string };

const smallButton = "rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition hover:bg-canvas disabled:opacity-60";

/**
 * Agendar entrevista Prime o con cliente, por Teams, presencial o por llamada. Con Outlook conectado (Mi
 * cuenta) el evento lo crea el sistema (con Teams solo si es por Teams); sin Outlook, el enlace de Teams se pega a mano.
 */
export function ScheduleInterviewForm({ applicationId, staff, currentUserId, defaultType, open = false, outlookConnected }: { applicationId: string; staff: StaffOption[]; currentUserId: string; defaultType: Enums<"interview_type">; open?: boolean; outlookConnected: boolean }) {
  const [state, action, pending] = useActionState(scheduleInterview, undefined);
  const [type, setType] = useState<Enums<"interview_type">>(defaultType);
  const [mode, setMode] = useState<InterviewMode>("teams");

  return (
    <details open={open} className="rounded-card border border-line bg-surface shadow-sm">
      <summary className="flex cursor-pointer items-center gap-2 px-5 py-4 text-sm font-semibold text-forest">
        <CalendarPlus className="h-4 w-4" /> Agendar entrevista
      </summary>
      <form action={action} className="grid gap-4 border-t border-line px-5 py-4 sm:grid-cols-2 lg:grid-cols-4">
        <input type="hidden" name="application_id" value={applicationId} />
        <ModePicker value={mode} onChange={setMode} />
        <label className={labelClass}>
          Tipo
          <select name="type" value={type} onChange={(e) => setType(e.target.value as Enums<"interview_type">)} className={inputClass}>
            <option value="prime">Entrevista Prime</option>
            <option value="client">Entrevista con cliente</option>
          </select>
        </label>
        <label className={labelClass}>
          Fecha
          <input name="date" type="date" required className={inputClass} />
        </label>
        <label className={labelClass}>
          Hora
          <input name="time" type="time" required step={300} className={inputClass} />
        </label>
        <label className={labelClass}>
          Duración (min)
          <input name="duration_min" type="number" min={10} max={240} step={5} defaultValue={30} className={inputClass} />
        </label>
        {mode === "in_person" ? (
          <label className={`${labelClass} sm:col-span-2 lg:col-span-3`}>
            Dirección
            <input name="location" type="text" required maxLength={300} placeholder="Calle, número, colonia, ciudad (y piso u oficina)" className={inputClass} />
            <span className="mt-1 block text-xs font-normal text-ink-faint">
              {outlookConnected ? "Se crea en tu Outlook sin Teams, con esta dirección, y se invita al candidato (si tiene correo)." : "La dirección le llega al candidato por WhatsApp."}
            </span>
          </label>
        ) : mode === "phone" ? (
          <p className="rounded-lg bg-mint px-3 py-2 text-sm text-forest sm:col-span-2 lg:col-span-3">
            Se le avisa al candidato que le llamarán a su teléfono a esa hora.{outlookConnected ? " Queda en tu Outlook sin Teams." : ""}
          </p>
        ) : outlookConnected ? (
          <p className="rounded-lg bg-mint px-3 py-2 text-sm text-forest sm:col-span-2 lg:col-span-3">
            Se crea en tu Outlook con enlace de Teams y se invita al candidato (si tiene correo). Teams la graba y transcribe, y la transcripción llega a esta ficha.
          </p>
        ) : (
          <label className={`${labelClass} sm:col-span-2 lg:col-span-3`}>
            Enlace de Teams
            <input name="meeting_url" type="url" required placeholder="https://teams.microsoft.com/…" className={inputClass} />
            <span className="mt-1 block text-xs font-normal text-ink-faint">
              Conecta tu Outlook en{" "}
              <a href="/mi-cuenta" className="font-medium text-forest hover:underline">
                Mi cuenta
              </a>{" "}
              y el evento, el enlace y la grabación de Teams salen solos.
            </span>
          </label>
        )}
        {type === "prime" ? (
          <label className={labelClass}>
            Entrevistador
            <select name="interviewer_user_id" defaultValue={staff.some((s) => s.id === currentUserId) ? currentUserId : ""} className={inputClass}>
              <option value="">Yo</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.full_name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className={labelClass}>
            Quién entrevista (cliente)
            <input name="client_interviewer_name" type="text" maxLength={120} placeholder="Nombre y puesto" className={inputClass} />
          </label>
        )}
        <label className={`${labelClass} sm:col-span-2 lg:col-span-4`}>
          Notas internas <span className="font-normal text-ink-faint">(opcional)</span>
          <textarea name="notes" rows={2} maxLength={4000} placeholder={NOTES_PLACEHOLDER} className={inputClass} />
        </label>
        <label className="flex items-center gap-2 text-sm text-ink sm:col-span-2 lg:col-span-3">
          <input name="advance" type="checkbox" defaultChecked className="h-4 w-4 rounded border-line accent-forest" />
          Mover al candidato a la etapa {type === "prime" ? "Entrevista Prime" : "Entrevista con cliente"} si va antes
        </label>
        <NotifyOptions email={outlookConnected ? "on" : "no_outlook"} className="sm:col-span-2 lg:col-span-4" />
        <div className="flex items-end justify-end">
          <button type="submit" disabled={pending} className={`${buttonPrimaryClass} mt-0 w-auto`}>
            {pending ? "Agendando…" : "Agendar"}
          </button>
        </div>
        {state?.error && (
          <p role="alert" className={`${alertErrorClass} sm:col-span-2 lg:col-span-4`}>
            {state.error}
          </p>
        )}
        {state?.warning && (
          <p role="status" className="rounded-lg bg-amber-soft px-3 py-2 text-sm text-amber sm:col-span-2 lg:col-span-4">
            {state.warning}
          </p>
        )}
      </form>
    </details>
  );
}

/**
 * El candidato propuso otra hora en la invitación de Outlook (plan §12.34). Un clic reagenda a esa hora
 * (mueve el evento y Outlook le manda la actualización); "Descartar" la quita y la entrevista sigue igual.
 */
export function ProposedTime({
  applicationId,
  interviewId,
  label,
  date,
  time,
  location,
}: {
  applicationId: string;
  interviewId: string;
  label: string;
  date: string;
  time: string;
  location: string | null;
}) {
  const [reState, reAction, rePending] = useActionState(rescheduleInterview, undefined);
  const [diState, diAction, diPending] = useActionState(dismissProposedTime, undefined);
  const error = reState?.error ?? diState?.error;
  return (
    <div className="mt-4 rounded-lg border border-amber/40 bg-amber-soft px-3 py-2.5">
      <p className="text-sm text-ink">
        El candidato propone otra hora: <b>{label}</b>
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <form action={reAction}>
          <input type="hidden" name="application_id" value={applicationId} />
          <input type="hidden" name="interview_id" value={interviewId} />
          <input type="hidden" name="date" value={date} />
          <input type="hidden" name="time" value={time} />
          <input type="hidden" name="meeting_url" value="" />
          <input type="hidden" name="location" value={location ?? ""} />
          <input type="hidden" name="notify_whatsapp" value="on" />
          <button type="submit" disabled={rePending || diPending} className={buttonPrimaryClass}>
            {rePending ? "Reagendando…" : "Reagendar a esa hora"}
          </button>
        </form>
        <form action={diAction}>
          <input type="hidden" name="application_id" value={applicationId} />
          <input type="hidden" name="interview_id" value={interviewId} />
          <button type="submit" disabled={rePending || diPending} className={smallButton}>
            {diPending ? "Quitando…" : "Descartar propuesta"}
          </button>
        </form>
      </div>
      {error && (
        <p role="alert" className={`${alertErrorClass} mt-2 text-xs`}>
          {error}
        </p>
      )}
      {reState?.warning && <p className="mt-2 text-xs text-amber">{reState.warning}</p>}
    </div>
  );
}

type InterviewSnapshot = {
  id: string;
  status: Enums<"interview_status">;
  date: string;
  time: string;
  meetingUrl: string | null;
  summary: string | null;
  score: number | null;
  platform: Enums<"meeting_platform">;
  location: string | null;
  notes: string | null;
};

/** Reagendar, confirmar, cancelar, marcar que no se presentó, o cerrar como realizada con notas y calificación. */
export function InterviewActions({ applicationId, interview: iv }: { applicationId: string; interview: InterviewSnapshot }) {
  const [panel, setPanel] = useState<"none" | "reschedule" | "notes" | "internal">("none");
  // al guardar bien se cierra el panel; la tarjeta ya viene con los datos nuevos
  const closing =
    <S extends { ok?: boolean } | undefined>(fn: (prev: S, fd: FormData) => Promise<S>) =>
    async (prev: S, fd: FormData) => {
      const result = await fn(prev, fd);
      if (result?.ok) setPanel("none");
      return result;
    };
  const [reState, reAction, rePending] = useActionState(closing(rescheduleInterview), undefined);
  const [stState, stAction, stPending] = useActionState(closing(setInterviewStatus), undefined);
  const [inState, inAction, inPending] = useActionState(closing(saveInterviewNotes), undefined);

  const live = iv.status === "scheduled" || iv.status === "confirmed";
  const canReschedule = live || iv.status === "no_show" || iv.status === "cancelled";
  // grabada, transcrita o analizada: el cierre ya es de Teams y la IA; las notas internas siempre se pueden editar
  const canNote = live || iv.status === "completed";

  const ids = (
    <>
      <input type="hidden" name="application_id" value={applicationId} />
      <input type="hidden" name="interview_id" value={iv.id} />
    </>
  );

  return (
    <div className="mt-5 space-y-3 border-t border-line pt-4">
      <div className="flex flex-wrap gap-2">
        {canReschedule && (
          <button type="button" onClick={() => setPanel(panel === "reschedule" ? "none" : "reschedule")} className={smallButton}>
            Reagendar
          </button>
        )}
        {canNote && (
          <button type="button" onClick={() => setPanel(panel === "notes" ? "none" : "notes")} className={smallButton}>
            {iv.status === "completed" ? "Editar resultado" : "Marcar realizada"}
          </button>
        )}
        <button type="button" onClick={() => setPanel(panel === "internal" ? "none" : "internal")} className={smallButton}>
          {iv.notes ? "Editar notas internas" : "Agregar notas internas"}
        </button>
        {live && (
          <form action={stAction} className="flex flex-wrap gap-2">
            {ids}
            <input type="hidden" name="summary" value="" />
            <input type="hidden" name="score" value="" />
            {iv.status === "scheduled" && (
              <button type="submit" name="status" value="confirmed" disabled={stPending} className={smallButton}>
                Confirmar
              </button>
            )}
            <button type="submit" name="status" value="no_show" disabled={stPending} className={smallButton}>
              No se presentó
            </button>
            <button type="submit" name="status" value="cancelled" disabled={stPending} className="rounded-lg px-3 py-1.5 text-xs font-medium text-danger transition hover:bg-danger-soft disabled:opacity-60">
              Cancelar entrevista
            </button>
          </form>
        )}
      </div>

      {panel === "reschedule" && (
        <form action={reAction} className="grid gap-3 sm:grid-cols-4">
          {ids}
          <label className={labelClass}>
            Nueva fecha
            <input name="date" type="date" required defaultValue={iv.date} className={inputClass} />
          </label>
          <label className={labelClass}>
            Nueva hora
            <input name="time" type="time" required step={300} defaultValue={iv.time} className={inputClass} />
          </label>
          {iv.platform === "in_person" ? (
            <label className={labelClass}>
              Dirección
              <input name="location" type="text" required maxLength={300} defaultValue={iv.location ?? ""} className={inputClass} />
            </label>
          ) : iv.platform === "phone" ? (
            <p className="self-end pb-2 text-xs text-ink-faint">Por llamada: no lleva enlace.</p>
          ) : (
            <label className={labelClass}>
              {iv.meetingUrl ? "Enlace (si cambió)" : "Enlace de Teams (falta)"}
              <input name="meeting_url" type="url" defaultValue={iv.meetingUrl ?? ""} placeholder="https://teams.microsoft.com/…" className={inputClass} />
            </label>
          )}
          <div className="flex items-end">
            <button type="submit" disabled={rePending} className={`${buttonPrimaryClass} mt-0 w-auto`}>
              {rePending ? "Guardando…" : "Guardar nueva fecha"}
            </button>
          </div>
          <NotifyOptions email={null} className="sm:col-span-4" />
        </form>
      )}

      {panel === "notes" && (
        <form action={stAction} className="grid gap-3 sm:grid-cols-4">
          {ids}
          <input type="hidden" name="status" value="completed" />
          <label className={`${labelClass} sm:col-span-3`}>
            Notas de la entrevista
            <textarea name="summary" rows={4} maxLength={4000} defaultValue={iv.summary ?? ""} placeholder="Qué se vio contra el perfil: experiencia, empresas donde trabajó y tiempo en cada una, actitud, pendientes." className={inputClass} />
          </label>
          <div className="space-y-3">
            <label className={labelClass}>
              Calificación (0 a 100)
              <input name="score" type="number" min={0} max={100} defaultValue={iv.score ?? ""} placeholder="Opcional" className={inputClass} />
            </label>
            <button type="submit" disabled={stPending} className={`${buttonPrimaryClass} mt-0`}>
              {stPending ? "Guardando…" : "Guardar como realizada"}
            </button>
          </div>
        </form>
      )}

      {panel === "internal" && (
        <form action={inAction} className="grid gap-3 sm:grid-cols-4">
          {ids}
          <label className={`${labelClass} sm:col-span-3`}>
            Notas internas
            <textarea name="notes" rows={3} maxLength={4000} defaultValue={iv.notes ?? ""} placeholder={NOTES_PLACEHOLDER} className={inputClass} />
            <span className="mt-1 block text-xs font-normal text-ink-faint">Solo el equipo de Prime. El cliente y el candidato no las ven. Déjalas vacías para borrarlas.</span>
          </label>
          <div className="flex items-end">
            <button type="submit" disabled={inPending} className={`${buttonPrimaryClass} mt-0 w-auto`}>
              {inPending ? "Guardando…" : "Guardar notas"}
            </button>
          </div>
        </form>
      )}

      {(reState?.error || stState?.error || inState?.error) && (
        <p role="alert" className={alertErrorClass}>
          {reState?.error ?? stState?.error ?? inState?.error}
        </p>
      )}
      {(reState?.warning || stState?.warning) && (
        <p role="status" className="rounded-lg bg-amber-soft px-3 py-2 text-sm text-amber">
          {reState?.warning ?? stState?.warning}
        </p>
      )}
    </div>
  );
}

/** "Traer transcripción de Teams": la busca en el momento; si todavía no está, lo dice. */
export function FetchTranscriptButton({ applicationId, interviewId }: { applicationId: string; interviewId: string }) {
  const [state, action, pending] = useActionState(fetchTranscriptNow, undefined);
  return (
    <form action={action} className="mt-4 flex flex-wrap items-center gap-3">
      <input type="hidden" name="application_id" value={applicationId} />
      <input type="hidden" name="interview_id" value={interviewId} />
      <button type="submit" disabled={pending} className={smallButton}>
        {pending ? "Buscando en Teams…" : "Traer transcripción de Teams"}
      </button>
      <span className="text-xs text-ink-faint">Si no la traes, llega sola al día siguiente a las 8:00.</span>
      {state?.error && (
        <p role="alert" className={`${alertErrorClass} w-full`}>
          {state.error}
        </p>
      )}
    </form>
  );
}
