import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/pill";
import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { inputClass, alertErrorClass } from "@/components/ui/form";
import { STAGE_LABELS, type Tone } from "@/lib/labels";
import type { Enums } from "@/lib/db/types";
import { SimpleTable } from "../reportes/simple-table";
import { searchContacts, whaapyEnabled, WhaapyError, type WhaapyContact } from "@/lib/integrations/whaapy";
import { SOCIAL_TAG } from "@/lib/social/phrases";
import { toE164Mx } from "@/lib/domain/phone";
import { fmtDate, fmtDateTime, fmtPhone, timeAgo } from "@/lib/format";
import { utcIsoToZoned, zonedToUtcIso } from "@/lib/domain/time";
import { addDays } from "@/lib/email/schedule";
import { DeletePhraseButton, PhraseForm, TabField } from "./phrase-forms";
import { contactHref } from "./filters";

export const metadata: Metadata = { title: "Captación redes sociales · Prime HR Innovation" };

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : undefined);
const day = (v: string | string[] | undefined) => {
  const d = one(v);
  return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined;
};
const TABS = ["registro", "frases", "contactos"] as const;

const LEAD_STATUS: Record<string, { label: string; tone: Tone }> = {
  assigned: { label: "Asignado", tone: "mint" },
  no_recruiter: { label: "Sin reclutadores en la vacante", tone: "amber" },
  already_applied: { label: "Ya estaba postulado", tone: "info" },
  no_match: { label: "Sin frase", tone: "amber" },
  no_tag: { label: `Sin tag "${SOCIAL_TAG}"`, tone: "neutral" },
  blacklisted: { label: "Lista negra", tone: "danger" },
  error: { label: "Error", tone: "danger" },
};

/**
 * Captación por redes sociales (0038). Solo admin. Tres vistas:
 * - Frases: qué frase del mensaje inicial manda a qué vacante.
 * - Registro: qué pasó con cada contacto que avisó el webhook (contact.created).
 * - Contactos de Whaapy con el tag "fb", directo de la API, cruzados por teléfono con candidatos.
 */
