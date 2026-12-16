/** En avisos de WhatsApp: si el candidato sigue esperando respuesta (lo decide la base, 0047). */
export function ReplyStatus({ pending }: { pending: boolean | null }) {
  if (pending === null) return null;
  return pending ? (
    <span className="mt-1 inline-block rounded-full bg-amber-soft px-2 py-0.5 text-[11px] font-medium text-amber">Pendiente de responder</span>
  ) : (
    <span className="mt-1 inline-block rounded-full bg-mint px-2 py-0.5 text-[11px] font-medium text-forest">Respondido</span>
  );
}
