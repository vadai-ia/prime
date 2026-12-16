"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bookmark, BookmarkPlus, X } from "lucide-react";
import { deleteFilter, saveFilter } from "@/actions/saved-filters";
import type { FilterPage } from "@/lib/saved-filters";

/**
 * Filtros guardados de una página (0048): cada quien ve solo los suyos. Abrir uno es ir a la URL con esos
 * filtros; la página los valida igual que si se escogieran a mano. "Guardar filtros" guarda los actuales.
 */
export function SavedFilters({
  page,
  path,
  items,
  current,
  missing,
}: {
  page: FilterPage;
  path: string;
  items: { id: string; name: string; query: string }[];
  /** Filtros actuales ya limpios (cleanQuery), para marcar el guardado que coincide. */
  current: string;
  missing: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const active = items.find((f) => f.query === current);

  function save() {
    setError(null);
    startTransition(async () => {
      const r = await saveFilter(page, name, current);
      if (!r.ok) return setError(r.error);
      setNaming(false);
      setName("");
      router.refresh();
    });
  }

  function remove(id: string, label: string) {
    if (!window.confirm(`¿Borrar el filtro guardado "${label}"?`)) return;
    setError(null);
    startTransition(async () => {
      const r = await deleteFilter(page, id);
      if (!r.ok) return setError(r.error);
      router.refresh();
    });
  }

  if (missing) return null;
  const chip = "inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition";

  return (
    <div className="mb-4">
      <div className={`flex flex-wrap items-center gap-2 ${pending ? "opacity-70" : ""}`}>
        <span className="flex items-center gap-1 text-xs text-ink-faint">
          <Bookmark className="size-3.5" aria-hidden />
          Mis filtros
        </span>
        {items.length === 0 && !naming && <span className="text-xs text-ink-faint">Aún no guardas ninguno.</span>}
        {items.map((f) => (
          <span key={f.id} className={`${chip} pr-1 ${active?.id === f.id ? "bg-forest text-on-forest" : "border border-line bg-surface text-ink-muted"}`}>
            <Link href={`${path}?${f.query}`} className={active?.id === f.id ? "" : "hover:text-ink"}>
              {f.name}
            </Link>
            <button
              type="button"
              onClick={() => remove(f.id, f.name)}
              disabled={pending}
              aria-label={`Borrar filtro ${f.name}`}
              title="Borrar"
              className="inline-flex size-4 items-center justify-center rounded-full opacity-70 hover:opacity-100"
            >
              <X className="size-3" aria-hidden />
            </button>
          </span>
        ))}
        {naming ? (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              placeholder="Nombre del filtro"
              aria-label="Nombre del filtro"
              className="w-44 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs text-ink outline-none focus:border-leaf focus:ring-2 focus:ring-leaf/25"
            />
            <button type="submit" disabled={pending || !name.trim()} className="rounded-lg bg-forest px-2.5 py-1 text-xs font-medium text-on-forest disabled:opacity-60">
              Guardar
            </button>
            <button type="button" onClick={() => setNaming(false)} className="text-xs text-ink-muted hover:text-ink">
              Cancelar
            </button>
          </form>
        ) : (
          current &&
          !active && (
            <button type="button" onClick={() => setNaming(true)} className={`${chip} border border-dashed border-leaf text-forest hover:bg-mint`}>
              <BookmarkPlus className="size-3.5" aria-hidden />
              Guardar filtros
            </button>
          )
        )}
      </div>
      {error && <p className="mt-1 text-xs text-danger">{error}</p>}
    </div>
  );
}
