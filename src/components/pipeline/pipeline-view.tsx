"use client";

import type { PipelineRow } from "@/lib/queries/types";
import type { Stage } from "@/lib/labels";
import { Kanban } from "./kanban";
import { PipelineList } from "./list";

/** `showOwner` (admin): muestra al responsable de cada postulante y marca a los que no tienen. */
export function PipelineView({ rows, view, stageFilter, showOwner = false }: { rows: PipelineRow[]; view: "kanban" | "lista"; stageFilter?: Stage; showOwner?: boolean }) {
  if (view === "lista") return <PipelineList rows={rows} showOwner={showOwner} />;
  return <Kanban rows={rows} onlyStage={stageFilter} showOwner={showOwner} />;
}
