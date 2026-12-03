"use client";

import { inputClass, labelClass } from "@/components/ui/form";

export type OwnerTeams = Record<string, { id: string; full_name: string }[]>;

/**
 * Responsable del postulante al darlo de alta (solo admin, 0037): uno de los reclutadores de la vacante
 * elegida. Sin responsable, solo lo ven los administradores hasta que se le asigne en su ficha.
 */
export function OwnerSelect({
  team,
  value,
  onChange,
  name,
  disabled,
  className = "",
}: {
  /** Reclutadores de la vacante elegida; `null` = todavía no hay vacante. */
  team: { id: string; full_name: string }[] | null;
  value: string;
  onChange: (id: string) => void;
  name?: string;
  disabled?: boolean;
  className?: string;
}) {
  const hint = !team
    ? "Elige primero la vacante."
    : team.length === 0
      ? "Esta vacante no tiene reclutadores: agrégalos en la vacante, pestaña Reclutadores."
      : value
        ? "Solo el responsable y los administradores verán a este candidato."
        : "Sin responsable, solo lo ven los administradores hasta que se le asigne.";
  return (
    <label className={`${labelClass} ${className}`}>
      Responsable
      <select name={name} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled || !team || team.length === 0} className={inputClass}>
        <option value="">Sin responsable</option>
        {(team ?? []).map((r) => (
          <option key={r.id} value={r.id}>
            {r.full_name}
          </option>
        ))}
      </select>
      <span className="mt-1 block text-xs font-normal text-ink-muted">{hint}</span>
    </label>
  );
}
