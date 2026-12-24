"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { fetchPhraseContacts, type PhraseContactsResult } from "@/actions/social";
import { Modal } from "@/components/ui/modal";
import { Pill } from "@/components/ui/pill";
import { fmtDateTime, fmtPhone } from "@/lib/format";
import { STAGE_LABELS, STAGE_TONES } from "@/lib/labels";
import { contactHref } from "./filters";

/** "Ver candidatos" de una frase: solo quienes llegaron con ella. */
export function PhraseContactsButton({ id, phrase, vacancy, profileId }: { id: string; phrase: string; vacancy: string; profileId: string }) {
  return (
    <Modal
      size="lg"
      title={<>Llegaron con &ldquo;{phrase}&rdquo;</>}
      subtitle={vacancy}
      trigger={(open) => (
        <button type="button" onClick={open} className="whitespace-nowrap rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink transition hover:bg-canvas">
          Ver candidatos
        </button>
      )}
    >
      {() => <PhraseContacts id={id} profileId={profileId} />}
    </Modal>
  );
}

function PhraseContacts({ id, profileId }: { id: string; profileId: string }) {
  const [result, setResult] = useState<PhraseContactsResult | null>(null);
  useEffect(() => {
    let alive = true;
    fetchPhraseContacts(id)
      .catch((): PhraseContactsResult => ({ error: "No se pudo cargar la lista. Cierra e inténtalo de nuevo." }))
      .then((r) => {
        if (alive) setResult(r);
      });
    return () => {
      alive = false;
    };
  }, [id]);

  if (!result) return <p className="text-sm text-ink-muted">Cargando…</p>;
  if ("error" in result) return <p className="text-sm text-danger">{result.error}</p>;
  const { contacts } = result;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="text-ink-muted">
          {contacts.length} {contacts.length === 1 ? "persona" : "personas"}
        </span>
        <Link href={`/candidatos?profile=${profileId}`} className="text-forest hover:underline">
          Ver todos los de la vacante
        </Link>
      </div>
      {contacts.length === 0 ? (
        <p className="rounded-card border border-line bg-surface p-4 text-sm text-ink-muted">Todavía nadie ha llegado con esta frase.</p>
      ) : (
        <ul className="divide-y divide-line rounded-card border border-line bg-surface">
          {contacts.map((c) => {
            const app = c.application;
            return (
              <li key={c.contactId} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <Link href={app ? `/candidatos/${app.id}` : contactHref(c.contactId, {}, "frases")} className="font-medium text-forest hover:underline">
                    {c.name || "Sin nombre"}
                  </Link>
                  <p className="text-xs text-ink-muted">
                    {c.phone ? `${fmtPhone(c.phone)} · ` : ""}
                    {fmtDateTime(c.registeredAt)}
                  </p>
                  {c.firstMessage && (
                    <p className="line-clamp-2 text-xs text-ink-faint" title={c.firstMessage}>
                      {c.firstMessage}
                    </p>
                  )}
                </div>
                <div className="flex flex-col items-end gap-1 text-right text-xs text-ink-muted">
                  {app ? <Pill tone={STAGE_TONES[app.stage]}>{STAGE_LABELS[app.stage]}</Pill> : <Pill tone="amber">Sin postulación</Pill>}
                  {app && <span>{app.recruiter ?? "Sin asignar"}</span>}
                  {app?.otherVacancy && <span>En otra vacante: {app.otherVacancy}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
