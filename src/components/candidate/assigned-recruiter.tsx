"use client";

import { useActionState } from "react";
import { assignApplicationRecruiter } from "@/actions/assignments";

/**
 * Responsable del postulante (0037): solo él y los admins lo ven. El admin lo elige en el select, entre
 * quienes trabajan la vacante; el reclutador solo lee quién es (siempre él mismo).
 */
export function AssignedRecruiter({
  applicationId,
  recruiterId,
  recruiterName,
  team,
}: {
  applicationId: string;
  recruiterId: string | null;
  recruiterName: string | null;
  /** Reclutadores de la vacante; `null` = quien mira no puede cambiarlo. */
  team: { id: string; full_name: string }[] | null;
}) {
  const [state, action, pending] = useActionState(assignApplicationRecruiter, undefined);

  if (!team) {
    return (
      <p className="mt-3 text-xs text-ink-muted">
        Responsable: <span className="font-medium text-ink">{recruiterName ?? "Sin responsable"}</span>
      </p>
    );
  }

  // Quien ya no trabaja la vacante (contratados o descartados que conservó) sigue saliendo en la lista.
  const options = recruiterId && !team.some((r) => r.id === recruiterId) ? [{ id: recruiterId, full_name: `${recruiterName ?? "Reclutador"} (ya no trabaja la vacante)` }, ...team] : team;

  return (
    <form action={action} className="mt-3 flex flex-wrap items-center gap-2 text-xs">
      <input type="hidden" name="application_id" value={applicationId} />
      <label htmlFor="recruiter_id" className="text-ink-muted">
        Responsable
      </label>
      <select id="recruiter_id" name="recruiter_id" key={recruiterId ?? "none"} defaultValue={recruiterId ?? ""} className="min-w-0 max-w-full rounded-lg border border-line bg-surface px-2 py-1.5 text-xs text-ink">
        <option value="">Sin responsable</option>
        {options.map((r) => (
          <option key={r.id} value={r.id}>
            {r.full_name}
          </option>
        ))}
      </select>
      <button type="submit" disabled={pending} className="rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-ink transition hover:bg-canvas disabled:opacity-60">
        {pending ? "Guardando…" : "Guardar"}
      </button>
      {!recruiterId && !state && <span className="text-amber">Sin responsable: solo lo ven los administradores.</span>}
      {team.length === 0 && <span className="text-amber">Esta vacante no tiene reclutadores; agrégalos en la vacante, pestaña Reclutadores.</span>}
      {state?.error && (
        <span role="alert" className="text-danger">
          {state.error}
        </span>
      )}
      {state?.ok && <span className="text-forest">{state.message}</span>}
    </form>
  );
}
