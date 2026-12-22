"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { assertAdmin, assertStaff, UnauthorizedError, type Session } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import type { Enums, Tables, TablesInsert } from "@/lib/db/types";
import { MOCK, MOCK_WRITE_ERROR } from "@/lib/mock";
import {
  getConversationByPhone,
  listAllMessages,
  listTemplates,
  mediaDownloadUrl,
  renderTemplate,
  sendMedia,
  sendTemplate,
  sendText,
  uploadMedia,
  setConversationAi,
  setGlobalAi,
  templateVariableCount,
  whaapyEnabled,
  WhaapyError,
  type OutboundMediaType,
  type SendResult,
  type WhaapyConversation,
  type WhaapyMessage,
} from "@/lib/integrations/whaapy";
import { MEDIA_TYPES, mapMessageType, mapStatus, windowExpiry } from "@/lib/whatsapp/ingest";
import { getWhaapyAiGlobal } from "@/lib/queries/settings";
import { enqueue, runTaskNow } from "@/lib/queue/run";
import { createAdminClient } from "@/lib/supabase/admin";
import { uploadPrefix } from "@/lib/uploads";
import { randomUUID } from "node:crypto";

// WhatsApp desde la ficha del candidato. Todo se lee y escribe con la sesión del usuario: RLS decide
// si el candidato es suyo (wa_conversations y wa_messages cuelgan de app.can_access_candidate).
// Solo la cola (descarga de archivos) usa service role.

export type WhatsAppResult = { ok: true; detail?: string } | { ok: false; error: string };
export type WhatsAppTemplateOption = { name: string; language: string; content: string; variables: number };

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Conversation = Tables<"wa_conversations">;
type Context = { applicationId: string; candidate: { id: string; phone_e164: string }; conv: Conversation | null };

const UNIQUE_VIOLATION = "23505";

async function guard(): Promise<Session | string> {
  let session: Session;
  try {
    session = await assertStaff();
  } catch (e) {
    return e instanceof UnauthorizedError ? e.message : "No autorizado";
  }
  if (MOCK) return MOCK_WRITE_ERROR;
  if (!whaapyEnabled()) return "WhatsApp no está configurado: falta WHAAPY_API_KEY en el servidor.";
  return session;
}

function whaapyMessage(e: unknown): string {
  if (e instanceof WhaapyError) {
    if (e.windowClosed) return "Pasaron más de 24 h desde el último mensaje del candidato: manda una plantilla.";
    if (e.status === 401) return "Whaapy rechazó la llave (WHAAPY_API_KEY).";
    if (e.status === 403) return "La llave de Whaapy no tiene permiso para esto.";
    return `Whaapy: ${e.message}`;
  }
  return e instanceof Error ? e.message : String(e);
}

