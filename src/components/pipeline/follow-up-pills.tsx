import { Pill } from "@/components/ui/pill";
import { fmtDateTime } from "@/lib/format";
import type { PipelineRow } from "@/lib/queries/types";

/** Marcas de seguimiento de la tarjeta y la lista: escribió y nadie le contestó, y si un admin lo reasignó (0050). */
export function FollowUpPills({ row }: { row: Pick<PipelineRow, "wa_pending" | "wa_last_inbound_at" | "reassigned_at" | "previous_recruiter_name"> }) {
  return (
    <>
      {row.wa_pending && (
        <span title={row.wa_last_inbound_at ? `Último mensaje: ${fmtDateTime(row.wa_last_inbound_at)}` : undefined}>
          <Pill tone="amber">Pendiente de responder</Pill>
        </span>
      )}
      {row.reassigned_at && (
        <span title={`Reasignado ${fmtDateTime(row.reassigned_at)}${row.previous_recruiter_name ? ` · antes lo tenía ${row.previous_recruiter_name}` : ""}`}>
          <Pill tone="info">Reasignado</Pill>
        </span>
      )}
    </>
  );
}
