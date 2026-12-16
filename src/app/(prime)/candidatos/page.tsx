import type { Metadata } from "next";
import Link from "next/link";
import { requireStaff } from "@/lib/dal";
import { can } from "@/lib/auth/permissions";
import { listPipeline } from "@/lib/queries/pipeline";
import { listProfiles } from "@/lib/queries/profiles";
import { listClients } from "@/lib/queries/clients";
import { listStaff } from "@/lib/queries/users";
import { NO_OWNER } from "@/lib/owner";
import { CHANNEL_LABELS, STAGES, parseDiscardReason, type Stage } from "@/lib/labels";
import type { SourceChannel } from "@/lib/queries/types";
import { PageHeader } from "@/components/ui/page-header";
import { ButtonLink } from "@/components/ui/button";
import { Filters } from "@/components/pipeline/filters";
import { PipelineView } from "@/components/pipeline/pipeline-view";
import { SavedFilters } from "@/components/filters/saved-filters";
import { listSavedFilters } from "@/lib/queries/saved-filters";
import { cleanQuery } from "@/lib/saved-filters";

export const metadata: Metadata = { title: "Candidatos · Prime HR Innovation" };

const str = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : undefined);

export default async function CandidatosPage(props: PageProps<"/candidatos">) {
  const session = await requireStaff();
  const sp = await props.searchParams;
  const profileId = str(sp.profile);
  const clientId = str(sp.client);
  const stageParam = str(sp.stage);
  // Un motivo de descarte deja la etapa en Descartado; si se eligió otra etapa, gana la etapa.
  const discardReason = !stageParam || stageParam === "discarded" ? parseDiscardReason(str(sp.motivo)) : undefined;
  const stage = discardReason ? "discarded" : STAGES.includes(stageParam as Stage) ? (stageParam as Stage) : undefined;
  const channelParam = str(sp.channel);
  const channel = channelParam && channelParam in CHANNEL_LABELS ? (channelParam as SourceChannel) : undefined;
  const search = str(sp.q);
  // Filtro por responsable: solo admin (el reclutador ya ve solo a los suyos).
  const isAdmin = can(session.role, "manage_assignments");
  const ownerParam = isAdmin ? str(sp.responsable) : undefined;
  const view: "kanban" | "lista" = str(sp.view) === "lista" ? "lista" : "kanban";
  const pendingReply = str(sp.pendientes) === "1";
  const reassigned = str(sp.reasignados) === "1";
  const sort: "activity" | "stage" = str(sp.orden) === "etapa" ? "stage" : "activity";

  const [rows, profiles, clients, staff, saved] = await Promise.all([
    listPipeline({ profileId, clientId, stage, channel, search, discardReason, ownerId: ownerParam, pendingReply, reassigned, sort, includeDiscarded: stage === "discarded" }),
    listProfiles(),
    listClients(),
    isAdmin ? listStaff() : Promise.resolve([]),
    listSavedFilters("candidatos"),
  ]);
  const recruiters = staff.filter((s) => s.role === "recruiter").map((s) => ({ id: s.id, full_name: s.full_name || s.email }));
  const ownerId = ownerParam === NO_OWNER || recruiters.some((r) => r.id === ownerParam) ? ownerParam : undefined;

  const viewHref = (v: "kanban" | "lista") => {
    const params = new URLSearchParams();
    if (clientId) params.set("client", clientId);
    if (profileId) params.set("profile", profileId);
    if (stage) params.set("stage", stage);
    if (discardReason) params.set("motivo", discardReason);
    if (channel) params.set("channel", channel);
    if (search) params.set("q", search);
    if (ownerId) params.set("responsable", ownerId);
    if (pendingReply) params.set("pendientes", "1");
    if (reassigned) params.set("reasignados", "1");
    if (sort === "stage") params.set("orden", "etapa");
    params.set("view", v);
    return `/candidatos?${params.toString()}`;
  };

  // Filtros actuales ya validados, para guardarlos o marcar el guardado que coincide (0048). Kanban es la
  // vista por omisión: solo cuenta la lista.
  const currentFilters = cleanQuery("candidatos", {
    client: clientId,
    profile: profileId,
    stage: discardReason ? undefined : stage,
    motivo: discardReason,
    channel,
    q: search,
    responsable: ownerId,
    pendientes: pendingReply ? "1" : undefined,
    reasignados: reassigned ? "1" : undefined,
    orden: sort === "stage" ? "etapa" : undefined,
    view: view === "lista" ? "lista" : undefined,
  });

  // Exporta lo mismo que se ve en pantalla: mismos filtros y, sin etapa elegida, sin los descartados
  const exportParams = new URLSearchParams(viewHref("lista").split("?")[1]);
  exportParams.delete("view");
  exportParams.set("tipo", "candidatos");
  const exportHref = `/candidatos/exportar?${exportParams.toString()}`;

  const toggle = (v: "kanban" | "lista", label: string) => (
    <Link
      href={viewHref(v)}
      className={`rounded-md px-3 py-1.5 text-sm font-medium transition ${view === v ? "bg-surface text-forest shadow-sm" : "text-ink-muted hover:text-ink"}`}
    >
      {label}
    </Link>
  );

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Candidatos"
        subtitle={`${rows.length} ${rows.length === 1 ? "postulación" : "postulaciones"}${stage ? "" : " activas"}`}
        actions={
          <>
            <div className="flex rounded-lg bg-canvas p-1">
              {toggle("kanban", "Kanban")}
              {toggle("lista", "Lista")}
            </div>
            <ButtonLink href="/candidatos/permanencia" variant="ghost">
              Permanencia
            </ButtonLink>
            {can(session.role, "view_inactive_candidates") && (
              <ButtonLink href="/candidatos/inactivos" variant="ghost">
                Inactivos
              </ButtonLink>
            )}
            {can(session.role, "view_blacklist") && (
              <ButtonLink href="/candidatos/lista-negra" variant="ghost">
                Lista negra
              </ButtonLink>
            )}
            {can(session.role, "export") && (
              <ButtonLink href={exportHref} variant="ghost">
                Exportar a Excel
              </ButtonLink>
            )}
            <ButtonLink href={profileId ? `/candidatos/carga-masiva?profile=${profileId}` : "/candidatos/carga-masiva"} variant="ghost">
              Carga masiva
            </ButtonLink>
            <ButtonLink href={profileId ? `/candidatos/nuevo?profile=${profileId}` : "/candidatos/nuevo"}>Nuevo candidato</ButtonLink>
          </>
        }
      />
      <Filters values={{ profileId, clientId, stage, discardReason, channel, search, ownerId, pendingReply, reassigned, sort, view }} profiles={profiles} clients={clients} recruiters={isAdmin ? recruiters : undefined} />
      <SavedFilters page="candidatos" path="/candidatos" items={saved.items} current={currentFilters} missing={saved.missing} />
      <PipelineView rows={rows} view={view} stageFilter={stage} showOwner={isAdmin} />
    </div>
  );
}
