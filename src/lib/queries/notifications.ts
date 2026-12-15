import "server-only";
import { verifySession } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import type { Tables } from "@/lib/db/types";

export type NotificationRow = Pick<Tables<"notifications">, "id" | "kind" | "title" | "body" | "href" | "read_at" | "created_at">;

/** Campana del menú: las últimas notificaciones propias y cuántas faltan por leer. RLS deja ver solo las del usuario. */
export async function listMyNotifications(limit = 12): Promise<{ items: NotificationRow[]; unread: number }> {
  const session = await verifySession();
  const supabase = await createClient();
  const [items, unread] = await Promise.all([
    supabase.from("notifications").select("id, kind, title, body, href, read_at, created_at").eq("user_id", session.userId).order("created_at", { ascending: false }).limit(limit),
    supabase.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", session.userId).is("read_at", null),
  ]);
  if (items.error) throw items.error;
  return { items: items.data, unread: unread.count ?? 0 };
}

export type NotificationHistoryRow = NotificationRow & { candidate_name: string | null };

export const HISTORY_PAGE_SIZE = 50;

/**
 * Historial de la página Notificaciones: los avisos de `userId` entre dos instantes, del más nuevo al más
 * viejo, opcionalmente solo los de un candidato (por nombre). RLS decide: el reclutador solo lee los suyos
 * y el admin los de todos (0043); la vista agrega el candidato si quien lee tiene acceso a la postulación.
 */
export async function listNotificationHistory(opts: { userId: string; fromIso: string; toIso: string; candidate?: string; page: number }): Promise<{ items: NotificationHistoryRow[]; total: number }> {
  await verifySession();
  const supabase = await createClient();
  const offset = (opts.page - 1) * HISTORY_PAGE_SIZE;
  let query = supabase
    .from("v_notifications")
    .select("id, kind, title, body, href, read_at, created_at, candidate_name", { count: "exact" })
    .eq("user_id", opts.userId)
    .gte("created_at", opts.fromIso)
    .lt("created_at", opts.toIso);
  const candidate = opts.candidate?.trim().replace(/[%_\\]/g, (c) => `\\${c}`);
  if (candidate) query = query.ilike("candidate_name", `%${candidate}%`);
  const { data, count, error } = await query.order("created_at", { ascending: false }).range(offset, offset + HISTORY_PAGE_SIZE - 1);
  if (error) throw error;
  // La vista marca todo como anulable; id, kind, title y created_at vienen de columnas not null.
  const items = data.map((n) => ({ ...n, id: n.id!, kind: n.kind!, title: n.title!, created_at: n.created_at! }));
  return { items, total: count ?? 0 };
}
