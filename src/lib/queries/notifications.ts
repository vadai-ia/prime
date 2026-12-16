import "server-only";
import { verifySession } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import type { Tables } from "@/lib/db/types";

export type NotificationRow = Pick<Tables<"notifications">, "id" | "kind" | "title" | "body" | "href" | "read_at" | "created_at"> & {
  /** Solo en avisos de WhatsApp: true si el último mensaje del candidato sigue sin respuesta (0047). */
  wa_pending: boolean | null;
};

const BASE_COLUMNS = "id, kind, title, body, href, read_at, created_at";

/** La vista marca todo como anulable; id, kind, title y created_at vienen de columnas not null. */
function fromView<T extends { id: string | null; kind: NotificationRow["kind"] | null; title: string | null; created_at: string | null }>(n: T) {
  return { ...n, id: n.id!, kind: n.kind!, title: n.title!, created_at: n.created_at! };
}

/** Sin 0047 en la base la vista no trae las columnas nuevas (42703) o no existe (0043: PGRST205 / 42P01). */
const isMissingSchema = (code: string) => code === "42703" || code === "PGRST204" || code === "PGRST205" || code === "42P01";

/**
 * Campana del menú: las últimas notificaciones propias y cuántas faltan por leer. RLS deja ver solo las del
 * usuario. Lee la vista para saber qué WhatsApp sigue pendiente de responder; sin ella, la tabla directa.
 */
export async function listMyNotifications(limit = 12): Promise<{ items: NotificationRow[]; unread: number }> {
  const session = await verifySession();
  const supabase = await createClient();
  const [view, unread] = await Promise.all([
    supabase.from("v_notifications").select(`${BASE_COLUMNS}, wa_pending`).eq("user_id", session.userId).order("created_at", { ascending: false }).limit(limit),
    supabase.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", session.userId).is("read_at", null),
  ]);
  if (!view.error) return { items: view.data.map(fromView), unread: unread.count ?? 0 };
  if (!isMissingSchema(view.error.code)) throw view.error;
  const items = await supabase.from("notifications").select(BASE_COLUMNS).eq("user_id", session.userId).order("created_at", { ascending: false }).limit(limit);
  if (items.error) throw items.error;
  return { items: items.data.map((n) => ({ ...n, wa_pending: null })), unread: unread.count ?? 0 };
}

export type NotificationHistoryRow = NotificationRow & { candidate_name: string | null; profile_title: string | null };

export const HISTORY_PAGE_SIZE = 50;

/**
 * Historial de la página Notificaciones: los avisos de `userId` entre dos instantes, del más nuevo al más
 * viejo, opcionalmente solo los de un candidato (por nombre), los de una vacante o los WhatsApp pendientes
 * de responder. RLS decide: el reclutador solo lee los suyos y el admin los de todos (0043); la vista
 * agrega candidato y vacante si quien lee tiene acceso a la postulación.
 */
export async function listNotificationHistory(opts: HistoryFilters & { page: number }): Promise<{ items: NotificationHistoryRow[]; total: number; missingView?: boolean }> {
  await verifySession();
  const supabase = await createClient();
  const offset = (opts.page - 1) * HISTORY_PAGE_SIZE;
  const viewResult = await historyFromView(supabase, opts, offset);
  if (viewResult) return viewResult;

  // Sin la vista (falta correr supabase/manual/28_*.sql): la tabla directa, sin el nombre del candidato.
  // RLS sigue igual: sin 0043 el admin solo lee los suyos.
  const { data, count, error } = await supabase
    .from("notifications")
    .select("id, kind, title, body, href, read_at, created_at", { count: "exact" })
    .eq("user_id", opts.userId)
    .gte("created_at", opts.fromIso)
    .lt("created_at", opts.toIso)
    .order("created_at", { ascending: false })
    .range(offset, offset + HISTORY_PAGE_SIZE - 1);
  if (error) throw error;
  return { items: data.map((n) => ({ ...n, candidate_name: null, profile_title: null, wa_pending: null })), total: count ?? 0, missingView: true };
}

type HistoryFilters = { userId: string; fromIso: string; toIso: string; candidate?: string; profileId?: string; pendingOnly?: boolean };

/** null si la vista v_notifications no existe en la base o le faltan las columnas de 0047. */
async function historyFromView(
  supabase: Awaited<ReturnType<typeof createClient>>,
  opts: HistoryFilters,
  offset: number,
): Promise<{ items: NotificationHistoryRow[]; total: number } | null> {
  let query = supabase
    .from("v_notifications")
    .select(`${BASE_COLUMNS}, candidate_name, profile_title, wa_pending`, { count: "exact" })
    .eq("user_id", opts.userId)
    .gte("created_at", opts.fromIso)
    .lt("created_at", opts.toIso);
  const candidate = opts.candidate?.trim().replace(/[%_\\]/g, (c) => `\\${c}`);
  if (candidate) query = query.ilike("candidate_name", `%${candidate}%`);
  if (opts.profileId) query = query.eq("profile_id", opts.profileId);
  if (opts.pendingOnly) query = query.eq("wa_pending", true);
  const { data, count, error } = await query.order("created_at", { ascending: false }).range(offset, offset + HISTORY_PAGE_SIZE - 1);
  if (error) {
    if (isMissingSchema(error.code)) {
      console.error("[notificaciones] falta actualizar v_notifications: corre supabase/manual/31_correo_repetido_filtros_notificaciones.sql");
      return null;
    }
    throw error;
  }
  return { items: data.map(fromView), total: count ?? 0 };
}

/**
 * Vacantes para filtrar el historial. Las propias salen de RLS (el reclutador solo lee las que tiene
 * asignadas; el admin, todas). Si el admin mira los avisos de un reclutador, solo las de ese reclutador.
 */
export async function listNotificationProfiles(viewedUserId: string | null): Promise<{ id: string; label: string }[]> {
  await verifySession();
  const supabase = await createClient();
  const { data, error } = viewedUserId
    ? await supabase
        .from("job_profiles")
        .select("id, title, status, clients(name), job_profile_assignments!inner(recruiter_id)")
        .eq("job_profile_assignments.recruiter_id", viewedUserId)
        .order("title")
    : await supabase.from("job_profiles").select("id, title, status, clients(name)").order("title");
  if (error) throw error;
  return data.map((p) => ({ id: p.id, label: `${p.title} · ${p.clients?.name ?? ""}${p.status === "closed" ? " (cerrada)" : ""}` }));
}
