import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

// Cliente de la API de Whaapy (plan §4.1, docs.whaapy.com/api-reference). Solo servidor: la llave
// nunca sale al navegador. Enviar texto solo funciona dentro de la ventana de 24 h desde el último
// mensaje del candidato; fuera de ella Whaapy responde 131047 y hay que mandar plantilla.

const BASE = "https://api.whaapy.com";
const TIMEOUT_MS = 20_000;
/** Ventana de 24 h cerrada: solo se puede mandar plantilla. */
export const WINDOW_CLOSED_CODE = "131047";
/** Media entrante: Whaapy acepta documentos de hasta 100 MB (mismo límite que el bucket wa-media). */
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;

export function whaapyEnabled(): boolean {
  return !!process.env.WHAAPY_API_KEY;
}

export class WhaapyError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "WhaapyError";
  }
  get windowClosed() {
    return this.code === WINDOW_CLOSED_CODE;
  }
}

type ErrorBody = { error?: unknown; message?: unknown; code?: unknown };

async function call<T>(path: string, init: { method?: "GET" | "POST" | "PATCH"; body?: unknown } = {}): Promise<T> {
  const key = process.env.WHAAPY_API_KEY;
  if (!key) throw new WhaapyError("Falta WHAAPY_API_KEY en el servidor", 0);
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: init.method ?? "GET",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new WhaapyError(e instanceof Error && e.name === "TimeoutError" ? "Whaapy no respondió a tiempo" : "No se pudo conectar con Whaapy", 0);
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const b = (json ?? {}) as ErrorBody;
    const message = typeof b.message === "string" ? b.message : typeof b.error === "string" ? b.error : `Whaapy respondió ${res.status}`;
    throw new WhaapyError(message, res.status, b.code === undefined ? undefined : String(b.code));
  }
  return json as T;
}

// ---------------------------------------------------------------------------
// Enviar
// ---------------------------------------------------------------------------

export type SendResult = { id: string; wamid: string | null; conversationId: string | null; status: string };

type SendResponse = {
  messages?: { id?: string; wamid?: string }[];
  data?: { id?: string; conversationId?: string; status?: string };
};

function sendResult(r: SendResponse): SendResult {
  const id = r.data?.id ?? r.messages?.[0]?.id;
  if (!id) throw new WhaapyError("Whaapy no devolvió el id del mensaje", 200);
  return { id, wamid: r.messages?.[0]?.wamid ?? null, conversationId: r.data?.conversationId ?? null, status: r.data?.status ?? "sent" };
}

/** Destino: la conversación de Whaapy si ya la conocemos, si no el teléfono. */
export type Target = { conversationId: string } | { to: string };

export async function sendText(target: Target, content: string): Promise<SendResult> {
  return sendResult(await call<SendResponse>("/messages/v1", { method: "POST", body: { ...target, content } }));
}

export async function sendTemplate(to: string, template: { name: string; language: string; parameters: string[] }): Promise<SendResult> {
  const components = template.parameters.length > 0 ? [{ type: "body", parameters: template.parameters.map((text) => ({ type: "text", text })) }] : [];
  return sendResult(
    await call<SendResponse>("/messages/v1", {
      method: "POST",
      body: { to, type: "template", template: { name: template.name, language: { code: template.language }, components } },
    }),
  );
}

export type OutboundMediaType = "image" | "document" | "video";

/**
 * Sube un archivo a Whaapy (POST /media/v1, multipart) y devuelve su media_id, que luego se manda con
 * sendMedia. Límites de WhatsApp: imagen 5 MB, video 16 MB, documento 100 MB.
 */
export async function uploadMedia(bytes: ArrayBuffer, mime: string, fileName: string, type: OutboundMediaType): Promise<string> {
  const key = process.env.WHAAPY_API_KEY;
  if (!key) throw new WhaapyError("Falta WHAAPY_API_KEY en el servidor", 0);
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: mime }), fileName);
  form.append("type", type);
  let res: Response;
  try {
    res = await fetch(`${BASE}/media/v1`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      cache: "no-store",
      signal: AbortSignal.timeout(60_000),
    });
  } catch (e) {
    throw new WhaapyError(e instanceof Error && e.name === "TimeoutError" ? "Whaapy no respondió a tiempo al subir el archivo" : "No se pudo conectar con Whaapy", 0);
  }
  const json = (await res.json().catch(() => null)) as (ErrorBody & { media_id?: string }) | null;
  if (!res.ok || !json?.media_id) {
    const message = typeof json?.message === "string" ? json.message : typeof json?.error === "string" ? json.error : `Whaapy respondió ${res.status} al subir el archivo`;
    throw new WhaapyError(message, res.status, json?.code === undefined ? undefined : String(json.code));
  }
  return json.media_id;
}

