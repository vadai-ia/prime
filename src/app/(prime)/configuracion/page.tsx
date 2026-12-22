import type { Metadata } from "next";
import { requireAdmin } from "@/lib/dal";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/pill";
import { Avatar } from "@/components/ui/avatar";
import { listAssignableProfiles, listUserVacancies, listUsers, type UserVacancy } from "@/lib/queries/users";
import { listClients } from "@/lib/queries/clients";
import { getIntegrationsStatus, getWhaapyAiGlobal } from "@/lib/queries/settings";
import { getQueueOverview } from "@/lib/queries/tasks";
import { listOutlookConnections } from "@/lib/queries/integrations";
import { ButtonLink } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { taskLabel } from "@/lib/queue/handlers";
import { TASK_STATUS_LABELS, TASK_STATUS_TONES } from "@/lib/labels";
import { ROLE_LABELS, type Role } from "@/lib/auth/roles";
import { fmtDateTime, timeAgo } from "@/lib/format";
import type { IntegrationStatus } from "@/lib/queries/types";
import { TestEmailButton } from "./test-email-button";
import { WhaapyAiSwitch } from "./whaapy-ai-switch";
import { SimpleTable } from "../reportes/simple-table";
import { CreateUserDialog, UserDetailDialog } from "./user-dialogs";
import { UsersTable } from "./users-table";
import { TaskRowActions } from "./task-row-actions";

export const metadata: Metadata = { title: "Configuración · Prime HR Innovation" };

const NEEDS: Record<IntegrationStatus["key"], string> = {
  supabase: "URL y llave pública del proyecto; la llave secreta solo para invitaciones, webhooks y cron.",
  anthropic: "API key con límite de gasto mensual. Modelo por defecto claude-opus-5-5.",
  whaapy: "API key del número de Prime, secret del webhook y la IA nativa apagada en ese número. Templates enviados a aprobación de Meta.",
  fireflies: "API key de la cuenta de Prime y webhook de transcripción apuntando a /api/webhooks/fireflies.",
  microsoft: "Falta que el admin de Microsoft 365 de Prime registre la app y nos pase tres datos (tenant, client id y secreto; pasos en tasks.md §6). Con eso, cada reclutador da clic en Conectar Outlook en Mi cuenta.",
  cron: "CRON_SECRET (cualquier texto largo) en Vercel y en .env.local, y el cron diario de vercel.json. En local se corre con npm run queue:tick.",
  resend: "Buzón compartido reportes@ en Microsoft 365, Mail.Send de aplicación restringido a ese buzón y, en Vercel, REPORTS_MAILBOX y MICROSOFT_TENANT_ID (pasos en microsoft365-pasos.md).",
};

/** Vacantes asignadas a un reclutador: cuántas y las dos primeras; el resto en el tooltip y en Ver. */
function UserVacanciesCell({ role, list }: { role: Role; list: UserVacancy[] }) {
  if (role !== "recruiter") return <span className="text-ink-faint">—</span>;
  if (!list.length) return <span className="text-xs text-amber">Ninguna</span>;
  const names = list.map((v) => `${v.title} · ${v.client_name}`);
  return (
    <div className="max-w-56 text-xs" title={names.join("\n")}>
      <p className="font-medium text-ink">{list.length === 1 ? "1 vacante" : `${list.length} vacantes`}</p>
      <p className="truncate text-ink-muted">
        {list.slice(0, 2).map((v) => v.title).join(", ")}
        {list.length > 2 ? ` +${list.length - 2}` : ""}
      </p>
    </div>
  );
}

