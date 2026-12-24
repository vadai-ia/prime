import type { Metadata } from "next";
import Link from "next/link";
import { MessageCircle } from "lucide-react";
import { requireAdmin } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/pill";
import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { inputClass, alertErrorClass } from "@/components/ui/form";
import { STAGE_LABELS, type Tone } from "@/lib/labels";
import { SimpleTable } from "../reportes/simple-table";
import { GENERIC_TAG, MESSAGE_TAG_LABELS, SOCIAL_TAG } from "@/lib/social/phrases";
import { listContactTags, whaapyEnabled, type WhaapyTagCount } from "@/lib/integrations/whaapy";
import { fmtDate, fmtDateTime, fmtPhone, timeAgo } from "@/lib/format";
import { searchDigits } from "@/lib/domain/phone";
import { LiveSearch } from "@/components/ui/live-search";
import { captacionQuery, loadSocialContacts, parseCaptacionFilters, todayMx, type OwnerApp } from "@/lib/queries/social-contacts";
import { DeletePhraseButton, DeleteTagButton, GenericTagButton, PhraseForm, TabField, TagAssignButton, TagForm } from "./phrase-forms";
import { PhraseContactsButton } from "./phrase-contacts";
import { contactHref } from "./filters";

export const maxDuration = 60;

export const metadata: Metadata = { title: "Captación redes sociales · Prime HR Innovation" };

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : undefined);
const TABS = ["contactos", "frases"] as const;

/** Lo que hizo el reparto automático cuando no terminó en una postulación con responsable. */
const LEAD_NOTE: Record<string, { label: string; tone: Tone }> = {
  no_recruiter: { label: "Vacante sin reclutadores", tone: "amber" },
  no_match: { label: "Sin frase", tone: "amber" },
  no_tag: { label: `Sin tag "${SOCIAL_TAG}"`, tone: "neutral" },
  blacklisted: { label: "Lista negra", tone: "danger" },
  error: { label: "Error", tone: "danger" },
};

/** Resultado del reparto por tag (social_leads.status) en la tabla "Asignados por tag". */
const TAG_RESULT: Record<string, { label: string; tone: Tone }> = {
  assigned: { label: "Asignado", tone: "forest" },
  no_recruiter: { label: "Vacante sin reclutadores", tone: "amber" },
  already_applied: { label: "No se tocó", tone: "neutral" },
  no_match: { label: "Lo decide un admin", tone: "amber" },
  blacklisted: { label: "Lista negra", tone: "danger" },
  error: { label: "Error", tone: "danger" },
};

/**
 * Captación por redes sociales (0038). Solo admin.
 * - Contactos: los de Whaapy (API, por fecha en que empezaron), con lo que hizo el reparto automático
 *   (social_leads: mensaje inicial, vacante detectada) y su responsable en Prime, buscado por teléfono.
 *   En Whaapy nadie tiene agente asignado (revisado el 7 dic): el responsable solo existe en Prime.
 * - Frases/Tags: qué frase del mensaje inicial y qué tag de Whaapy mandan a qué vacante.
 */
