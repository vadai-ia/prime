"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Bell } from "lucide-react";
import { fetchMyNotifications, markNotificationsRead } from "@/actions/notifications";
import { createClient } from "@/lib/supabase/client";
import { timeAgo } from "@/lib/format";
import type { NotificationRow } from "@/lib/queries/notifications";

const KIND_DOT: Record<NotificationRow["kind"], string> = {
  client_decision: "bg-leaf",
  candidate_hired: "bg-forest",
  prefilter_exception: "bg-amber",
  document_received: "bg-info",
  interview_analyzed: "bg-info",
  psych_parsed: "bg-info",
  task_failed: "bg-danger",
  followup_due: "bg-amber",
  candidate_assigned: "bg-leaf",
  interview_scheduled: "bg-info",
  blacklist_attempt: "bg-danger",
  wa_message: "bg-forest",
  other: "bg-ink-faint",
};

/** Respaldo de Realtime: cada cuánto se vuelve a preguntar por avisos nuevos. */
const POLL_MS = 60_000;

/**
 * Campana del menú lateral: avisos propios (notifications), con marcar leídas una o todas. Se actualiza
 * sola: Realtime avisa al instante cuando cambia un aviso del usuario (0042; RLS solo le manda los
 * suyos), cada 60 s se vuelve a preguntar por si Realtime se cayó, y también al volver a la pestaña.
 */
export function NotificationBell({ items: initialItems, unread: initialUnread, userId }: { items: NotificationRow[]; unread: number; userId: string }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [data, setData] = useState({ items: initialItems, unread: initialUnread });
  const router = useRouter();
  const { items, unread } = data;

  // Lo que manda el servidor al navegar manda sobre lo que ya había (ajuste durante el render, sin efecto).
  const [fromServer, setFromServer] = useState(initialItems);
  if (fromServer !== initialItems) {
    setFromServer(initialItems);
    setData({ items: initialItems, unread: initialUnread });
  }

  const refresh = useCallback(async () => {
    const fresh = await fetchMyNotifications();
    if (fresh) setData(fresh);
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);

    // La campana se pinta dos veces (menú lateral y menú de celular) y el cliente de Supabase es uno solo:
    // con el mismo nombre, la segunda recibe el canal ya suscrito y .on() lanza un error que tumba la
    // página. Cada campana usa su propio canal. Si Realtime falla, queda el respaldo de cada 60 s.
    const supabase = createClient();
    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel(`notifications:${userId}:${crypto.randomUUID()}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "notifications", filter: `user_id=eq.${userId}` }, () => void refresh())
        .subscribe();
    } catch (e) {
      console.error("[campana] Realtime", e);
    }

    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [userId, refresh]);

  function openItem(n: NotificationRow) {
    setOpen(false);
    startTransition(async () => {
      if (!n.read_at) await markNotificationsRead([n.id]);
      await refresh();
      if (n.href) router.push(n.href);
    });
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={unread ? `Notificaciones, ${unread} sin leer` : "Notificaciones"}
        aria-expanded={open}
        className="relative inline-flex size-9 items-center justify-center rounded-lg text-white/80 transition hover:bg-white/10 hover:text-white"
      >
        <Bell className="size-5" aria-hidden />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 min-w-4.5 rounded-full bg-lime px-1 text-center text-[10px] font-bold leading-4.5 text-black">{unread > 9 ? "9+" : unread}</span>
        )}
      </button>

      {open && (
        <>
          <button type="button" aria-label="Cerrar notificaciones" className="fixed inset-0 z-40 cursor-default" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-full z-50 mt-2 w-80 overflow-hidden rounded-card border border-line bg-surface text-ink shadow-lg">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <p className="text-sm font-semibold">Notificaciones</p>
              {unread > 0 && (
                <button type="button" disabled={pending} onClick={() => startTransition(async () => { await markNotificationsRead(); await refresh(); })} className="text-xs font-medium text-forest hover:underline disabled:opacity-60">
                  Marcar todas como leídas
                </button>
              )}
            </div>
            {items.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-ink-muted">Sin notificaciones por ahora.</p>
            ) : (
              <ul className="max-h-96 divide-y divide-line overflow-y-auto">
                {items.map((n) => (
                  <li key={n.id}>
                    <button type="button" onClick={() => openItem(n)} className={`flex w-full gap-3 px-4 py-3 text-left transition hover:bg-canvas ${n.read_at ? "" : "bg-mint/40"}`}>
                      <span className={`mt-1.5 inline-block size-2 shrink-0 rounded-full ${n.read_at ? "bg-line" : KIND_DOT[n.kind]}`} />
                      <span className="min-w-0">
                        <span className={`block text-sm ${n.read_at ? "text-ink-muted" : "font-medium text-ink"}`}>{n.title}</span>
                        {n.body && <span className="mt-0.5 block text-xs text-ink-muted">{n.body}</span>}
                        <span className="mt-1 block text-[11px] text-ink-faint">{timeAgo(n.created_at)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
