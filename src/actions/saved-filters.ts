"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertStaff, UnauthorizedError } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { MOCK, MOCK_WRITE_ERROR } from "@/lib/mock";
import { cleanQuery, type FilterPage } from "@/lib/saved-filters";

export type SavedFilterResult = { ok: true } | { ok: false; error: string };

type Page = FilterPage;
const PATHS: Record<Page, string> = { perfiles: "/perfiles", candidatos: "/candidatos" };

const pageSchema = z.enum(["perfiles", "candidatos"]);

async function guard(): Promise<string | null> {
  try {
    await assertStaff();
  } catch (e) {
    return e instanceof UnauthorizedError ? e.message : "No autorizado";
  }
  return MOCK ? MOCK_WRITE_ERROR : null;
}

/** Guarda los filtros actuales con un nombre. Si ya hay uno con ese nombre, se reemplaza. Solo para quien lo guarda (RLS). */
export async function saveFilter(page: string, name: string, query: string): Promise<SavedFilterResult> {
  const denied = await guard();
  if (denied) return { ok: false, error: denied };
  const p = pageSchema.safeParse(page);
  const n = z.string().trim().min(1, "Ponle un nombre").max(60, "Máximo 60 caracteres").safeParse(name);
  if (!p.success) return { ok: false, error: "Página no válida" };
  if (!n.success) return { ok: false, error: n.error.issues[0]?.message ?? "Nombre no válido" };
  const clean = cleanQuery(p.data, query);
  if (!clean) return { ok: false, error: "Elige al menos un filtro antes de guardarlo" };

  const supabase = await createClient();
  const { error } = await supabase.from("saved_filters").upsert({ page: p.data, name: n.data, query: clean }, { onConflict: "user_id,page,name" });
  if (error) {
    if (error.code === "PGRST205" || error.code === "42P01") return { ok: false, error: "Falta actualizar la base (supabase/manual/32_filtros_guardados.sql)." };
    return { ok: false, error: error.message };
  }
  revalidatePath(PATHS[p.data]);
  return { ok: true };
}

/** Borra un filtro guardado propio. RLS impide tocar los de otro. */
export async function deleteFilter(page: string, id: string): Promise<SavedFilterResult> {
  const denied = await guard();
  if (denied) return { ok: false, error: denied };
  const p = pageSchema.safeParse(page);
  if (!p.success || !z.string().uuid().safeParse(id).success) return { ok: false, error: "Filtro no válido" };
  const supabase = await createClient();
  const { error } = await supabase.from("saved_filters").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  revalidatePath(PATHS[p.data]);
  return { ok: true };
}
