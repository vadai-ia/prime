import { CHANNEL_LABELS, DISCARD_REASON_LABELS, NO_DISCARD_REASON, PIPELINE_STAGES, STAGE_LABELS, type DiscardReasonFilter, type Stage } from "@/lib/labels";
import type { ClientSummary, ProfileSummary, SourceChannel } from "@/lib/queries/types";
import { NO_OWNER } from "@/lib/owner";
import { ClientProfileSelects } from "./client-profile-selects";
import { LiveSearch } from "@/components/ui/live-search";

const selectClass =
  "rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm outline-none focus:border-leaf focus:ring-2 focus:ring-leaf/25";

export type PipelineFilterValues = {
  profileId?: string;
  clientId?: string;
  stage?: Stage;
  discardReason?: DiscardReasonFilter;
  channel?: SourceChannel;
  search?: string;
  /** Responsable del postulante o "sin-asignar" (solo admin). */
  ownerId?: string;
  /** Solo los que escribieron por WhatsApp y nadie les ha contestado. */
  pendingReply?: boolean;
  /** Solo los que un admin pasó de un reclutador a otro. */
  reassigned?: boolean;
  /** "activity" (por omisión): dentro de cada etapa, el de actividad más reciente arriba, como WhatsApp. */
  sort: "activity" | "stage";
  view: "kanban" | "lista";
};

const checkClass = "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm has-[:checked]:border-leaf has-[:checked]:bg-mint/40";

/** Formulario GET: funciona sin JavaScript y deja los filtros en la URL. */
export function Filters({
  values,
  profiles,
  clients,
  recruiters,
}: {
  values: PipelineFilterValues;
  profiles: ProfileSummary[];
  clients: ClientSummary[];
  /** Solo admin: agrega el filtro por responsable. */
  recruiters?: { id: string; full_name: string }[];
}) {
  return (
    <form action="/candidatos" method="get" className="mb-5 flex flex-wrap items-center gap-2">
      <input type="hidden" name="view" value={values.view} />
      <ClientProfileSelects clients={clients} profiles={profiles} clientId={values.clientId} profileId={values.profileId} className={selectClass} />
      <select name="stage" defaultValue={values.stage ?? ""} className={selectClass} aria-label="Etapa">
        <option value="">Todas las etapas</option>
        {PIPELINE_STAGES.map((s) => (
          <option key={s} value={s}>
            {STAGE_LABELS[s]}
          </option>
        ))}
        <option value="discarded">{STAGE_LABELS.discarded}</option>
      </select>
      {/* Con un motivo elegido solo salen descartados (la página pone la etapa en Descartado). */}
      <select name="motivo" defaultValue={values.discardReason ?? ""} className={selectClass} aria-label="Motivo de descarte">
        <option value="">Todos los motivos de descarte</option>
        {(Object.keys(DISCARD_REASON_LABELS) as (keyof typeof DISCARD_REASON_LABELS)[]).map((k) => (
          <option key={k} value={k}>
            Descartado: {DISCARD_REASON_LABELS[k]}
          </option>
        ))}
        <option value={NO_DISCARD_REASON}>Descartado sin motivo</option>
      </select>
      <select name="channel" defaultValue={values.channel ?? ""} className={selectClass} aria-label="Canal">
        <option value="">Todos los canales</option>
        {(Object.keys(CHANNEL_LABELS) as SourceChannel[]).map((c) => (
          <option key={c} value={c}>
            {CHANNEL_LABELS[c]}
          </option>
        ))}
      </select>
      {recruiters && (
        <select name="responsable" defaultValue={values.ownerId ?? ""} className={selectClass} aria-label="Responsable">
          <option value="">Todos los responsables</option>
          <option value={NO_OWNER}>Sin responsable</option>
          {recruiters.map((r) => (
            <option key={r.id} value={r.id}>
              {r.full_name}
            </option>
          ))}
        </select>
      )}
      <label className={checkClass}>
        <input type="checkbox" name="pendientes" value="1" defaultChecked={values.pendingReply} className="accent-forest" />
        Pendientes de responder
      </label>
      <label className={checkClass}>
        <input type="checkbox" name="reasignados" value="1" defaultChecked={values.reassigned} className="accent-forest" />
        Reasignados
      </label>
      <select name="orden" defaultValue={values.sort === "stage" ? "etapa" : ""} className={selectClass} aria-label="Orden">
        <option value="">Última actividad primero</option>
        <option value="etapa">Último cambio de etapa primero</option>
      </select>
      <LiveSearch defaultValue={values.search ?? ""} placeholder="Nombre o teléfono" className={`${selectClass} min-w-48 placeholder:text-ink-faint`} ariaLabel="Buscar" />
      <button type="submit" className="rounded-lg bg-forest px-3.5 py-2 text-sm font-medium text-on-forest transition hover:bg-forest-deep">
        Filtrar
      </button>
      {(values.profileId || values.clientId || values.stage || values.discardReason || values.channel || values.search || values.ownerId || values.pendingReply || values.reassigned || values.sort === "stage") && (
        <a href={`/candidatos?view=${values.view}`} className="text-sm text-ink-muted underline-offset-2 hover:text-forest hover:underline">
          Limpiar
        </a>
      )}
    </form>
  );
}
