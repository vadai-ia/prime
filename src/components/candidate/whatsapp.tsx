import { Download, FileText, Image as ImageIcon, Mic, Video } from "lucide-react";
import type { ApplicationDetail, WaMessage } from "@/lib/queries/types";
import { asJson } from "@/lib/domain/json";
import { WA_FLOW_LABELS, WA_STATUS_LABELS } from "@/lib/labels";
import { fmtDate, fmtDateTime, fmtTime, timeAgo, todayLocal } from "@/lib/format";
import { Pill } from "@/components/ui/pill";
import { EmptyState } from "@/components/ui/empty-state";
import { whaapyEnabled } from "@/lib/integrations/whaapy";
import { MOCK } from "@/lib/mock";
import { waAwaitingReply } from "@/lib/wa-pending";
import { getCurrentUser } from "@/lib/dal";
import { getWhaapyAiGlobal } from "@/lib/queries/settings";
import { WhatsAppComposer } from "./whatsapp-composer";
import { WhatsAppAiToggle } from "./whatsapp-ai-toggle";
import { WhatsAppCvButton } from "./whatsapp-cv-button";

const STATUS_TEXT: Record<WaMessage["status"], string> = {
  queued: "en cola",
  sent: "enviado",
  delivered: "entregado",
  read: "leído",
  failed: "falló",
};

const MEDIA_LABELS: Partial<Record<WaMessage["type"], string>> = { image: "Imagen", document: "Documento", audio: "Audio", video: "Video" };

type InteractivePayload = { buttons?: { id: string; title: string }[] };

export async function WhatsApp({ detail }: { detail: ApplicationDetail }) {
  const conv = detail.conversation;
  const windowOpen = !!conv?.window_expires_at && new Date(conv.window_expires_at) > new Date();
  const composer =
    whaapyEnabled() && !MOCK ? (
      <WhatsAppComposer
        applicationId={detail.application.id}
        firstName={detail.candidate.first_name ?? detail.candidate.full_name.split(/\s+/)[0] ?? ""}
        jobTitle={detail.pipeline.profile_title ?? ""}
        senderName={MOCK ? "" : await senderName()}
        windowOpen={windowOpen}
      />
    ) : null;

  if (!conv) {
    return (
      <div className="space-y-4">
        <EmptyState
          title="Sin conversación de WhatsApp"
          hint={composer ? "Manda una plantilla para abrirla, o trae el historial si el candidato ya escribió al número de Prime." : "Se abre cuando se conecte Whaapy (falta WHAAPY_API_KEY)."}
        />
        {composer}
      </div>
    );
  }

  // Apagada por un admin para todo el negocio (0051): el botón de la IA queda deshabilitado.
  const aiGlobalOff = composer ? (await getWhaapyAiGlobal()) === false : false;

  return (
    <div className="grid gap-5 lg:grid-cols-5">
      <div className="lg:col-span-3">
        <div className="rounded-card border border-line bg-canvas p-4">
          <div className="space-y-3">
            {conv.messages.map((m, i) => (
              <div key={m.id}>
                {/* Separador de día, como en WhatsApp: cada mensaje dice además su fecha y hora. */}
                {(i === 0 || todayLocal(new Date(conv.messages[i - 1].created_at)) !== todayLocal(new Date(m.created_at))) && <DayDivider iso={m.created_at} />}
                <Bubble message={m} applicationId={detail.application.id} hasCv={!!detail.candidate.cv_file_path} />
              </div>
            ))}
            {conv.messages.length === 0 && <p className="py-6 text-center text-sm text-ink-muted">Sin mensajes.</p>}
          </div>
        </div>
        {composer && <div className="mt-4">{composer}</div>}
      </div>

      <aside className="space-y-4 lg:col-span-2">
        <div className="rounded-card border border-line bg-surface p-5">
          <div className="flex flex-wrap items-center gap-2">
            {waAwaitingReply(conv) && <Pill tone="amber">Pendiente de responder</Pill>}
            <Pill tone="info">{WA_FLOW_LABELS[conv.flow]}</Pill>
            <Pill tone={conv.status === "open" ? "mint" : conv.status === "handoff" ? "amber" : "neutral"}>{WA_STATUS_LABELS[conv.status]}</Pill>
            <Pill tone={windowOpen ? "mint" : "neutral"}>{windowOpen ? "Ventana de 24 h abierta" : "Fuera de ventana: usar template"}</Pill>
          </div>
          <dl className="mt-4 space-y-2 text-sm">
            <Row label="Último mensaje del candidato" value={conv.last_inbound_at ? `${timeAgo(conv.last_inbound_at)} · ${fmtDateTime(conv.last_inbound_at)}` : "Aún no responde"} />
            <Row label="Último mensaje enviado" value={conv.last_outbound_at ? fmtDateTime(conv.last_outbound_at) : "—"} />
            <Row label="Ventana expira" value={conv.window_expires_at ? fmtDateTime(conv.window_expires_at) : "—"} />
            <Row label="Teléfono" value={conv.phone_e164} />
          </dl>
        </div>

        {composer ? (
          <WhatsAppAiToggle applicationId={detail.application.id} paused={conv.ai_paused} byInbox={conv.ai_paused && !conv.paused_by} globalOff={aiGlobalOff} />
        ) : (
          conv.ai_paused && (
            <div className="rounded-card border border-amber/40 bg-amber-soft px-5 py-4 text-sm">
              <p className="font-semibold text-amber">La IA está apagada en esta conversación</p>
              <p className="mt-1 text-ink">Un reclutador tomó el hilo{conv.paused_by ? "" : " desde el inbox de Whaapy"}.</p>
            </div>
          )
        )}
      </aside>
    </div>
  );
}

