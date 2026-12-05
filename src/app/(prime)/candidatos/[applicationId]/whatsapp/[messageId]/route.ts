import { NextResponse, type NextRequest } from "next/server";
import { assertStaff } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { signedUrl } from "@/lib/uploads";
import { clientIp } from "@/lib/request";
import { MOCK_PIPELINE as MOCK } from "@/lib/mock";

/**
 * Abre un archivo que el candidato mandó por WhatsApp (foto, PDF, audio, video). El bucket wa-media es
 * privado: se lee el mensaje con la sesión del usuario (RLS decide si la conversación es suya), se
 * registra en audit_log y se redirige a una URL firmada de 60 s.
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/candidatos/[applicationId]/whatsapp/[messageId]">) {
  try {
    await assertStaff();
  } catch {
    return new NextResponse("No autorizado", { status: 401 });
  }
  if (MOCK) return new NextResponse("Modo demo (MOCK_DATA): los mensajes de demo no tienen archivo.", { status: 404 });

  const { messageId } = await ctx.params;
  const supabase = await createClient();
  const { data: message } = await supabase.from("wa_messages").select("id, media_path").eq("id", messageId).maybeSingle();
  if (!message?.media_path) return new NextResponse("Archivo no encontrado", { status: 404 });

  const url = await signedUrl("wa-media", message.media_path);
  if (!url) return new NextResponse("No se pudo abrir el archivo", { status: 502 });

  await supabase.rpc("log_audit", {
    p_action: "view_document",
    p_entity_type: "wa_message",
    p_entity_id: message.id,
    p_ip: clientIp(req),
  });
  return NextResponse.redirect(url);
}