/** Manda un archivo ya subido (media_id). Como el texto, solo dentro de la ventana de 24 h. */
export async function sendMedia(to: string, media: { type: OutboundMediaType; id: string; fileName: string; caption?: string }): Promise<SendResult> {
  const object: Record<string, string> = { id: media.id };
  if (media.caption) object.caption = media.caption.slice(0, 1024);
  if (media.type === "document") object.filename = media.fileName;
  return sendResult(await call<SendResponse>("/messages/v1", { method: "POST", body: { to, type: media.type, [media.type]: object } }));
}

// ---------------------------------------------------------------------------
// IA de Whaapy
// ---------------------------------------------------------------------------

/**
 * Enciende o apaga la IA propia de Whaapy en una conversación. Apagada es permanente: no vuelve sola, solo
 * si alguien la enciende (botón de la ficha o inbox de Whaapy). Encenderla aquí no sirve si la IA está
 * apagada para todo el negocio en Whaapy. La llave necesita el scope conversations:write.
 */
export async function setConversationAi(conversationId: string, enabled: boolean): Promise<void> {
  await call(`/conversations/v1/${encodeURIComponent(conversationId)}/ai`, { method: "PATCH", body: { aiEnabled: enabled } });
}

/**
 * Enciende o apaga la IA de Whaapy para todo el negocio (manda sobre la de cada conversación). Whaapy no
 * documenta cómo leer este estado: Prime guarda el último en app_switches (0051). Scope agent:write.
 */
export async function setGlobalAi(enabled: boolean): Promise<void> {
  await call("/agent/v1/toggle", { method: "POST", body: { enabled } });
}

// ---------------------------------------------------------------------------
// Leer
// ---------------------------------------------------------------------------

export type WhaapyConversation = { id: string; phoneNumber: string; contactName: string | null; status: string; lastMessageAt: string | null };

export type WhaapyMessage = {
  id: string;
  conversationId: string;
  content: string | null;
  messageType: string;
  direction: "inbound" | "outbound";
  status: string;
  sentByAi: boolean;
  /** En el historial (dic 2026) no es una URL sino el id del archivo en Meta: usa mediaDownloadUrl. */
  mediaUrl?: string | null;
  /** Token de 5 min para GET /messages/{id}/media; solo viene en el historial. */
  mediaToken?: string | null;
  mediaMimeType?: string | null;
  /** Whaapy lo documenta, pero la API (dic 2026) solo manda createdAt. */
  timestamp?: string;
  createdAt: string;
};

/**
 * URL para bajar el archivo de un mensaje del historial. El webhook manda media_url completa, pero el
 * historial trae en mediaUrl el id de Meta y aparte un mediaToken (5 min): con eso se arma la misma URL
 * del webhook. null si no hay manera de bajarlo.
 */
export function mediaDownloadUrl(m: Pick<WhaapyMessage, "id" | "mediaUrl" | "mediaToken">): string | null {
  if (m.mediaUrl?.startsWith("https://")) return m.mediaUrl;
  if (m.mediaToken) return `${BASE}/messages/${encodeURIComponent(m.id)}/media?token=${encodeURIComponent(m.mediaToken)}`;
  return null;
}

/** null si Whaapy no tiene conversación con ese número. */
export async function getConversationByPhone(phone: string): Promise<WhaapyConversation | null> {
  try {
    const r = await call<{ data: WhaapyConversation }>(`/conversations/v1/by-phone/${encodeURIComponent(phone)}`);
    return r.data;
  } catch (e) {
    if (e instanceof WhaapyError && e.status === 404) return null;
    throw e;
  }
}

