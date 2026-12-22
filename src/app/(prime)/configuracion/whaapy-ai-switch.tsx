"use client";

import { useState, useTransition } from "react";
import { setWhaapyAiGlobal } from "@/actions/whatsapp";
import { Pill } from "@/components/ui/pill";

/**
 * IA de Whaapy para todo el negocio (0051). `state` null = nadie la ha puesto desde Prime: Whaapy no
 * documenta cómo leerla, por eso hay dos botones y no un interruptor.
 */
export function WhaapyAiSwitch({ state }: { state: boolean | null }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function set(enabled: boolean) {
    setError(null);
    startTransition(async () => {
      const r = await setWhaapyAiGlobal(enabled);
      if (!r.ok) setError(r.error);
    });
  }

  const button = "rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition hover:bg-canvas disabled:opacity-60";
  return (
    <div className="mt-3 border-t border-line pt-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-ink">IA de Whaapy (todas las conversaciones)</p>
        <Pill tone={state === null ? "amber" : state ? "mint" : "neutral"}>{state === null ? "Sin definir" : state ? "Encendida" : "Apagada"}</Pill>
      </div>
      <p className="mt-1 text-xs text-ink-muted">
        Cambia la IA en Whaapy para todo el negocio. Apagada, nadie puede encenderla desde la ficha de un candidato. Cámbiala siempre aquí: si la mueves en el
        panel de Whaapy, Prime no se entera.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {state !== true && (
          <button type="button" onClick={() => set(true)} disabled={pending} className={button}>
            Encender para todos
          </button>
        )}
        {state !== false && (
          <button type="button" onClick={() => set(false)} disabled={pending} className={button}>
            Apagar para todos
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
