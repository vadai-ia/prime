import "server-only";
import { requireStaff } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { MOCK_PIPELINE as MOCK } from "@/lib/mock";
import * as mock from "@/lib/mock/data";
import { countStages } from "@/lib/metrics";
import { NO_OWNER, ownedBy } from "@/lib/owner";
import { searchDigits } from "@/lib/domain/phone";
import { NO_DISCARD_REASON, type DiscardReasonFilter } from "@/lib/labels";
import type { ApplicationDetail, CandidateHistoryRow, DocumentWithType, PipelineRow, SourceChannel, Stage, StageCounts } from "./types";

export { STAGES, STAGE_LABELS } from "@/lib/labels";
export type { PipelineRow, Stage } from "./types";

export type PipelineFilters = {
  profileId?: string;
  clientId?: string;
  stage?: Stage;
  channel?: SourceChannel;
  search?: string;
  /** Motivo de descarte (implica etapa Descartado); `NO_DISCARD_REASON` = descartados sin motivo. */
  discardReason?: DiscardReasonFilter;
  includeDiscarded?: boolean;
  /** Responsable del postulante (0037); `NO_OWNER` = sin responsable. Solo le sirve al admin: al reclutador RLS ya le da solo los suyos. */
  ownerId?: string;
  /** Solo los que escribieron por WhatsApp y nadie les ha contestado (0050, v_pipeline.wa_pending). */
  pendingReply?: boolean;
  /** Solo los que un admin pasó de un reclutador a otro (0050, reassigned_at). */
  reassigned?: boolean;
  /** "activity": dentro de cada etapa, primero quien tuvo actividad más reciente (su último mensaje o el cambio de etapa), como en WhatsApp. */
  sort?: "stage" | "activity";
};

function applyFilters(rows: PipelineRow[], f: PipelineFilters): PipelineRow[] {
  return rows
    .filter((r) => !f.profileId || r.profile_id === f.profileId)
    .filter((r) => !f.clientId || r.client_id === f.clientId)
    .filter((r) => (f.stage ? r.stage === f.stage : f.includeDiscarded || r.stage !== "discarded"))
    .filter((r) => !f.channel || r.source_channel === f.channel)
    .filter((r) => {
      if (!f.search) return true;
      const digits = searchDigits(f.search);
      return digits ? (r.phone_e164 ?? "").includes(digits) : (r.full_name ?? "").toLowerCase().includes(f.search.toLowerCase());
    })
    .filter((r) => !f.discardReason || (r.stage === "discarded" && (f.discardReason === NO_DISCARD_REASON ? !r.discard_reason_key : r.discard_reason_key === f.discardReason)))
    .filter((r) => !f.ownerId || ownedBy(r, f.ownerId))
    .filter((r) => !f.pendingReply || r.wa_pending === true)
    .filter((r) => !f.reassigned || !!r.reassigned_at)
    .sort((a, b) => {
      const key = f.sort === "activity" ? "last_activity_at" : "stage_changed_at";
      return (a.stage_order ?? 0) - (b.stage_order ?? 0) || (b[key] ?? "").localeCompare(a[key] ?? "");
    });
}

/** Kanban, lista y tablero (plan §3.11). Solo staff. */
export async function listPipeline(filters: PipelineFilters = {}): Promise<PipelineRow[]> {
  await requireStaff();
  if (MOCK) return applyFilters(mock.pipelineRows, filters);

  const supabase = await createClient();
  // PostgREST corta en max_rows (1000). Como viene ordenado por etapa, lo cortado eran justo las
  // columnas de la derecha (Entrevista cliente, Contratado): se pide por bloques hasta traer todo.
  // application_id desempata para que las páginas no se encimen.
  const rows: PipelineRow[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await pipelineQuery(supabase, filters).range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE_SIZE) return rows;
  }
}

const PAGE_SIZE = 1000;