/** Los más recientes primero (así responde Whaapy). Máximo 100 por página. */
export async function listMessages(conversationId: string, opts: { limit?: number; before?: string } = {}): Promise<{ messages: WhaapyMessage[]; hasMore: boolean; oldestId: string | null }> {
  const q = new URLSearchParams({ limit: String(Math.min(opts.limit ?? 100, 100)) });
  if (opts.before) q.set("before", opts.before);
  const r = await call<{ data: WhaapyMessage[]; meta?: { hasMore?: boolean; oldestMessageId?: string; cursor?: string | null } }>(
    `/conversations/v1/${encodeURIComponent(conversationId)}/messages?${q}`,
  );
  const messages = r.data ?? [];
  // La documentación dice oldestMessageId; la API (dic 2026) responde cursor. Si no viene ninguno, el id
  // del mensaje más viejo de la página, que es lo que pide `before`.
  const oldest = messages.reduce<WhaapyMessage | null>((o, m) => (!o || (m.timestamp || m.createdAt) < (o.timestamp || o.createdAt) ? m : o), null);
  return { messages, hasMore: !!r.meta?.hasMore, oldestId: r.meta?.oldestMessageId ?? r.meta?.cursor ?? oldest?.id ?? null };
}

/**
 * Todo el historial de una conversación, página por página (100 por página, hasta `maxPages`). Antes se
 * pedía una sola página y las conversaciones largas quedaban incompletas (reunión del 16 dic). Se detiene
 * si Whaapy repite el cursor, para no ciclarse.
 */
export async function listAllMessages(conversationId: string, maxPages = 20): Promise<{ messages: WhaapyMessage[]; truncated: boolean }> {
  const all = new Map<string, WhaapyMessage>();
  let before: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const r = await listMessages(conversationId, { limit: 100, before });
    const fresh = r.messages.filter((m) => !all.has(m.id));
    for (const m of fresh) all.set(m.id, m);
    if (!r.hasMore || fresh.length === 0 || !r.oldestId || r.oldestId === before) return { messages: [...all.values()], truncated: false };
    before = r.oldestId;
  }
  return { messages: [...all.values()], truncated: true };
}

export type WhaapyContact = {
  id: string;
  phone_number: string;
  name: string | null;
  email: string | null;
  tags: string[];
  source: string | null;
  city: string | null;
  last_contact_at: string | null;
  created_at: string;
};

/** Un contacto con sus conversaciones. null si Whaapy no lo tiene (borrado o de otro negocio). */
export async function getContact(contactId: string): Promise<{ contact: WhaapyContact; conversationIds: string[] } | null> {
  try {
    const r = await call<{ contact: WhaapyContact; conversations?: { id: string }[] }>(`/contacts/v1/${encodeURIComponent(contactId)}`);
    return { contact: { ...r.contact, tags: r.contact.tags ?? [] }, conversationIds: (r.conversations ?? []).map((c) => c.id) };
  } catch (e) {
    if (e instanceof WhaapyError && e.status === 404) return null;
    throw e;
  }
}

/** Si el contacto trae el tag (sin distinguir mayúsculas ni espacios). */
export function hasTag(contact: Pick<WhaapyContact, "tags">, tag: string): boolean {
  const want = tag.trim().toLowerCase();
  return (contact.tags ?? []).some((t) => t.trim().toLowerCase() === want);
}

/** Agrega tags al contacto sin quitar los que ya tiene (PATCH con add_tags). La llave necesita contacts:write. */
export async function addContactTags(contactId: string, tags: string[]): Promise<void> {
  await call(`/contacts/v1/${encodeURIComponent(contactId)}`, { method: "PATCH", body: { add_tags: tags } });
}

/** Cambia el nombre del contacto (PATCH con name). La llave necesita contacts:write. */
export async function renameContact(contactId: string, name: string): Promise<void> {
  await call(`/contacts/v1/${encodeURIComponent(contactId)}`, { method: "PATCH", body: { name } });
}

export type WhaapyTagCount = { name: string; count: number };

/** Los tags que existen en los contactos del negocio, con cuántos contactos trae cada uno. */
export async function listContactTags(): Promise<WhaapyTagCount[]> {
  const r = await call<{ tags?: WhaapyTagCount[] }>("/contacts/v1/tags");
  return (r.tags ?? []).filter((t) => t.name?.trim());
}

type ContactsPage ={ contacts?: WhaapyContact[]; pagination?: { total?: number; has_more?: boolean; next_cursor?: string | null } };

export type ContactSearch = {
  /** Solo los que traen este tag. */
  tag?: string;
  /** Texto libre: si trae 3 o más dígitos busca en el teléfono; si no, en el nombre. */
  search?: string;
  /** Creados (primera vez que escribieron) desde / antes de, en ISO 8601. */
  createdFrom?: string;
  createdTo?: string;
  maxPages?: number;
};

/**
 * Contactos de Whaapy con la búsqueda avanzada (POST /contacts/v1/search), del más nuevo al más viejo,
 * 100 por página. Se detiene en maxPages para no colgar la página; `truncated` avisa que faltaron.
 * La fecha es la de creación del contacto: cuándo empezó a escribir, no su última actividad.
 */