export default async function CaptacionPage(props: { searchParams: Promise<Search> }) {
  await requireAdmin();
  const sp = await props.searchParams;
  const filters = parseCaptacionFilters((k) => one(sp[k]));
  const { q, desde, hasta, from, to, tag: tagFilter, assigned } = filters;
  const tab = TABS.find((t) => t === one(sp.tab)) ?? "contactos";
  const today = todayMx();
  const supabase = await createClient();

  // La misma búsqueda de Contactos aplica a los repartos: por teléfono con 4 dígitos o más, si no por nombre.
  const qDigits = q ? searchDigits(q) : null;
  let leadsQuery = supabase
    .from("social_leads")
    .select(
      "whaapy_contact_id, contact_name, phone_e164, status, detail, profile_id, updated_at, social_tags!social_leads_tag_id_fkey(tag), applications!social_leads_application_id_fkey(id, users!applications_assigned_recruiter_id_fkey(full_name))",
    )
    .not("tag_id", "is", null);
  if (qDigits) leadsQuery = leadsQuery.like("phone_e164", `%${qDigits}%`);
  else if (q) leadsQuery = leadsQuery.ilike("contact_name", `%${q}%`);

  const [{ data: phrases }, { data: tagRules }, { data: tagLeads, error: tagLeadsError }, { data: profiles }, found, tags] = await Promise.all([
    supabase.from("social_phrases").select("id, phrase, profile_id, created_at").order("created_at", { ascending: false }),
    supabase.from("social_tags").select("id, tag, profile_id, created_at").order("created_at", { ascending: false }),
    // Lo que hizo el reparto por tag: a quién, a qué vacante y con qué reclutador.
    leadsQuery.order("updated_at", { ascending: false }).limit(100),
    supabase.from("job_profiles").select("id, title, status, clients(name)").neq("status", "closed").order("title"),
    loadSocialContacts(supabase, filters),
    whaapyEnabled() ? listContactTags().catch((): WhaapyTagCount[] => []) : Promise.resolve<WhaapyTagCount[]>([]),
  ]);
  // El tag elegido aunque Whaapy no lo liste (p. ej. ya no lo trae nadie).
  if (tagFilter && !tags.some((t) => t.name === tagFilter)) tags.push({ name: tagFilter, count: 0 });
  const tagLabel = (name: string) => MESSAGE_TAG_LABELS[name] ?? name;
  const tagHref = (name: string | undefined) => {
    const query = captacionQuery({ ...filters, tag: name });
    query.set("tab", "contactos");
    return `/captacion?${query.toString()}`;
  };
  const { rows: shown, fetched, ownedCount, total, truncated, error } = found;

  const profileLabel = new Map((profiles ?? []).map((p) => [p.id, `${p.title}${p.clients?.name ? ` · ${p.clients.name}` : ""}`]));
  // Faltan nombres de vacantes cerradas con frase.
  const missingIds = [...new Set([...(phrases ?? []), ...(tagRules ?? [])].map((p) => p.profile_id).filter((id) => !profileLabel.has(id)))];
  if (missingIds.length) {
    const { data: closed } = await supabase.from("job_profiles").select("id, title, clients(name)").in("id", missingIds);
    for (const p of closed ?? []) profileLabel.set(p.id, `${p.title}${p.clients?.name ? ` · ${p.clients.name}` : ""} (cerrada)`);
  }
  const exportQuery = captacionQuery(filters).toString();

  const linkClass = "rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium text-ink transition hover:bg-canvas";
  const contactsTab = (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-1.5" aria-label="Filtrar por tag">
        <span className="mr-1 text-xs font-medium text-ink-muted">Tag:</span>
        {[{ name: undefined as string | undefined, label: "Todos", count: null as number | null }, ...tags.map((t) => ({ name: t.name as string | undefined, label: tagLabel(t.name), count: t.count as number | null }))].map((t) => {
          const active = t.name === tagFilter;
          return (
            <Link
              key={t.name ?? "todos"}
              href={tagHref(t.name)}
              title={t.name ? `Tag "${t.name}" en Whaapy` : "Todos los contactos"}
              className={`rounded-full border px-2.5 py-1 text-xs font-medium transition ${active ? "border-forest bg-forest text-white" : "border-line bg-surface text-ink hover:bg-canvas"}`}
            >
              {t.label}
              {t.count !== null && <span className={active ? "text-white/80" : "text-ink-muted"}> · {t.count}</span>}
            </Link>
          );
        })}
      </div>
      <div className="mb-3 flex flex-wrap items-start justify-end gap-2">
        <TagAssignButton />
        <GenericTagButton tag={GENERIC_TAG} />
        {!error && (
          <>
            <a href={`/captacion/exportar?${exportQuery}&formato=xlsx`} className={linkClass} title="Descarga los contactos con los filtros de arriba">
              Exportar Excel (.xlsx)
            </a>
            <a href={`/captacion/exportar?${exportQuery}&formato=csv`} className={linkClass} title="Descarga los contactos con los filtros de arriba">
              Exportar CSV
            </a>
          </>
        )}
      </div>
      {!error && (
        <p className="mb-3 text-sm text-ink-muted">
          {total} {total === 1 ? "contacto" : "contactos"}
          {tagFilter ? ` con el tag ${tagLabel(tagFilter)}` : ""}
          {from || to ? " que empezaron en ese rango" : ""}
          {q ? ` que coinciden con “${q}”` : ""}
          {fetched ? ` · ${ownedCount} con responsable · ${fetched - ownedCount} sin asignar` : ""}
        </p>
      )}
      {error ? (
        <p className={alertErrorClass}>Whaapy: {error}</p>
      ) : (
        <>
          {truncated && (
            <p className="mb-3 text-sm text-amber">
              {q ? "La búsqueda solo revisó los contactos más recientes; si no aparece, acota con las fechas." : `Se muestran los ${fetched} más recientes; usa la búsqueda o las fechas para encontrar el resto.`}
            </p>
          )}
          <SimpleTable
            headers={["Contacto", "Empezó", "Mensaje inicial", "Vacante", "Responsable", "Último contacto", ""]}
            rows={shown.map(({ contact: c, phone, apps, lead, vacancy }) => {
              const note = lead && !apps.length ? LEAD_NOTE[lead.status] : undefined;
              const href = contactHref(c.id, sp, "contactos");
              return [
                <div key="c" className="min-w-0">
                  <Link href={href} className="block truncate font-medium text-forest hover:underline" title="Ver su conversación de WhatsApp">
                    {c.name || "Sin nombre"}
                  </Link>
                  <p className="flex flex-wrap items-center gap-1 text-xs text-ink-muted">
                    <span className="whitespace-nowrap">{fmtPhone(phone ?? c.phone_number)}</span>
                    {(c.tags ?? []).map((t) => (
                      <Pill key={t} tone={t.toLowerCase() === SOCIAL_TAG ? "info" : t.toLowerCase() === GENERIC_TAG ? "amber" : "neutral"} className="px-1.5 py-0 text-[10px]">
                        {t}
                      </Pill>
                    ))}
                  </p>
                </div>,
                <span key="e" className="whitespace-nowrap text-xs">
                  {fmtDateTime(c.created_at)}
                </span>,
                <p key="m" className="max-w-64 truncate text-xs text-ink-muted" title={lead?.first_message ?? undefined}>
                  {lead?.first_message ?? "—"}
                </p>,
                <div key="v" className="text-sm">
                  {vacancy ?? "—"}
                  {note && (
                    <div className="mt-0.5" title={lead?.detail ?? undefined}>
                      <Pill tone={note.tone}>{note.label}</Pill>
                    </div>
                  )}
                </div>,
                apps.length ? (
                  <Owners key="r" apps={apps} assignHref={`${href}#en-prime`} />
                ) : (
                  <span key="r" className="flex items-center gap-2 whitespace-nowrap">
                    <span className="text-xs text-amber">Sin asignar</span>
                    <Link href={`${href}#asignar`} className="rounded-lg border border-line bg-surface px-2 py-0.5 text-xs font-medium text-ink transition hover:bg-canvas">
                      Asignar
                    </Link>
                  </span>
                ),
                <span key="u" className="whitespace-nowrap text-xs">
                  {c.last_contact_at ? timeAgo(c.last_contact_at) : "—"}
                </span>,
                <Link key="g" href={href} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-forest px-2.5 py-1 text-xs font-medium text-on-forest transition hover:bg-forest-deep">
                  <MessageCircle className="size-3.5" aria-hidden />
                  Ir a la conversación
                </Link>,
              ];
            })}
            empty={q || from || to || assigned !== "todos" ? "Ningún contacto coincide con los filtros" : `Ningún contacto con el tag ${tagLabel(tagFilter ?? SOCIAL_TAG)}`}
          />
        </>
      )}
    </div>
  );

  // --- Frases/Tags: primero frases, luego tags
  const phrasesSection = (
    <section className="space-y-4">
      <h2 className="text-lg font-medium text-ink">Frases</h2>
      <p className="text-sm text-ink-muted">
        Cuando escribe por primera vez un contacto con el tag <strong>{SOCIAL_TAG}</strong>, Prime busca estas frases en sus primeros mensajes. Si encuentra una, lo da de alta en esa vacante y le asigna
        responsable entre quienes la trabajan: al que tenga menos postulantes en proceso, y entre empatados al azar. No importan mayúsculas, acentos ni signos. Si caben dos frases, gana la más larga.
      </p>
      <PhraseForm profiles={(profiles ?? []).map((p) => ({ id: p.id, label: profileLabel.get(p.id) ?? p.title }))} />
      <SimpleTable
        headers={["Frase", "Vacante", "Desde", ""]}
        align={["left", "left", "left", "right"]}
        rows={(phrases ?? []).map((p) => [
          <span key="f" className="font-medium">&ldquo;{p.phrase}&rdquo;</span>,
          profileLabel.get(p.profile_id) ?? "—",
          fmtDate(p.created_at, { year: "numeric" }),
          <span key="a" className="inline-flex items-start justify-end gap-2">
            <PhraseContactsButton id={p.id} phrase={p.phrase} vacancy={profileLabel.get(p.profile_id) ?? "—"} profileId={p.profile_id} />
            <DeletePhraseButton id={p.id} phrase={p.phrase} />
          </span>,
        ])}
        empty="Todavía no hay frases asociadas"
      />
    </section>
  );

  // --- Tags
  const taggedRules = new Set((tagRules ?? []).map((t) => t.tag.trim().toLowerCase()));
  const tagsSection = (
    <section className="space-y-4">
      <h2 className="text-lg font-medium text-ink">Tags</h2>
      <p className="text-sm text-ink-muted">
        Cuando la IA de Whaapy le pone a un contacto uno de estos tags (ej. <strong>ventas telasist</strong>, al contestar qué vacante le interesa), Prime lo da de alta en esa vacante y le asigna
        responsable entre quienes la trabajan, aunque no traiga <strong>{SOCIAL_TAG}</strong>. Si un contacto trae tag y frase de vacantes distintas, gana el tag. A quien ya tiene reclutador en Prime no se le toca; si ya estaba en
        la vacante sin reclutador, se le asigna. Para los que ya traen el tag, pulsa &ldquo;Asignar los que ya traen tag de vacante&rdquo; (también corre solo cada mañana).
      </p>
      <TagForm
        profiles={(profiles ?? []).map((p) => ({ id: p.id, label: profileLabel.get(p.id) ?? p.title }))}
        tags={tags.filter((t) => t.name !== SOCIAL_TAG && t.name !== GENERIC_TAG && !t.name.startsWith("msg_") && !taggedRules.has(t.name.trim().toLowerCase()))}
      />
      <div className="flex justify-end">
        <TagAssignButton />
      </div>
      <SimpleTable
        headers={["Tag", "Vacante", "Desde", ""]}
        align={["left", "left", "left", "right"]}
        rows={(tagRules ?? []).map((t) => [
          <span key="t" className="font-medium">{t.tag}</span>,
          profileLabel.get(t.profile_id) ?? "—",
          fmtDate(t.created_at, { year: "numeric" }),
          <DeleteTagButton key="d" id={t.id} tag={t.tag} />,
        ])}
        empty="Todavía no hay tags asociados"
      />
      <h3 className="pt-2 text-base font-medium text-ink">Asignados por tag</h3>
      <p className="text-sm text-ink-muted">
        Los últimos 100 contactos que pasaron por el reparto por tag. Después de pulsar el botón, actualiza la página en un minuto para ver los nuevos.
      </p>
      {tagLeadsError ? (
        <p className={alertErrorClass}>No se pudo leer el registro: {tagLeadsError.message}</p>
      ) : (
        <SimpleTable
          headers={["Contacto", "Tag", "Vacante", "Reclutador", "Resultado", "Cuándo"]}
          align={["left", "left", "left", "left", "left", "left"]}
          rows={(tagLeads ?? []).map((l) => {
            const app = l.applications;
            const recruiter = app?.users?.full_name;
            const result = TAG_RESULT[l.status] ?? { label: l.status, tone: "neutral" as Tone };
            return [
              <span key="c" className="flex flex-col">
                {app ? (
                  <Link href={`/candidatos/${app.id}`} className="font-medium text-forest hover:underline">
                    {l.contact_name ?? fmtPhone(l.phone_e164 ?? "")}
                  </Link>
                ) : (
                  <span className="font-medium">{l.contact_name ?? fmtPhone(l.phone_e164 ?? "")}</span>
                )}
                {l.contact_name && l.phone_e164 && <span className="text-xs text-ink-muted">{fmtPhone(l.phone_e164)}</span>}
              </span>,
              l.social_tags?.tag ?? "—",
              (l.profile_id && profileLabel.get(l.profile_id)) ?? "—",
              recruiter ?? <span key="r" className="text-ink-muted">Sin asignar</span>,
              <span key="s" className="flex flex-col gap-0.5">
                <Pill tone={result.tone}>{result.label}</Pill>
                {l.detail && <span className="text-xs text-ink-muted">{l.detail}</span>}
              </span>,
              fmtDateTime(l.updated_at),
            ];
          })}
          empty={q ? "Nadie coincide con la búsqueda" : "Todavía nadie ha entrado por tag"}
        />
      )}
    </section>
  );

  const rulesTab = (
    <div className="space-y-8">
      {phrasesSection}
      {tagsSection}
    </div>
  );

  const filtered = desde || hasta || q || tagFilter !== SOCIAL_TAG || assigned !== "todos";

  return (
    <div>
      <PageHeader title="Captación redes sociales" subtitle={`Contactos de WhatsApp (Whaapy), a qué vacante entran y quién los lleva.`} />
      <form method="get" className="mb-5 flex flex-wrap items-end gap-3 rounded-card border border-line bg-surface p-4">
        <label className="text-xs font-medium text-ink-muted">
          Empezó desde
          <input type="date" name="desde" defaultValue={desde} max={today} className={`${inputClass} w-40`} />
        </label>
        <label className="text-xs font-medium text-ink-muted">
          hasta
          <input type="date" name="hasta" defaultValue={hasta} max={today} className={`${inputClass} w-40`} />
        </label>
        <label className="text-xs font-medium text-ink-muted">
          Nombre o teléfono
          <LiveSearch defaultValue={q} placeholder="Buscar" className={`${inputClass} w-52`} />
        </label>
        <label className="text-xs font-medium text-ink-muted">
          Contactos
          <select name="contactos" defaultValue={tagFilter ?? "todos"} className={`${inputClass} w-72`}>
            <option value="todos">Todos</option>
            {!tags.some((t) => t.name === SOCIAL_TAG) && <option value={SOCIAL_TAG}>{tagLabel(SOCIAL_TAG)}</option>}
            {tags.map((t) => (
              <option key={t.name} value={t.name}>
                {tagLabel(t.name)} · {t.count}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs font-medium text-ink-muted">
          Responsable
          <select name="responsable" defaultValue={assigned} className={`${inputClass} w-40`}>
            <option value="todos">Todos</option>
            <option value="sin">Sin asignar</option>
            <option value="con">Con responsable</option>
          </select>
        </label>
        <TabField fallback={tab} />
        <Button type="submit" variant="secondary">
          Filtrar
        </Button>
        {filtered && (
          <Link href="/captacion" className="pb-2 text-sm text-ink-muted hover:text-forest">
            Quitar filtros
          </Link>
        )}
        <p className="w-full text-xs text-ink-faint">La fecha es cuando la persona escribió por primera vez, no su última actividad.</p>
      </form>
      <Tabs
        initial={tab}
        syncParam="tab"
        items={[
          { key: "contactos", label: "Contactos", badge: error ? undefined : total, content: contactsTab },
          { key: "frases", label: "Frases/Tags", badge: (phrases ?? []).length + (tagRules ?? []).length, content: rulesTab },
        ]}
      />
    </div>
  );
}


/**
 * Responsable de cada postulación del contacto (las en proceso primero). Con una sola vacante basta el
 * nombre; con varias, cada uno con su vacante. Contratados y descartados se ven en gris.
 */
function Owners({ apps, assignHref }: { apps: OwnerApp[]; assignHref: string }) {
  return (
    <ul className="space-y-0.5">
      {apps.map((a) => (
        <li key={a.id} className={`text-sm ${a.active ? "" : "text-ink-faint"}`} title={`${a.title} · ${STAGE_LABELS[a.stage]}`}>
          {a.recruiter ? (
            <Link href={`/candidatos/${a.id}`} className="hover:text-forest hover:underline">
              {a.recruiter}
            </Link>
          ) : a.active ? (
            <span className="inline-flex items-center gap-2">
              <span className="text-xs text-amber">Sin asignar</span>
              <Link href={assignHref} className="rounded-lg border border-line bg-surface px-2 py-0.5 text-xs font-medium text-ink transition hover:bg-canvas">
                Asignar
              </Link>
            </span>
          ) : (
            <span>Sin responsable</span>
          )}
          {(apps.length > 1 || !a.active) && (
            <span className="text-xs text-ink-muted">
              {" "}
              · {a.title}
              {!a.active && ` (${STAGE_LABELS[a.stage].toLowerCase()})`}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