function pipelineQuery(supabase: Awaited<ReturnType<typeof createClient>>, filters: PipelineFilters) {
  let query = supabase
    .from("v_pipeline")
    .select("*")
    .order("stage_order")
    .order(filters.sort === "activity" ? "last_activity_at" : "stage_changed_at", { ascending: false, nullsFirst: false })
    .order("application_id");
  if (filters.profileId) query = query.eq("profile_id", filters.profileId);
  if (filters.clientId) query = query.eq("client_id", filters.clientId);
  if (filters.stage) query = query.eq("stage", filters.stage);
  else if (!filters.includeDiscarded) query = query.neq("stage", "discarded");
  if (filters.channel) query = query.eq("source_channel", filters.channel);
  if (filters.search) {
    const digits = searchDigits(filters.search);
    query = digits ? query.like("phone_e164", `%${digits}%`) : query.ilike("full_name", `%${filters.search}%`);
  }
  if (filters.discardReason) {
    query = query.eq("stage", "discarded");
    query = filters.discardReason === NO_DISCARD_REASON ? query.is("discard_reason_key", null) : query.eq("discard_reason_key", filters.discardReason);
  }
  if (filters.ownerId === NO_OWNER) query = query.is("assigned_recruiter_id", null);
  else if (filters.ownerId) query = query.eq("assigned_recruiter_id", filters.ownerId);
  if (filters.pendingReply) query = query.eq("wa_pending", true);
  if (filters.reassigned) query = query.not("reassigned_at", "is", null);
  return query;
}

export { countStages } from "@/lib/metrics";

export async function countByStage(filters: Pick<PipelineFilters, "profileId" | "clientId"> = {}): Promise<StageCounts> {
  return countStages(await listPipeline({ ...filters, includeDiscarded: true }));
}

export async function getPipelineRow(applicationId: string): Promise<PipelineRow | null> {
  await requireStaff();
  if (MOCK) return mock.pipelineRows.find((r) => r.application_id === applicationId) ?? null;
  const supabase = await createClient();
  const { data, error } = await supabase.from("v_pipeline").select("*").eq("application_id", applicationId).maybeSingle();
  if (error) throw error;
  return data;
}

