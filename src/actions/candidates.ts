"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { assertStaff, UnauthorizedError, type Session } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { MOCK_PIPELINE as MOCK, MOCK_WRITE_ERROR } from "@/lib/mock";
import { extractCv } from "@/lib/cv/extract";
import { imageToPdf, isCvImage } from "@/lib/cv/image-pdf";
import { aiEnabled } from "@/lib/ai/client";
import { extractCvContact } from "@/lib/ai/tasks/extract-cv";
import { relinkAiRuns } from "@/lib/ai/run";
import { enqueue, runTaskNow } from "@/lib/queue/run";
import { AGE_MAX, AGE_MIN, isValidAge, type CvFields } from "@/lib/cv/parse";
import { toE164Mx } from "@/lib/domain/phone";
import { CHANNEL_LABELS } from "@/lib/labels";
import { logCandidateEdit } from "@/lib/audit";
import type { Enums, TablesUpdate } from "@/lib/db/types";
import type { CandidateHistoryRow } from "@/lib/queries/types";

const BUCKET = "cvs";
const MAX_BYTES = 20 * 1024 * 1024; // mismo límite que el bucket

// Las subidas caen en uploads/{usuario}/ y se mueven a {candidato}/cv/ al guardar
const uploadPrefix = (userId: string) => `uploads/${userId}/`;
const isOwnUpload = (path: string, userId: string) => path.startsWith(uploadPrefix(userId)) && /^[\w/-]+\.pdf$/.test(path);
/** El uuid del archivo subido: identifica su lectura con IA en ai_runs mientras no hay candidato. */
const uploadIdOf = (path: string, userId: string) => path.slice(uploadPrefix(userId).length, -".pdf".length);

export type CvUploadTicket = { path: string; token: string } | { error: string };

