"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { markNotificationsRead } from "@/actions/notifications";
import { fmtDateTime } from "@/lib/format";
import { NOTIFICATION_DOT } from "@/lib/labels";
import type { NotificationHistoryRow } from "@/lib/queries/notifications";
import { ReplyStatus } from "@/components/ui/reply-status";

/**
 * Lista del historial. Si son los avisos propios (`own`), abrir uno lo marca como leído, igual que la
 * campana, y se pueden marcar todos. Si el admin está viendo los de un reclutador, solo se ven: marcarlos
 * le quitaría al reclutador sus avisos sin leer (la base tampoco lo deja).
 */
export function HistoryList({ items, own }: { items: NotificationHistoryRow[]; own: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function open(n: NotificationHistoryRow) {
    startTransition(async () => {
      if (own && !n.read_at) await markNotificationsRead([n.id]);
      if (n.href) router.push(n.href);
      else router.refresh();
    });
  }

  return (
    <ul className={`divide-y divide-line ${pending ? "opacity-70" : ""}`}>
      {items.map((n) => {
        const clickable = !!n.href || (own && !n.read_at);
        const content = (
          <>
            <span className={`mt-1.5 inline-block size-2 shrink-0 rounded-full ${n.read_at ? "bg-line" : NOTIFICATION_DOT[n.kind]}`} />
            <span className="min-w-0 flex-1">
              <span className={`block text-sm ${n.read_at ? "text-ink-muted" : "font-medium text-ink"}`}>{n.title}</span>
              {n.body && <span className="mt-0.5 block text-xs text-ink-muted">{n.body}</span>}
              {n.candidate_name && !n.title.includes(n.candidate_name) && <span className="mt-0.5 block text-xs text-ink-muted">Candidato: {n.candidate_name}</span>}
              {n.profile_title && <span className="mt-0.5 block text-xs text-ink-muted">Vacante: {n.profile_title}</span>}
              <ReplyStatus pending={n.wa_pending} />
            </span>
            <span className="shrink-0 text-right text-[11px] leading-5 text-ink-faint">
              <span className="block">{fmtDateTime(n.created_at)}</span>
              <span className="block">{n.read_at ? `Leída ${fmtDateTime(n.read_at)}` : "Sin leer"}</span>
            </span>
          </>
        );
        return (
          <li key={n.id}>
            {clickable ? (
              <button type="button" disabled={pending} onClick={() => open(n)} className={`flex w-full gap-3 px-5 py-3 text-left transition hover:bg-canvas ${n.read_at ? "" : "bg-mint/40"}`}>
                {content}
              </button>
            ) : (
              <div className={`flex gap-3 px-5 py-3 ${n.read_at ? "" : "bg-mint/40"}`}>{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function MarkAllRead() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          await markNotificationsRead();
          router.refresh();
        })
      }
      className="rounded-lg border border-line px-3 py-2 text-sm font-medium text-ink-muted transition hover:bg-canvas hover:text-ink disabled:opacity-60"
    >
      Marcar todas como leídas
    </button>
  );
}

/**
 * Filtro de la página (de quién, vacante, estado): formulario GET que se envía al cambiar y conserva los
 * demás filtros en `keep`.
 */
export function FilterSelect({ name, options, value, keep, label }: { name: string; options: { id: string; label: string }[]; value: string; keep: Record<string, string>; label: string }) {
  return (
    <form action="/notificaciones" method="get">
      {Object.entries(keep).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <select
        name={name}
        defaultValue={value}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
        aria-label={label}
        className="max-w-64 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm outline-none focus:border-leaf focus:ring-2 focus:ring-leaf/25"
      >
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <noscript>
        <button type="submit" className="ml-2 text-sm text-forest">
          Ver
        </button>
      </noscript>
    </form>
  );
}
