import "server-only";
import type { createClient } from "@/lib/supabase/server";
import type { Enums } from "@/lib/db/types";
import { searchContacts, whaapyEnabled, WhaapyError, type ContactSearch, type WhaapyContact } from "@/lib/integrations/whaapy";
import { SOCIAL_TAG } from "@/lib/social/phrases";
import { searchDigits, whatsappToE164 } from "@/lib/domain/phone";
import { utcIsoToZoned, zonedToUtcIso } from "@/lib/domain/time";
import { addDays } from "@/lib/email/schedule";

// Contactos de Captación (0038): los de Whaapy con lo que hizo el reparto (social_leads) y sus
// postulaciones en Prime (por teléfono). Lo usan la pantalla y la exportación, con los mismos filtros.
// Solo admin: quien lo llame ya pasó por requireAdmin / assertPermission("export").

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Get = (key: string) => string | undefined;

export type Assigned = "todos" | "sin" | "con";

export type CaptacionFilters = {
  q: string;
  /** Días locales (YYYY-MM-DD) tal como se eligieron. */
  desde?: string;
  hasta?: string;
  /** Mismo rango en UTC: de las 00:00 de "desde" a las 24:00 de "hasta". */
  from?: string;
  to?: string;
  /** Tag de Whaapy: "fb" por omisión, cualquier otro que se elija, o undefined (todos). */
  tag?: string;
  assigned: Assigned;
};

const isDay = (d: string | undefined) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined);

export function parseCaptacionFilters(get: Get): CaptacionFilters {
  const q = get("q")?.trim().slice(0, 100) ?? "";
  let desde = isDay(get("desde"));
  let hasta = isDay(get("hasta"));
  if (desde && hasta && desde > hasta) [desde, hasta] = [hasta, desde];
  const contactos = get("contactos");
  const responsable = get("responsable");
  return {
    q,
    desde,
    hasta,
    from: desde ? (zonedToUtcIso(desde, "00:00") ?? undefined) : undefined,
    to: hasta ? (zonedToUtcIso(addDays(hasta, 1), "00:00") ?? undefined) : undefined,
    tag: contactos === "todos" ? undefined : contactos?.trim() ? contactos.trim().slice(0, 100) : SOCIAL_TAG,
    assigned: responsable === "sin" ? "sin" : responsable === "con" ? "con" : "todos",
  };
}

/** Los filtros como query de la URL (para el enlace de exportar). */
export function captacionQuery(f: CaptacionFilters): URLSearchParams {
  const out = new URLSearchParams();
  if (f.q) out.set("q", f.q);
  if (f.desde) out.set("desde", f.desde);
  if (f.hasta) out.set("hasta", f.hasta);
  out.set("contactos", f.tag ?? "todos");
  if (f.assigned !== "todos") out.set("responsable", f.assigned);
  return out;
}

export function todayMx(): string {
  return utcIsoToZoned(new Date().toISOString()).date;
}

export type OwnerApp = { id: string; title: string; active: boolean; stage: Enums<"application_stage">; recruiter: string | null; created_at: string };
export type LeadInfo = { first_message: string | null; status: string; profile_id: string | null; detail: string | null };

export type SocialContactRow = {
  contact: WhaapyContact;
  phone: string | null;
  apps: OwnerApp[];
  lead: LeadInfo | undefined;
  /** Vacantes en proceso (o la última), o la que detectó el reparto. */
  vacancy: string | null;
  hasOwner: boolean;
};

export type SocialContacts = {
  /** Ya filtrados por responsable. */
  rows: SocialContactRow[];
  /** Los que devolvió Whaapy antes de filtrar por responsable. */
  fetched: number;
  ownedCount: number;
  total: number;
  truncated: boolean;
  error: string | null;
};

/**
 * Quién lleva al contacto. "Sin asignar" es que no tiene vacante y/o asesor (Prime, 10 dic): si tiene
 * postulaciones en proceso, cuentan solo esas; si todas están cerradas (contratado o descartado), cuenta
 * el reclutador que tuvo, porque ya pasó por una vacante con asesor y no es un contacto por asignar.
 */
export function ownersOf(apps: OwnerApp[]): string[] {
  const active = apps.filter((a) => a.active);
  return [...new Set((active.length ? active : apps).filter((a) => a.recruiter).map((a) => a.recruiter!))];
}

const label = (p:{ title: string; clients: { name: string } | null }) => `${p.title}${p.clients?.name ? ` · ${p.clients.name}` : ""}`;
const chunks = <T,>(list: T[]) => Array.from({ length: Math.ceil(list.length / 200) }, (_, i) => list.slice(i * 200, i * 200 + 200));

