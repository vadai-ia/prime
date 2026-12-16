"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, X } from "lucide-react";
import { markNotificationsRead } from "@/actions/notifications";
import { createClient } from "@/lib/supabase/client";
import { NOTIFICATION_DOT } from "@/lib/labels";
import type { Tables } from "@/lib/db/types";

type Notification = Pick<Tables<"notifications">, "id" | "user_id" | "kind" | "title" | "body" | "href" | "read_at" | "created_at">;

/** Cuánto dura cada aviso en pantalla (se pausa mientras el puntero está encima). */
const DURATION_MS = 5_000;
/** Como mucho, cuántos avisos a la vez; el más viejo se va primero. */
const MAX_TOASTS = 3;
/** Un aviso actualizado (el de WhatsApp, 0041) solo se muestra si su hora es de ahora, no si solo se marcó como leído. */
const FRESH_MS = 60_000;

/**
 * Avisos emergentes arriba de la pantalla cuando llega una notificación nueva: título ("WhatsApp de Ana"),
 * texto, "Abrir notificación" (la marca como leída y lleva a lo que la detonó) y una X. Se van solos a los
 * 5 s. Se monta UNA vez en el layout (la campana se monta dos veces; ver notification-bell.tsx). Escucha
 * Realtime filtrado por user_id: el admin puede leer las de todos (0043), pero solo le salen las suyas.
 */
export function NotificationToaster({ userId }: { userId: string }) {
  const router = useRouter();
  const [toasts, setToasts] = useState<Notification[]>([]);
  const shown = useRef(new Set<string>());

  const dismiss = useCallback((id: string) => setToasts((all) => all.filter((t) => t.id !== id)), []);

  useEffect(() => {
    const supabase = createClient();
    const push = (n: Notification) => {
      if (n.user_id !== userId || n.read_at) return;
      if (Date.now() - new Date(n.created_at).getTime() > FRESH_MS) return;
      // Mismo aviso actualizado con otro mensaje: se reemplaza, no se apila.
      const key = `${n.id}:${n.created_at}`;
      if (shown.current.has(key)) return;
      shown.current.add(key);
      setToasts((all) => [...all.filter((t) => t.id !== n.id), n].slice(-MAX_TOASTS));
    };
    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel(`notification-toasts:${userId}:${crypto.randomUUID()}`)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${userId}` }, (p) => push(p.new as Notification))
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "notifications", filter: `user_id=eq.${userId}` }, (p) => push(p.new as Notification))
        .subscribe();
    } catch (e) {
      console.error("[avisos] Realtime", e);
    }
    return () => {
      if (channel) void supabase.removeChannel(channel);
    };
  }, [userId]);

  async function open(n: Notification) {
    dismiss(n.id);
    await markNotificationsRead([n.id]);
    if (n.href) router.push(n.href);
    else router.refresh();
  }

  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-10 z-[60] flex flex-col items-center gap-2 px-4" aria-live="polite" role="region" aria-label="Avisos">
      {toasts.map((n) => (
        <Toast key={`${n.id}:${n.created_at}`} n={n} onClose={() => dismiss(n.id)} onOpen={() => void open(n)} />
      ))}
    </div>
  );
}

function Toast({ n, onClose, onOpen }: { n: Notification; onClose: () => void; onOpen: () => void }) {
  const [paused, setPaused] = useState(false);
  const remaining = useRef(DURATION_MS);
  const startedAt = useRef(0);

  useEffect(() => {
    if (paused) return;
    startedAt.current = Date.now();
    const timer = setTimeout(onClose, remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current -= Date.now() - startedAt.current;
    };
  }, [paused, onClose]);

  return (
    <div
      role="status"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="pointer-events-auto flex w-full max-w-md items-start gap-3 rounded-card border border-line bg-surface px-4 py-3 text-ink shadow-lg"
    >
      <span className={`mt-1 inline-flex size-6 shrink-0 items-center justify-center rounded-full ${NOTIFICATION_DOT[n.kind]}`}>
        <Bell className="size-3.5 text-white" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{n.title}</p>
        {n.body && <p className="mt-0.5 line-clamp-2 text-xs text-ink-muted">{n.body}</p>}
        {n.href && (
          <button type="button" onClick={onOpen} className="mt-1.5 text-xs font-medium text-forest hover:underline">
            Abrir notificación
          </button>
        )}
      </div>
      <button type="button" onClick={onClose} aria-label="Cerrar aviso" title="Cerrar" className="shrink-0 rounded-md p-1 text-ink-faint transition hover:bg-canvas hover:text-ink">
        <X className="size-4" aria-hidden />
      </button>
    </div>
  );
}
