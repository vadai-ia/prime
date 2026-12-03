import type { IntakeForm } from "./json";

const list = (v: FormDataEntryValue | null) =>
  typeof v === "string" ? v.split(/\r?\n|;/).map((s) => s.trim()).filter(Boolean) : [];
/** "Negociación: alto" por línea → { name, level }. Sin dos puntos, el nivel queda vacío. */
const levels = (v: FormDataEntryValue | null) =>
  list(v).map((line) => {
    const i = line.indexOf(":");
    return i < 0 ? { name: line, level: "" } : { name: line.slice(0, i).trim(), level: line.slice(i + 1).trim() };
  }).filter((c) => c.name);
const str = (v: FormDataEntryValue | null) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Secciones II a VII del formulario (components/profile/position-fields.tsx) → la forma del levantamiento. */
export function positionFromFormData(formData: FormData, title: string): Omit<IntakeForm, "company"> {
  return {
    position: { title, unit: str(formData.get("unit")), reports_to: str(formData.get("reports_to")), openings: Number(formData.get("openings") ?? 1) || 1, work_zone: str(formData.get("work_zone")), objective: str(formData.get("objective")) },
    specs: { age: str(formData.get("spec_age")), sex: str(formData.get("spec_sex")), marital_status: str(formData.get("spec_marital")), children: str(formData.get("spec_children")), residence: str(formData.get("spec_residence")) },
    requirements: { education: str(formData.get("req_education")), experience: str(formData.get("req_experience")), knowledge: list(formData.get("req_knowledge")), languages: str(formData.get("req_languages")), systems: list(formData.get("req_systems")) },
    activities: list(formData.get("activities")),
    conditions: { salary: str(formData.get("cond_salary")), benefits: list(formData.get("cond_benefits")), schedule: str(formData.get("cond_schedule")), modality: str(formData.get("cond_modality")), travel: str(formData.get("cond_travel")), staff_in_charge: str(formData.get("cond_staff")), tools: list(formData.get("cond_tools")) },
    competencies: { functional: levels(formData.get("comp_functional")), leadership: levels(formData.get("comp_leadership")), labor: list(formData.get("comp_labor")) },
    notes: str(formData.get("notes")),
  };
}

export { str as formString };

type Position = Omit<IntakeForm, "company">;

// "Indistinto" es lo que trae el levantamiento nuevo por omisión: si el descriptivo dice otra cosa, gana el descriptivo.
const blank = (v: unknown) => v === undefined || v === null || v === "" || v === "Indistinto" || (Array.isArray(v) && v.length === 0);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function fill(current: unknown, extracted: unknown): unknown {
  if (blank(current)) return blank(extracted) ? current : extracted;
  if (isRecord(current) && isRecord(extracted)) {
    const out: Record<string, unknown> = { ...current };
    for (const key of Object.keys(extracted)) out[key] = fill(current[key], extracted[key]);
    return out;
  }
  return current;
}

/**
 * Lo que leyó la IA del descriptivo, sin pisar lo que ya se capturó a mano: solo llena lo vacío.
 * Las plazas siempre traen 1 en el formulario; si el descriptivo dice cuántas, se toman.
 */
export function fillEmptyPosition(current: Position, extracted: Position): Position {
  const merged = fill(current, extracted) as Position;
  const openings = current.position?.openings === 1 && extracted.position?.openings ? extracted.position.openings : merged.position?.openings;
  return { ...merged, position: { ...merged.position, openings } };
}

export type FieldChange = { label: string; /** Lo que había antes, si se reemplazó. */ before?: string };
export type PositionChanges = { merged: Position; updated: FieldChange[]; filled: FieldChange[] };

// Campos de las secciones II a VII con la etiqueta que ve quien captura (components/profile/position-fields.tsx).
const FIELDS: [section: Exclude<keyof Position, "activities" | "notes"> | null, key: string, label: string][] = [
  ["position", "title", "Nombre del puesto"],
  ["position", "unit", "Unidad o área"],
  ["position", "reports_to", "Reporta a"],
  ["position", "openings", "Plazas"],
  ["position", "work_zone", "Zona de trabajo"],
  ["position", "objective", "Objetivo del puesto"],
  ["specs", "age", "Edad"],
  ["specs", "sex", "Sexo"],
  ["specs", "marital_status", "Estado civil"],
  ["specs", "children", "Hijos"],
  ["specs", "residence", "Residencia"],
  ["requirements", "education", "Escolaridad"],
  ["requirements", "experience", "Experiencia"],
  ["requirements", "languages", "Idiomas"],
  ["requirements", "knowledge", "Conocimientos"],
  ["requirements", "systems", "Sistemas"],
  [null, "activities", "Principales actividades"],
  ["conditions", "salary", "Sueldo"],
  ["conditions", "schedule", "Horario"],
  ["conditions", "modality", "Modalidad"],
  ["conditions", "travel", "Viajes"],
  ["conditions", "staff_in_charge", "Personal a cargo"],
  ["conditions", "benefits", "Prestaciones"],
  ["conditions", "tools", "Herramientas"],
  ["competencies", "functional", "Competencias funcionales"],
  ["competencies", "leadership", "Competencias de liderazgo"],
  ["competencies", "labor", "Competencias laborales"],
];

const show = (v: unknown): string =>
  Array.isArray(v) ? v.map((x) => (isRecord(x) ? (x.level ? `${String(x.name)}: ${String(x.level)}` : String(x.name)) : String(x))).join("; ") : String(v ?? "");
const normalized = (v: unknown) => show(v).toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Editar vacante: lo que leyó la IA del descriptivo reemplaza lo capturado. Un campo que el documento no trae
 * se queda como estaba. Devuelve qué se reemplazó (con lo que había) y qué estaba vacío y se llenó.
 */
export function updatePosition(current: Position, extracted: Position): PositionChanges {
  const cur = current as Record<string, unknown>;
  const ext = extracted as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...cur };
  const updated: FieldChange[] = [];
  const filled: FieldChange[] = [];

  for (const [section, key, label] of FIELDS) {
    const before = section ? (isRecord(cur[section]) ? cur[section][key] : undefined) : cur[key];
    const after = section ? (isRecord(ext[section]) ? ext[section][key] : undefined) : ext[key];
    if (blank(after) || normalized(before) === normalized(after)) continue;
    if (blank(before)) filled.push({ label });
    else updated.push({ label, before: show(before) });
    if (section) merged[section] = { ...(isRecord(merged[section]) ? merged[section] : {}), [key]: after };
    else merged[key] = after;
  }
  return { merged: merged as Position, updated, filled };
}

/** Cuántos campos trae lo leído (cada lista cuenta como uno), para decirle a quien captura cuánto se llenó. */
export function countFilled(form: Position): number {
  const count = (v: unknown): number => (isRecord(v) ? Object.values(v).reduce<number>((n, x) => n + count(x), 0) : blank(v) ? 0 : 1);
  return count(form);
}