export async function searchContacts(opts: ContactSearch = {}): Promise<{ contacts: WhaapyContact[]; total: number; truncated: boolean }> {
  const filters: Record<string, unknown> = {};
  if (opts.tag) filters.tags = { any: [opts.tag] };
  if (opts.createdFrom || opts.createdTo) filters.created_at = { ...(opts.createdFrom ? { after: opts.createdFrom } : {}), ...(opts.createdTo ? { before: opts.createdTo } : {}) };
  const text = opts.search?.trim();
  if (text) {
    const digits = text.replace(/\D/g, "");
    if (digits.length >= 3) filters.phone_number = { contains: digits };
    else filters.name = { contains: text };
  }
  const maxPages = opts.maxPages ?? 20;
  const contacts: WhaapyContact[] = [];
  let cursor: string | null = null;
  let total = 0;
  for (let page = 0; page < maxPages; page++) {
    const body = { filters, sort: { field: "created_at", order: "desc" }, limit: 100, ...(cursor ? { cursor } : {}) };
    const r: ContactsPage = await call<ContactsPage>("/contacts/v1/search", { method: "POST", body });
    contacts.push(...(r.contacts ?? []).map((c) => ({ ...c, tags: c.tags ?? [] })));
    total = r.pagination?.total ?? contacts.length;
    cursor = r.pagination?.has_more ? (r.pagination.next_cursor ?? null) : null;
    if (!cursor) return { contacts, total, truncated: false };
  }
  return { contacts, total, truncated: true };
}

export type WhaapyTemplate ={ id: string; name: string; language: string; status: string; category: string; content: string | null };

export async function listTemplates(): Promise<WhaapyTemplate[]> {
  const r = await call<{ data: WhaapyTemplate[] }>("/templates/v1");
  return r.data ?? [];
}

/** Cuántas variables {{n}} lleva el texto de una plantilla (la más alta, como las numera Meta). */
export function templateVariableCount(content: string | null): number {
  let max = 0;
  for (const m of (content ?? "").matchAll(/\{\{\s*(\d+)\s*\}\}/g)) max = Math.max(max, Number(m[1]));
  return max;
}

export function renderTemplate(content: string | null, parameters: string[]): string {
  return (content ?? "").replace(/\{\{\s*(\d+)\s*\}\}/g, (all, n: string) => parameters[Number(n) - 1] ?? all);
}

/**
 * Descarga un archivo entrante. La URL de Whaapy ya trae su token (24 h); la llave solo se manda
 * si el archivo vive en api.whaapy.com.
 */
export async function downloadMedia(url: string): Promise<{ bytes: ArrayBuffer; mime: string }> {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new WhaapyError("URL de archivo no válida", 400);
  const headers: Record<string, string> = {};
  if (u.hostname === "api.whaapy.com" && process.env.WHAAPY_API_KEY) headers.Authorization = `Bearer ${process.env.WHAAPY_API_KEY}`;
  const res = await fetch(u, { headers, cache: "no-store", signal: AbortSignal.timeout(40_000) });
  if (!res.ok) throw new WhaapyError(`No se pudo descargar el archivo (${res.status})`, res.status);
  const length = Number(res.headers.get("content-length") ?? 0);
  if (length > MAX_MEDIA_BYTES) throw new WhaapyError("El archivo pesa más de 100 MB", 413);
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > MAX_MEDIA_BYTES) throw new WhaapyError("El archivo pesa más de 100 MB", 413);
  return { bytes, mime: (res.headers.get("content-type") ?? "application/octet-stream").split(";")[0]!.trim() };
}

// ---------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------

function hmacMatches(body: string, signature: string, secret: string): boolean {
  const expected = Buffer.from(createHmac("sha256", secret).update(body).digest("hex"));
  const given = Buffer.from(signature.trim().replace(/^sha256=/, ""));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Firma HMAC-SHA256 en X-Webhook-Signature. Whaapy firma JSON.stringify(payload): se prueba con el
 * cuerpo tal cual llegó y, si no coincide, con el mismo JSON vuelto a serializar.
 */
export function verifyWebhookSignature(rawBody: string, signature: string | null): boolean {
  const secret = process.env.WHAAPY_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  if (hmacMatches(rawBody, signature, secret)) return true;
  try {
    return hmacMatches(JSON.stringify(JSON.parse(rawBody)), signature, secret);
  } catch {
    return false;
  }
}
