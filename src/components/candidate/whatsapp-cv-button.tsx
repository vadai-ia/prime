"use client";

import { useState, useTransition } from "react";
import { FileUp } from "lucide-react";
import { setCvFromWhatsApp } from "@/actions/candidates";

/** "Subir CV" bajo un PDF o una foto que mandó el candidato: lo guarda como su CV (reemplaza el anterior). */
export function WhatsAppCvButton({ applicationId, messageId, hasCv }: { applicationId: string; messageId: string; hasCv: boolean }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  function upload() {
    if (hasCv && !window.confirm("El candidato ya tiene CV. ¿Reemplazarlo por este archivo?")) return;
    setResult(null);
    startTransition(async () => {
      const r = await setCvFromWhatsApp(applicationId, messageId);
      setResult(r.ok ? { ok: true, text: "Guardado como CV" } : { ok: false, text: r.error });
    });
  }

  return (
    <div className="mb-1">
      <button
        type="button"
        onClick={upload}
        disabled={pending}
        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink transition hover:border-leaf hover:text-forest disabled:opacity-60"
      >
        <FileUp className="h-3.5 w-3.5" aria-hidden />
        {pending ? "Guardando…" : "Subir CV"}
      </button>
      {result && (
        <p role={result.ok ? "status" : "alert"} className={`mt-1 text-[11px] ${result.ok ? "text-forest" : "text-danger"}`}>
          {result.text}
        </p>
      )}
    </div>
  );
}
