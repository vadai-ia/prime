import type { Metadata } from "next";
import { requireAdmin } from "@/lib/dal";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/ui/page-header";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fmtDateTime } from "@/lib/format";
import { emailStatus } from "@/lib/email/send";
import { DiscardTemplateForm } from "./discard-template-form";
import { DiscardSwitch } from "./discard-switch";

export const metadata: Metadata = { title: "Mensajes · Prime HR Innovation" };

/** Solo admin. Textos que salen al candidato por correo; hoy, el aviso de descarte (plan §12.34) y su interruptor (0049). */
export default async function MensajesPage() {
  await requireAdmin();
  const supabase = await createClient();
  const { data: tpl } = await supabase
    .from("message_templates")
    .select("subject, body, updated_at, updated_by_user:users!message_templates_updated_by_fkey(full_name)")
    .eq("key", "discard_email")
    .maybeSingle();
  // El interruptor va aparte: sin la columna (falta 33_*.sql) la página sigue mostrando el texto.
  const { data: sw, error: swError } = await supabase.from("message_templates").select("enabled").eq("key", "discard_email").maybeSingle();
  const status = emailStatus();

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title="Mensajes"
        subtitle="Textos que se le mandan al candidato por correo"
        actions={
          <ButtonLink href="/configuracion" variant="ghost">
            Volver a Configuración
          </ButtonLink>
        }
      />
      {!status.configured && <p className="mb-4 rounded-lg bg-amber-soft px-3 py-2 text-sm text-amber">El correo todavía no sale: {status.detail}.</p>}
      <Card
        title="Correo de descarte"
        subtitle={
          tpl?.updated_by_user?.full_name
            ? `Último cambio: ${tpl.updated_by_user.full_name}, ${fmtDateTime(tpl.updated_at)}`
            : "Si está prendido, sale al descartar desde la ficha con la casilla “Avisar por correo” marcada. Es correo, no plantilla de WhatsApp."
        }
      >
        {tpl && <DiscardSwitch enabled={sw?.enabled === true} available={!swError} />}
        {tpl ? (
          <DiscardTemplateForm subject={tpl.subject} body={tpl.body} />
        ) : (
          <p className="text-sm text-danger">Falta el mensaje en la base: corre supabase/manual/29_respuestas_outlook_correo_descarte.sql.</p>
        )}
      </Card>
    </div>
  );
}
