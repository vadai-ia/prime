// Filtros de Captación que viajan en la URL. La conversación de un contacto recibe los de la lista en
// ?volver= para que "Volver" regrese a la misma pestaña y con el mismo rango. Solo se conservan estas
// llaves: nada de URLs ajenas.

type Search = Record<string, string | string[] | undefined>;

const KEYS = ["desde", "hasta", "q", "contactos", "responsable", "tab"] as const;

/** Query de la lista (sin "?") con sus filtros y la pestaña indicada. */
export function listQuery(sp: Search, tab: string): string {
  const out = new URLSearchParams();
  for (const k of KEYS) {
    const v = sp[k];
    if (k !== "tab" && typeof v === "string" && v) out.set(k, v.slice(0, 100));
  }
  out.set("tab", tab);
  return out.toString();
}

/** Enlace de regreso a Captación a partir de ?volver=, limpio. */
export function backHref(volver: string | string[] | undefined): string {
  if (typeof volver !== "string" || !volver) return "/captacion";
  const parsed = new URLSearchParams(volver.replace(/^\?/, ""));
  const out = new URLSearchParams();
  for (const k of KEYS) {
    const v = parsed.get(k);
    if (v) out.set(k, v.slice(0, 100));
  }
  const q = out.toString();
  return q ? `/captacion?${q}` : "/captacion";
}

export function contactHref(contactId: string, sp: Search, tab: string): string {
  return `/captacion/contacto/${encodeURIComponent(contactId)}?volver=${encodeURIComponent(listQuery(sp, tab))}`;
}
