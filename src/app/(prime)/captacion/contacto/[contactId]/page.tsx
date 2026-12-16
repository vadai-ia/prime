import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, FileText, Image as ImageIcon, MessageCircle, Mic, Video } from "lucide-react";
import { requireAdmin } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/pill";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { alertErrorClass } from "@/components/ui/form";
import { getContact, listMessages, whaapyEnabled, WhaapyError, type WhaapyContact, type WhaapyMessage } from "@/lib/integrations/whaapy";
import { SOCIAL_TAG } from "@/lib/social/phrases";
import { whatsappToE164 } from "@/lib/domain/phone";
import { fmtDate, fmtDateTime, fmtDay, fmtPhone, fmtTime } from "@/lib/format";
import { utcIsoToZoned } from "@/lib/domain/time";
import { backHref } from "../../filters";
import { listVacancyTeams } from "@/lib/queries/assignments";
import { AssignedRecruiter } from "@/components/candidate/assigned-recruiter";
import { STAGE_LABELS } from "@/lib/labels";
import { AssignForm, type TeamMember } from "./assign-form";
import { ContactNameEditor } from "./name-editor";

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

  // ¿Ya está en Prime? Sus postulaciones con su responsable, y los reclutadores que se le pueden asignar.
  const phone = whatsappToE164(contact.phone_number);
  const supabase = await createClient();
  const [{ data: candidate, error: candidateError }, teams, { data: vacancyRows }, loadRows, { data: users }, { data: lead }] = await Promise.all([
    phone
      ? supabase.from("candidates").select("id, applications!applications_candidate_id_fkey(id, stage, profile_id, assigned_recruiter_id, job_profiles(title))").eq("phone_e164", phone).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    listVacancyTeams(),
    supabase.from("job_profiles").select("id, title, clients(name)").neq("status", "closed").order("title"),
    // Carga de cada reclutador: postulantes en proceso por vacante (como el reparto automático).
    activeLoads(supabase),
    supabase.from("users").select("id, full_name, email"),
    supabase.from("social_leads").select("profile_id").eq("whaapy_contact_id", contactId).maybeSingle(),
  ]);
  // Desde 0034 hay dos relaciones candidatos ↔ postulaciones: sin la llave explícita la consulta falla.
  // Un error aquí no es "no es candidato": se corta para no ofrecer un alta que la base va a rechazar.
  if (candidateError) throw new Error(`No se pudo leer el candidato: ${candidateError.message}`);
  const applications = candidate?.applications ?? [];
  const load = new Map<string, number>();
  for (const r of loadRows) {
    const k = `${r.profile_id}:${r.assigned_recruiter_id}`;
    load.set(k, (load.get(k) ?? 0) + 1);
  }
  const withLoad: Record<string, TeamMember[]> = {};
  for (const [profileId, team] of Object.entries(teams)) {
    withLoad[profileId] = team.map((t) => ({ ...t, load: load.get(`${profileId}:${t.id}`) ?? 0 })).sort((a, b) => a.load - b.load || a.full_name.localeCompare(b.full_name));
  }
  const userName = new Map((users ?? []).map((u) => [u.id, u.full_name || u.email]));
  const appliedProfiles = new Set(applications.map((a) => a.profile_id));
  const vacancies = (vacancyRows ?? []).filter((v) => !appliedProfiles.has(v.id)).map((v) => ({ id: v.id, label: `${v.title}${v.clients?.name ? ` · ${v.clients.name}` : ""}` }));
  const suggestedProfile = lead?.profile_id && vacancies.some((v) => v.id === lead.profile_id) ? lead.profile_id : undefined;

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
        title={<ContactNameEditor contactId={contactId} name={contact.name} />}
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

      {/* Responsable y asignación arriba, a todo lo ancho: en el lateral angosto se salían de la pantalla. */}
      <div className={`mb-5 grid gap-4 ${applications.length ? "lg:grid-cols-2" : ""}`}>
        {applications.length > 0 && (
          <section id="en-prime" className="min-w-0 scroll-mt-6 rounded-card border border-line bg-surface p-4 text-sm target:ring-2 target:ring-leaf/40">
            <h2 className="mb-3 text-xs font-medium uppercase tracking-wide text-ink-muted">En Prime</h2>
            <ul className="space-y-4">
              {applications.map((a) => (
                <li key={a.id} className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/candidatos/${a.id}`} className="min-w-0 break-words font-medium text-forest hover:underline">
                      {a.job_profiles?.title ?? "Postulación"}
                    </Link>
                    <Pill>{STAGE_LABELS[a.stage]}</Pill>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <ButtonLink href={`/candidatos/${a.id}?tab=whatsapp`} className="px-3 py-1.5 text-xs">
                      <MessageCircle className="size-4" aria-hidden />
                      Ir a la conversación
                    </ButtonLink>
                    <ButtonLink href={`/candidatos/${a.id}`} variant="secondary" className="px-3 py-1.5 text-xs">
                      Abrir ficha
                    </ButtonLink>
                  </div>
                  <AssignedRecruiter
                    applicationId={a.id}
                    recruiterId={a.assigned_recruiter_id}
                    recruiterName={a.assigned_recruiter_id ? (userName.get(a.assigned_recruiter_id) ?? null) : null}
                    team={(withLoad[a.profile_id] ?? []).map((t) => ({ id: t.id, full_name: `${t.full_name} · ${t.load} en proceso` }))}
                  />
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-ink-faint">En la conversación de la ficha se contesta y se mandan plantillas.</p>
          </section>
        )}
        <section id="asignar" className="min-w-0 scroll-mt-6 rounded-card border border-line bg-surface p-4 text-sm target:ring-2 target:ring-leaf/40">
          <h2 className="mb-1 text-xs font-medium uppercase tracking-wide text-ink-muted">{applications.length ? "Postular a otra vacante" : "Dar de alta y asignar"}</h2>
          <p className="mb-3 text-xs text-ink-muted">
            {candidate ? "Ya es candidato; se le agrega esta postulación." : "Todavía no es candidato."} Solo aparecen los reclutadores que trabajan la vacante, con cuántos postulantes llevan en proceso en ella.
          </p>
          {vacancies.length ? (
            <AssignForm contactId={contactId} vacancies={vacancies} teams={withLoad} defaultProfileId={suggestedProfile} />
          ) : (
            <p className="text-xs text-ink-muted">No hay más vacantes abiertas.</p>
          )}
        </section>
      </div>

      <section className="rounded-card border border-line bg-canvas p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-medium uppercase tracking-wide text-ink-muted">Conversación en WhatsApp</h2>
          {conversationIds.length > 1 && (
            <div className="flex flex-wrap gap-3 text-xs">
              {conversationIds.map((id, i) => (
                <Link key={id} href={selfHref({ conv: id })} className={id === currentConv ? "font-medium text-forest" : "text-ink-muted hover:text-forest"}>
                  {i === 0 ? "La más reciente" : `Anterior ${i}`}
                </Link>
              ))}
            </div>
          )}
        </div>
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
                {showDay && <p className="my-2 text-center text-[11px] font-medium uppercase tracking-wide text-ink-faint">{fmtDay(dayKey, { weekday: "long", day: "numeric", month: "long" })}</p>}
                <Bubble message={m} />
              </div>
            );
          })}
          {messages.length === 0 && !error && <p className="py-6 text-center text-sm text-ink-muted">Sin mensajes en esta conversación.</p>}
        </div>
        <p className="mt-3 text-xs text-ink-faint">Se lee directo de Whaapy. {applications.length ? "Para contestar, usa “Ir a la conversación”." : "Para contestar, dalo de alta y usa la conversación de su ficha, o el inbox de Whaapy."}</p>
      </section>
    </div>
  );
}

/** Postulaciones en proceso con responsable (vacante, reclutador), en páginas de 1000 (tope de PostgREST). */
async function activeLoads(supabase: Awaited<ReturnType<typeof createClient>>): Promise<{ profile_id: string; assigned_recruiter_id: string | null }[]> {
  const rows: { profile_id: string; assigned_recruiter_id: string | null }[] = [];
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error } = await supabase
      .from("applications")
      .select("profile_id, assigned_recruiter_id")
      .not("assigned_recruiter_id", "is", null)
      .not("stage", "in", "(hired,discarded)")
      .order("id")
      .range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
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
        <p className={`mt-1 text-[10px] ${outbound ? "text-forest/70" : "text-ink-faint"}`} title={fmtDateTime(m.timestamp || m.createdAt)}>
          {outbound && (m.sentByAi ? "IA · " : "Equipo · ")}
          <time dateTime={m.timestamp || m.createdAt}>
            {fmtDate(m.timestamp || m.createdAt)}, {fmtTime(m.timestamp || m.createdAt)}
          </time>
        </p>
      </div>
    </div>
  );
}
