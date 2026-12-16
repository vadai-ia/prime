import "server-only";
import { requireStaff } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { MOCK_PIPELINE as MOCK } from "@/lib/mock";
import * as mock from "@/lib/mock/data";
import { listPipeline } from "./pipeline";
import { listStaff } from "./users";
import { PIPELINE_STAGES, type Stage } from "@/lib/labels";
import { utcIsoToZoned } from "@/lib/domain/time";

export type RecruiterMonth = { month: string; received: number; hired: number; discarded: number };

export type RecruiterReportRow = {
  id: string;
  name: string;
  activeProfiles: { id: string; title: string }[];
  clients: string[];
  /** Postulantes en proceso por etapa (sin contratados ni descartados). */
  byStage: Partial<Record<Stage, number>>;
  inProcess: number;
  hired: number;
  discarded: number;
  months: RecruiterMonth[];
};

/** "2026-12" de una fecha UTC, en hora de México. */
const monthOf = (iso: string | null) => (iso ? utcIsoToZoned(iso).date.slice(0, 7) : null);

/** Los últimos `n` meses, del más viejo al actual: ["2026-07", …, "2026-12"]. */
export function lastMonths(n: number, now = new Date()): string[] {
  const [y, m] = utcIsoToZoned(now.toISOString()).date.split("-").map(Number) as [number, number];
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

/**
 * Reporte por reclutador (reunión del 16 dic): vacantes activas que trabaja, clientes, postulantes por
 * etapa y, mes a mes, cuántos recibió, contrató y descartó. Va por responsable (0037). RLS decide qué
 * se ve: el admin, a todos; el reclutador, solo a él mismo.
 */
export async function getRecruiterReport(monthsBack = 6): Promise<{ rows: RecruiterReportRow[]; months: string[] }> {
  const session = await requireStaff();
  const months = lastMonths(monthsBack);

  const [pipeline, staff, assignments] = await Promise.all([
    listPipeline({ includeDiscarded: true }),
    session.role === "admin" ? listStaff() : Promise.resolve([]),
    loadAssignments(),
  ]);

  const people =
    session.role === "admin"
      ? staff.filter((s) => s.role === "recruiter").map((s) => ({ id: s.id, name: s.full_name || s.email }))
      : [{ id: session.userId, name: "Tú" }];

  const rows = people.map((p): RecruiterReportRow => {
    const mine = pipeline.filter((r) => r.assigned_recruiter_id === p.id);
    const active = assignments.filter((a) => a.recruiter_id === p.id && a.status === "active");
    const byStage: Partial<Record<Stage, number>> = {};
    for (const r of mine) if (r.stage && r.stage !== "hired" && r.stage !== "discarded") byStage[r.stage] = (byStage[r.stage] ?? 0) + 1;
    return {
      id: p.id,
      name: p.name,
      activeProfiles: active.map((a) => ({ id: a.profile_id, title: a.title })).sort((a, b) => a.title.localeCompare(b.title, "es")),
      clients: [...new Set(active.map((a) => a.client_name))].sort((a, b) => a.localeCompare(b, "es")),
      byStage,
      inProcess: PIPELINE_STAGES.filter((s) => s !== "hired").reduce((n, s) => n + (byStage[s] ?? 0), 0),
      hired: mine.filter((r) => r.stage === "hired").length,
      discarded: mine.filter((r) => r.stage === "discarded").length,
      months: months.map((month) => ({
        month,
        received: mine.filter((r) => monthOf(r.applied_at) === month).length,
        hired: mine.filter((r) => r.stage === "hired" && monthOf(r.hired_at) === month).length,
        discarded: mine.filter((r) => r.stage === "discarded" && monthOf(r.stage_changed_at) === month).length,
      })),
    };
  });
  return { rows, months };
}

type Assignment = { recruiter_id: string; profile_id: string; title: string; status: string; client_name: string };

async function loadAssignments(): Promise<Assignment[]> {
  if (MOCK) {
    return mock.profileAssignments.map((a) => {
      const p = mock.profiles.find((x) => x.id === a.profile_id);
      return { recruiter_id: a.recruiter_id, profile_id: a.profile_id, title: p?.title ?? "", status: p?.status ?? "", client_name: mock.clients.find((c) => c.id === p?.client_id)?.name ?? "" };
    });
  }
  const supabase = await createClient();
  const { data, error } = await supabase.from("job_profile_assignments").select("recruiter_id, profile_id, job_profiles(title, status, clients(name))");
  if (error) throw error;
  return data.map((a) => ({
    recruiter_id: a.recruiter_id,
    profile_id: a.profile_id,
    title: a.job_profiles?.title ?? "",
    status: a.job_profiles?.status ?? "",
    client_name: a.job_profiles?.clients?.name ?? "",
  }));
}
