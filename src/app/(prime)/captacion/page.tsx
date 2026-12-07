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
const TABS = ["contactos", "frases"] as const;
type Assigned = "todos" | "sin" | "con";

/** Lo que hizo el reparto automático cuando no terminó en una postulación con responsable. */
const LEAD_NOTE: Record<string, { label: string; tone: Tone }> = {
  no_recruiter: { label: "Vacante sin reclutadores", tone: "amber" },
  no_match: { label: "Sin frase", tone: "amber" },
  no_tag: { label: `Sin tag "${SOCIAL_TAG}"`, tone: "neutral" },
  blacklisted: { label: "Lista negra", tone: "danger" },
  error: { label: "Error", tone: "danger" },
};

/**
 * Captación por redes sociales (0038). Solo admin.
 * - Contactos: los de Whaapy (API, por fecha en que empezaron), con lo que hizo el reparto automático
 *   (social_leads: mensaje inicial, vacante detectada) y su responsable en Prime, buscado por teléfono.
 *   En Whaapy nadie tiene agente asignado (revisado el 7 dic): el responsable solo existe en Prime.
 * - Frases: qué frase del mensaje inicial manda a qué vacante.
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
  const assigned: Assigned = one(sp.responsable) === "sin" ? "sin" : one(sp.responsable) === "con" ? "con" : "todos";
  const tab = TABS.find((t) => t === one(sp.tab)) ?? "contactos";
  const today = utcIsoToZoned(new Date().toISOString()).date;
  const supabase = await createClient();

  // --- Contactos de Whaapy
  let contacts: WhaapyContact[] = [];
  let total = 0;
  let truncated = false;
  let error: string | null = null;
  const contactsPromise = whaapyEnabled()
    ? searchContacts({ tag: onlyTagged ? SOCIAL_TAG : undefined, search: q || undefined, createdFrom: from, createdTo: to }).then(
        (r) => ({ ...r, error: null as string | null }),
        (e: unknown) => ({ contacts: [], total: 0, truncated: false, error: e instanceof WhaapyError ? e.message : "No se pudo leer Whaapy" }),
      )
    : Promise.resolve({ contacts: [], total: 0, truncated: false, error: "Falta WHAAPY_API_KEY en el servidor." });

  const [{ data: phrases }, { data: profiles }, { data: users }, found] = await Promise.all([
    supabase.from("social_phrases").select("id, phrase, profile_id, created_at").order("created_at", { ascending: false }),
    supabase.from("job_profiles").select("id, title, status, clients(name)").neq("status", "closed").order("title"),
    supabase.from("users").select("id, full_name, email"),
    contactsPromise,
  ]);
  ({ contacts, total, truncated, error } = found);

  const profileLabel = new Map((profiles ?? []).map((p) => [p.id, `${p.title}${p.clients?.name ? ` · ${p.clients.name}` : ""}`]));
  const userName = new Map((users ?? []).map((u) => [u.id, u.full_name || u.email]));

  // Lo que hizo el reparto automático con cada contacto, y sus postulaciones en Prime (por teléfono).
  const ids = contacts.map((c) => c.id);
  const phones = [...new Set(contacts.map((c) => toE164Mx(c.phone_number)).filter((p): p is string => !!p))];
  const leadById = new Map<string, { first_message: string | null; status: string; profile_id: string | null; detail: string | null }>();
  const byPhone = new Map<string, OwnerApp[]>();
  const chunks = <T,>(list: T[]) => Array.from({ length: Math.ceil(list.length / 200) }, (_, i) => list.slice(i * 200, i * 200 + 200));
  await Promise.all([
    ...chunks(ids).map(async (part) => {
      const { data, error } = await supabase.from("social_leads").select("whaapy_contact_id, first_message, status, profile_id, detail").in("whaapy_contact_id", part);
      if (error) throw new Error(`No se pudo leer la captación: ${error.message}`);
      for (const l of data ?? []) leadById.set(l.whaapy_contact_id, l);
    }),
    ...chunks(phones).map(async (part) => {
      const { data, error } = await supabase
        .from("candidates")
        .select("phone_e164, applications!applications_candidate_id_fkey(id, stage, assigned_recruiter_id, created_at, job_profiles(title))")
        .in("phone_e164", part);
      // Sin la llave explícita (0034) falla; mejor un error visible que todos "Sin asignar".
      if (error) throw new Error(`No se pudieron leer los candidatos: ${error.message}`);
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
    }),
  ]);
  // Faltan nombres de vacantes cerradas a las que apuntó el reparto.
  const missingIds = [...new Set([...(phrases ?? []).map((p) => p.profile_id), ...[...leadById.values()].map((l) => l.profile_id)].filter((id): id is string => !!id && !profileLabel.has(id)))];
  if (missingIds.length) {
    const { data: closed } = await supabase.from("job_profiles").select("id, title, clients(name)").in("id", missingIds);
    for (const p of closed ?? []) profileLabel.set(p.id, `${p.title}${p.clients?.name ? ` · ${p.clients.name}` : ""} (cerrada)`);
  }

  const hasOwner = (c: WhaapyContact) => (byPhone.get(toE164Mx(c.phone_number) ?? "") ?? []).some((a) => a.active && a.recruiter);
  const ownedCount = contacts.filter(hasOwner).length;
  const shown = assigned === "todos" ? contacts : contacts.filter((c) => (assigned === "con" ? hasOwner(c) : !hasOwner(c)));

  const contactsTab = (
    <div>
      {!error && (
        <p className="mb-3 text-sm text-ink-muted">
          {total} {total === 1 ? "contacto" : "contactos"}
          {onlyTagged ? ` con el tag "${SOCIAL_TAG}"` : ""}
          {from || to ? " que empezaron en ese rango" : ""}
          {contacts.length ? ` · ${ownedCount} con responsable · ${contacts.length - ownedCount} sin asignar` : ""}
        </p>
      )}
      {error ? (
        <p className={alertErrorClass}>Whaapy: {error}</p>
      ) : (
        <>
          {truncated && <p className="mb-3 text-sm text-amber">Se muestran los {contacts.length} más recientes; usa la búsqueda o las fechas para encontrar el resto.</p>}
          <SimpleTable
            headers={["Contacto", "Empezó", "Mensaje inicial", "Vacante", "Responsable", "Último contacto", ""]}
            rows={shown.map((c) => {
              const phone = toE164Mx(c.phone_number);
              const apps = phone ? (byPhone.get(phone) ?? []) : [];
              const lead = leadById.get(c.id);
              const note = lead && !apps.length ? LEAD_NOTE[lead.status] : undefined;
              const href = contactHref(c.id, sp, "contactos");
              const vacancy = apps.length ? [...new Set(apps.filter((a) => a.active).map((a) => a.title))].join(", ") || apps[0]!.title : lead?.profile_id ? (profileLabel.get(lead.profile_id) ?? "—") : "—";
              return [
                <div key="c" className="min-w-0">
                  <Link href={href} className="block truncate font-medium text-forest hover:underline" title="Ver su conversación de WhatsApp">
                    {c.name || "Sin nombre"}
                  </Link>
                  <p className="flex flex-wrap items-center gap-1 text-xs text-ink-muted">
                    <span className="whitespace-nowrap">{fmtPhone(phone ?? c.phone_number)}</span>
                    {(c.tags ?? []).map((t) => (
                      <Pill key={t} tone={t.toLowerCase() === SOCIAL_TAG ? "info" : "neutral"} className="px-1.5 py-0 text-[10px]">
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
                  {vacancy}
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
            empty={q || from || to || assigned !== "todos" ? "Ningún contacto coincide con los filtros" : `Ningún contacto con el tag "${SOCIAL_TAG}"`}
          />
        </>
      )}
    </div>
  );

  // --- Frases
  const phrasesTab = (
    <div className="space-y-4">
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
          <DeletePhraseButton key="d" id={p.id} phrase={p.phrase} />,
        ])}
        empty="Todavía no hay frases asociadas"
      />
    </div>
  );

  const filtered = desde || hasta || q || !onlyTagged || assigned !== "todos";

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
          <input name="q" defaultValue={q} placeholder="Buscar" className={`${inputClass} w-52`} />
        </label>
        <label className="text-xs font-medium text-ink-muted">
          Contactos
          <select name="contactos" defaultValue={onlyTagged ? "fb" : "todos"} className={`${inputClass} w-40`}>
            <option value="fb">Solo tag &ldquo;{SOCIAL_TAG}&rdquo;</option>
            <option value="todos">Todos</option>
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
          { key: "frases", label: "Frases → vacante", badge: (phrases ?? []).length, content: phrasesTab },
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
