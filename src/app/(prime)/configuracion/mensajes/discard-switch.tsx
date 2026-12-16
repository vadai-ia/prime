"use client";

import { useState, useTransition } from "react";
import { setDiscardEmailEnabled } from "@/actions/messages";

/** "Enviar correo de descarte": apagado, al descartar no se le avisa al candidato (0049). */
export function DiscardSwitch({ enabled: initial, available }: { enabled: boolean; available: boolean }) {
  const [enabled, setEnabled] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function toggle() {
    const next = !enabled;
    setError(null);
    setEnabled(next);
    startTransition(async () => {
      const r = await setDiscardEmailEnabled(next);
      if (!r.ok) {
        setEnabled(!next);
        setError(r.error);
      }
    });
  }

  return (
    <div className="mb-5 rounded-lg border border-line bg-canvas px-4 py-3">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p id="discard-switch-label" className="text-sm font-medium text-ink">
            Enviar correo de descarte
          </p>
          <p className="text-xs text-ink-muted">
            {enabled
              ? "Prendido: al descartar desde la ficha se ofrece avisarle al candidato por correo con este texto."
              : "Apagado: al descartar no se le manda nada al candidato. El texto se puede editar igual."}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-labelledby="discard-switch-label"
          onClick={toggle}
          disabled={pending || !available}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:opacity-60 ${enabled ? "bg-forest" : "bg-line"}`}
        >
          <span className={`inline-block size-5 rounded-full bg-white shadow transition ${enabled ? "translate-x-5.5" : "translate-x-0.5"}`} />
        </button>
      </div>
      {!available && <p className="mt-2 text-xs text-amber">Falta actualizar la base (supabase/manual/33_interruptor_correo_descarte.sql): por ahora queda apagado.</p>}
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
    </div>
  );
}
