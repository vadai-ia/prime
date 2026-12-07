import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, FileText, Image as ImageIcon, Mic, Video } from "lucide-react";
import { requireAdmin } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/pill";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { alertErrorClass } from "@/components/ui/form";
import { getContact, listMessages, whaapyEnabled, WhaapyError, type WhaapyContact, type WhaapyMessage } from "@/lib/integrations/whaapy";
import { SOCIAL_TAG } from "@/lib/social/phrases";
import { toE164Mx } from "@/lib/domain/phone";
import { fmtDateTime, fmtDay, fmtPhone, fmtTime } from "@/lib/format";
import { utcIsoToZoned } from "@/lib/domain/time";
import { backHref } from "../../filters";

export const metadata: Metadata = { title: "Conversación · Captación · Prime HR Innovation" };

type Search = Record<string, string | string[] | undefined>;

/** Mensajes por página (Whaapy da hasta 100). "Ver anteriores" pide los de antes del más viejo. */
const PAGE = 100;

const MEDIA: Record<string, { label: string; icon: typeof FileText }> = {
  image: { label: "Imagen", icon: ImageIcon },
  sticker: { label: "Sticker", icon: ImageIcon },
  document: { label: "Documento", icon: FileText },
  audio: { label: "Audio", icon: Mic },
  voice: { label: "Nota de voz", icon: Mic },
  video: { label: "Video", icon: Video },
};

/**
 * Conversación de WhatsApp de un contacto de Whaapy, leída directo de su API (Captación, solo admin).
 * Sirve para contactos que todavía no son candidatos: no hay nada guardado en Prime. Solo lectura.
 */