/** Archivos que se pueden usar como CV: PDF, o foto que se guarda como PDF (setCvFromWhatsApp). */
const CV_MIMES = ["application/pdf", "image/jpeg", "image/png"];

function Bubble({ message: m, applicationId, hasCv }: { message: WaMessage; applicationId: string; hasCv: boolean }) {
  const outbound = m.direction === "outbound";
  const cvCandidate = !outbound && !!m.media_path && !MOCK && CV_MIMES.includes((m.media_mime ?? "").split(";")[0].trim().toLowerCase());
  const payload = asJson<InteractivePayload>(m.interactive_payload, {});
  const fileName = m.media_path?.split("/").pop();
  const mediaClass = "mb-1 flex items-center gap-2 rounded-lg border border-dashed border-line bg-canvas px-3 py-2 text-xs text-ink-muted";
  const mediaIcon = (
    <>
      {m.type === "image" && <ImageIcon className="h-4 w-4 shrink-0" />}
      {m.type === "document" && <FileText className="h-4 w-4 shrink-0" />}
      {m.type === "audio" && <Mic className="h-4 w-4 shrink-0" />}
      {m.type === "video" && <Video className="h-4 w-4 shrink-0" />}
    </>
  );

  return (
    <div className={`flex ${outbound ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[80%] rounded-2xl px-3.5 py-2.5 text-sm shadow-sm ${outbound ? "rounded-br-md bg-mint text-ink" : "rounded-bl-md border border-line bg-surface text-ink"}`}>
        {m.type === "template" && <span className="mb-1 inline-block rounded bg-forest/10 px-1.5 text-[10px] font-semibold uppercase tracking-wide text-forest">Template</span>}
        {(m.type === "image" || m.type === "document" || m.type === "audio" || m.type === "video") && (
          // Con el archivo ya guardado en wa-media se abre en otra pestaña (ahí se ve o se descarga).
          m.media_path ? (
            <a href={`/candidatos/${applicationId}/whatsapp/${m.id}`} target="_blank" rel="noreferrer" title="Abrir o descargar" className={`${mediaClass} transition hover:border-leaf hover:text-forest`}>
              {mediaIcon}
              <span className="truncate">{fileName}</span>
              <Download className="ml-auto h-4 w-4 shrink-0" />
            </a>
          ) : (
            <div className={mediaClass}>
              {mediaIcon}
              <span className="truncate">{MEDIA_LABELS[m.type] ?? m.type}{!outbound && " · archivo no disponible"}</span>
            </div>
          )
        )}
        {cvCandidate && <WhatsAppCvButton applicationId={applicationId} messageId={m.id} hasCv={hasCv} />}
        {m.body &&<p className="whitespace-pre-wrap">{m.body}</p>}
        {m.type === "interactive" && payload.buttons && payload.buttons.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {payload.buttons.map((b) => (
              <span key={b.id} className="rounded-full border border-forest/30 bg-surface px-2.5 py-0.5 text-xs text-forest">
                {b.title}
              </span>
            ))}
          </div>
        )}
        <p className={`mt-1 text-[10px] ${outbound ? "text-forest/70" : "text-ink-faint"}`} title={fmtDateTime(m.created_at)}>
          {outbound && (m.sent_by === "agent" ? "IA · " : "Reclutador · ")}
          <time dateTime={m.created_at}>
            {fmtDate(m.created_at)}, {fmtTime(m.created_at)}
          </time>
          {outbound && ` · ${STATUS_TEXT[m.status]}`}
          {m.error && ` · ${m.error}`}
        </p>
      </div>
    </div>
  );
}

/** "Hoy", "Ayer" o "lunes 14 de diciembre" (con año si no es el actual), en la zona horaria de la app. */
function DayDivider({ iso }: { iso: string }) {
  const now = new Date();
  const day = todayLocal(new Date(iso));
  const label =
    day === todayLocal(now)
      ? "Hoy"
      : day === todayLocal(new Date(now.getTime() - 86_400_000))
        ? "Ayer"
        : fmtDate(iso, { weekday: "long", day: "numeric", month: "long", ...(day.slice(0, 4) === todayLocal(now).slice(0, 4) ? {} : { year: "numeric" }) });
  return (
    <div className="my-3 flex justify-center">
      <span className="rounded-full border border-line bg-surface px-3 py-0.5 inline-block text-[11px] font-medium text-ink-muted shadow-sm first-letter:uppercase">{label}</span>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="text-right text-ink">{value}</dd>
    </div>
  );
}

/** Quien envía la plantilla, para variables como "Soy {{1}} de PRIMEHRINNOVATION". */
async function senderName(): Promise<string> {
  const user = await getCurrentUser();
  return user.full_name?.trim() || "";
}