async function loadContext(supabase: Supabase, applicationId: string): Promise<Context | string> {
  const { data: application } = await supabase.from("applications").select("id, candidate_id").eq("id", applicationId).maybeSingle();
  if (!application) return "No se encontró la postulación";
  const { data: candidate } = await supabase.from("candidates").select("id, phone_e164").eq("id", application.candidate_id).maybeSingle();
  if (!candidate) return "No se encontró al candidato";
  const { data: conv } = await supabase
    .from("wa_conversations")
    .select("*")
    .eq("candidate_id", candidate.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return { applicationId, candidate, conv };
}

async function ensureConversation(supabase: Supabase, ctx: Context): Promise<Conversation> {
  if (ctx.conv) return ctx.conv;
  const { data, error } = await supabase
    .from("wa_conversations")
    .insert({ candidate_id: ctx.candidate.id, application_id: ctx.applicationId, phone_e164: ctx.candidate.phone_e164, flow: "manual", status: "open" })
    .select("*")
    .single();
  if (error?.code === UNIQUE_VIOLATION) {
    const { data: open } = await supabase.from("wa_conversations").select("*").eq("phone_e164", ctx.candidate.phone_e164).eq("status", "open").single();
    if (open) return open;
  }
  if (error || !data) throw new Error(error?.message ?? "No se pudo abrir la conversación");
  return data;
}

/**
 * Guarda el mensaje en cola, lo manda y anota los ids de Whaapy. Si el webhook message.sent llega
 * antes que la respuesta, reclama esta misma fila (src/lib/whatsapp/ingest.ts) y no se duplica.
 */
async function deliver(supabase: Supabase, session: Session, conv: Conversation, row: Pick<TablesInsert<"wa_messages">, "type" | "body" | "media_path" | "media_mime">, send: () => Promise<SendResult>): Promise<WhatsAppResult> {
  const { data: queued, error } = await supabase
    .from("wa_messages")
    .insert({ ...row, conversation_id: conv.id, direction: "outbound", status: "queued", sent_by: "recruiter", sent_by_user_id: session.userId })
    .select("id")
    .single();
  if (error || !queued) return { ok: false, error: error?.message ?? "No se pudo guardar el mensaje" };

  let res: SendResult;
  try {
    res = await send();
  } catch (e) {
    const message = whaapyMessage(e);
    await supabase.from("wa_messages").update({ status: "failed", error: message.slice(0, 500) }).eq("id", queued.id);
    console.error("[whaapy] envío", e instanceof Error ? e.message : e);
    return { ok: false, error: message };
  }

  const { error: idError } = await supabase
    .from("wa_messages")
    .update({ whaapy_message_id: res.id, wamid: res.wamid, status: mapStatus(res.status) })
    .eq("id", queued.id)
    .eq("status", "queued");
  // El webhook ya lo guardó por su lado: esta copia sobra.
  if (idError?.code === UNIQUE_VIOLATION) await supabase.from("wa_messages").delete().eq("id", queued.id);

  // Un texto o un archivo de un reclutador apaga la IA de Whaapy en esta conversación (no vuelve sola). Las
  // plantillas no la apagan, ni las de la ficha ni las del sistema (system-send.ts): la IA sigue conversando.
  let whaapyId = conv.whaapy_conversation_id ?? res.conversationId;
  let aiOff = false;
  let aiError: string | null = null;
  if (row.type !== "template") {
    try {
      whaapyId ??= (await findWhaapyConversation(conv.phone_e164))?.id ?? null;
      if (!whaapyId) throw new Error("Whaapy no devolvió la conversación");
      await setConversationAi(whaapyId, false);
      aiOff = true;
    } catch (e) {
      aiError = whaapyMessage(e);
      console.error("[whaapy] apagar IA", conv.id, aiError);
    }
  }

  await supabase
    .from("wa_conversations")
    .update({
      last_outbound_at: new Date().toISOString(),
      ...(conv.whaapy_conversation_id || !whaapyId ? {} : { whaapy_conversation_id: whaapyId }),
      ...(aiOff ? { ai_paused: true, paused_by: session.userId } : {}),
    })
    .eq("id", conv.id);
  return aiError ? { ok: true, detail: `Enviado, pero no se pudo apagar la IA de Whaapy en esta conversación y puede seguir contestando. ${aiError}` } : { ok: true };
}

/**
 * Botón de la ficha: enciende o apaga la IA de Whaapy en la conversación del candidato. RLS decide si la
 * conversación es de quien lo pide. Si un admin la apagó para todo el negocio (0051) no deja encenderla: no serviría.
 */
export async function setWhatsAppAi(applicationId: string, enabled: boolean): Promise<WhatsAppResult> {
  const session = await guard();
  if (typeof session === "string") return { ok: false, error: session };
  if (!z.string().uuid().safeParse(applicationId).success) return { ok: false, error: "Postulación no válida" };
  if (enabled && (await getWhaapyAiGlobal()) === false) {
    return { ok: false, error: "La IA está apagada en general: no se puede encender en una conversación. Pídele a un administrador que la encienda." };
  }

  const supabase = await createClient();
  const ctx = await loadContext(supabase, applicationId);
  if (typeof ctx === "string") return { ok: false, error: ctx };
  if (!ctx.conv) return { ok: false, error: "Todavía no hay conversación de WhatsApp con este candidato." };

  let whaapyId = ctx.conv.whaapy_conversation_id;
  try {
    whaapyId ??= (await findWhaapyConversation(ctx.candidate.phone_e164))?.id ?? null;
    if (!whaapyId) return { ok: false, error: "Whaapy todavía no tiene conversación con este número." };
    await setConversationAi(whaapyId, enabled);
  } catch (e) {
    return { ok: false, error: whaapyMessage(e) };
  }

  const { error } = await supabase
    .from("wa_conversations")
    .update({ ai_paused: !enabled, paused_by: enabled ? null : session.userId, ...(ctx.conv.whaapy_conversation_id ? {} : { whaapy_conversation_id: whaapyId }) })
    .eq("id", ctx.conv.id);
  if (error) return { ok: false, error: `La IA ya quedó ${enabled ? "encendida" : "apagada"} en Whaapy, pero no se pudo guardar en la ficha: ${error.message}` };

  revalidatePath(`/candidatos/${applicationId}`);
  return { ok: true, detail: enabled ? "IA encendida en esta conversación" : "IA apagada en esta conversación" };
}

/** Configuración → Integraciones: enciende o apaga la IA de Whaapy para todo el negocio (0051). Solo admin. */
export async function setWhaapyAiGlobal(enabled: boolean): Promise<WhatsAppResult> {
  let session: Session;
  try {
    session = await assertAdmin();
  } catch (e) {
    return { ok: false, error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (MOCK) return { ok: false, error: MOCK_WRITE_ERROR };
  if (typeof enabled !== "boolean") return { ok: false, error: "Valor no válido" };
  if (!whaapyEnabled()) return { ok: false, error: "WhatsApp no está configurado: falta WHAAPY_API_KEY en el servidor." };

  // Primero se comprueba que hay dónde guardarlo, para no cambiar Whaapy sin que Prime se entere.
  const supabase = await createClient();
  const { data: row, error: readError } = await supabase.from("app_switches").select("key").eq("key", "whaapy_ai").maybeSingle();
  if (readError || !row) return { ok: false, error: "Falta actualizar la base: corre supabase/manual/35_ia_whaapy_general.sql." };

  try {
    await setGlobalAi(enabled);
  } catch (e) {
    if (e instanceof WhaapyError && e.status === 403) return { ok: false, error: "A la llave de Whaapy le falta el permiso agent:write. Agrégalo en el panel de Whaapy e intenta de nuevo." };
    return { ok: false, error: whaapyMessage(e) };
  }

  const { data: saved, error } = await supabase
    .from("app_switches")
    .update({ enabled, updated_by: session.userId, updated_at: new Date().toISOString() })
    .eq("key", "whaapy_ai")
    .select("key")
    .maybeSingle();
  if (error || !saved) return { ok: false, error: `La IA ya quedó ${enabled ? "encendida" : "apagada"} en Whaapy, pero no se pudo guardar en Prime. Intenta de nuevo.${error ? ` ${error.message}` : ""}` };

  revalidatePath("/configuracion");
  revalidatePath("/candidatos", "layout");
  return { ok: true };
}

const textSchema = z.object({
  application_id: z.string().uuid(),
  body: z.string().trim().min(1, "Escribe el mensaje").max(4096, "El mensaje no puede pasar de 4,096 caracteres"),
});

/** Texto libre. Solo llega si el candidato escribió en las últimas 24 h; si no, Whaapy lo rechaza. */
export async function sendWhatsAppText(applicationId: string, body: string): Promise<WhatsAppResult> {
  const session = await guard();
  if (typeof session === "string") return { ok: false, error: session };
  const parsed = textSchema.safeParse({ application_id: applicationId, body });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Datos no válidos" };

  const supabase = await createClient();
  const ctx = await loadContext(supabase, parsed.data.application_id);
  if (typeof ctx === "string") return { ok: false, error: ctx };
  const conv = await ensureConversation(supabase, ctx);
  const target = conv.whaapy_conversation_id ? { conversationId: conv.whaapy_conversation_id } : { to: conv.phone_e164 };
  const result = await deliver(supabase, session, conv, { type: "text", body: parsed.data.body }, () => sendText(target, parsed.data.body));
  revalidatePath(`/candidatos/${applicationId}`);
  return result;
}

/**
 * Archivos que el reclutador puede mandar por el chat: tipo de WhatsApp, extensión y límite. WhatsApp deja
 * imágenes de 5 MB y videos de 16 MB; los documentos también se limitan a 16 MB porque el servidor los
 * pasa de Storage a Whaapy en memoria.
 */
const CHAT_FILES: Record<string, { type: OutboundMediaType; ext: string; maxMb: number }> = {
  "application/pdf": { type: "document", ext: "pdf", maxMb: 16 },
  "image/jpeg": { type: "image", ext: "jpg", maxMb: 5 },
  "image/png": { type: "image", ext: "png", maxMb: 5 },
  "video/mp4": { type: "video", ext: "mp4", maxMb: 16 },
  "application/msword": { type: "document", ext: "doc", maxMb: 16 },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { type: "document", ext: "docx", maxMb: 16 },
  "application/vnd.ms-excel": { type: "document", ext: "xls", maxMb: 16 },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { type: "document", ext: "xlsx", maxMb: 16 },
};
const CHAT_BUCKET = "wa-media";
const chatUploadPattern = new RegExp(String.raw`^[\w/-]+\.(${[...new Set(Object.values(CHAT_FILES).map((f) => f.ext))].join("|")})$`);

export type ChatUploadTicket = { path: string; token: string } | { error: string };

/** Paso 1 del adjunto: URL firmada para que el navegador suba el archivo directo a Storage (wa-media). */
export async function startWhatsAppUpload(file: { size: number; type: string }): Promise<ChatUploadTicket> {
  const session = await guard();
  if (typeof session === "string") return { error: session };
  const kind = CHAT_FILES[file.type];
  if (!kind) return { error: "Solo se pueden mandar PDF, Word, Excel, fotos JPG o PNG y videos MP4." };
  if (!(file.size > 0 && file.size <= kind.maxMb * 1024 * 1024)) return { error: `Ese archivo no puede pesar más de ${kind.maxMb} MB.` };
  const path = `${uploadPrefix(session.userId)}${randomUUID()}.${kind.ext}`;
  const { data, error } = await createAdminClient().storage.from(CHAT_BUCKET).createSignedUploadUrl(path);
  if (error) return { error: error.message };
  return { path: data.path, token: data.token };
}

/** Nombre que verá el candidato y que queda en el chat: sin acentos ni signos raros, con la extensión correcta. */
function safeFileName(raw: string, ext: string): string {
  const base = raw
    .replace(/\.[^.]*$/, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w.-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return `${base || "archivo"}.${ext}`;
}

const mediaSchema = z.object({
  application_id: z.string().uuid(),
  path: z.string().max(300),
  file_name: z.string().max(200),
  caption: z.string().trim().max(1024, "El texto que acompaña al archivo no puede pasar de 1,024 caracteres"),
});

/**
 * Paso 2 del adjunto: lo pasa de Storage a Whaapy y lo manda (solo dentro de la ventana de 24 h, como el
 * texto). Queda en wa-media en la carpeta del candidato, así que se abre desde el chat como los que llegan.
 */
export async function sendWhatsAppMedia(input: { applicationId: string; path: string; fileName: string; caption: string }): Promise<WhatsAppResult> {
  const session = await guard();
  if (typeof session === "string") return { ok: false, error: session };
  const parsed = mediaSchema.safeParse({ application_id: input.applicationId, path: input.path, file_name: input.fileName, caption: input.caption });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  const d = parsed.data;
  if (!d.path.startsWith(uploadPrefix(session.userId)) || !chatUploadPattern.test(d.path)) return { ok: false, error: "Archivo no válido. Vuelve a adjuntarlo." };
  const ext = d.path.split(".").pop()!;
  const [mime, kind] = Object.entries(CHAT_FILES).find(([, f]) => f.ext === ext)!;

  // Con la sesión del usuario: RLS decide si el candidato es suyo antes de tocar Storage con service role.
  const supabase = await createClient();
  const ctx = await loadContext(supabase, d.application_id);
  if (typeof ctx === "string") return { ok: false, error: ctx };

  const storage = createAdminClient().storage.from(CHAT_BUCKET);
  const fileName = safeFileName(d.file_name, ext);
  const finalPath = `${ctx.candidate.id}/whatsapp/out/${randomUUID()}/${fileName}`;
  const { error: moveError } = await storage.move(d.path, finalPath);
  if (moveError) return { ok: false, error: "No se encontró el archivo subido. Vuelve a adjuntarlo." };
  const { data: file, error: downloadError } = await storage.download(finalPath);
  if (downloadError || !file) return { ok: false, error: "No se pudo leer el archivo subido. Vuelve a intentarlo." };

  let mediaId: string;
  try {
    mediaId = await uploadMedia(await file.arrayBuffer(), mime, fileName, kind.type);
  } catch (e) {
    await storage.remove([finalPath]);
    return { ok: false, error: whaapyMessage(e) };
  }

  const conv = await ensureConversation(supabase, ctx);
  const caption = d.caption || undefined;
  const result = await deliver(supabase, session, conv, { type: kind.type, body: caption ?? null, media_path: finalPath, media_mime: mime }, () =>
    sendMedia(conv.phone_e164, { type: kind.type, id: mediaId, fileName, caption }),
  );
  revalidatePath(`/candidatos/${d.application_id}`);
  return result.ok ? { ok: true, detail: result.detail ?? "Archivo enviado" } : result;
}

/** Plantillas aprobadas por Meta en la cuenta de Whaapy. */
export async function listWhatsAppTemplates(): Promise<{ ok: true; templates: WhatsAppTemplateOption[] } | { ok: false; error: string }> {
  const session = await guard();
  if (typeof session === "string") return { ok: false, error: session };
  try {
    const all = await listTemplates();
    const templates = all
      .filter((t) => t.status.toUpperCase() === "APPROVED")
      .map((t) => ({ name: t.name, language: t.language, content: t.content ?? "", variables: templateVariableCount(t.content) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { ok: true, templates };
  } catch (e) {
    return { ok: false, error: whaapyMessage(e) };
  }
}

const templateSchema = z.object({
  application_id: z.string().uuid(),
  name: z.string().min(1).max(512),
  language: z.string().min(2).max(15),
  parameters: z.array(z.string().trim().min(1, "Llena todas las variables").max(1024)).max(20),
});

/** Plantilla: sirve para el primer contacto y cuando la ventana de 24 h ya cerró. */
export async function sendWhatsAppTemplate(applicationId: string, template: { name: string; language: string; parameters: string[] }): Promise<WhatsAppResult> {
  const session = await guard();
  if (typeof session === "string") return { ok: false, error: session };
  const parsed = templateSchema.safeParse({ application_id: applicationId, ...template });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  const d = parsed.data;

  let content: string;
  try {
    const found = (await listTemplates()).find((t) => t.name === d.name && t.language === d.language);
    if (!found || found.status.toUpperCase() !== "APPROVED") return { ok: false, error: "La plantilla no está aprobada en Whaapy" };
    if (templateVariableCount(found.content) !== d.parameters.length) return { ok: false, error: "Faltan variables de la plantilla" };
    content = renderTemplate(found.content, d.parameters);
  } catch (e) {
    return { ok: false, error: whaapyMessage(e) };
  }

  const supabase = await createClient();
  const ctx = await loadContext(supabase, d.application_id);
  if (typeof ctx === "string") return { ok: false, error: ctx };
  const conv = await ensureConversation(supabase, ctx);
  const result = await deliver(supabase, session, conv, { type: "template", body: content }, () =>
    sendTemplate(conv.phone_e164, { name: d.name, language: d.language, parameters: d.parameters }),
  );
  revalidatePath(`/candidatos/${applicationId}`);
  return result;
}

/** Whaapy puede tener el móvil con el 1 de antes de 2019 (+521…). */
type InsertedMessage = { id: string; whaapy_message_id: string | null; type: Enums<"wa_message_type">; direction: Enums<"wa_direction"> };

/**
 * Inserta por bloques. Un mensaje que ya existe (ya llegó por el webhook en ese momento, o está guardado en
 * otra conversación del candidato) choca con el índice único de whaapy_message_id: ese bloque se reintenta
 * uno por uno y se salta el repetido, en lugar de tirar toda la sincronización.
 */
async function insertMissing(supabase: Awaited<ReturnType<typeof createClient>>, rows: TablesInsert<"wa_messages">[]): Promise<{ rows: InsertedMessage[] } | { error: string }> {
  const out: InsertedMessage[] = [];
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const { data, error } = await supabase.from("wa_messages").insert(chunk).select("id, whaapy_message_id, type, direction");
    if (!error) {
      out.push(...data);
      continue;
    }
    if (error.code !== UNIQUE_VIOLATION) return { error: error.message };
    for (const row of chunk) {
      const one = await supabase.from("wa_messages").insert(row).select("id, whaapy_message_id, type, direction").single();
      if (one.error && one.error.code !== UNIQUE_VIOLATION) return { error: one.error.message };
      if (one.data) out.push(one.data);
    }
  }
  return { rows: out };
}

async function findWhaapyConversation(phone: string): Promise<WhaapyConversation | null> {
  const found = await getConversationByPhone(phone);
  if (found || !/^\+52\d{10}$/.test(phone)) return found;
  return getConversationByPhone(`+521${phone.slice(3)}`);
}

/**
 * Las conversaciones de Whaapy con este número: la ya ligada y las que tenga como +52 y como +521 (Whaapy
 * puede tener las dos; antes solo se usaba la primera que encontraba).
 */
async function whaapyConversationsFor(phone: string, linkedId: string | null): Promise<{ primary: WhaapyConversation | null; ids: string[] }> {
  const variants = [phone];
  if (/^\+52\d{10}$/.test(phone)) variants.push(`+521${phone.slice(3)}`);
  else if (/^\+521\d{10}$/.test(phone)) variants.push(`+52${phone.slice(4)}`);
  const found = (await Promise.all(variants.map((v) => getConversationByPhone(v)))).filter((c): c is WhaapyConversation => c !== null);
  const ids = [...new Set([...(linkedId ? [linkedId] : []), ...found.map((c) => c.id)])];
  return { primary: found[0] ?? null, ids };
}

/**
 * Trae de Whaapy todo el historial con el candidato (todas sus conversaciones, todas las páginas) y guarda
 * los mensajes que falten. Lo que ya esté guardado en cualquier conversación no se duplica ni hace fallar.
 */
export async function syncWhatsAppConversation(applicationId: string): Promise<WhatsAppResult> {
  const session = await guard();
  if (typeof session === "string") return { ok: false, error: session };
  if (!z.string().uuid().safeParse(applicationId).success) return { ok: false, error: "Postulación no válida" };

  const supabase = await createClient();
  const ctx = await loadContext(supabase, applicationId);
  if (typeof ctx === "string") return { ok: false, error: ctx };

  let remoteId: string;
  let messages: WhaapyMessage[];
  let truncated = false;
  try {
    const found = await whaapyConversationsFor(ctx.candidate.phone_e164, ctx.conv?.whaapy_conversation_id ?? null);
    if (found.ids.length === 0) return { ok: false, error: "Whaapy todavía no tiene conversación con este número." };
    remoteId = ctx.conv?.whaapy_conversation_id ?? found.primary?.id ?? found.ids[0]!;
    const byId = new Map<string, WhaapyMessage>();
    for (const id of found.ids) {
      const page = await listAllMessages(id);
      truncated ||= page.truncated;
      for (const m of page.messages) byId.set(m.id, m);
    }
    messages = [...byId.values()];
  } catch (e) {
    return { ok: false, error: whaapyMessage(e) };
  }

  const conv = await ensureConversation(supabase, ctx);
  if (!conv.whaapy_conversation_id) {
    const { error } = await supabase.from("wa_conversations").update({ whaapy_conversation_id: remoteId }).eq("id", conv.id);
    if (error && error.code !== UNIQUE_VIOLATION) return { ok: false, error: error.message };
  }

  // Por bloques: con cientos de ids la URL de PostgREST se pasa de largo.
  const ids = messages.map((m) => m.id);
  const known: { id: string; whaapy_message_id: string | null; body: string | null; direction: Enums<"wa_direction">; type: Enums<"wa_message_type">; media_path: string | null }[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase.from("wa_messages").select("id, whaapy_message_id, body, direction, type, media_path").eq("conversation_id", conv.id).in("whaapy_message_id", ids.slice(i, i + 100));
    if (error) return { ok: false, error: error.message };
    known.push(...data);
  }
  const seen = new Set(known.map((k) => k.whaapy_message_id));

  // Filas que llegaron sin texto por el webhook (las respuestas de la IA de Whaapy): se completan.
  const remoteById = new Map(messages.map((m) => [m.id, m]));
  for (const k of known) {
    const m = k.whaapy_message_id ? remoteById.get(k.whaapy_message_id) : undefined;
    if (k.body || !m?.content) continue;
    const { error } = await supabase
      .from("wa_messages")
      .update({ body: m.content, type: mapMessageType(m.messageType), ...(m.direction === "outbound" ? { sent_by: m.sentByAi ? "agent" : "recruiter" } : {}) })
      .eq("id", k.id);
    if (error) return { ok: false, error: error.message };
  }
  const missing = messages.filter((m) => !seen.has(m.id) && m.messageType !== "reaction");

  const rows: TablesInsert<"wa_messages">[] = missing.map((m) => ({
    conversation_id: conv.id,
    direction: m.direction === "inbound" ? "inbound" : "outbound",
    whaapy_message_id: m.id,
    type: mapMessageType(m.messageType),
    body: m.content,
    media_mime: m.mediaMimeType ?? null,
    status: m.direction === "inbound" ? "read" : mapStatus(m.status),
    sent_by: m.direction === "inbound" ? null : m.sentByAi ? "agent" : "recruiter",
    created_at: m.timestamp ?? m.createdAt,
  }));
  const inserted = await insertMissing(supabase, rows);
  if ("error" in inserted) return { ok: false, error: inserted.error };

  // Ventana de 24 h y últimos movimientos según el historial.
  const lastInbound = messages.filter((m) => m.direction === "inbound").map((m) => m.timestamp ?? m.createdAt).sort().pop();
  const lastOutbound = messages.filter((m) => m.direction === "outbound").map((m) => m.timestamp ?? m.createdAt).sort().pop();
  const patch: Partial<Conversation> = {};
  if (lastInbound && (!conv.last_inbound_at || conv.last_inbound_at < lastInbound)) Object.assign(patch, { last_inbound_at: lastInbound, window_expires_at: windowExpiry(lastInbound) });
  if (lastOutbound && (!conv.last_outbound_at || conv.last_outbound_at < lastOutbound)) patch.last_outbound_at = lastOutbound;
  if (Object.keys(patch).length) await supabase.from("wa_conversations").update(patch).eq("id", conv.id);

  // Archivos entrantes: a wa-media por la cola, como los del webhook. También los que ya estaban sin
  // archivo: antes se encolaba el id de Meta como URL y la descarga fallaba.
  const taskIds: string[] = [];
  for (const row of [...inserted.rows, ...known.filter((k) => !k.media_path)]) {
    const remote = row.whaapy_message_id ? remoteById.get(row.whaapy_message_id) : undefined;
    const url = remote ? mediaDownloadUrl(remote) : null;
    if (url && row.direction === "inbound" && MEDIA_TYPES.includes(row.type)) {
      taskIds.push(await enqueue("wa_media_fetch", { message_id: row.id, url }, { dedupeKey: `wa_media:${row.id}` }));
    }
  }
  if (taskIds.length) {
    after(async () => {
      for (const id of taskIds) await runTaskNow(id).catch((e) => console.error("[whaapy] media", id, e));
    });
  }

  revalidatePath(`/candidatos/${applicationId}`);
  const n = inserted.rows.length;
  const summary = n === 0 ? "Sin mensajes nuevos" : n === 1 ? "1 mensaje nuevo" : `${n} mensajes nuevos`;
  return { ok: true, detail: `${summary} (${messages.length} en Whaapy)${truncated ? ". Es una conversación muy larga: se trajeron los 2,000 más recientes." : ""}` };
}
