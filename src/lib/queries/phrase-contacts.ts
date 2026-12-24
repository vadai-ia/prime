import "server-only";
import type { createClient } from "@/lib/supabase/server";
import type { Stage } from "@/lib/labels";
import { matchPhrase } from "@/lib/social/phrases";

// Quiénes llegaron con una frase de Captación (0038). Solo admin (RLS de social_phrases y social_leads).
//
// Cuenta a quien el reparto identificó por la frase (social_leads.phrase_id) y también a quien la escribió
// en su primer mensaje aunque haya entrado por tag (el tag gana y deja phrase_id vacío), siga sin alta, o
// haya llegado antes de que se asociara la frase. Con varias frases posibles gana la más larga, como en el reparto.

type Supabase = Awaited<ReturnType<typeof createClient>>;

export type PhraseContact = {
  contactId: string;
  name: string | null;
  phone: string | null;
  firstMessage: string | null;
  /** Cuándo lo registró Prime. */
  registeredAt: string;
  /** Su postulación a la vacante de la frase o, si no tiene, la más reciente a otra. */
  application: { id: string; stage: Stage; recruiter: string | null; otherVacancy: string | null } | null;
};

const PAGE = 1000;
const CHUNK = 200;

export async function loadPhraseContacts(supabase: Supabase, phraseId: string): Promise<PhraseContact[]> {
  const { data: phrases, error: phrasesError } = await supabase.from("social_phrases").select("id, phrase_normalized, profile_id");
  if (phrasesError) throw new Error(phrasesError.message);
  const phrase = phrases.find((p) => p.id === phraseId);
  if (!phrase) throw new Error("Esa frase ya no existe. Actualiza la página.");

  const leads = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("social_leads")
      .select("whaapy_contact_id, contact_name, phone_e164, first_message, phrase_id, created_at")
      .or(`phrase_id.eq.${phrase.id},and(phrase_id.is.null,first_message.not.is.null)`)
      .order("created_at", { ascending: false })
      .order("whaapy_contact_id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    leads.push(...data.filter((l) => l.phrase_id === phrase.id || (l.first_message && matchPhrase(l.first_message, phrases)?.id === phrase.id)));
    if (data.length < PAGE) break;
  }

  // Sus postulaciones por teléfono: así también salen las altas que un admin hizo a mano después.
  const phones = [...new Set(leads.map((l) => l.phone_e164).filter((p): p is string => !!p))];
  const byPhone = new Map<string, PhraseContact["application"]>();
  await Promise.all(
    Array.from({ length: Math.ceil(phones.length / CHUNK) }, async (_, i) => {
      const { data, error } = await supabase
        .from("candidates")
        .select(
          "phone_e164, applications!applications_candidate_id_fkey(id, stage, profile_id, created_at, job_profiles(title), users!applications_assigned_recruiter_id_fkey(full_name))",
        )
        .in("phone_e164", phones.slice(i * CHUNK, (i + 1) * CHUNK));
      if (error) throw new Error(error.message);
      for (const c of data) {
        const apps = [...c.applications].sort((a, b) => b.created_at.localeCompare(a.created_at));
        const app = apps.find((a) => a.profile_id === phrase.profile_id) ?? apps[0];
        if (!app) continue;
        byPhone.set(c.phone_e164, {
          id: app.id,
          stage: app.stage,
          recruiter: app.users?.full_name ?? null,
          otherVacancy: app.profile_id === phrase.profile_id ? null : (app.job_profiles?.title ?? "Otra vacante"),
        });
      }
    }),
  );

  return leads.map((l) => ({
    contactId: l.whaapy_contact_id,
    name: l.contact_name,
    phone: l.phone_e164,
    firstMessage: l.first_message,
    registeredAt: l.created_at,
    application: (l.phone_e164 && byPhone.get(l.phone_e164)) || null,
  }));
}
