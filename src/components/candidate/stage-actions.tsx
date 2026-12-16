"use client";

import { useActionState, useState } from "react";
import { setStage } from "@/actions/applications";
import { DISCARD_REASON_LABELS, PIPELINE_STAGES, STAGE_LABELS, type Stage } from "@/lib/labels";
import { Button } from "@/components/ui/button";
import { inputClass, labelClass } from "@/components/ui/form";
import { LeaveHiredDialog } from "./leave-hired-dialog";
import { HireConfirmDialog } from "./hire-confirm-dialog";

export function StageActions({
  applicationId,
  stage,
  discardedFrom,
  name,
  candidateEmail,
  discardEmailOn,
}: {
  applicationId: string;
  stage: Stage;
  discardedFrom: Stage | null;
  name: string;
  candidateEmail: string | null;
  /** "Enviar correo de descarte" prendido en Configuración → Mensajes (0049). Apagado, no se ofrece. */
  discardEmailOn: boolean;
}) {
  const [state, action, pending] = useActionState(setStage, undefined);
  const [discarding, setDiscarding] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [hiring, setHiring] = useState(false);
  // Pasar a Contratado: modal de confirmación; se cierra solo si la base aceptó el cambio.
  const [hireState, hireAction, hirePending] = useActionState(async (prev: Awaited<ReturnType<typeof setStage>>, fd: FormData) => {
    const result = await setStage(prev, fd);
    if (result?.ok) setHiring(false);
    return result;
  }, undefined);
  // Sacar de Contratado: modal de aviso; se cierra solo si la base aceptó el cambio.
  const [leaveState, leaveAction, leavePending] = useActionState(async (prev: Awaited<ReturnType<typeof setStage>>, fd: FormData) => {
    const result = await setStage(prev, fd);
    if (result?.ok) setCancelling(false);
    return result;
  }, undefined);

  const position = PIPELINE_STAGES.indexOf(stage);
  const next = stage !== "discarded" && position >= 0 && position < PIPELINE_STAGES.length - 1 ? PIPELINE_STAGES[position + 1]! : null;
  // Regresar una etapa (se capturó de más, el candidato pidió reagendar, etc.). Un contratado no se regresa desde aquí.
  const previous = stage !== "discarded" && stage !== "hired" && position > 0 ? PIPELINE_STAGES[position - 1]! : null;
  const reopenTo: Stage = discardedFrom && discardedFrom !== "discarded" ? discardedFrom : "cv_review";

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {next === "hired" && (
          <Button type="button" onClick={() => setHiring(true)}>
            Avanzar a {STAGE_LABELS.hired}
          </Button>
        )}
        {next && next !== "hired" && (
          <form action={action}>
            <input type="hidden" name="applicationId" value={applicationId} />
            <input type="hidden" name="stage" value={next} />
            <Button type="submit" disabled={pending}>
              Avanzar a {STAGE_LABELS[next]}
            </Button>
          </form>
        )}
        {previous && (
          <form action={action}>
            <input type="hidden" name="applicationId" value={applicationId} />
            <input type="hidden" name="stage" value={previous} />
            <input type="hidden" name="reason" value={`Regresó de ${STAGE_LABELS[stage]} (ficha)`} />
            <Button type="submit" variant="secondary" disabled={pending}>
              Regresar a {STAGE_LABELS[previous]}
            </Button>
          </form>
        )}
        {stage === "hired" && (
          <Button type="button" variant="danger" onClick={() => setCancelling(true)}>
            Cancelar contratación
          </Button>
        )}
        {stage === "discarded" ? (
          <form action={action}>
            <input type="hidden" name="applicationId" value={applicationId} />
            <input type="hidden" name="stage" value={reopenTo} />
            <input type="hidden" name="reason" value="Reapertura desde la ficha" />
            <Button type="submit" variant="secondary" disabled={pending}>
              Reabrir en {STAGE_LABELS[reopenTo]}
            </Button>
          </form>
        ) : (
          stage !== "hired" && (
            <Button type="button" variant="danger" onClick={() => setDiscarding((v) => !v)} aria-expanded={discarding}>
              {discarding ? "Cancelar" : "Descartar"}
            </Button>
          )
        )}
      </div>

      {next === "hired" && (
        <HireConfirmDialog open={hiring} onClose={() => setHiring(false)} name={name} applicationId={applicationId} action={hireAction} pending={hirePending} error={hireState?.error} />
      )}

      {stage === "hired" && (
        <LeaveHiredDialog
          open={cancelling}
          onClose={() => setCancelling(false)}
          name={name}
          applicationId={applicationId}
          to="client_interview"
          action={leaveAction}
          pending={leavePending}
          error={leaveState?.error}
        />
      )}

      {discarding && stage !== "discarded" && (
        <form action={action} className="w-80 rounded-card border border-line bg-surface p-4 shadow-sm">
          <input type="hidden" name="applicationId" value={applicationId} />
          <input type="hidden" name="stage" value="discarded" />
          <label className={labelClass}>
            Motivo
            <select name="discardKey" defaultValue="" required className={inputClass}>
              <option value="" disabled>
                Elige el motivo…
              </option>
              {(Object.keys(DISCARD_REASON_LABELS) as (keyof typeof DISCARD_REASON_LABELS)[]).map((key) => (
                <option key={key} value={key}>
                  {DISCARD_REASON_LABELS[key]}
                </option>
              ))}
            </select>
          </label>
          <label className={`${labelClass} mt-3`}>
            Detalle u observaciones (obligatorio)
            <textarea name="reason" rows={3} minLength={5} maxLength={500} required placeholder="Por qué se descarta. Nota interna: no se le manda al candidato" className={inputClass} />
          </label>
          {!discardEmailOn ? (
            <p className="mt-3 text-xs text-ink-faint">No se le avisa al candidato: el correo de descarte está apagado (lo prende un admin en Configuración → Mensajes).</p>
          ) : candidateEmail ? (
            <label className="mt-3 flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" name="notifyEmail" defaultChecked className="mt-0.5" />
              <span>
                Avisar por correo a <span className="break-all font-medium">{candidateEmail}</span>
                <span className="block text-xs text-ink-faint">Sale el mensaje general de descarte (lo edita un admin en Configuración → Mensajes).</span>
              </span>
            </label>
          ) : (
            <p className="mt-3 text-xs text-ink-faint">Sin correo registrado: no se le avisa por correo.</p>
          )}
          <div className="mt-3 flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setDiscarding(false)}>
              Cancelar
            </Button>
            <Button type="submit" variant="danger" disabled={pending}>
              {pending ? "Guardando…" : "Confirmar descarte"}
            </Button>
          </div>
        </form>
      )}

      {state?.error && (
        <p role="alert" className="max-w-sm rounded-lg bg-amber-soft px-3 py-2 text-right text-xs text-amber">
          {state.error}
        </p>
      )}
      {state?.ok && <p className="rounded-lg bg-mint px-3 py-2 text-xs text-forest">Etapa actualizada.</p>}
      {state?.warning && (
        <p role="status" className="max-w-sm rounded-lg bg-amber-soft px-3 py-2 text-right text-xs text-amber">
          {state.warning}
        </p>
      )}
    </div>
  );
}
