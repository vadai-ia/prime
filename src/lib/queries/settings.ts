import "server-only";
import { requireAdmin } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { MOCK_CORE as MOCK } from "@/lib/mock";
import * as mock from "@/lib/mock/data";
import type { IntegrationStatus, WaTemplate } from "./types";
import { emailStatus } from "@/lib/email/send";

export async function listWaTemplates(): Promise<WaTemplate[]> {
  await requireAdmin();
  if (MOCK) return mock.waTemplates;
  const supabase = await createClient();
  const { data, error } = await supabase.from("wa_templates").select("*").order("name");
  if (error) throw error;
  return data;
}

/** Estado de integraciones según variables de entorno (sin llamar a nada externo). */
export async function getIntegrationsStatus(): Promise<IntegrationStatus[]> {
  await requireAdmin();
  const has = (...keys: string[]) => keys.every((k) => !!process.env[k]);
  return [
    { key: "supabase", label: "Supabase", configured: has("NEXT_PUBLIC_SUPABASE_URL"), detail: MOCK ? "Vistas en modo demo (MOCK_DATA=1)" : "Base de datos, Auth y Storage" },
    { key: "anthropic", label: "Anthropic (Claude)", configured: has("ANTHROPIC_API_KEY"), detail: "Perfil, score de CV, prefiltro, entrevistas, psicométrico, documentos" },
    { key: "whaapy", label: "Whaapy (WhatsApp)", configured: has("WHAAPY_API_KEY", "WHAAPY_WEBHOOK_SECRET"), detail: process.env.WHAAPY_PHONE_E164 ? `Número ${process.env.WHAAPY_PHONE_E164}` : "Número de Prime sin configurar" },
    { key: "fireflies", label: "Fireflies", configured: has("FIREFLIES_API_KEY"), detail: "Transcripción de entrevistas" },
    { key: "microsoft", label: "Outlook y Teams (Microsoft 365)", configured: has("MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET", "ENCRYPTION_KEY"), detail: "Al agendar, la entrevista se crea en el Outlook del reclutador con enlace de Teams y Fireflies invitado" },
    { key: "cron", label: "Tareas automáticas (cron)", configured: has("CRON_SECRET"), detail: "Cola diaria, 8:00: reintentos del score del CV y avisos de permanencia" },
    { key: "resend", label: "Correos automáticos (Outlook)", ...emailStatus() },
  ];
}

/**
 * IA de Whaapy para todo el negocio, como la dejó un admin en Configuración (0051). null = sin definir (o
 * falta correr 35_*.sql): la ficha no bloquea nada.
 */
export async function getWhaapyAiGlobal(): Promise<boolean | null> {
  if (MOCK) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.from("app_switches").select("enabled").eq("key", "whaapy_ai").maybeSingle();
  if (error) console.error("[whaapy] leer estado general de la IA", error.message);
  return data?.enabled ?? null;
}

/**
 * ¿Está prendido "Enviar correo de descarte" (0049)? Lo lee cualquier staff (RLS de message_templates).
 * Si falta la columna o el texto, se trata como apagado: es lo que se pidió mientras tanto.
 */
export async function getDiscardEmailEnabled(): Promise<boolean> {
  if (MOCK) return false;
  const supabase = await createClient();
  const { data, error } = await supabase.from("message_templates").select("enabled").eq("key", "discard_email").maybeSingle();
  return !error && data?.enabled === true;
}
