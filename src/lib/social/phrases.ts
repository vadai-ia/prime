// Frases de captación (migración 0038): una frase asociada a una vacante identifica de qué anuncio
// llegó un contacto de WhatsApp. Se comparan sin acentos, mayúsculas ni signos, para que
// "¿Podrías darme más información de la vacante Ventas?" y "podrias darme mas informacion de la
// vacante ventas" sean lo mismo.

/** Tag que la automatización de Whaapy le pone a los contactos que llegan de Facebook. */
export const SOCIAL_TAG = "fb";

/**
 * Tag que una automatización de Whaapy le pone a quien llega con un mensaje genérico del anuncio, que no
 * dice la vacante ("¿Podrías darme más información de esta vacante?", "¡Hola! Quiero más información").
 * La IA de Whaapy le pregunta si le interesa Retención o Ventas.
 */
export const GENERIC_TAG = "sin_vacante";

/**
 * Tags que se pusieron el 8 dic 2026 a los contactos que ya habían llegado, según su primer mensaje.
 * Solo sirven para mostrar el mensaje en vez del nombre del tag en los filtros.
 */
export const MESSAGE_TAG_LABELS: Record<string, string> = {
  msg_quiero_info: "“¡Hola! Quiero más información”",
  msg_info_vacante: "“¿Podrías darme más información de esta vacante?”",
  msg_me_interesa: "“¡Hola!, me interesa la vacante, ¿Podrías…?”",
  msg_ventas: "“…información de la vacante Ventas?”",
  msg_retencion: "“…me interesa la vacante Retención…”",
  [GENERIC_TAG]: "Sin vacante (mensaje genérico)",
  [SOCIAL_TAG]: "Facebook (fb)",
};

/** Mensajes prellenados de los anuncios que no dicen la vacante. Se comparan completos y normalizados. */
export const GENERIC_MESSAGES = [
  "¿Podrías darme más información de esta vacante?",
  "¡Hola! Quiero más información",
  "¡Hola!, me interesa la vacante, ¿Podrías darme más información?",
] as const;

const GENERIC_NORMALIZED = new Set(GENERIC_MESSAGES.map((m) => normalizePhrase(m)));

/** Si el mensaje es uno de los genéricos (sin importar acentos, mayúsculas ni signos). */
export function isGenericMessage(message: string | null | undefined): boolean {
  return !!message && GENERIC_NORMALIZED.has(normalizePhrase(message));
}

export function normalizePhrase(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export type PhraseRule = { id: string; phrase_normalized: string; profile_id: string };

export type TagRule = { id: string; tag_normalized: string; profile_id: string };

/**
 * Los tags de vacante (social_tags, 0039) que trae el contacto: la IA de Whaapy le pone "ventas telasist"
 * o "retencion telasist" a quien contesta cuál le interesa. Se compara el tag completo, sin acentos,
 * mayúsculas ni signos. Uno por vacante; si apuntan a dos vacantes distintas, el reparto no decide.
 */
export function matchTags<T extends TagRule>(tags: readonly string[], rules: readonly T[]): T[] {
  const has = new Set(tags.map((t) => normalizePhrase(t)).filter(Boolean));
  const byProfile = new Map<string, T>();
  for (const r of rules) if (has.has(r.tag_normalized) && !byProfile.has(r.profile_id)) byProfile.set(r.profile_id, r);
  return [...byProfile.values()];
}

/**
 * La frase que aparece completa dentro del mensaje. Si caben varias gana la más larga (la más
 * específica): "vacante ventas en frio" antes que "vacante ventas".
 */
export function matchPhrase<T extends PhraseRule>(message: string, rules: readonly T[]): T | null {
  const text = ` ${normalizePhrase(message)} `;
  let best: T | null = null;
  for (const r of rules) {
    if (!r.phrase_normalized) continue;
    if (text.includes(` ${r.phrase_normalized} `) && (!best || r.phrase_normalized.length > best.phrase_normalized.length)) best = r;
  }
  return best;
}