/** Paso 1 de la carga: URL firmada para que el navegador suba el PDF directo a Storage (no pasa por el servidor). */
export async function startCvUpload(file: { size: number; type: string }): Promise<CvUploadTicket> {
  let session;
  try {
    session = await assertStaff();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (file.type !== "application/pdf") return { error: "El CV debe ser un PDF" };
  if (!(file.size > 0 && file.size <= MAX_BYTES)) return { error: "El PDF no puede pesar más de 20 MB" };
  if (MOCK) return { error: MOCK_WRITE_ERROR };

  const path = `${uploadPrefix(session.userId)}${randomUUID()}.pdf`;
  const { data, error } = await createAdminClient().storage.from(BUCKET).createSignedUploadUrl(path);
  if (error) return { error: error.message };
  return { path: data.path, token: data.token };
}

export type CvReadResult = { fields: CvFields; pages: number; hasText: boolean } | { error: string };

/** Paso 2: lee el PDF ya subido y propone los campos del formulario. No guarda nada. */
export async function readCv(path: string): Promise<CvReadResult> {
  let session;
  try {
    session = await assertStaff();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (!isOwnUpload(path, session.userId)) return { error: "Archivo no válido" };

  const { data, error } = await createAdminClient().storage.from(BUCKET).download(path);
  if (error) return { error: error.message };
  try {
    const cv = await extractCv(new Uint8Array(await data.arrayBuffer()));
    return { fields: cv.fields, pages: cv.pages, hasText: cv.text.length > 0 };
  } catch {
    return { error: "No se pudo leer el PDF. El archivo quedó adjunto; captura los datos a mano." };
  }
}

export type CvAiReadResult = { fields: CvFields; isCv: boolean; ageIgnored: number | null } | { error: string };

/** Alta individual y carga masiva: Claude lee los datos de contacto del PDF ya subido (también escaneados). Propone, no guarda. */
export async function readCvWithAi(path: string): Promise<CvAiReadResult> {
  let session;
  try {
    session = await assertStaff();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (!isOwnUpload(path, session.userId)) return { error: "Archivo no válido" };
  if (!aiEnabled()) return { error: "La IA no está configurada: captura los datos a mano." };
  const result = await extractCvContact(path, uploadIdOf(path, session.userId));
  return result.ok ? { fields: result.fields, isCv: result.isCv, ageIgnored: result.ageIgnored } : { error: result.error };
}

/** Mueve el CV a la carpeta del candidato y saca su texto. Si algo falla, el alta sigue con lo que haya. */
async function attachCv(uploadPath: string, candidateId: string): Promise<{ cv_file_path: string; cv_text: string | null }> {
  const storage = createAdminClient().storage.from(BUCKET);
  let cvText: string | null = null;
  const { data } = await storage.download(uploadPath);
  if (data) {
    try {
      cvText = (await extractCv(new Uint8Array(await data.arrayBuffer()))).text || null;
    } catch {
      cvText = null;
    }
  }
  const finalPath = `${candidateId}/cv/${randomUUID()}.pdf`;
  const { error } = await storage.move(uploadPath, finalPath);
  return { cv_file_path: error ? uploadPath : finalPath, cv_text: cvText };
}

/** Con CV nuevo se vuelve a calificar la postulación (si la vacante no tiene pesos, la tarea lo dice). */
async function rescoreCv(applicationId: string) {
  if (!aiEnabled()) return;
  try {
    const taskId = await enqueue("cv_score", { application_id: applicationId }, { dedupeKey: `cv_score:${applicationId}` });
    after(() => runTaskNow(taskId).then(() => undefined, (e) => console.error("cv_score", applicationId, e)));
  } catch (e) {
    console.error("cv_score", applicationId, e);
  }
}

/** Borra un CV de Storage. Si falla solo queda el archivo huérfano; no detiene nada. */
async function removeCv(path: string) {
  const { error } = await createAdminClient().storage.from(BUCKET).remove([path]);
  if (error) console.error("cv remove", path, error.message);
}

export type CandidateFormState = { error?: string } | undefined;

const CHANNELS = Object.keys(CHANNEL_LABELS) as [Enums<"source_channel">, ...Enums<"source_channel">[]];
const blank = z.literal("");

const schema = z.object({
  profile_id: z.string().uuid("Selecciona la vacante"),
  source_channel: z.enum(CHANNELS, "Selecciona el canal"),
  full_name: z.string().trim().min(3, "Nombre completo requerido").max(120),
  phone: z.string().trim().min(1, "Teléfono requerido"),
  email: z.string().trim().email("Correo no válido").or(blank),
  municipality: z.string().trim().max(80),
  zone: z.string().trim().max(80),
  education_level: z.string().trim().max(120),
  // un solo esquema (no .or(blank)) para que el error diga el rango y no "Invalid input"
  age_reported: z
    .string()
    .trim()
    .refine((v) => v === "" || (/^\d{1,3}$/.test(v) && isValidAge(Number(v))), `La edad debe ser de ${AGE_MIN} a ${AGE_MAX} años`)
    .transform((v) => (v === "" ? ("" as const) : Number(v))),
  birth_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha de nacimiento no válida").or(blank),
  notes: z.string().trim().max(2000),
  cv_path: z.string(),
  // Responsable (0037): solo cuenta si quien captura es admin; al reclutador la base lo deja a él.
  recruiter_id: z.string().uuid("Responsable no válido").or(blank),
});

function blacklistMessage(role: string) {
  return role === "admin"
    ? "Esta persona está en la lista negra (por teléfono, CURP o correo). Quítala de la lista en Candidatos → Lista negra para registrarla."
    : "No se puede registrar a esta persona. Consulta con tu administrador.";
}

/** Avisa a los admins que alguien intentó registrar a una persona de la lista negra. Si falla, el alta ya se rechazó igual. */
async function reportBlacklistAttempt(supabase: Awaited<ReturnType<typeof createClient>>, phone: string, email: string, profileId: string) {
  const { error } = await supabase.rpc("report_blacklist_attempt", { p_phone: phone, p_email: email || undefined, p_profile_id: profileId });
  if (error) console.error("report_blacklist_attempt", error.message);
}

type RegisterResult = { applicationId: string } | { error: string };

const ONLY_ADMIN = "Solo un administrador lo puede reasignar o agregar a otra vacante.";

/** "Den (Ventas · Telasist)" o "sin responsable (…)": a nombre de quién está una postulación. */
function ownerLabel(r: { recruiter_name: string | null; profile_title: string | null; client_name: string | null; application_id: string | null }) {
  const who = r.recruiter_name ?? (r.application_id ? "un administrador (sin responsable)" : "nadie todavía");
  const where = [r.profile_title, r.client_name].filter(Boolean).join(" · ");
  return where ? `${who} (${where})` : who;
}

/**
 * Sin duplicados (reunión del 16 dic): el reclutador no da de alta a alguien cuyo teléfono o correo ya
 * están registrados a nombre de otro; se le dice de quién y solo un admin lo reasigna. Sus propios
 * candidatos sí los puede postular a otra de sus vacantes. Al admin no se le bloquea. La base tiene el
 * mismo candado (0050, guard_duplicate_*).
 */
async function duplicateError(supabase: Awaited<ReturnType<typeof createClient>>, phone: string, email: string): Promise<string | null> {
  const [byPhone, byEmail] = await Promise.all([
    supabase.rpc("candidate_history_by_phone", { p_phone: phone }),
    email ? supabase.rpc("candidate_history_by_email", { p_email: email, p_phone: phone }) : Promise.resolve({ data: [], error: null }),
  ]);
  const phoneOther = (byPhone.data ?? []).find((r) => !r.is_mine);
  if (phoneOther) return `Este teléfono ya está registrado a nombre de ${ownerLabel(phoneOther)}. ${ONLY_ADMIN}`;
  const emailRow = (byEmail.data ?? [])[0];
  if (emailRow) return `Este correo ya está registrado con otro teléfono (termina en ${emailRow.phone_last4}) a nombre de ${ownerLabel(emailRow)}. ${ONLY_ADMIN}`;
  return null;
}

/**
 * Crea (o reutiliza por teléfono) al candidato, lo postula a la vacante en etapa Nuevo, adjunta el CV y
 * encola su score. Lo comparten el alta individual y la carga masiva: misma lista negra, mismos duplicados
 * y la base decide quién lo ve (su responsable y los admins, 0037).
 */
async function registerCandidate(session: Session, raw: Record<string, unknown>): Promise<RegisterResult> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  const d = parsed.data;

  const phone = toE164Mx(d.phone);
  if (!phone) return { error: "Teléfono no válido. Escribe los 10 dígitos, con o sin +52." };
  if (d.cv_path && !isOwnUpload(d.cv_path, session.userId)) return { error: "El CV adjunto no es válido. Vuelve a subirlo." };
  if (MOCK) return { error: MOCK_WRITE_ERROR };

  const supabase = await createClient();
  const { data: profile } = await supabase.from("job_profiles").select("id, status").eq("id", d.profile_id).maybeSingle();
  if (!profile) return { error: "Vacante no encontrada o no la tienes asignada" };
  if (profile.status === "closed") return { error: "La vacante está cerrada" };

  const details = {
    email: d.email || null,
    municipality: d.municipality || null,
    zone: d.zone || null,
    education_level: d.education_level || null,
    age_reported: d.age_reported === "" ? null : d.age_reported,
    birth_date: d.birth_date || null,
    notes: d.notes || null,
  };

  // Lista negra (solo admin la ve): al reclutador no se le dice el motivo. La base lo impide igual.
  const { data: blocked } = await supabase.rpc("is_blacklisted", { p_phone: phone, p_email: d.email || undefined });
  if (blocked) {
    await reportBlacklistAttempt(supabase, phone, d.email, d.profile_id);
    return { error: blacklistMessage(session.role) };
  }

  if (session.role !== "admin") {
    const duplicate = await duplicateError(supabase, phone, d.email);
    if (duplicate) return { error: duplicate };
  }

  // El teléfono es la identidad del candidato: si ya existe se reutiliza. El reclutador no ve candidatos
  // ajenos (plan §2.3), así que el id se resuelve con una RPC que solo devuelve eso.
  const { data: existingId, error: findError } = await supabase.rpc("find_candidate_by_phone", { p_phone: phone });
  if (findError) return { error: findError.message };

  const candidateId = existingId ?? randomUUID();
  if (!existingId) {
    // Sin .select(): hasta que exista la postulación, quien lo captura todavía no puede leerlo.
    const { error } = await supabase
      .from("candidates")
      .insert({ id: candidateId, full_name: d.full_name, first_name: d.full_name.split(/\s+/)[0] ?? null, phone_e164: phone, ...details });
    if (error) return { error: error.message === "duplicate_candidate_email" ? `Este correo ya está registrado. ${ONLY_ADMIN}` : error.message };
  }

  // Responsable (0037): si captura un reclutador, la base lo deja a él. El admin lo elige en el select;
  // si no elige, queda sin responsable y solo la ven los admins.
  const owner = session.role === "admin" && d.recruiter_id ? { assigned_recruiter_id: d.recruiter_id } : {};
  const { data: application, error: appError } = await supabase
    .from("applications")
    .insert({ candidate_id: candidateId, profile_id: d.profile_id, source_channel: d.source_channel, ...owner })
    .select("id")
    .single();
  if (appError) {
    if (appError.code === "23505") {
      return { error: session.role === "admin" ? "Este teléfono ya está postulado a esta vacante." : "Este teléfono ya está postulado a esta vacante. Si no lo ves en tu lista, lo lleva otro reclutador." };
    }
    if (appError.message === "candidate_blacklisted") {
      await reportBlacklistAttempt(supabase, phone, d.email, d.profile_id);
      return { error: blacklistMessage(session.role) };
    }
    if (appError.message === "telasist_line_conflict") return { error: "Esta persona ya se postuló a Ventas o Retención de TELASIST: solo puede estar en una de las dos." };
    if (appError.message === "duplicate_candidate_owner") return { error: `Esta persona ya está registrada a nombre de otro reclutador. ${ONLY_ADMIN}` };
    if (appError.code === "23514") return { error: "Ese responsable no trabaja esta vacante. Elige a otro o agrégalo en la vacante, pestaña Reclutadores." };
    return { error: appError.code === "42501" ? "No tienes asignada esta vacante." : appError.message };
  }

  // Con la postulación creada el candidato ya es visible: se completan sus datos vacíos y se adjunta el CV.
  let patch: Partial<typeof details> & { cv_file_path?: string; cv_text?: string | null } = {};
  // Una persona ya registrada trae su CV: se califica contra esta vacante aunque no se suba otro.
  let hasCv = Boolean(d.cv_path);
  if (existingId) {
    const { data: existing } = await supabase
      .from("candidates")
      .select("email, municipality, zone, education_level, age_reported, birth_date, notes, cv_file_path, cv_text")
      .eq("id", candidateId)
      .maybeSingle();
    if (existing?.cv_file_path || existing?.cv_text) hasCv = true;
    if (existing) patch = Object.fromEntries(Object.entries(details).filter(([k, v]) => v !== null && existing[k as keyof typeof details] === null));
  }
  if (d.cv_path) {
    patch = { ...patch, ...(await attachCv(d.cv_path, candidateId)) };
    await relinkAiRuns({ type: "cv_upload", id: uploadIdOf(d.cv_path, session.userId) }, { type: "application", id: application.id });
  }
  if (Object.keys(patch).length > 0) {
    const { error } = await supabase.from("candidates").update(patch).eq("id", candidateId);
    if (error) return { error: `El candidato quedó postulado, pero no se guardaron su CV o sus datos: ${error.message}` };
  }

  // Score del CV por la cola (tasks.md §3): se encola ya autorizado el alta y se corre en cuanto se
  // responde (10 a 20 s de Claude; el reclutador ya está en la ficha). Si falla, el cron lo reintenta
  // y, si no se puede (falta el CV o los pesos), se califica desde la ficha.
  if (hasCv && aiEnabled()) {
    try {
      const taskId = await enqueue("cv_score", { application_id: application.id }, { dedupeKey: `cv_score:${application.id}` });
      after(() => runTaskNow(taskId).then(() => undefined, (e) => console.error("cv_score", application.id, e)));
    } catch (e) {
      console.error("cv_score", application.id, e);
    }
  }

  return { applicationId: application.id };
}

/** Alta individual desde el formulario: al guardar abre la ficha. */
export async function createCandidate(_prev: CandidateFormState, formData: FormData): Promise<CandidateFormState> {
  let session;
  try {
    session = await assertStaff();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  const raw = Object.fromEntries(Object.keys(schema.shape).map((k) => [k, formData.get(k) ?? ""]));
  const result = await registerCandidate(session, raw);
  if ("error" in result) return result;

  revalidatePath("/candidatos");
  revalidatePath("/tablero");
  revalidatePath(`/perfiles/${String(raw.profile_id)}`);
  redirect(`/candidatos/${result.applicationId}`);
}

export type BulkCandidateInput = {
  profile_id: string;
  source_channel: string;
  full_name: string;
  phone: string;
  email: string;
  municipality: string;
  education_level: string;
  age_reported: string;
  birth_date: string;
  cv_path: string;
  recruiter_id?: string;
};

/** Carga masiva: da de alta una fila ya revisada. Devuelve el resultado en lugar de abrir la ficha. */
export async function createCandidateFromBulk(input: BulkCandidateInput): Promise<RegisterResult> {
  let session;
  try {
    session = await assertStaff();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  const result = await registerCandidate(session, { ...input, recruiter_id: input.recruiter_id ?? "", zone: "", notes: "" });
  if ("applicationId" in result) {
    revalidatePath("/candidatos");
    revalidatePath("/tablero");
  }
  return result;
}

export type CandidateEditState = { error?: string; ok?: boolean } | undefined;

const upper = (v: string) => v.replace(/\s+/g, "").toUpperCase();

const editSchema = z.object({
  application_id: z.string().uuid(),
  full_name: z.string().trim().min(3, "Nombre completo requerido").max(120),
  phone: z.string().trim().min(1, "Teléfono requerido"),
  email: z.string().trim().email("Correo no válido").or(blank),
  municipality: z.string().trim().max(80),
  zone: z.string().trim().max(80),
  education_level: z.string().trim().max(120),
  age_reported: schema.shape.age_reported,
  birth_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha de nacimiento no válida").or(blank),
  notes: z.string().trim().max(2000),
  curp: z.string().transform(upper).refine((v) => v === "" || /^[A-Z]{4}\d{6}[HMX][A-Z]{5}[A-Z0-9]\d$/.test(v), "CURP no válida: son 18 caracteres"),
  rfc: z.string().transform(upper).refine((v) => v === "" || /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(v), "RFC no válido: son 12 o 13 caracteres"),
  nss: z.string().transform((v) => v.replace(/[\s-]/g, "")).refine((v) => v === "" || /^\d{11}$/.test(v), "NSS no válido: son 11 dígitos"),
  address_line: z.string().trim().max(300),
  // CV nuevo (o el primero) ya subido a uploads/{usuario}/; vacío = no se cambia
  cv_path: z.string(),
});

const EDITABLE = ["full_name", "phone_e164", "email", "age_reported", "birth_date", "municipality", "zone", "education_level", "notes", "curp", "rfc", "nss", "address_line"] as const;
type EditableField = (typeof EDITABLE)[number];

/**
 * Corrige los datos de la persona desde su ficha. RLS decide quién (admin, o el reclutador con una
 * postulación suya de esta persona, plan §2.3). Un teléfono o correo nuevo pasa por la lista negra como
 * en el alta, y cada edición queda en Logs técnicos con los campos que cambiaron (sin sus valores).
 */
export async function updateCandidate(_prev: CandidateEditState, formData: FormData): Promise<CandidateEditState> {
  let session;
  try {
    session = await assertStaff();
  } catch (e) {
    return { error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  const parsed = editSchema.safeParse(Object.fromEntries(Object.keys(editSchema.shape).map((k) => [k, formData.get(k) ?? ""])));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos no válidos" };
  const d = parsed.data;
  const phone = toE164Mx(d.phone);
  if (!phone) return { error: "Teléfono no válido. Escribe los 10 dígitos, con o sin +52." };
  if (d.cv_path && !isOwnUpload(d.cv_path, session.userId)) return { error: "El CV adjunto no es válido. Vuelve a subirlo." };
  if (MOCK) return { error: MOCK_WRITE_ERROR };

  const supabase = await createClient();
  const { data: application } = await supabase.from("applications").select("candidate_id, profile_id").eq("id", d.application_id).maybeSingle();
  if (!application) return { error: "Candidato no encontrado o no lo tienes asignado" };
  const { data: current } = await supabase
    .from("candidates")
    .select([...EDITABLE, "cv_file_path"].join(", "))
    .eq("id", application.candidate_id)
    .maybeSingle<Record<EditableField | "cv_file_path", string | number | null>>();
  if (!current) return { error: "Candidato no encontrado o no lo tienes asignado" };

  const next: Record<EditableField, string | number | null> = {
    full_name: d.full_name,
    phone_e164: phone,
    email: d.email || null,
    age_reported: d.age_reported === "" ? null : d.age_reported,
    birth_date: d.birth_date || null,
    municipality: d.municipality || null,
    zone: d.zone || null,
    education_level: d.education_level || null,
    notes: d.notes || null,
    curp: d.curp || null,
    rfc: d.rfc || null,
    nss: d.nss || null,
    address_line: d.address_line || null,
  };
  const changed = EDITABLE.filter((k) => next[k] !== current[k]);
  if (changed.length === 0 && !d.cv_path) return { ok: true };

  // Un teléfono o correo nuevo no puede ser el de alguien en la lista negra (al reclutador, sin el motivo).
  const phoneChanged = changed.includes("phone_e164");
  const emailChanged = changed.includes("email") && !!d.email;
  if (phoneChanged || emailChanged) {
    const { data: blocked } = await supabase.rpc("is_blacklisted", { p_phone: phoneChanged ? phone : "", p_email: emailChanged ? d.email : undefined });
    if (blocked) {
      await reportBlacklistAttempt(supabase, phone, d.email, application.profile_id);
      return {
        error: session.role === "admin" ? "Ese teléfono o correo es de una persona en la lista negra (Candidatos → Lista negra)." : "No se puede usar ese teléfono o correo. Consulta con tu administrador.",
      };
    }
  }

  const patch = Object.fromEntries(changed.map((k) => [k, next[k]])) as TablesUpdate<"candidates">;
  if (changed.includes("full_name")) patch.first_name = d.full_name.split(/\s+/)[0] ?? null;
  // CV nuevo o reemplazo: se mueve a la carpeta del candidato y se saca su texto, como en el alta.
  if (d.cv_path) Object.assign(patch, await attachCv(d.cv_path, application.candidate_id));
  const { data: saved, error } = await supabase.from("candidates").update(patch).eq("id", application.candidate_id).select("id");
  if (error) {
    if (d.cv_path && patch.cv_file_path) await removeCv(patch.cv_file_path);
    if (error.code === "23505") {
      return {
        error: error.message.includes("curp")
          ? "Esa CURP ya es de otra persona registrada."
          : "Ese teléfono ya es de otra persona registrada. Si es la misma persona, pide a un administrador que lo revise.",
      };
    }
    return { error: error.message };
  }
  if (!saved?.length) {
    if (d.cv_path && patch.cv_file_path) await removeCv(patch.cv_file_path);
    return { error: "No tienes permiso para editar a este candidato" };
  }

  if (d.cv_path) {
    // El anterior ya no lo usa nadie: el CV es de la persona, no de la postulación.
    const old = typeof current.cv_file_path === "string" ? current.cv_file_path : null;
    if (old && old !== patch.cv_file_path) await removeCv(old);
    await rescoreCv(d.application_id);
  }

  await logCandidateEdit(supabase, d.application_id, { candidate_id: application.candidate_id, fields: d.cv_path ? [...changed, "cv_file_path"] : changed });
  revalidatePath(`/candidatos/${d.application_id}`);
  revalidatePath("/candidatos");
  revalidatePath("/tablero");
  return { ok: true };
}

export type CvFromWhatsAppResult = { ok: true } | { ok: false; error: string };

/**
 * "Subir CV" en un archivo que el candidato mandó por WhatsApp: el PDF se copia tal cual al bucket `cvs`;
 * una foto (JPG o PNG) se guarda como PDF de una página. Reemplaza el CV anterior y vuelve a calificar,
 * como la edición de la ficha. Mensaje y candidato se leen con la sesión (RLS decide); service role solo para Storage.
 */
export async function setCvFromWhatsApp(applicationId: string, messageId: string): Promise<CvFromWhatsAppResult> {
  try {
    await assertStaff();
  } catch (e) {
    return { ok: false, error: e instanceof UnauthorizedError ? e.message : "No autorizado" };
  }
  if (!z.string().uuid().safeParse(applicationId).success || !z.string().uuid().safeParse(messageId).success) return { ok: false, error: "Datos no válidos" };
  if (MOCK) return { ok: false, error: MOCK_WRITE_ERROR };

  const supabase = await createClient();
  const { data: application } = await supabase.from("applications").select("candidate_id").eq("id", applicationId).maybeSingle();
  if (!application) return { ok: false, error: "Candidato no encontrado o no lo tienes asignado" };
  const { data: message } = await supabase
    .from("wa_messages")
    .select("media_path, media_mime, direction, wa_conversations(candidate_id)")
    .eq("id", messageId)
    .maybeSingle();
  if (!message?.media_path || message.direction !== "inbound" || message.wa_conversations?.candidate_id !== application.candidate_id) {
    return { ok: false, error: "No se encontró el archivo en la conversación de este candidato" };
  }
  const mime = (message.media_mime ?? "").split(";")[0].trim().toLowerCase();
  if (mime !== "application/pdf" && !isCvImage(mime)) return { ok: false, error: "Solo se puede usar como CV un PDF o una foto (JPG o PNG)." };

  const { data: current } = await supabase.from("candidates").select("cv_file_path").eq("id", application.candidate_id).maybeSingle();
  if (!current) return { ok: false, error: "Candidato no encontrado o no lo tienes asignado" };

  const admin = createAdminClient();
  const { data: file, error: downloadError } = await admin.storage.from("wa-media").download(message.media_path);
  if (downloadError || !file) return { ok: false, error: "No se pudo leer el archivo de WhatsApp" };
  let pdf: Uint8Array = new Uint8Array(await file.arrayBuffer());
  if (isCvImage(mime)) {
    try {
      pdf = await imageToPdf(pdf, mime);
    } catch {
      return { ok: false, error: "No se pudo convertir la foto a PDF" };
    }
  }
  if (pdf.byteLength > MAX_BYTES) return { ok: false, error: "El CV no puede pesar más de 20 MB" };

  let cvText: string | null = null;
  try {
    cvText = (await extractCv(pdf)).text || null;
  } catch {
    cvText = null; // PDF raro o foto: Claude lo lee igual al calificar
  }
  const finalPath = `${application.candidate_id}/cv/${randomUUID()}.pdf`;
  const { error: uploadError } = await admin.storage.from(BUCKET).upload(finalPath, pdf, { contentType: "application/pdf" });
  if (uploadError) return { ok: false, error: uploadError.message };

  const { data: saved, error } = await supabase
    .from("candidates")
    .update({ cv_file_path: finalPath, cv_text: cvText })
    .eq("id", application.candidate_id)
    .select("id");
  if (error || !saved?.length) {
    await removeCv(finalPath);
    return { ok: false, error: error?.message ?? "No tienes permiso para editar a este candidato" };
  }
  if (current.cv_file_path && current.cv_file_path !== finalPath) await removeCv(current.cv_file_path);
  await rescoreCv(applicationId);
  await logCandidateEdit(supabase, applicationId, { candidate_id: application.candidate_id, fields: ["cv_file_path"] });
  revalidatePath(`/candidatos/${applicationId}`);
  revalidatePath("/candidatos");
  return { ok: true };
}

/** Al capturar el teléfono: si la persona ya está registrada, en qué vacantes y cuándo. No crea ni cambia nada. */
export async function checkCandidatePhone(rawPhone: string): Promise<CandidateHistoryRow[]> {
  try {
    await assertStaff();
  } catch {
    return [];
  }
  const phone = toE164Mx(rawPhone);
  if (!phone || MOCK) return [];
  const supabase = await createClient();
  const { data } = await supabase.rpc("candidate_history_by_phone", { p_phone: phone });
  return data ?? [];
}

/** Otra persona ya registrada con el mismo correo: se reconoce por los últimos 4 dígitos de su teléfono. */
export type EmailMatch = { candidate_id: string; phone_last4: string; history: CandidateHistoryRow[] };

/**
 * Al capturar el correo: ¿ya es de otra persona (con otro teléfono)? El correo no es único (familias que
 * comparten uno), así que solo se avisa y quien captura decide. No crea ni cambia nada.
 */
export async function checkCandidateEmail(rawEmail: string, rawPhone: string): Promise<EmailMatch[]> {
  try {
    await assertStaff();
  } catch {
    return [];
  }
  const email = rawEmail.trim();
  if (!z.string().email().safeParse(email).success || MOCK) return [];
  const supabase = await createClient();
  const { data } = await supabase.rpc("candidate_history_by_email", { p_email: email, p_phone: toE164Mx(rawPhone) ?? undefined });
  const byCandidate = new Map<string, EmailMatch>();
  for (const r of data ?? []) {
    const match = byCandidate.get(r.candidate_id) ?? { candidate_id: r.candidate_id, phone_last4: r.phone_last4, history: [] };
    if (r.application_id && r.profile_title && r.client_name && r.stage && r.applied_at && r.stage_changed_at) {
      match.history.push({
        application_id: r.application_id,
        profile_title: r.profile_title,
        client_name: r.client_name,
        stage: r.stage,
        applied_at: r.applied_at,
        stage_changed_at: r.stage_changed_at,
        discard_reason_key: r.discard_reason_key,
        recruiter_name: r.recruiter_name,
        is_mine: r.is_mine,
      });
    }
    byCandidate.set(r.candidate_id, match);
  }
  return [...byCandidate.values()];
}

export type CandidateSearchHit = {
  id: string;
  full_name: string;
  phone: string;
  email: string | null;
  municipality: string | null;
  zone: string | null;
  education_level: string | null;
  age_reported: number | null;
  birth_date: string | null;
  has_cv: boolean;
  /** Postulación suya desde la que se abre el CV (la ruta /candidatos/[id]/cv vuelve a pasar por RLS). */
  cv_application_id: string | null;
  history: CandidateHistoryRow[];
};

const SEARCH_LIMIT = 8;

/**
 * Buscador del alta: personas ya registradas por nombre, teléfono o correo, con sus postulaciones.
 * Lee con la sesión del usuario, así que RLS decide (plan §2.3): el admin encuentra a todos y el
 * reclutador solo a las personas de las que es responsable. No crea ni cambia nada.
 */
export async function searchCandidates(rawQuery: string): Promise<CandidateSearchHit[]> {
  try {
    await assertStaff();
  } catch {
    return [];
  }
  const q = rawQuery.trim().slice(0, 80);
  if (q.length < 3 || MOCK) return [];

  const supabase = await createClient();
  let query = supabase
    .from("candidates")
    .select("id, full_name, phone_e164, email, municipality, zone, education_level, age_reported, birth_date, cv_file_path")
    .order("full_name")
    .limit(SEARCH_LIMIT);

  const digits = q.replace(/\D/g, "");
  if (q.includes("@")) {
    query = query.ilike("email", `%${q.replace(/[^\w.@+-]/g, "")}%`);
  } else if (digits.length >= 4 && /^[\d\s()+-]+$/.test(q)) {
    // Con o sin +52: se compara con los últimos 10 dígitos.
    query = query.ilike("phone_e164", `%${digits.slice(-10)}%`);
  } else {
    // Cada palabra tiene que estar en el nombre. Vocales y ñ se comparan con comodín para que
    // "jose" encuentre a "José" (ilike no ignora acentos).
    const words = q
      .split(/\s+/)
      .map((w) => w.replace(/[^\p{L}]/gu, ""))
      .filter((w) => w.length >= 2)
      .slice(0, 5);
    if (words.length === 0) return [];
    for (const w of words) query = query.ilike("full_name", `%${w.replace(/[aeiouáéíóúüñn]/gi, "_")}%`);
  }

  const { data, error } = await query;
  if (error || !data) return [];

  return Promise.all(
    data.map(async (c) => {
      const { data: history } = await supabase.rpc("candidate_history_by_phone", { p_phone: c.phone_e164 });
      const rows: CandidateHistoryRow[] = history ?? [];
      return {
        id: c.id,
        full_name: c.full_name,
        phone: c.phone_e164,
        email: c.email,
        municipality: c.municipality,
        zone: c.zone,
        education_level: c.education_level,
        age_reported: c.age_reported,
        birth_date: c.birth_date,
        has_cv: Boolean(c.cv_file_path),
        cv_application_id: rows.find((r) => r.is_mine)?.application_id ?? null,
        history: rows,
      };
    }),
  );
}
