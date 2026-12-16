import "server-only";
import { verifySession } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { MOCK } from "@/lib/mock";

export type SavedFilterPage = "perfiles" | "candidatos";
export type SavedFilter = { id: string; name: string; query: string };

/**
 * Filtros guardados del usuario en una página (0048). RLS solo deja leer los propios. Si la tabla no existe
 * todavía (falta correr supabase/manual/32_*.sql), la página sigue funcionando sin ellos.
 */
export async function listSavedFilters(page: SavedFilterPage): Promise<{ items: SavedFilter[]; missing: boolean }> {
  const session = await verifySession();
  if (MOCK) return { items: [], missing: false };
  const supabase = await createClient();
  const { data, error } = await supabase.from("saved_filters").select("id, name, query").eq("user_id", session.userId).eq("page", page).order("name");
  if (error) {
    if (error.code === "PGRST205" || error.code === "42P01") return { items: [], missing: true };
    throw error;
  }
  return { items: data, missing: false };
}