export default async function ContactConversationPage(props: { params: Promise<{ contactId: string }>; searchParams: Promise<Search> }) {
  await requireAdmin();
  const [{ contactId }, sp] = await Promise.all([props.params, props.searchParams]);
  const back = backHref(sp.volver);
  const backButton = (
    <ButtonLink href={back} variant="secondary">
      <ArrowLeft className="size-4" aria-hidden />
      Volver a Captación
    </ButtonLink>
  );

  if (!whaapyEnabled()) {
    return (
      <div>
        <PageHeader backHref={back} title="Conversación" actions={backButton} />
        <EmptyState title="Whaapy no está conectado" hint="Falta WHAAPY_API_KEY en el servidor." />
      </div>
    );
  }

  let contact: WhaapyContact | null = null;
  let conversationIds: string[] = [];
  let messages: WhaapyMessage[] = [];
  let hasMore = false;
  let oldestId: string | null = null;
  let error: string | null = null;
  const before = typeof sp.antes === "string" && sp.antes ? sp.antes : undefined;
  const conversationId = typeof sp.conv === "string" && sp.conv ? sp.conv : undefined;
  try {
    const found = await getContact(contactId);
    if (found) {
      contact = found.contact;
      conversationIds = found.conversationIds;
      // La conversación elegida, o la primera que da Whaapy (la más reciente).
      const conv = conversationId && conversationIds.includes(conversationId) ? conversationId : conversationIds[0];
      if (conv) {
        const page = await listMessages(conv, { limit: PAGE, before });
        messages = [...page.messages].sort((a, b) => (a.timestamp || a.createdAt).localeCompare(b.timestamp || b.createdAt));
        hasMore = page.hasMore;
        oldestId = page.oldestId;
      }
    }
  } catch (e) {
    error = e instanceof WhaapyError ? e.message : "No se pudo leer Whaapy";
  }

  if (!contact) {
    return (
      <div>
        <PageHeader backHref={back} title="Conversación" actions={backButton} />
        {error ? <p className={alertErrorClass}>Whaapy: {error}</p> : <EmptyState title="Whaapy no tiene este contacto" hint="Pudo haberse borrado o fusionado con otro." />}
      </div>
    );
  }

  // ¿Ya está en Prime? Enlaces a sus fichas (el admin ve todas).
  const phone = toE164Mx(contact.phone_number);
  const supabase = await createClient();
  const { data: candidate } = phone
    ? await supabase.from("candidates").select("id, applications(id, stage, job_profiles(title))").eq("phone_e164", phone).maybeSingle()
    : { data: null };
  const applications = candidate?.applications ?? [];

  const currentConv = conversationId && conversationIds.includes(conversationId) ? conversationId : conversationIds[0];
  const selfHref = (extra: Record<string, string>) => {
    const q = new URLSearchParams();
    if (typeof sp.volver === "string" && sp.volver) q.set("volver", sp.volver);
    for (const [k, v] of Object.entries(extra)) q.set(k, v);
    return `/captacion/contacto/${encodeURIComponent(contactId)}?${q}`;
  };

  // Separador por día (hora de México): se marca el primer mensaje de cada día.
  const days = messages.map((m) => utcIsoToZoned(m.timestamp || m.createdAt).date);

  return (
    <div>
      <PageHeader
        backHref={back}
        title={contact.name?.trim() || "Sin nombre"}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            {fmtPhone(phone ?? contact.phone_number)} · empezó {fmtDateTime(contact.created_at)}
            {(contact.tags ?? []).map((t) => (
              <Pill key={t} tone={t.toLowerCase() === SOCIAL_TAG ? "info" : "neutral"}>
                {t}
              </Pill>
            ))}
          </span>
        }
        actions={backButton}
      />

      <div className="grid gap-5 lg:grid-cols-[1fr_18rem]">
        <div className="rounded-card border border-line bg-canvas p-4">
          {error && <p className={`${alertErrorClass} mb-3`}>Whaapy: {error}</p>}
          {hasMore && oldestId && (
            <div className="mb-3 text-center">
              <Link href={selfHref({ ...(currentConv ? { conv: currentConv } : {}), antes: oldestId })} className="text-xs text-ink-muted hover:text-forest">
                Ver mensajes anteriores
              </Link>
            </div>
          )}
          {before && (
            <div className="mb-3 text-center">
              <Link href={selfHref(currentConv ? { conv: currentConv } : {})} className="text-xs text-ink-muted hover:text-forest">
                Volver a los más recientes
              </Link>
            </div>
          )}
          <div className="space-y-3">
            {messages.map((m, i) => {
              const dayKey = days[i]!;
              const showDay = i === 0 || dayKey !== days[i - 1];
              return (
                <div key={m.id}>
                  {showDay && (
                    <p className="my-2 text-center text-[11px] font-medium uppercase tracking-wide text-ink-faint">{fmtDay(dayKey, { weekday: "long", day: "numeric", month: "long" })}</p>
                  )}
                  <Bubble message={m} />
                </div>
              );
            })}
            {messages.length === 0 && !error && <p className="py-6 text-center text-sm text-ink-muted">Sin mensajes en esta conversación.</p>}
          </div>
        </div>

        <aside className="space-y-4">
          <div className="rounded-card border border-line bg-surface p-4 text-sm">
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-muted">En Prime</p>
            {applications.length ? (
              <ul className="space-y-2">
                {applications.map((a) => (
                  <li key={a.id}>
                    <Link href={`/candidatos/${a.id}`} className="font-medium text-forest hover:underline">
                      {a.job_profiles?.title ?? "Postulación"}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-ink-muted">{candidate ? "Es candidato, sin postulaciones." : "Todavía no es candidato."}</p>
            )}
          </div>
          {conversationIds.length > 1 && (
            <div className="rounded-card border border-line bg-surface p-4 text-sm">
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-muted">Conversaciones</p>
              <ul className="space-y-1">
                {conversationIds.map((id, i) => (
                  <li key={id}>
                    <Link href={selfHref({ conv: id })} className={id === currentConv ? "font-medium text-forest" : "text-ink-muted hover:text-forest"}>
                      {i === 0 ? "La más reciente" : `Anterior ${i}`}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-xs text-ink-faint">Se lee directo de Whaapy; para contestar, usa la ficha del candidato o el inbox de Whaapy.</p>
        </aside>
      </div>
    </div>
  );
}

function Bubble({ message: m }: { message: WhaapyMessage }) {
  const outbound = m.direction === "outbound";
  const media = MEDIA[m.messageType];
  const Icon = media?.icon;
  const mediaUrl = m.mediaUrl && m.mediaUrl.startsWith("https://") ? m.mediaUrl : null;
  return (
    <div className={`flex ${outbound ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[80%] rounded-2xl px-3.5 py-2.5 text-sm shadow-sm ${outbound ? "rounded-br-md bg-mint text-ink" : "rounded-bl-md border border-line bg-surface text-ink"}`}>
        {m.messageType === "template" && <span className="mb-1 inline-block rounded bg-forest/10 px-1.5 text-[10px] font-semibold uppercase tracking-wide text-forest">Template</span>}
        {media && Icon && (
          <div className="mb-1 flex items-center gap-2 rounded-lg border border-dashed border-line bg-canvas px-3 py-2 text-xs text-ink-muted">
            <Icon className="h-4 w-4 shrink-0" aria-hidden />
            {mediaUrl ? (
              <a href={mediaUrl} target="_blank" rel="noreferrer noopener" className="hover:text-forest hover:underline">
                {media.label} · abrir
              </a>
            ) : (
              <span>{media.label}</span>
            )}
          </div>
        )}
        {m.content && <p className="whitespace-pre-wrap">{m.content}</p>}
        <p className={`mt-1 text-[10px] ${outbound ? "text-forest/70" : "text-ink-faint"}`}>
          {outbound && (m.sentByAi ? "IA · " : "Equipo · ")}
          {fmtTime(m.timestamp || m.createdAt)}
        </p>
      </div>
    </div>
  );
}
