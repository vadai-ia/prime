"use client";

import { useActionState, useState } from "react";
import { saveDiscardTemplate, sendDiscardTemplateTest } from "@/actions/messages";
import { alertErrorClass, alertSuccessClass, buttonPrimaryClass, inputClass, labelClass } from "@/components/ui/form";
import { EXAMPLE_VARS, fillTemplate, TEMPLATE_VARIABLES } from "@/lib/email/template-text";

const smallButton = "rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium text-ink transition hover:bg-canvas disabled:opacity-60";

/** Asunto y mensaje con {nombre} y {vacante}, y la vista previa con datos de ejemplo. */
export function DiscardTemplateForm({ subject: initialSubject, body: initialBody }: { subject: string; body: string }) {
  const [subject, setSubject] = useState(initialSubject);
  const [body, setBody] = useState(initialBody);
  const [saveState, saveAction, saving] = useActionState(saveDiscardTemplate, undefined);
  const [testState, testAction, testing] = useActionState(sendDiscardTemplateTest, undefined);
  const state = testState?.error || testState?.message ? testState : saveState;

  return (
    <form action={saveAction} className="grid gap-5 lg:grid-cols-2">
      <div className="space-y-3">
        <label className={labelClass}>
          Asunto
          <input name="subject" required maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} className={inputClass} />
        </label>
        <label className={labelClass}>
          Mensaje
          <textarea name="body" required maxLength={5000} rows={12} value={body} onChange={(e) => setBody(e.target.value)} className={inputClass} />
        </label>
        <p className="text-xs text-ink-muted">
          Puedes usar{" "}
          {TEMPLATE_VARIABLES.map((v, i) => (
            <span key={v.key}>
              {i > 0 && " y "}
              <code className="rounded bg-canvas px-1">{`{${v.key}}`}</code> ({v.label.toLowerCase()})
            </span>
          ))}
          . Una línea en blanco separa párrafos. Al candidato nunca se le dice el cliente.
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={saving} className={buttonPrimaryClass}>
            {saving ? "Guardando…" : "Guardar"}
          </button>
          <button type="submit" formAction={testAction} formNoValidate={false} disabled={testing} className={smallButton}>
            {testing ? "Enviando…" : "Mandarme una prueba"}
          </button>
        </div>
        {state?.error && (
          <p role="alert" className={alertErrorClass}>
            {state.error}
          </p>
        )}
        {state?.message && (
          <p role="status" className={alertSuccessClass}>
            {state.message}
          </p>
        )}
      </div>
      <div>
        <p className="text-sm font-medium text-ink">Vista previa</p>
        <p className="text-xs text-ink-faint">
          Con datos de ejemplo: {EXAMPLE_VARS.nombre}, {EXAMPLE_VARS.vacante}.
        </p>
        <div className="mt-2 rounded-lg border border-line bg-canvas p-4 text-sm">
          <p className="border-b border-line pb-2 font-medium text-ink">{fillTemplate(subject, EXAMPLE_VARS) || "Sin asunto"}</p>
          <div className="mt-3 space-y-3 whitespace-pre-wrap text-ink">
            {fillTemplate(body, EXAMPLE_VARS)
              .trim()
              .split(/\n\s*\n/)
              .map((p, i) => (
                <p key={i}>{p.trim()}</p>
              ))}
          </div>
        </div>
      </div>
    </form>
  );
}
