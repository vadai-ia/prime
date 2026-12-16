import "server-only";
import type { Json } from "@/lib/db/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { asArray, type PsychMinimum, type PsychParsed } from "@/lib/domain/json";
import { buildPsychFit } from "@/lib/domain/psych";
import { runAi } from "../run";
import { PsychParseOutput } from "../schemas";
import { EFFORT, PROMPT_VERSION, SYSTEM } from "../prompts/psych-parse";

/** `permanent`: reintentar no sirve (no hay PDF o no es un reporte). */
export type PsychParseResult = { ok: true; fitPct: number | null } | { ok: false; error: string; permanent?: boolean };

/**
 * Lee con IA el reporte PDF de Psicotest de una evaluación y guarda los resultados clave (coeficiente
 * intelectual, integridad, escalas) y el comparativo contra los mínimos de la vacante. Corre en la cola
 * (tarea psych_parse) con service role: la encola registerPsychReport, que ya pasó por RLS.
 * No pone veredicto ni cambia el estado: el veredicto lo sigue capturando el reclutador.
 */
export async function parsePsychReport(testId: string): Promise<PsychParseResult> {
  const admin = createAdminClient();
  const { data: test, error } = await admin
    .from("psychometric_tests")
    .select("id, report_file_path, applications(profile_id, job_profiles(job_profile_ai_configs(psych_minimums, psych_blocking)))")
    .eq("id", testId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!test?.report_file_path) return { ok: false, error: "La evaluación no tiene PDF", permanent: true };
  const reportPath = test.report_file_path;

  const config = test.applications?.job_profiles?.job_profile_ai_configs;
  const minimums = asArray<PsychMinimum>(config?.psych_minimums);
  const blocking = asArray<PsychMinimum>(config?.psych_blocking);

  const { data: file, error: dlError } = await admin.storage.from("psychometrics").download(reportPath);
  if (dlError || !file) return { ok: false, error: "No se encontró el PDF del reporte" };
  const base64 = Buffer.from(await file.arrayBuffer()).toString("base64");

  const list = minimums.length > 0 ? minimums.map((m) => `- ${m.scale}`).join("\n") : "(la vacante no tiene mínimos: deja minimum_scores vacío)";
  const result = await runAi(
    { kind: "psych_parse", promptVersion: PROMPT_VERSION, effort: EFFORT, system: SYSTEM, schema: PsychParseOutput, maxTokens: 6000 },
    {
      entity: { type: "psychometric_test", id: test.id },
      content: [
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: base64 }, title: "Reporte Psicotest" },
        { type: "text", text: `Mínimos de la vacante:\n${list}\n\nCopia los resultados de este reporte.` },
      ],
    },
  );
  if (!result.ok) return result;
  const out = result.output;
  if (!out.is_report) return { ok: false, error: "El PDF no parece un reporte de Psicotest", permanent: true };

  const parsed: PsychParsed = {
    ...(out.iq !== null ? { iq: Math.round(out.iq) } : {}),
    ...(out.iq_level ? { iq_level: out.iq_level } : {}),
    ...(out.inceval ? { inceval: out.inceval } : {}),
    ...(out.scales.length > 0 ? { coleibor: out.scales } : {}),
    ...(out.cibain_high.length > 0 ? { cibain_high: out.cibain_high } : {}),
    ...(out.cibain_low.length > 0 ? { cibain_low: out.cibain_low } : {}),
    ...(out.cacter ? { cacter: out.cacter } : {}),
    ...(out.ciesman_low.length > 0 ? { ciesman_low: out.ciesman_low } : {}),
  };
  const fit = buildPsychFit(minimums, blocking, out.minimum_scores);

  // Solo si el PDF sigue siendo el mismo: si lo reemplazaron mientras se leía, gana la lectura del nuevo.
  const { error: saveError } = await admin
    .from("psychometric_tests")
    .update({
      parsed: parsed as Json,
      fit_rows: fit.rows as unknown as Json,
      fit_pct: fit.fitPct,
      parsed_at: new Date().toISOString(),
      ai_run_id: result.runId,
    })
    .eq("id", test.id)
    .eq("report_file_path", reportPath);
  if (saveError) return { ok: false, error: saveError.message };
  return { ok: true, fitPct: fit.fitPct };
}
