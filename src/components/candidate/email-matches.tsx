import Link from "next/link";
import { Mail } from "lucide-react";
import type { EmailMatch } from "@/actions/candidates";
import { StagePill } from "@/components/ui/pill";
import { fmtDate } from "@/lib/format";

/**
 * Aviso del alta: el correo capturado ya es de otra persona registrada con otro teléfono. No bloquea
 * (hay correos compartidos): si es la misma persona, se busca con "Buscar candidato" o se usa su teléfono.
 */
export function EmailMatches({ matches, blocking = false }: { matches: EmailMatch[]; /** Reclutador: no puede guardar (0050). */ blocking?: boolean }) {
  if (matches.length === 0) return null;
  return (
    <section className="rounded-card border border-amber/40 bg-amber-soft px-5 py-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
        <Mail className="h-4 w-4 text-amber" />
        Este correo ya es de {matches.length === 1 ? "otra persona registrada" : `${matches.length} personas registradas`} con otro teléfono
      </h2>
      <ul className="mt-2 space-y-2 text-sm">
        {matches.map((m) => (
          <li key={m.candidate_id}>
            <p className="text-ink">Teléfono con terminación {m.phone_last4}</p>
            {m.history.length === 0 ? (
              <p className="text-xs text-ink-muted">Sin postulaciones.</p>
            ) : (
              <ul className="mt-1 space-y-1">
                {m.history.map((r) => (
                  <li key={r.application_id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {r.is_mine ? (
                      <Link href={`/candidatos/${r.application_id}`} className="font-medium text-forest hover:underline">
                        {r.profile_title}
                      </Link>
                    ) : (
                      <span className="font-medium text-ink">{r.profile_title}</span>
                    )}
                    <span className="text-ink-muted">· {r.client_name}</span>
                    <StagePill stage={r.stage} />
                    <span className="text-xs text-ink-muted">
                      · postuló el {fmtDate(r.applied_at, { day: "numeric", month: "short", year: "numeric" })}
                      {r.recruiter_name ? ` · ${r.recruiter_name}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-ink-muted">
        {blocking ? "Un reclutador no puede dar de alta un correo que ya está registrado. Si es la misma persona, pide a un administrador que la reasigne; si es otra que comparte el correo, captúrala sin correo o pide a un administrador que la registre." : <>Si es la misma persona, usa el teléfono que ya tiene registrado (o búscala en &quot;Buscar candidato&quot;) para no duplicarla. Si es otra persona que comparte el correo, puedes guardar así.</>}
      </p>
    </section>
  );
}