/** Ficha completa del candidato (drawer con sus cinco pestañas). */
export async function getApplicationDetail(applicationId: string): Promise<ApplicationDetail | null> {
  await requireStaff();

  if (MOCK) {
    const pipeline = mock.pipelineRows.find((r) => r.application_id === applicationId);
    const application = mock.applications.find((a) => a.id === applicationId);
    if (!pipeline || !application) return null;
    const candidate = mock.candidates.find((c) => c.id === application.candidate_id)!;
    const conv = mock.waConversations.find((w) => w.application_id === applicationId) ?? mock.waConversations.find((w) => w.candidate_id === candidate.id) ?? null;
    return {
      pipeline,
      candidate,
      application,
      events: mock.stageEvents.filter((e) => e.application_id === applicationId).sort((a, b) => a.created_at.localeCompare(b.created_at)),
      prefilterAnswers: mock.prefilterAnswers.filter((p) => p.application_id === applicationId),
      conversation: conv ? { ...conv, messages: mock.waMessages.filter((m) => m.conversation_id === conv.id).sort((a, b) => a.created_at.localeCompare(b.created_at)) } : null,
      interviews: mock.interviews.filter((i) => i.application_id === applicationId).sort((a, b) => (a.scheduled_at ?? "").localeCompare(b.scheduled_at ?? "")),
      transcripts: [],
      interviewNotes: [],
      psych: mock.psychTests.filter((t) => t.application_id === applicationId).sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null,
      documents: withTypes(mock.candidateDocuments.filter((d) => d.candidate_id === candidate.id), mock.documentTypes),
      documentTypes: mock.documentTypes,
      aiConfig: mock.aiConfigByProfile(application.profile_id),
    };
  }

  const supabase = await createClient();
  const [{ data: pipeline }, { data: application }] = await Promise.all([
    supabase.from("v_pipeline").select("*").eq("application_id", applicationId).maybeSingle(),
    supabase.from("applications").select("*").eq("id", applicationId).maybeSingle(),
  ]);
  if (!pipeline || !application) return null;

  const [candidate, events, answers, conv, interviews, psych, docs, docTypes, aiConfig] = await Promise.all([
    supabase.from("candidates").select("*").eq("id", application.candidate_id).single(),
    supabase.from("application_stage_events").select("*").eq("application_id", applicationId).order("created_at"),
    supabase.from("prefilter_answers").select("*").eq("application_id", applicationId).order("answered_at"),
    supabase.from("wa_conversations").select("*").eq("candidate_id", application.candidate_id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("interviews").select("*").eq("application_id", applicationId).order("scheduled_at"),
    supabase.from("psychometric_tests").select("*").eq("application_id", applicationId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("candidate_documents").select("*").eq("candidate_id", application.candidate_id).order("created_at"),
    supabase.from("document_types").select("*").order("sort_order"),
    supabase.from("job_profile_ai_configs").select("*").eq("profile_id", application.profile_id).maybeSingle(),
  ]);
  if (candidate.error) throw candidate.error;

  const interviewIds = (interviews.data ?? []).map((i) => i.id);
  const [transcripts, interviewNotes] = interviewIds.length
    ? await Promise.all([
        supabase.from("interview_transcripts").select("*").in("interview_id", interviewIds),
        // Notas internas (0036): solo staff por RLS
        supabase.from("interview_notes").select("*").in("interview_id", interviewIds),
      ])
    : [{ data: [] }, { data: [] }];

  let messages: ApplicationDetail["conversation"] = null;
  if (conv.data) {
    const { data } = await supabase.from("wa_messages").select("*").eq("conversation_id", conv.data.id).order("created_at");
    messages = { ...conv.data, messages: data ?? [] };
  }

  return {
    pipeline,
    candidate: candidate.data,
    application,
    events: events.data ?? [],
    prefilterAnswers: answers.data ?? [],
    conversation: messages,
    interviews: interviews.data ?? [],
    transcripts: transcripts.data ?? [],
    interviewNotes: interviewNotes.data ?? [],
    psych: psych.data ?? null,
    documents: withTypes(docs.data ?? [], docTypes.data ?? []),
    documentTypes: docTypes.data ?? [],
    aiConfig: aiConfig.data ?? null,
  };
}

function withTypes(docs: ApplicationDetail["documents"][number] extends infer T ? Omit<T, "label" | "required" | "sort_order">[] : never, types: ApplicationDetail["documentTypes"]): DocumentWithType[] {
  return docs
    .map((d) => {
      const t = types.find((x) => x.key === d.document_type_key);
      return { ...d, label: t?.label ?? d.document_type_key, required: t?.required ?? true, sort_order: t?.sort_order ?? 0 };
    })
    .sort((a, b) => a.sort_order - b.sort_order);
}

/**
 * Todas las postulaciones de la persona con ese teléfono, la más reciente primero: "ya se envió a X cliente hace 2 meses".
 * Es una divulgación acotada a propósito (junta del 11 sep 2026): trae vacante, cliente, etapa y reclutador de postulaciones
 * ajenas, sin abrir acceso a ellas.
 */
export async function getCandidateHistory(phoneE164: string): Promise<CandidateHistoryRow[]> {
  await requireStaff();
  if (MOCK) {
    const person = mock.candidates.find((c) => c.phone_e164 === phoneE164);
    if (!person) return [];
    return mock.pipelineRows
      .filter((r) => r.candidate_id === person.id)
      .sort((a, b) => (b.applied_at ?? "").localeCompare(a.applied_at ?? ""))
      .map((r) => ({
        application_id: r.application_id!, profile_title: r.profile_title ?? "", client_name: r.client_name ?? "", stage: r.stage!, applied_at: r.applied_at!,
        stage_changed_at: r.stage_changed_at!, discard_reason_key: r.discard_reason_key, recruiter_name: r.assigned_recruiter_name, is_mine: true,
      }));
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("candidate_history_by_phone", { p_phone: phoneE164 });
  if (error) throw error;
  return data;
}
