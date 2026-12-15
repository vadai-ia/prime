import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { createAdminClient } from "@/lib/supabase/admin";
import { createEventsSubscription, deleteSubscription, getAccessToken, MicrosoftGraphError, microsoftEnabled, renewSubscription } from "@/lib/integrations/microsoft-graph";

// Suscripción de Microsoft Graph a los cambios del calendario de cada reclutador con Outlook conectado
// (plan §12.34). Así la app se entera cuando el candidato acepta, rechaza o propone otra hora. Graph
// las da por pocos días: el barrido diario (outlook_sync) las renueva y crea las que falten. Se crea al
// conectar Outlook y se borra al desconectarlo. Tabla outlook_subscriptions, solo service role.

type Admin = ReturnType<typeof createAdminClient>;

/** Graph acepta hasta ~7 días para eventos; con el cron diario basta con un poco menos de 3. */
const LIFETIME_MS = 70 * 36e5;

/** Ruta pública que recibe los avisos. Graph solo avisa a https: en local no hay suscripción. */
export function notificationUrl(): string | null {
  const base = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/$/, "");
  return base?.startsWith("https://") ? `${base}/api/webhooks/microsoft` : null;
}

export function subscriptionsEnabled(): boolean {
  return microsoftEnabled() && !!notificationUrl();
}

/** Crea o renueva la suscripción del usuario. Devuelve qué hizo. */
export async function ensureSubscription(admin: Admin, userId: string): Promise<string> {
  const url = notificationUrl();
  if (!microsoftEnabled() || !url) return "sin suscripción: falta Microsoft o NEXT_PUBLIC_APP_URL con https";
  const token = await getAccessToken(userId);
  const { data: row, error } = await admin.from("outlook_subscriptions").select("subscription_id, client_state").eq("user_id", userId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!token) {
    if (row) await admin.from("outlook_subscriptions").delete().eq("user_id", userId);
    return "sin Outlook conectado";
  }
  const expiresAt = new Date(Date.now() + LIFETIME_MS);

  if (row) {
    try {
      const sub = await renewSubscription(token, row.subscription_id, expiresAt);
      await admin.from("outlook_subscriptions").update({ expires_at: sub.expirationDateTime, updated_at: new Date().toISOString() }).eq("user_id", userId);
      return "renovada";
    } catch (e) {
      // 404: Graph ya la borró (venció o la quitaron); se crea otra.
      if (!(e instanceof MicrosoftGraphError && e.status === 404)) throw e;
    }
  }

  const clientState = randomBytes(24).toString("hex");
  const sub = await createEventsSubscription(token, { notificationUrl: url, clientState, expiresAt });
  const { error: saveError } = await admin
    .from("outlook_subscriptions")
    .upsert({ user_id: userId, subscription_id: sub.id, client_state: clientState, expires_at: sub.expirationDateTime, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (saveError) {
    await deleteSubscription(token, sub.id).catch(() => undefined);
    throw new Error(saveError.message);
  }
  return "creada";
}

/** Al desconectar Outlook. Si Microsoft no responde, la suscripción vence sola en unos días. */
export async function removeSubscription(admin: Admin, userId: string): Promise<void> {
  const { data: row } = await admin.from("outlook_subscriptions").select("subscription_id").eq("user_id", userId).maybeSingle();
  if (!row) return;
  try {
    const token = await getAccessToken(userId);
    if (token) await deleteSubscription(token, row.subscription_id);
  } catch (e) {
    console.error("[microsoft] borrar suscripción", e instanceof Error ? e.message : e);
  }
  await admin.from("outlook_subscriptions").delete().eq("user_id", userId);
}

/** Barrido diario: una suscripción vigente por cada usuario con Outlook conectado. */
export async function ensureAllSubscriptions(admin: Admin): Promise<{ ok: number; failed: string[] }> {
  if (!subscriptionsEnabled()) return { ok: 0, failed: [] };
  const { data, error } = await admin.from("user_integrations").select("user_id").eq("provider", "microsoft");
  if (error) throw new Error(error.message);
  let ok = 0;
  const failed: string[] = [];
  for (const { user_id } of data ?? []) {
    try {
      await ensureSubscription(admin, user_id);
      ok++;
    } catch (e) {
      failed.push(`${user_id.slice(0, 8)}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { ok, failed };
}

/** Busca la suscripción de un aviso y comprueba su clientState. null si no es nuestra. */
export async function verifyNotification(admin: Admin, subscriptionId: string, clientState: string | null | undefined): Promise<{ userId: string } | null> {
  if (!clientState) return null;
  const { data } = await admin.from("outlook_subscriptions").select("user_id, client_state").eq("subscription_id", subscriptionId).maybeSingle();
  if (!data) return null;
  const a = Buffer.from(data.client_state);
  const b = Buffer.from(clientState);
  return a.length === b.length && timingSafeEqual(a, b) ? { userId: data.user_id } : null;
}