export default async function ConfiguracionPage() {
  const session = await requireAdmin();
  const [users, vacancies, profiles, clients, integrations, queue, outlook, whaapyAi] = await Promise.all([
    listUsers(),
    listUserVacancies(),
    listAssignableProfiles(),
    listClients({ includeInactive: true }),
    getIntegrationsStatus(),
    getQueueOverview(),
    listOutlookConnections(),
    getWhaapyAiGlobal(),
  ]);

  const clientOptions = clients.map((c) => ({ id: c.id, name: c.name }));

  // Los admins salen en la lista pero sin ficha: su rol y su contraseña no los cambia otro admin.
  const usersSection = (
    <div>
      <UsersTable
        headers={["Usuario", "Rol", "Empresa", "Vacantes", "Estado", "Outlook", "Última vez", ""]}
        items={users.map((u) => ({
          id: u.id,
          role: u.role,
          search: `${u.full_name} ${u.email}`.toLowerCase(),
          cells: [
            <div key={u.id} className="flex items-center gap-3">
              <Avatar name={u.full_name || u.email} size="sm" />
              <div className="min-w-0">
                <p className="truncate font-medium">{u.full_name || "Sin nombre"}</p>
                <p className="truncate text-xs text-ink-muted">{u.email}</p>
              </div>
            </div>,
            ROLE_LABELS[u.role],
            u.client_name ?? <span className="text-ink-faint">—</span>,
            <UserVacanciesCell key={`${u.id}-v`} role={u.role} list={vacancies[u.id] ?? []} />,
            <Pill key={`${u.id}-a`} tone={u.is_active ? "mint" : "neutral"}>{u.is_active ? "Activo" : "Inactivo"}</Pill>,
            u.role === "client" ? (
              <span key={`${u.id}-o`} className="text-ink-faint">—</span>
            ) : outlook.has(u.id) ? (
              <Pill key={`${u.id}-o`} tone="mint">Conectado</Pill>
            ) : (
              <Pill key={`${u.id}-o`}>Sin conectar</Pill>
            ),
            <span key={`${u.id}-t`} className="text-xs text-ink-muted">{u.last_seen_at ? timeAgo(u.last_seen_at) : "Nunca"}</span>,
            u.id === session.userId ? (
              <span key={`${u.id}-x`} className="text-xs text-ink-faint">Tu cuenta</span>
            ) : u.role === "admin" ? (
              <span key={`${u.id}-x`} />
            ) : (
              <UserDetailDialog key={`${u.id}-x`} user={u} outlook={outlook.get(u.id) ?? null} vacancies={vacancies[u.id] ?? []} profiles={profiles} clients={clientOptions} />
            ),
          ],
        }))}
      />
      <p className="mt-2 text-xs text-ink-faint">En Ver cambias nombre, contraseña, rol y acceso de reclutadores y clientes. Un admin cambia su propia contraseña en Mi cuenta o la recupera desde el login.</p>
    </div>
  );

  const integrationsSection = (
    <div>
      <p className="text-sm text-ink-muted">
        {integrations.filter((i) => i.configured).length} de {integrations.length} configuradas. Mientras una no exista, su dato se captura a mano.
      </p>
      <div className="mt-3 grid gap-4 md:grid-cols-2">
        {integrations.map((i) => (
          <div key={i.key} className="rounded-card border border-line bg-surface p-5">
            <div className="flex items-start justify-between gap-3">
              <p className="text-sm font-semibold text-ink">{i.label}</p>
              <Pill tone={i.configured ? "mint" : "amber"}>{i.configured ? "Configurada" : "Pendiente"}</Pill>
            </div>
            <p className="mt-1 text-sm text-ink-muted">{i.detail}</p>
            <p className="mt-3 border-t border-line pt-3 text-xs text-ink-faint">{NEEDS[i.key]}</p>
            {i.key === "resend" && <TestEmailButton />}
            {i.key === "whaapy" && i.configured && <WhaapyAiSwitch state={whaapyAi} />}
          </div>
        ))}
      </div>
    </div>
  );

  const tasksSection = (
    <div>
      <p className="text-sm text-ink-muted">
        La cola corre una vez al día, 8:00 (/api/cron/tick). {queue.pending} pendientes · {queue.running} corriendo · {queue.failed} fallidas · {queue.doneLastDay} terminadas en 24 h
        {queue.lastFinishedAt ? ` · última ${timeAgo(queue.lastFinishedAt)}` : ""}.
      </p>
      {queue.cronStale && (
        <p className="mt-3 rounded-lg bg-amber-soft px-3 py-2 text-sm text-amber">
          Hay tareas que ya tocaban y no han corrido: el cron no está llegando. Revisa CRON_SECRET y el cron en Vercel (en local: npm run queue:tick).
        </p>
      )}
      <div className="mt-3">
        <SimpleTable
          headers={["Tarea", "Estado", "Intentos", "Cuándo", "Error", ""]}
          align={["left", "left", "center", "left", "left", "right"]}
          empty="Nada pendiente ni fallido."
          rows={queue.open.map((t) => [
            taskLabel(t.type),
            <Pill key={`${t.id}-s`} tone={TASK_STATUS_TONES[t.status]}>
              {TASK_STATUS_LABELS[t.status]}
            </Pill>,
            `${t.attempts}/${t.max_attempts}`,
            <span key={`${t.id}-w`} className="text-xs text-ink-muted">
              {t.status === "pending" ? `Corre ${fmtDateTime(t.run_at)}` : t.finished_at ? fmtDateTime(t.finished_at) : `Desde ${fmtDateTime(t.run_at)}`}
            </span>,
            <span key={`${t.id}-e`} className="line-clamp-2 max-w-md text-xs text-danger">
              {t.last_error ?? ""}
            </span>,
            <TaskRowActions key={`${t.id}-x`} taskId={t.id} status={t.status} />,
          ])}
        />
      </div>
    </div>
  );

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Configuración"
        subtitle="Usuarios, integraciones y tareas automáticas"
        actions={
          <>
            <CreateUserDialog clients={clientOptions} />
            <ButtonLink href="/configuracion/mensajes" variant="ghost">
              Mensajes
            </ButtonLink>
            <ButtonLink href="/configuracion/prompts" variant="ghost">
              Prompts de IA
            </ButtonLink>
            <ButtonLink href="/configuracion/logs" variant="ghost">
              Logs técnicos
            </ButtonLink>
          </>
        }
      />
      <Tabs
        items={[
          { key: "usuarios", label: "Usuarios", badge: users.length, content: usersSection },
          { key: "integraciones", label: "Integraciones", badge: `${integrations.filter((i) => i.configured).length}/${integrations.length}`, content: integrationsSection },
          { key: "tareas", label: "Tareas automáticas", badge: queue.failed || undefined, content: tasksSection },
        ]}
      />
    </div>
  );
}
