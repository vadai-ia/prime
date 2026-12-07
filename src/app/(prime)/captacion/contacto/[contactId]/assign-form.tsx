"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { assignSocialContact } from "@/actions/social";
import { inputClass, labelClass } from "@/components/ui/form";
import { Button } from "@/components/ui/button";

export type TeamMember = { id: string; full_name: string; load: number };

/**
 * Dar de alta al contacto en una vacante y elegir responsable entre quienes la trabajan. Cada uno trae
 * cuántos postulantes en proceso lleva en esa vacante; el de menos sale primero y marcado.
 */
export function AssignForm({ contactId, vacancies, teams, defaultProfileId }: { contactId: string; vacancies: { id: string; label: string }[]; teams: Record<string, TeamMember[]>; defaultProfileId?: string }) {
  const [state, action, pending] = useActionState(assignSocialContact, undefined);
  const [profileId, setProfileId] = useState(defaultProfileId ?? "");
  const team = profileId ? (teams[profileId] ?? []) : null;
  const min = team?.length ? Math.min(...team.map((t) => t.load)) : 0;
  const [recruiterId, setRecruiterId] = useState("");
  const suggested = team?.find((t) => t.load === min)?.id ?? "";
  // Al cambiar de vacante se propone al sugerido; el admin puede elegir a otro.
  const selected = team && (recruiterId === "" || team.some((t) => t.id === recruiterId)) ? recruiterId || suggested : "";

  if (state?.ok && state.applicationId) {
    return (
      <p className="text-sm text-forest">
        {state.message}{" "}
        <Link href={`/candidatos/${state.applicationId}`} className="font-medium underline">
          Abrir ficha
        </Link>
      </p>
    );
  }

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="contact_id" value={contactId} />
      <label className={labelClass}>
        Vacante
        <select
          name="profile_id"
          required
          value={profileId}
          onChange={(e) => {
            setProfileId(e.target.value);
            setRecruiterId("");
          }}
          className={inputClass}
        >
          <option value="" disabled>
            Elige…
          </option>
          {vacancies.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
      </label>

      {team && (
        <fieldset>
          <legend className={labelClass}>Responsable</legend>
          {team.length === 0 ? (
            <p className="mt-1 text-xs text-amber">Esta vacante no tiene reclutadores: agrégalos en la vacante, pestaña Reclutadores. Si lo das de alta así, queda sin responsable.</p>
          ) : (
            <ul className="mt-1 space-y-1">
              {team.map((t) => (
                <li key={t.id}>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-line px-2.5 py-1.5 text-sm has-checked:border-leaf has-checked:bg-mint/40">
                    <input type="radio" name="recruiter_id" value={t.id} checked={selected === t.id} onChange={() => setRecruiterId(t.id)} />
                    <span className="min-w-0 flex-1 truncate">{t.full_name}</span>
                    <span className="whitespace-nowrap text-xs text-ink-muted">{t.load} en proceso</span>
                    {t.load === min && <span className="rounded-full bg-mint px-1.5 text-[10px] font-medium text-forest">sugerido</span>}
                  </label>
                </li>
              ))}
            </ul>
          )}
          {team.length === 0 && <input type="hidden" name="recruiter_id" value="" />}
        </fieldset>
      )}

      <Button type="submit" disabled={pending || !profileId} className="w-full">
        {pending ? "Dando de alta…" : "Dar de alta y asignar"}
      </Button>
      {state?.error && (
        <p role="alert" className="text-xs text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}
