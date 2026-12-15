// Textos que el admin edita (message_templates, plan §12.34). Sin "server-only": la pantalla de
// Configuración → Mensajes arma la vista previa con lo mismo que sale en el correo.

/** Variables que se pueden usar en el texto. Al candidato nunca se le dice el cliente. */
export const TEMPLATE_VARIABLES = [
  { key: "nombre", label: "Nombre del candidato", example: "Ana" },
  { key: "vacante", label: "Nombre de la vacante", example: "Ejecutivo de cobranza" },
] as const;

export type TemplateVars = Record<(typeof TEMPLATE_VARIABLES)[number]["key"], string>;

export const EXAMPLE_VARS: TemplateVars = { nombre: "Ana", vacante: "Ejecutivo de cobranza" };

/** Reemplaza {nombre} y {vacante} (con o sin espacios dentro de las llaves); lo demás queda igual. */
export function fillTemplate(text: string, vars: TemplateVars): string {
  return text.replace(/\{\s*(nombre|vacante)\s*\}/gi, (_m, key: string) => vars[key.toLowerCase() as keyof TemplateVars] ?? "");
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Texto plano → HTML: párrafos por línea en blanco y saltos de línea dentro de cada uno. */
export function textToHtml(text: string): string {
  return text
    .trim()
    .split(/\n\s*\n/)
    .map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** Primer nombre para el saludo: "ANA MARÍA López" → "Ana". */
export function greetingName(fullName: string | null | undefined): string {
  const first = (fullName ?? "").trim().split(/\s+/)[0] ?? "";
  return first ? first.charAt(0).toUpperCase() + first.slice(1).toLowerCase() : "";
}
