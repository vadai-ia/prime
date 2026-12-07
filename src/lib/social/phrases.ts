// Frases de captación (migración 0038): una frase asociada a una vacante identifica de qué anuncio
// llegó un contacto de WhatsApp. Se comparan sin acentos, mayúsculas ni signos, para que
// "¿Podrías darme más información de la vacante Ventas?" y "podrias darme mas informacion de la
// vacante ventas" sean lo mismo.

/** Tag que la automatización de Whaapy le pone a los contactos que llegan de Facebook. */
export const SOCIAL_TAG = "fb";

export function normalizePhrase(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export type PhraseRule = { id: string; phrase_normalized: string; profile_id: string };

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
