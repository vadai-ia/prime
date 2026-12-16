import type { PsychFitRow, PsychMinimum } from "./json";

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * Comparativo del psicométrico contra los mínimos de la vacante (reunión del 16 dic 2026): una fila por
 * mínimo con puntaje en el reporte, `fit_pct` = porcentaje de mínimos que cumple, y un veredicto sugerido
 * (no recomendable si falla una escala bloqueante). Las escalas que el reporte no trae no cuentan.
 */
export function buildPsychFit(
  minimums: PsychMinimum[],
  blocking: PsychMinimum[],
  scores: { scale: string; score: number | null }[],
): { rows: PsychFitRow[]; fitPct: number | null; suggested: "fit" | "fit_with_reservations" | "not_recommended" | null } {
  const byScale = new Map(scores.filter((s) => s.score !== null && Number.isFinite(s.score)).map((s) => [fold(s.scale), Math.round(s.score as number)]));
  const rows: PsychFitRow[] = [];
  for (const m of minimums) {
    const score = byScale.get(fold(m.scale));
    if (score === undefined) continue;
    const block = blocking.find((b) => fold(b.scale) === fold(m.scale));
    rows.push({ scale: m.scale, min: m.min, score, ok: score >= m.min, blocking: !!block && score < block.min });
  }
  if (rows.length === 0) return { rows, fitPct: null, suggested: null };
  const fitPct = Math.round((rows.filter((r) => r.ok).length / rows.length) * 100);
  const suggested = rows.some((r) => r.blocking) ? "not_recommended" : fitPct === 100 ? "fit" : "fit_with_reservations";
  return { rows, fitPct, suggested };
}
