import type { Metadata } from "next";
import Link from "next/link";
import { requireStaff } from "@/lib/dal";
import { can } from "@/lib/auth/permissions";
import { listNotificationHistory, HISTORY_PAGE_SIZE } from "@/lib/queries/notifications";
import { listStaff } from "@/lib/queries/users";
import { dayIndex, dayStartIso } from "@/lib/metrics";
import { parseRange, rangeParams, rangePhrase } from "@/lib/date-range";
import { ROLE_LABELS } from "@/lib/auth/roles";
import { DateRangePicker } from "@/components/filters/date-range-picker";
import { LiveSearch } from "@/components/ui/live-search";
import { inputClass } from "@/components/ui/form";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { HistoryList, MarkAllRead, UserSelect } from "./history-list";

export const metadata: Metadata = { title: "Notificaciones · Prime HR Innovation" };

type Search = Record<string, string | string[] | undefined>;

/**
 * Historial de notificaciones (0043). Cada quien ve las suyas, filtradas por periodo y por candidato.
 * El admin además elige de quién verlas (`de`): por omisión las suyas, para no mezclar el mismo aviso
 * repetido para él y para el responsable. RLS hace cumplir que el reclutador solo lea las suyas.
 */
export default async function NotificacionesPage(props: { searchParams: Promise<Search> }) {
  const session = await requireStaff();
  const isAdmin = can(session.role, "manage_assignments");
  const sp = await props.searchParams;

  const staff = isAdmin ? await listStaff() : [];
  const wanted = typeof sp.de === "string" ? sp.de : "";
  const userId = isAdmin && staff.some((s) => s.id === wanted) ? wanted : session.userId;
  const own = userId === session.userId;

  const today = dayIndex(new Date());
  const range = parseRange(sp, today);
  const candidate = typeof sp.q === "string" ? sp.q.trim().slice(0, 80) : "";
  const pageParam = typeof sp.pagina === "string" ? Number.parseInt(sp.pagina, 10) : 1;
  const page = Number.isFinite(pageParam) && pageParam > 0 ? pageParam : 1;

  const { items, total, missingView } = await listNotificationHistory({ userId, fromIso: dayStartIso(range.from), toIso: dayStartIso(range.to + 1), candidate, page });
  const pages = Math.max(1, Math.ceil(total / HISTORY_PAGE_SIZE));

  const keepUser: Record<string, string> = own ? {} : { de: userId };
  const keepSearch: Record<string, string> = candidate ? { q: candidate } : {};
  const keepRange = rangeParams(range);
  const toUrl = (params: Record<string, string>) => {
    const qs = new URLSearchParams(params).toString();
    return qs ? `/notificaciones?${qs}` : "/notificaciones";
  };
  const href = (extra: Record<string, string>) => toUrl({ ...keepUser, ...keepRange, ...keepSearch, ...extra });

  const users = [
    { id: session.userId, label: "Mis notificaciones" },
    ...staff.filter((s) => s.id !== session.userId).map((s) => ({ id: s.id, label: `${s.full_name || s.email} · ${ROLE_LABELS[s.role]}` })),
  ];
  const whose = own ? "" : (staff.find((s) => s.id === userId)?.full_name ?? "este usuario");

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title="Notificaciones"
        subtitle={own ? "Historial de tus avisos. Abrir uno lo marca como leído." : `Avisos de ${whose}. Solo lectura: no se marcan como leídos.`}
        actions={own ? <MarkAllRead /> : undefined}
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        {isAdmin && <UserSelect users={users} value={userId} keep={{ ...keepRange, ...keepSearch }} />}
        <DateRangePicker path="/notificaciones" today={today} value={range} keep={{ ...keepUser, ...keepSearch }} />
        <form action="/notificaciones" method="get">
          {Object.entries({ ...keepUser, ...keepRange }).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <LiveSearch defaultValue={candidate} placeholder="Buscar candidato" className={`${inputClass} w-56`} ariaLabel="Buscar candidato" />
        </form>
        {candidate && (
          <Link href={toUrl({ ...keepUser, ...keepRange })} className="text-sm text-ink-muted hover:text-forest">
            Quitar búsqueda
          </Link>
        )}
      </div>

      {missingView && (
        <p className="mb-3 rounded-lg bg-amber-soft px-3 py-2 text-sm text-amber">
          Falta actualizar la base (supabase/manual/28_historial_notificaciones.sql): por ahora no se puede buscar por candidato{isAdmin ? " ni ver los avisos de otros" : ""}.
        </p>
      )}

      <p className="mb-3 text-sm text-ink-muted">
        {total === 1 ? "1 aviso" : `${total} avisos`} {rangePhrase(range)}
        {candidate ? ` de candidatos que coinciden con "${candidate}"` : ""}.
      </p>

      {items.length === 0 ? (
        page > 1 && total > 0 ? (
          <EmptyState title="Esta página ya no tiene avisos" action={<Link href={href({})} className="text-sm font-medium text-forest hover:underline">Ir a la primera página</Link>} />
        ) : (
          <EmptyState title="Sin notificaciones en este periodo" hint="Prueba con un periodo más amplio o quita la búsqueda." />
        )
      ) : (
        <Card padded={false}>
          <HistoryList items={items} own={own} />
        </Card>
      )}

      {pages > 1 && items.length > 0 && (
        <nav className="mt-4 flex items-center justify-between text-sm" aria-label="Páginas">
          {page > 1 ? (
            <Link href={href(page - 1 > 1 ? { pagina: String(page - 1) } : {})} className="font-medium text-forest hover:underline">
              ← Más recientes
            </Link>
          ) : (
            <span />
          )}
          <span className="text-ink-muted">
            Página {page} de {pages}
          </span>
          {page < pages ? (
            <Link href={href({ pagina: String(page + 1) })} className="font-medium text-forest hover:underline">
              Más antiguas →
            </Link>
          ) : (
            <span />
          )}
        </nav>
      )}
    </div>
  );
}
