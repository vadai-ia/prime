import { Check, ExternalLink, Lock, X } from "lucide-react";
import type { ApplicationDetail, Interview, InterviewTranscript } from "@/lib/queries/types";
import { asArray } from "@/lib/domain/json";
import type { InterviewFinding } from "@/lib/domain/json";
import { INTERVIEW_STATUS_LABELS, INTERVIEW_STATUS_TONES as STATUS_TONE, INTERVIEW_TYPE_LABELS, PLATFORM_LABELS } from "@/lib/labels";
import { fmtDateTime } from "@/lib/format";
import { Card } from "@/components/ui/card";
import { Pill } from "@/components/ui/pill";
import { Ring } from "@/components/ui/ring";
import { EmptyState } from "@/components/ui/empty-state";
import { utcIsoToZoned } from "@/lib/domain/time";
import { teamsTranscriptsEnabled } from "@/lib/integrations/microsoft-graph";
import { FetchTranscriptButton, InterviewActions, ProposedTime, ScheduleInterviewForm, type StaffOption } from "./interview-forms";

/** Lo que contestó el candidato en la invitación de Outlook (plan §12.34). */
const RESPONSE_LABELS: Record<string, { text: string; className: string }> = {
  accepted: { text: "Aceptó la invitación", className: "text-leaf" },
  tentative: { text: "Respondió \"tal vez\"", className: "text-amber" },
  declined: { text: "Rechazó la invitación", className: "text-danger" },
};

export function Entrevista({ detail, staff, currentUserId, outlookConnected }: { detail: ApplicationDetail; staff: StaffOption[]; currentUserId: string; outlookConnected: boolean }) {
  const { application, interviews, transcripts, interviewNotes } = detail;
  const teams = teamsTranscriptsEnabled();
  const closed = application.stage === "discarded" || application.stage === "hired";
  // pasada la entrevista Prime, lo siguiente que se agenda es la del cliente
  const defaultType = ["documents", "client_interview", "client_response"].includes(application.stage) ? "client" : "prime";

  return (
    <div className="space-y-5">
      {!closed && <ScheduleInterviewForm applicationId={application.id} staff={staff} currentUserId={currentUserId} defaultType={defaultType} open={interviews.length === 0} outlookConnected={outlookConnected} />}
      {interviews.length === 0 && <EmptyState title="Sin entrevistas" hint="Agéndala aquí arriba. Con tu Outlook conectado se crea el evento en tu calendario con Teams, que la graba y transcribe." />}
      {interviews
        .slice()
        .reverse()
        .map((iv) => (
          <InterviewCard
            key={iv.id}
            interview={iv}
            applicationId={application.id}
            staff={staff}
            transcript={transcripts.find((t) => t.interview_id === iv.id) ?? null}
            notes={interviewNotes.find((n) => n.interview_id === iv.id)?.notes ?? null}
            teams={teams}
          />
        ))}
    </div>
  );
}

