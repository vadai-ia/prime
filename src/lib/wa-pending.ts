/**
 * ¿El candidato escribió y nadie le ha contestado? Su último mensaje es más nuevo que el último que se le
 * envió (la respuesta del bot también cuenta). Es la misma regla que v_notifications.wa_pending (0047).
 */
export function waAwaitingReply(conv: { last_inbound_at: string | null; last_outbound_at: string | null } | null | undefined): boolean {
  if (!conv?.last_inbound_at) return false;
  return !conv.last_outbound_at || new Date(conv.last_inbound_at) > new Date(conv.last_outbound_at);
}
