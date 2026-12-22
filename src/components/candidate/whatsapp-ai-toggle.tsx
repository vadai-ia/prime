"use client";

import { useState, useTransition } from "react";
import { Bot, BotOff } from "lucide-react";
import { setWhatsAppAi } from "@/actions/whatsapp";
import { Pill } from "@/components/ui/pill";

/**
 * IA de Whaapy en esta conversación: estado y botón para apagarla o encenderla. Se apaga sola cuando un
 * reclutador escribe un texto (ficha o inbox de Whaapy); las plantillas no la apagan.
 * `byInbox`: la apagó un mensaje desde el inbox de Whaapy, no alguien desde Prime.
 * `globalOff`: un admin la apagó para todo el negocio (0051); aquí no se puede encender y se dice por qué.
 */
export function WhatsAppAiToggle({ applicationId, paused: pausedHere, byInbox, globalOff }: { applicationId: string; paused: boolean; byInbox: boolean; globalOff: boolean }) {
  const paused = pausedHere || globalOff;
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function toggle() {
    setError(null);
    startTransition(async () => {
      // `paused` = apagada: el botón la enciende.
      const r = await setWhatsAppAi(applicationId, paused);
      if (!r.ok) setError(r.error);
    });
  }

  return (
    <div className={`rounded-card border px-5 py-4 text-sm ${paused ? "border-amber/40 bg-amber-soft" : "border-line bg-surface"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 font-semibold text-ink">
          {paused ? <BotOff className="size-4 text-amber" aria-hidden /> : <Bot className="size-4 text-forest" aria-hidden />}
          IA de Whaapy
        </p>
        <Pill tone={paused ? "amber" : "mint"}>{globalOff ? "Apagada en general" : paused ? "Apagada" : "Encendida"}</Pill>
      </div>
      <p className="mt-2 text-ink">
        {globalOff
          ? "La IA está apagada para todas las conversaciones, así que no le va a contestar a este candidato: contéstale tú. Solo un administrador puede volver a encenderla."
          : paused
          ? `Un reclutador tomó el hilo${byInbox ? " desde el inbox de Whaapy" : ""}. La IA ya no contesta en esta conversación hasta que la enciendas.`
          : "Contesta sola al candidato. Se apaga cuando un reclutador escribe un mensaje; las plantillas no la apagan."}
      </p>
      <button
        type="button"
        onClick={toggle}
        disabled={pending || globalOff}
        className="mt-3 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium text-ink transition hover:bg-canvas disabled:cursor-not-allowed disabled:opacity-60"
      >
        {pending ? "Guardando…" : paused ? "Encender IA" : "Apagar IA"}
      </button>
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
