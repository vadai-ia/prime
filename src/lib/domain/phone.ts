/** Normaliza un teléfono a E.164. Sin lada de país se asume México (+52 y 10 dígitos). Devuelve null si no se puede. */
export function toE164Mx(input: string | null | undefined): string | null {
  if (!input) return null;
  const raw = input.trim();
  let d = raw.replace(/\D/g, "");

  // Ya viene en E.164 de otro país
  if (raw.startsWith("+") && !d.startsWith("52")) return /^[1-9]\d{7,14}$/.test(d) ? `+${d}` : null;

  if (d.length === 13 && d.startsWith("521")) d = d.slice(3); // +52 1: móvil en el formato anterior a 2019
  else if (d.length === 12 && d.startsWith("52")) d = d.slice(2);
  else if (d.length === 13 && /^04[45]/.test(d)) d = d.slice(3); // 044 y 045
  else if (d.length === 12 && d.startsWith("01")) d = d.slice(2); // 01 de larga distancia

  return d.length === 10 && d[0] !== "0" ? `+52${d}` : null;
}

/** Búsqueda libre: con 4 dígitos o más es un teléfono (solo los dígitos, sin espacios ni +52); si no, un nombre. */
export function searchDigits(search: string): string | null {
  const digits = search.replace(/\D/g, "");
  return digits.length >= 4 ? digits : null;
}

/**
 * Número de WhatsApp (Whaapy) a E.164. Whaapy lo guarda sin "+" pero siempre con lada de país
 * ("5214491234567", "12815551234"): leído como número local, uno de EE. UU. salía "no válido".
 * Es la misma lectura que el webhook de mensajes, así que coincide con el teléfono del candidato.
 */
export function whatsappToE164(input: string | null | undefined): string | null {
  const raw = input?.trim();
  if (!raw) return null;
  return toE164Mx(raw.startsWith("+") ? raw : `+${raw}`);
}