function InterviewCard({
  interview: iv,
  applicationId,
  staff,
  transcript,
  notes,
  teams,
}: {
  interview: Interview;
  applicationId: string;
  staff: StaffOption[];
  transcript: InterviewTranscript | null;
  notes: string | null;
  teams: boolean;
}) {
  const findings = asArray<InterviewFinding>(iv.findings);
  // "Realizada" trae notas y calificación del entrevistador; "Analizada", además, los hallazgos de la IA
  const analyzed = iv.status === "analyzed" || iv.status === "completed";
  const when = utcIsoToZoned(iv.scheduled_at);

  return (
    <Card
      title={INTERVIEW_TYPE_LABELS[iv.type]}
      subtitle={fmtDateTime(iv.scheduled_at)}
      action={<Pill tone={STATUS_TONE[iv.status]}>{INTERVIEW_STATUS_LABELS[iv.status]}</Pill>}
    >
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
        <Field label="Duración" value={`${iv.duration_min} min`} />
        <Field label="Plataforma" value={PLATFORM_LABELS[iv.platform]} />
        <Field label={iv.type === "client" ? "Entrevista" : "Entrevistador"} value={iv.client_interviewer_name ?? (iv.interviewer_user_id ? (staff.find((u) => u.id === iv.interviewer_user_id)?.full_name ?? "Reclutador Prime") : "—")} />
        <div>
          <dt className="text-xs text-ink-muted">{iv.platform === "in_person" ? "Dirección" : iv.platform === "phone" ? "Llamada" : "Enlace"}</dt>
          <dd className="mt-0.5">
            {iv.platform === "in_person" ? (
              <span className="font-medium text-ink">{iv.location ?? "—"}</span>
            ) : iv.platform === "phone" ? (
              <span className="font-medium text-ink">Al teléfono del candidato</span>
            ) : iv.meeting_url ? (
              <a href={iv.meeting_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-forest hover:underline">
                Abrir <ExternalLink className="h-3.5 w-3.5" />
              </a>
            ) : (
              <span className="text-ink-faint">—</span>
            )}
          </dd>
        </div>
      </dl>

      {iv.candidate_response && RESPONSE_LABELS[iv.candidate_response] && (
        <p className={`mt-3 text-xs font-medium ${RESPONSE_LABELS[iv.candidate_response]!.className}`}>
          Candidato en Outlook: {RESPONSE_LABELS[iv.candidate_response]!.text}
          {iv.candidate_response_at && <span className="font-normal text-ink-faint"> · {fmtDateTime(iv.candidate_response_at)}</span>}
        </p>
      )}

      {iv.proposed_start_at && (iv.status === "scheduled" || iv.status === "confirmed") && (
        <ProposedTime
          applicationId={applicationId}
          interviewId={iv.id}
          label={fmtDateTime(iv.proposed_start_at)}
          date={utcIsoToZoned(iv.proposed_start_at).date}
          time={utcIsoToZoned(iv.proposed_start_at).time}
          location={iv.location}
        />
      )}

      {notes && (
        <div className="mt-4 rounded-lg bg-canvas px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-xs font-medium text-ink-muted">
            <Lock className="h-3 w-3" aria-hidden /> Notas internas · solo Prime
          </p>
          <p className="mt-1 whitespace-pre-wrap text-sm text-ink">{notes}</p>
        </div>
      )}

      {analyzed && (
        <div className="mt-5 flex flex-col gap-5 border-t border-line pt-5 sm:flex-row">
          {iv.score !== null && (
            <div className="shrink-0">
              <Ring value={iv.score} size={88} tone={iv.score >= 75 ? "leaf" : iv.score >= 60 ? "amber" : "danger"} label="score" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            {iv.summary && <p className="text-sm text-ink">{iv.summary}</p>}
            {findings.length > 0 && (
              <ul className="mt-4 space-y-3">
                {findings.map((f, i) => (
                  <li key={i} className="flex gap-3">
                    {f.ok ? (
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-leaf" aria-label="Cumple" />
                    ) : (
                      <X className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-label="No cumple" />
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink">{f.criterion}</p>
                      <p className="text-sm text-ink-muted">{f.evidence}</p>
                      {f.quote && (
                        <p className="mt-1 text-sm italic text-ink-muted">
                          “{f.quote}”{f.at && <span className="ml-1 not-italic text-xs text-ink-faint">{f.at}</span>}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {!analyzed && (iv.status === "recorded" || iv.status === "transcribed") && (
        <p className="mt-4 text-sm text-ink-muted">Grabación recibida; el análisis de Claude aparece aquí cuando termina.</p>
      )}

      {transcript ? (
        <Transcript transcript={transcript} />
      ) : (
        teams &&
        iv.platform === "teams" &&
        iv.calendar_event_id &&
        iv.meeting_url &&
        iv.status !== "cancelled" &&
        iv.scheduled_at &&
        new Date(iv.scheduled_at) <= new Date() && <FetchTranscriptButton applicationId={applicationId} interviewId={iv.id} />
      )}

      <InterviewActions
        applicationId={applicationId}
        interview={{ id: iv.id, status: iv.status, date: when.date, time: when.time, meetingUrl: iv.meeting_url, summary: iv.summary, score: iv.score, platform: iv.platform, location: iv.location, notes }}
      />
    </Card>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="mt-0.5 font-medium text-ink">{value}</dd>
    </div>
  );
}

type Sentence = { speaker_name: string; text: string; start_time: number };

function clock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Transcripción de Teams: intervenciones por persona con su minuto. Solo staff (RLS). */
function Transcript({ transcript }: { transcript: InterviewTranscript }) {
  const sentences = asArray<Sentence>(transcript.sentences);
  const minutes = transcript.duration_sec ? Math.max(1, Math.round(transcript.duration_sec / 60)) : null;
  return (
    <details className="mt-5 border-t border-line pt-4">
      <summary className="cursor-pointer text-sm font-semibold text-forest">
        Transcripción de Teams{minutes ? ` · ${minutes} min` : ""} · {sentences.length} intervenciones
      </summary>
      {sentences.length > 0 ? (
        <ol className="mt-3 max-h-[28rem] space-y-2 overflow-y-auto pr-2">
          {sentences.map((s, i) => (
            <li key={i} className="text-sm">
              <span className="mr-2 text-xs tabular-nums text-ink-faint">{clock(s.start_time)}</span>
              <span className="font-medium text-ink">{s.speaker_name}:</span> <span className="text-ink-muted">{s.text}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-3 whitespace-pre-wrap text-sm text-ink-muted">{transcript.text}</p>
      )}
    </details>
  );
}
