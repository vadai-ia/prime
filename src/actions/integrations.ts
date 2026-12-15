"use server";

import { revalidatePath } from "next/cache";
import { assertStaff } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { removeSubscription } from "@/lib/integrations/outlook-subscriptions";

/**
 * Desconectar Outlook: borra la fila propia (RLS). Las entrevistas ya creadas siguen en su calendario.
 * Antes, mientras el token sirve, quita su suscripción al calendario (service role solo para eso).
 */
export async function disconnectOutlook(): Promise<void> {
  const session = await assertStaff();
  await removeSubscription(createAdminClient(), session.userId);
  const supabase = await createClient();
  await supabase.from("user_integrations").delete().eq("user_id", session.userId).eq("provider", "microsoft");
  revalidatePath("/mi-cuenta");
}
