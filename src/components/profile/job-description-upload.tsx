"use client";

import { useRef, useState, useTransition } from "react";
import { FileText, LoaderCircle } from "lucide-react";
import { readJobDescription } from "@/actions/intakes";
import { alertErrorClass, alertSuccessClass } from "@/components/ui/form";
import type { FieldChange } from "@/lib/domain/intake-form-data";
import type { IntakeForm } from "@/lib/domain/json";

type Position = Omit<IntakeForm, "company">;
type Changes = { updated: FieldChange[]; filled: FieldChange[] };

const MAX_BEFORE = 90;
const short = (text: string) => (text.length > MAX_BEFORE ? `${text.slice(0, MAX_BEFORE).trimEnd()}…` : text);

/**
 * "Subir descriptivo": Claude lee el D.P. del cliente (PDF o Word) y el formulario toma las secciones II a VII.
 * `onRead` decide qué entra. El levantamiento solo llena lo vacío y devuelve cuántos campos; la edición de la
 * vacante reemplaza lo capturado y devuelve qué se actualizó y qué se llenó, para listarlo aquí.
 */
export function JobDescriptionUpload({ onRead, action = "llena el levantamiento" }: { onRead: (form: Position) => number | Changes; /** Lo que hace la IA, para el texto. */ action?: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ error?: string; message?: string; warning?: string; changes?: Changes } | null>(null);

  function read(file: File) {
    setResult(null);
    const data = new FormData();
    data.set("file", file);
    startTransition(async () => {
      const res = await readJobDescription(data);
      if (inputRef.current) inputRef.current.value = "";
      if (!res.ok) {
        setResult({ error: res.error });
        return;
      }
      const applied = onRead(res.form);
      const warning = res.isJobDescription ? undefined : "Este documento no parece un descriptivo de puesto. Revisa lo que se llenó.";
      if (typeof applied === "number") {
        setResult({
          message:
            applied > 0
              ? `Se llenaron ${applied} ${applied === 1 ? "campo" : "campos"} de los pasos 2 a 7 con «${file.name}». Lo que ya habías capturado se quedó igual. Revisa cada paso antes de guardar.`
              : "El documento no trae datos para los campos que faltan. Lo que ya habías capturado se quedó igual.",
          warning,
        });
        return;
      }
      const total = applied.updated.length + applied.filled.length;
      setResult({
        message:
          total > 0
            ? `«${file.name}» cambió ${total} ${total === 1 ? "campo" : "campos"} de los pasos 2 a 7. Todavía no se guarda: revisa y pulsa Guardar cambios.`
            : `«${file.name}» no trae nada distinto a lo que ya tiene la vacante. No cambió ningún campo.`,
        changes: total > 0 ? applied : undefined,
        warning,
      });
    });
  }

  return (
    <div className="space-y-3 rounded-card border border-dashed border-line bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <FileText className="size-5 shrink-0 text-forest" aria-hidden />
        <p className="min-w-0 flex-1 text-sm text-ink">
          ¿El cliente mandó su descriptivo de puesto? Súbelo y la IA {action}.
          <span className="block text-xs text-ink-muted">PDF (también escaneado) o Word .docx, hasta 4 MB. Tarda de 20 a 60 segundos.</span>
        </p>
        <input
          ref={inputRef}
          type="file"
          accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          className="sr-only"
          data-skip-progress
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) read(file);
          }}
        />
        <button
          type="button"
          disabled={pending}
          onClick={() => inputRef.current?.click()}
          className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-medium text-ink transition hover:bg-canvas disabled:opacity-60"
        >
          {pending && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
          {pending ? "Leyendo…" : "Subir descriptivo"}
        </button>
      </div>
      {result?.error && (
        <p role="alert" className={alertErrorClass}>
          {result.error}
        </p>
      )}
      {result?.message && (
        <div role="status" className={alertSuccessClass}>
          <p>{result.message}</p>
          {result.changes && (
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              {result.changes.updated.length > 0 && (
                <div>
                  <p className="font-semibold">Se actualizó ({result.changes.updated.length})</p>
                  <ul className="mt-1 space-y-1">
                    {result.changes.updated.map((c) => (
                      <li key={c.label}>
                        {c.label}
                        {c.before && <span className="block text-xs opacity-80">Antes: {short(c.before)}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {result.changes.filled.length > 0 && (
                <div>
                  <p className="font-semibold">Se llenó ({result.changes.filled.length})</p>
                  <ul className="mt-1 space-y-1">
                    {result.changes.filled.map((c) => (
                      <li key={c.label}>{c.label}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {result?.warning && (
        <p role="status" className="rounded-card border border-amber/30 bg-amber-soft px-4 py-3 text-sm text-amber">
          {result.warning}
        </p>
      )}
    </div>
  );
}
