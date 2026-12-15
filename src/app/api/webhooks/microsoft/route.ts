import { after, type NextRequest } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyNotification } from "@/lib/integrations/outlook-subscriptions";
import { enqueueResponseCheck } from "@/lib/interviews/responses";
import { runTaskNow, enqueue } from "@/lib/queue/run";

// Avisos de Microsoft Graph por cambios en el calendario de los reclutadores (plan §12.34). Pública en
// el proxy (/api/webhooks/); cada aviso trae el clientState de su suscripción, que se compara con el
// guardado. Graph espera respuesta en pocos segundos: aquí solo se encola y se contesta 202; la lectura
// del evento corre después (after) y, si falla, la reintenta la cola.
//
// La mayoría de los avisos son de eventos que no son entrevistas (el resto del calendario): se ignoran.

export const maxDuration = 60;

const notification = z.object({
  subscriptionId: z.string(),
  clientState: z.string().nullish(),
  changeType: z.string().nullish(),
  lifecycleEvent: z.string().nullish(),
  resourceData: z.object({ id: z.string().nullish() }).passthrough().nullish(),
});
const body = z.object({ value: z.array(z.unknown()) });

export async function POST(request: NextRequest) {
  // Graph valida la URL al crear la suscripción: hay que devolver el token tal cual, en texto plano.
  const validationToken = request.nextUrl.searchParams.get("validationToken");
  if (validationToken !== null) return new Response(validationToken, { status: 200, headers: { "Content-Type": "text/plain" } });

  let items: unknown[];
  try {
    items = body.parse(await request.json()).value;
  } catch {
    return new Response("Cuerpo no válido", { status: 400 });
  }

  const admin = createAdminClient();
  const tasks = new Set<string>();
  const renew = new Set<string>();
  for (const item of items) {
    const parsed = notification.safeParse(item);
    if (!parsed.success) continue;
    const n = parsed.data;
    const owner = await verifyNotification(admin, n.subscriptionId, n.clientState);
    if (!owner) continue;

    // reauthorizationRequired, subscriptionRemoved o missed: renovar (o crear otra) y revisar sus entrevistas
    if (n.lifecycleEvent) {
      renew.add(owner.userId);
      continue;
    }
    const eventId = n.resourceData?.id;
    if (!eventId) continue;
    const { data: interviews, error } = await admin
      .from("interviews")
      .select("id")
      .eq("calendar_event_id", eventId)
      .eq("calendar_owner_id", owner.userId)
      .in("status", ["scheduled", "confirmed"]);
    if (error) {
      console.error("[microsoft] webhook", error.message);
      return new Response("Error al buscar la entrevista", { status: 500 }); // Graph reintenta
    }
    for (const iv of interviews ?? []) {
      try {
        tasks.add(await enqueueResponseCheck(admin, iv.id));
      } catch (e) {
        console.error("[microsoft] webhook encolar", e);
        return new Response("Error al encolar", { status: 500 });
      }
    }
  }

  for (const userId of renew) {
    try {
      tasks.add(await enqueue("outlook_subscription", { user_id: userId }, { dedupeKey: `outlook_subscription:${userId}` }));
    } catch (e) {
      console.error("[microsoft] webhook renovar", e);
    }
  }

  if (tasks.size) {
    after(async () => {
      for (const id of tasks) await runTaskNow(id).catch((e) => console.error("[microsoft] webhook tarea", id, e));
    });
  }
  return new Response(null, { status: 202 });
}
