"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { FileText, Search } from "lucide-react";
import { searchCandidates, type CandidateSearchHit } from "@/actions/candidates";
import { DISCARD_REASON_LABELS } from "@/lib/labels";
import { fmtDate } from "@/lib/format";
import { StagePill } from "@/components/ui/pill";
import { inputClass, labelClass } from "@/components/ui/form";

const MIN_CHARS = 3;

/**
 * "Buscar candidato" del alta: encuentra a una persona ya registrada, muestra a dónde ha aplicado y
 * su CV, y con "Usar" llena el formulario para postularla a otra vacante sin recapturar.
 */
export function CandidateSearch({ onPick }: { onPick: (hit: CandidateSearchHit) => void }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<CandidateSearchHit[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (q.length < MIN_CHARS) return;
    const run = ++latest.current;
    const timer = setTimeout(async () => {
      setLoading(true);
      const found = await searchCandidates(q);
      // Solo cuenta la respuesta de lo último que se tecleó.
      if (run !== latest.current) return;
      setHits(found);
      setLoading(false);
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  const short = query.trim().length < MIN_CHARS;

  return (
    <section className="rounded-card border border-line bg-canvas px-5 py-4">
      <label className={labelClass}>
        Buscar candidato
        <span className="relative mt-1 block">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPicked(null);
            }}
            // Enter aquí no debe guardar el formulario del alta.
            onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
            placeholder="Nombre, teléfono o correo"
            autoComplete="off"
            className={`${inputClass} pl-9`}
          />
        </span>
      </label>
      <p className="mt-1 text-xs text-ink-faint">Si la persona ya está registrada, úsala para postularla a otra vacante sin volver a capturarla.</p>

      {!short && loading && hits === null && <p className="mt-3 text-sm text-ink-muted">Buscando…</p>}
      {!short && hits !== null && hits.length === 0 && !loading && <p className="mt-3 text-sm text-ink-muted">Sin resultados. Captura a la persona abajo como candidato nuevo.</p>}

      {!short && hits !== null && hits.length > 0 && (
        <ul className={`mt-3 divide-y divide-line ${loading ? "opacity-60" : ""}`}>
          {hits.map((h) => (
            <li key={h.id} className="py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink">{h.full_name}</p>
                  <p className="text-xs text-ink-muted">{[h.phone, h.email, h.municipality].filter(Boolean).join(" · ")}</p>
                </div>
                <div className="flex shrink-0 items-center gap-3 text-sm">
                  {h.has_cv && h.cv_application_id ? (
                    <a href={`/candidatos/${h.cv_application_id}/cv`} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 font-medium text-forest hover:underline">
                      <FileText className="h-4 w-4" />
                      Ver CV
                    </a>
                  ) : (
                    <span className="text-xs text-ink-faint">Sin CV</span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPicked(h.id);
                      onPick(h);
                    }}
                    className="rounded-lg border border-forest px-3 py-1 text-xs font-medium text-forest transition hover:bg-mint"
                  >
                    {picked === h.id ? "En el formulario" : "Usar"}
                  </button>
                </div>
              </div>
              {h.history.length === 0 ? (
                <p className="mt-2 text-xs text-ink-muted">Sin postulaciones.</p>
              ) : (
                <ul className="mt-2 space-y-1.5 text-sm">
                  {h.history.map((r) => (
                    <li key={r.application_id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {r.is_mine ? (
                        <Link href={`/candidatos/${r.application_id}`} target="_blank" className="font-medium text-forest hover:underline">
                          {r.profile_title}
                        </Link>
                      ) : (
                        <span className="font-medium text-ink">{r.profile_title}</span>
                      )}
                      <span className="text-ink-muted">· {r.client_name}</span>
                      <StagePill stage={r.stage} />
                      {r.stage === "discarded" && r.discard_reason_key && <span className="text-xs text-ink-muted">{DISCARD_REASON_LABELS[r.discard_reason_key]}</span>}
                      <span className="text-xs text-ink-muted">· postuló el {fmtDate(r.applied_at, { day: "numeric", month: "short", year: "numeric" })}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
