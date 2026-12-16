/** Qué parámetros de la URL cuentan como filtro en cada página (0048). Lo demás (página, pestaña) no se guarda. */
export const FILTER_KEYS = {
  perfiles: ["client", "status", "q"],
  candidatos: ["client", "profile", "stage", "motivo", "channel", "q", "responsable", "pendientes", "reasignados", "orden", "view"],
} as const;

export type FilterPage = keyof typeof FILTER_KEYS;

/** Deja solo los filtros conocidos, en orden fijo: así se compara el actual con los guardados y no se guarda basura. */
export function cleanQuery(page: FilterPage, raw: string | URLSearchParams | Record<string, string | string[] | undefined>): string {
  const input =
    typeof raw === "string"
      ? new URLSearchParams(raw.replace(/^\?/, ""))
      : raw instanceof URLSearchParams
        ? raw
        : new URLSearchParams(Object.entries(raw).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
  const out = new URLSearchParams();
  for (const key of FILTER_KEYS[page]) {
    const value = input.get(key)?.trim();
    if (value) out.set(key, value.slice(0, 200));
  }
  return out.toString();
}