// La búsqueda en vivo vuelve a pintar la página en cada pausa al escribir: la lista de Whaapy (hasta
// 20 llamadas) se guarda un minuto por tag y fechas para no pedirla otra vez con cada letra.
const CACHE_MS = 60_000;
type Found = Awaited<ReturnType<typeof searchContacts>>;
const contactsCache = new Map<string, { at: number; found: Found }>();

async function fetchContacts(opts: ContactSearch): Promise<Found> {
  const key = JSON.stringify([opts.tag ?? null, opts.createdFrom ?? null, opts.createdTo ?? null, opts.maxPages ?? null]);
  const hit = contactsCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.found;
  const found = await searchContacts(opts);
  contactsCache.set(key, { at: Date.now(), found });
  for (const [k, v] of contactsCache) if (Date.now() - v.at >= CACHE_MS) contactsCache.delete(k);
  return found;
}

/** Tras cambiar algo de un contacto en Whaapy (p. ej. su nombre), para que se vea sin esperar el minuto. */
export function forgetSocialContactsCache(): void {
  contactsCache.clear();
}

/** Sin mayúsculas ni acentos: "jose" encuentra a "José". */
const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

/** Con 4 dígitos o más busca en el teléfono (solo dígitos); si no, en el nombre. */
function matchesSearch(c: WhaapyContact, q: string): boolean {
  const digits = searchDigits(q);
  if (digits) return c.phone_number.replace(/\D/g, "").includes(digits);
  return fold(c.name ?? "").includes(fold(q));
}

export async function loadSocialContacts(supabase: Supabase, f: CaptacionFilters, opts: { maxPages?: number } = {}): Promise<SocialContacts> {
  if (!whaapyEnabled()) return { rows: [], fetched: 0, ownedCount: 0, total: 0, truncated: false, error: "Falta WHAAPY_API_KEY en el servidor." };
  let found: { contacts: WhaapyContact[]; total: number; truncated: boolean };
  try {
    // A Whaapy solo van tag y fechas; la búsqueda por nombre o teléfono se hace aquí.
    found = await fetchContacts({ tag: f.tag, createdFrom: f.from, createdTo: f.to, maxPages: opts.maxPages });
  } catch (e) {
    return { rows: [], fetched: 0, ownedCount: 0, total: 0, truncated: false, error: e instanceof WhaapyError ? e.message : "No se pudo leer Whaapy" };
  }
  const contacts = f.q ? found.contacts.filter((c) => matchesSearch(c, f.q)) : found.contacts;
  if (f.q) found = { ...found, total: contacts.length };

  const { data: users } = await supabase.from("users").select("id, full_name, email");
  const userName = new Map((users ?? []).map((u) => [u.id, u.full_name || u.email]));

  const ids = contacts.map((c) => c.id);
  const phones = [...new Set(contacts.map((c) => whatsappToE164(c.phone_number)).filter((p): p is string => !!p))];
  const leadById = new Map<string, LeadInfo>();
  const byPhone = new Map<string, OwnerApp[]>();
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

  // Nombre de la vacante que detectó el reparto (abierta o cerrada).
  const leadProfileIds = [...new Set([...leadById.values()].map((l) => l.profile_id).filter((id): id is string => !!id))];
  const profileLabel = new Map<string, string>();
  for (const part of chunks(leadProfileIds)) {
    const { data } = await supabase.from("job_profiles").select("id, title, status, clients(name)").in("id", part);
    for (const p of data ?? []) profileLabel.set(p.id, `${label(p)}${p.status === "closed" ? " (cerrada)" : ""}`);
  }

  const all = contacts.map((contact): SocialContactRow => {
    const phone = whatsappToE164(contact.phone_number);
    const apps = phone ? (byPhone.get(phone) ?? []) : [];
    const lead = leadById.get(contact.id);
    const vacancy = apps.length
      ? [...new Set(apps.filter((a) => a.active).map((a) => a.title))].join(", ") || apps[0]!.title
      : lead?.profile_id
        ? (profileLabel.get(lead.profile_id) ?? null)
        : null;
    return { contact, phone, apps, lead, vacancy, hasOwner: ownersOf(apps).length > 0 };
  });
  const ownedCount = all.filter((r) => r.hasOwner).length;
  const rows = f.assigned === "todos" ? all : all.filter((r) => (f.assigned === "con" ? r.hasOwner : !r.hasOwner));
  return { rows, fetched: all.length, ownedCount, total: found.total, truncated: found.truncated, error: null };
}
