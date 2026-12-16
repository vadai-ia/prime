import Link from "next/link";
import { Card } from "@/components/ui/card";
import { PIPELINE_STAGES, STAGE_LABELS } from "@/lib/labels";
import type { RecruiterReportRow } from "@/lib/queries/recruiter-report";
import { SimpleTable } from "./simple-table";

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const monthLabel = (m: string) => {
  const [y, mm] = m.split("-");
  return `${MONTHS[Number(mm) - 1]} ${y?.slice(2)}`;
};
const IN_PROCESS = PIPELINE_STAGES.filter((s) => s !== "hired");

/** Pestaña "Por reclutador" (reunión del 16 dic): carga de cada quien hoy y su avance mes a mes. No usa los filtros de arriba. */
export function RecruitersSection({ rows, months }: { rows: RecruiterReportRow[]; months: string[] }) {
  if (rows.length === 0) return <p className="text-sm text-ink-muted">No hay reclutadores activos.</p>;
  return (
    <div className="space-y-6">
      <p className="text-xs text-ink-muted">Va por responsable de cada postulante. No usa los filtros de cliente, vacante ni periodo de arriba: es la foto de hoy y los últimos {months.length} meses.</p>
      <Card title="Carga actual" subtitle="Vacantes activas que trabaja, sus clientes y sus postulantes en proceso por etapa" padded={false}>
        <SimpleTable
          headers={["Reclutador", "Vacantes activas", "Clientes", ...IN_PROCESS.map((s) => STAGE_LABELS[s]), "En proceso", "Contratados", "Descartados"]}
          align={["left", "right", "left", ...IN_PROCESS.map(() => "right" as const), "right", "right", "right"]}
          rows={rows.map((r) => [
            <Link key="n" href={`/candidatos?responsable=${r.id}`} className="font-medium text-forest hover:underline">
              {r.name}
            </Link>,
            <span key="v" title={r.activeProfiles.map((p) => p.title).join(", ") || undefined}>
              {r.activeProfiles.length}
            </span>,
            <span key="c" className="text-ink-muted">
              {r.clients.join(", ") || "—"}
            </span>,
            ...IN_PROCESS.map((s) => r.byStage[s] ?? 0),
            <span key="p" className="font-medium">
              {r.inProcess}
            </span>,
            r.hired,
            r.discarded,
          ])}
        />
      </Card>
      <Card title="Mes a mes" subtitle="Postulantes recibidos · contratados · descartados en cada mes" padded={false}>
        <SimpleTable
          headers={["Reclutador", ...months.map(monthLabel)]}
          align={["left", ...months.map(() => "center" as const)]}
          rows={rows.map((r) => [
            r.name,
            ...r.months.map((m) => (
              <span key={m.month} className="whitespace-nowrap tabular-nums" title={`${m.received} recibidos, ${m.hired} contratados, ${m.discarded} descartados`}>
                {m.received} · <span className="text-leaf">{m.hired}</span> · <span className="text-ink-muted">{m.discarded}</span>
              </span>
            )),
          ])}
        />
      </Card>
    </div>
  );
}
