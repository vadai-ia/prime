import { NextResponse, type NextRequest } from "next/server";
import { assertPermission } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { MOCK_CORE } from "@/lib/mock";
import { toXlsx, XLSX_MIME, type Column } from "@/lib/export/xlsx";
import { toCsv, CSV_MIME } from "@/lib/export/csv";
import { loadSocialContacts, parseCaptacionFilters, type SocialContactRow } from "@/lib/queries/social-contacts";
import { SOCIAL_TAG } from "@/lib/social/phrases";
import { STAGE_LABELS } from "@/lib/labels";
import { fmtPhone, todayLocal } from "@/lib/format";

// Exportar los contactos de Captación (Excel o CSV) con los mismos filtros que la pantalla. Solo admin
// (plan §2.3): cada descarga queda en audit_log con log_audit('export'), que además la rechaza en la
// base si no es admin. Sin registro no hay archivo.

export const maxDuration = 60;

const TZ = process.env.APP_TIMEZONE ?? "America/Mexico_City";
const dateTime = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat("es-MX", { timeZone: TZ, dateStyle: "short", timeStyle: "short" }).format(new Date(iso)) : null;

const LEAD_LABELS: Record<string, string> = {
  assigned: "Asignado",
  no_recruiter: "Vacante sin reclutadores",
  already_applied: "Ya estaba postulado",
  no_match: "Sin frase",
  no_tag: `Sin tag "${SOCIAL_TAG}"`,
  blacklisted: "Lista negra",
  error: "Error",
};

const COLUMNS: Column<SocialContactRow>[] = [
  { header: "Nombre", width: 28, value: (r) => r.contact.name?.trim() || null },
  { header: "Teléfono", width: 18, value: (r) => fmtPhone(r.phone ?? r.contact.phone_number) },
  { header: "Tags", width: 18, value: (r) => (r.contact.tags ?? []).join(", ") || null },
  { header: "Empezó", width: 16, value: (r) => dateTime(r.contact.created_at) },
  { header: "Último contacto", width: 16, value: (r) => dateTime(r.contact.last_contact_at) },
  { header: "Mensaje inicial", width: 44, value: (r) => r.lead?.first_message ?? null },
  { header: "Vacante", width: 28, value: (r) => r.vacancy },
  { header: "Responsable", width: 24, value: (r) => [...new Set(r.apps.filter((a) => a.active && a.recruiter).map((a) => a.recruiter!))].join(", ") || "Sin asignar" },
  { header: "Etapa", width: 18, value: (r) => (r.apps[0] ? STAGE_LABELS[r.apps[0].stage] : null) },
  { header: "Reparto automático", width: 22, value: (r) => (r.lead ? (LEAD_LABELS[r.lead.status] ?? r.lead.status) : null) },
  { header: "Detalle", width: 30, value: (r) => r.lead?.detail ?? null },
  { header: "ID Whaapy", width: 38, value: (r) => r.contact.id },
];

export async function GET(req: NextRequest) {
  try {
    await assertPermission("export");
  } catch {
    return new NextResponse("Solo un administrador puede exportar.", { status: 403 });
  }
  if (MOCK_CORE) return new NextResponse("Modo demo (MOCK_DATA): no hay datos que exportar.", { status: 404 });

  const sp = req.nextUrl.searchParams;
  const format = sp.get("formato") === "csv" ? "csv" : "xlsx";
  const filters = parseCaptacionFilters((k) => sp.get(k) || undefined);
  const supabase = await createClient();
  const { rows, truncated, error } = await loadSocialContacts(supabase, filters);
  if (error) return new NextResponse(`Whaapy: ${error}`, { status: 502 });

  const applied = Object.fromEntries(
    Object.entries({ q: filters.q, desde: filters.desde, hasta: filters.hasta, contactos: filters.tag ?? "todos", responsable: filters.assigned }).filter(([, v]) => v),
  ) as Record<string, string>;
  const { error: auditError } = await supabase.rpc("log_audit", {
    p_action: "export",
    p_entity_type: "social_contacts",
    p_entity_id: null,
    p_ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined,
    p_metadata: { tipo: "captacion", formato: format, filtros: applied, filas: rows.length, incompleto: truncated },
  });
  if (auditError) return new NextResponse(`No se pudo registrar la exportación: ${auditError.message}`, { status: 403 });

  const tagPart = (filters.tag ?? "todos").normalize("NFD").replace(/[^\w-]+/g, "_").slice(0, 40);
  const name = `prime-captacion-${tagPart}-${todayLocal()}.${format}`;
  const body = format === "csv" ? toCsv(COLUMNS, rows) : await toXlsx("Captación", COLUMNS, rows);
  return new NextResponse(body, {
    headers: {
      "Content-Type": format === "csv" ? CSV_MIME : XLSX_MIME,
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
}