export default async function CaptacionPage(props: { searchParams: Promise<Search> }) {
  await requireAdmin();
  const sp = await props.searchParams;
  const q = one(sp.q)?.trim().slice(0, 100) ?? "";
  // Rango por fecha en que empezó (días locales de México): de las 00:00 de "desde" a las 24:00 de "hasta".
  let desde = day(sp.desde);
  let hasta = day(sp.hasta);
  if (desde && hasta && desde > hasta) [desde, hasta] = [hasta, desde];
  const from = desde ? (zonedToUtcIso(desde, "00:00") ?? undefined) : undefined;
  const to = hasta ? (zonedToUtcIso(addDays(hasta, 1), "00:00") ?? undefined) : undefined;
  const onlyTagged = one(sp.contactos) !== "todos";
  const tab = TABS.find((t) => t === one(sp.tab)) ?? "registro";
  const today = utcIsoToZoned(new Date().toISOString()).date;
  const supabase = await createClient();

  let leadsQuery = supabase
    .from("social_leads")
    .select("whaapy_contact_id, phone_e164, contact_name, first_message, status, profile_id, application_id, detail, created_at, updated_at, applications(assigned_recruiter_id)")
    .order("created_at", { ascending: false })
    .limit(500);
  if (from) leadsQuery = leadsQuery.gte("created_at", from);
  if (to) leadsQuery = leadsQuery.lt("created_at", to);
  if (q) {
    const digits = q.replace(/\D/g, "");
    const like = q.replace(/[%_,()]/g, " ");
    leadsQuery = digits.length >= 3 ? leadsQuery.ilike("phone_e164", `%${digits}%`) : leadsQuery.ilike("contact_name", `%${like}%`);
  }

  const [{ data: phrases }, { data: profiles }, { data: leads }, { data: users }] = await Promise.all([
    supabase.from("social_phrases").select("id, phrase, profile_id, created_at").order("created_at", { ascending: false }),
    supabase.from("job_profiles").select("id, title, status, clients(name)").neq("status", "closed").order("title"),
    leadsQuery,
    supabase.from("users").select("id, full_name, email"),
  ]);

  const profileLabel = new Map((profiles ?? []).map((p) => [p.id, `${p.title}${p.clients?.name ? ` · ${p.clients.name}` : ""}`]));
  // Las frases pueden apuntar a una vacante ya cerrada (no sale en el select): se busca su nombre aparte.
  const missingIds = [...new Set([...(phrases ?? []).map((p) => p.profile_id), ...(leads ?? []).map((l) => l.profile_id)].filter((id): id is string => !!id && !profileLabel.has(id)))];
  if (missingIds.length) {
    const { data: closed } = await supabase.from("job_profiles").select("id, title, clients(name)").in("id", missingIds);
    for (const p of closed ?? []) profileLabel.set(p.id, `${p.title}${p.clients?.name ? ` · ${p.clients.name}` : ""} (cerrada)`);
  }
  const userName = new Map((users ?? []).map((u) => [u.id, u.full_name || u.email]));

  // --- Frases
  const phrasesTab = (
    <div className="space-y-4">
      <p className="text-sm text-ink-muted">
        Cuando Whaapy avisa de un contacto nuevo con el tag <strong>{SOCIAL_TAG}</strong>, Prime busca estas frases en sus primeros mensajes. Si encuentra una, lo da de alta en esa vacante y le asigna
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
          <DeletePhraseButton key="d" id={p.id} phrase={p.phrase} />,
        ])}
        empty="Todavía no hay frases asociadas"
      />
    </div>
  );

  // --- Contactos de Whaapy con el tag
  let contacts: WhaapyContact[] = [];
  let total = 0;
  let truncated = false;
  let error: string | null = null;
  if (!whaapyEnabled()) error = "Falta WHAAPY_API_KEY en el servidor.";
  else {
    try {
      ({ contacts, total, truncated } = await searchContacts({ tag: onlyTagged ? SOCIAL_TAG : undefined, search: q || undefined, createdFrom: from, createdTo: to }));
    } catch (e) {
      error = e instanceof WhaapyError ? e.message : "No se pudo leer Whaapy";
    }
  }
  // Postulaciones de quien ya es candidato (por teléfono), con su responsable: de las dos tablas.
  const phones = [...new Set([...contacts.map((c) => toE164Mx(c.phone_number)), ...(leads ?? []).map((l) => l.phone_e164)].filter((p): p is string => !!p))];
  const byPhone = new Map<string, OwnerApp[]>();
  for (let i = 0; i < phones.length; i += 200) {
    const { data } = await supabase
      .from("candidates")
      .select("phone_e164, applications(id, stage, assigned_recruiter_id, created_at, job_profiles(title))")
      .in("phone_e164", phones.slice(i, i + 200));
    for (const row of data ?? []) {
      const apps = (row.applications ?? [])
        .map((a) => ({
          id: a.id,
          title: a.job_profiles?.title ?? "Postulación",
          active: a.stage !== "hired" && a.stage !== "discarded",
          stage: a.stage,
          recruiter: a.assigned_recruiter_id ? (userName.get(a.assigned_recruiter_id) ?? "Reclutador") : null,
          created_at: a.created_at,
        }))
        .sort((x, y) => Number(y.active) - Number(x.active) || y.created_at.localeCompare(x.created_at));
      byPhone.set(row.phone_e164, apps);
    }
  }
  const knownCount = contacts.filter((c) => byPhone.has(toE164Mx(c.phone_number) ?? "")).length;

  // --- Registro
  const leadsTab = (
    <SimpleTable
      headers={["Contacto", "Mensaje inicial", "Vacante", "Resultado", "Responsable", "Empezó"]}
      rows={(leads ?? []).map((l) => {
        const st = LEAD_STATUS[l.status] ?? { label: l.status, tone: "neutral" as Tone };
        const own = l.phone_e164 ? (byPhone.get(l.phone_e164) ?? []) : [];
        return [
          <div key="c" className="min-w-0">
            <Link href={contactHref(l.whaapy_contact_id, sp, "registro")} className="font-medium text-forest hover:underline" title="Ver su conversación de WhatsApp">
              {l.contact_name || "Sin nombre"}
            </Link>
            <p className="text-xs text-ink-muted">
              {fmtPhone(l.phone_e164)}
              {l.application_id && (
                <>
                  {" · "}
                  <Link href={`/candidatos/${l.application_id}`} className="hover:text-forest hover:underline">
                    Ficha
                  </Link>
                </>
              )}
            </p>
          </div>,
          <p key="m" className="max-w-72 truncate text-xs text-ink-muted" title={l.first_message ?? undefined}>
            {l.first_message ?? "—"}
          </p>,
          l.profile_id ? profileLabel.get(l.profile_id) ?? "—" : "—",
          <div key="s" title={l.detail ?? undefined}>
            <Pill tone={st.tone}>{st.label}</Pill>
          </div>,
          own.length ? <Owners key="r" apps={own} /> : l.applications?.assigned_recruiter_id ? (userName.get(l.applications.assigned_recruiter_id) ?? "—") : "—",
          <span key="w" className="whitespace-nowrap text-xs" title={`Última revisión: ${fmtDateTime(l.updated_at)}`}>
            {fmtDateTime(l.created_at)}
          </span>,
        ];
      })}
      empty={from || to || q ? "Ningún contacto en ese rango o búsqueda" : "Todavía no llega ningún contacto nuevo por el webhook"}
    />
  );


  const contactsTab = (
    <div>
      {!error && (
        <p className="mb-3 text-sm text-ink-muted">
          {total} {total === 1 ? "contacto" : "contactos"}
          {onlyTagged ? ` con el tag "${SOCIAL_TAG}"` : ""}
          {from || to ? " que empezaron en ese rango" : ""}
          {contacts.length ? ` · ${knownCount} ya son candidatos` : ""}
        </p>
      )}
      {error ? (
        <p className={alertErrorClass}>Whaapy: {error}</p>
      ) : (
        <>
          {truncated && <p className="mb-3 text-sm text-amber">Se muestran los {contacts.length} más recientes; usa la búsqueda para encontrar el resto.</p>}
          <SimpleTable
            headers={["Contacto", "Teléfono", "Tags", "Ciudad", "Empezó", "Último contacto", "Responsable"]}
            rows={contacts.map((c) => {
              const phone = toE164Mx(c.phone_number);
              return [
                <div key={c.id} className="min-w-0">
                  <Link href={contactHref(c.id, sp, "contactos")} className="block truncate font-medium text-forest hover:underline" title="Ver su conversación de WhatsApp">
                    {c.name || "Sin nombre"}
                  </Link>
                  {c.email && <p className="truncate text-xs text-ink-muted">{c.email}</p>}
                </div>,
                <span key="p" className="whitespace-nowrap">
                  {fmtPhone(phone ?? c.phone_number)}
                </span>,
                <div key="t" className="flex flex-wrap gap-1">
                  {(c.tags ?? []).map((t) => (
                    <Pill key={t} tone={t.toLowerCase() === SOCIAL_TAG ? "info" : "neutral"}>
                      {t}
                    </Pill>
                  ))}
                </div>,
                c.city || "—",
                <span key="e" className="whitespace-nowrap text-xs">{fmtDateTime(c.created_at)}</span>,
                c.last_contact_at ? timeAgo(c.last_contact_at) : "—",
                phone && byPhone.has(phone) ? <Owners key="c" apps={byPhone.get(phone)!} /> : <Pill key="c">Nuevo</Pill>,
              ];
            })}
            empty={q || from || to ? "Ningún contacto coincide con el rango o la búsqueda" : `Ningún contacto con el tag "${SOCIAL_TAG}"`}
          />
        </>
      )}
    </div>
  );

  return (
    <div>
      <PageHeader title="Captación redes sociales" subtitle={`Contactos de WhatsApp (Whaapy) con el tag "${SOCIAL_TAG}" y a qué vacante entran.`} />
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
          <input name="q" defaultValue={q} placeholder="Buscar" className={`${inputClass} w-52`} />
        </label>
        <label className="text-xs font-medium text-ink-muted">
          Contactos de Whaapy
          <select name="contactos" defaultValue={onlyTagged ? "fb" : "todos"} className={`${inputClass} w-44`}>
            <option value="fb">Solo tag &ldquo;{SOCIAL_TAG}&rdquo;</option>
            <option value="todos">Todos</option>
          </select>
        </label>
        <TabField fallback={tab} />
        <Button type="submit" variant="secondary">
          Filtrar
        </Button>
        {(desde || hasta || q || !onlyTagged) && (
          <Link href="/captacion" className="pb-2 text-sm text-ink-muted hover:text-forest">
            Quitar filtros
          </Link>
        )}
        <p className="w-full text-xs text-ink-faint">La fecha es cuando la persona escribió por primera vez, no su última actividad. Aplica al Registro y a los contactos de Whaapy.</p>
      </form>
      <Tabs
        initial={tab}
        syncParam="tab"
        items={[
          { key: "registro", label: "Registro", badge: (leads ?? []).filter((l) => l.status === "no_match").length || undefined, content: leadsTab },
          { key: "frases", label: "Frases → vacante", badge: (phrases ?? []).length, content: phrasesTab },
          { key: "contactos", label: onlyTagged ? `Contactos "${SOCIAL_TAG}" en Whaapy` : "Contactos en Whaapy", badge: error ? undefined : total, content: contactsTab },
        ]}
      />
    </div>
  );
}

type OwnerApp = { id: string; title: string; active: boolean; stage: Enums<"application_stage">; recruiter: string | null; created_at: string };

/**
 * Responsable de cada postulación del contacto (las en proceso primero). Con una sola vacante basta el
 * nombre; con varias, cada uno con su vacante. Contratados y descartados se ven en gris.
 */
function Owners({ apps }: { apps: OwnerApp[] }) {
  if (!apps.length) return <span className="text-xs text-ink-muted">Candidato sin postulaciones</span>;
  return (
    <ul className="space-y-0.5">
      {apps.map((a) => (
        <li key={a.id} className={`text-sm ${a.active ? "" : "text-ink-faint"}`} title={`${a.title} · ${STAGE_LABELS[a.stage]}`}>
          <Link href={`/candidatos/${a.id}`} className="hover:text-forest hover:underline">
            {a.recruiter ?? <span className={a.active ? "text-amber" : ""}>Sin responsable</span>}
          </Link>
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
