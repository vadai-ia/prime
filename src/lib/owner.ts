/** Valor del filtro "sin responsable" en la URL (Tablero, Entrevistas y Candidatos). */
export const NO_OWNER = "sin-asignar";

/** ¿La postulación entra en el filtro por responsable (0037)? `NO_OWNER` = las que nadie lleva. */
export function ownedBy(row: { assigned_recruiter_id: string | null }, recruiterParam: string): boolean {
  return recruiterParam === NO_OWNER ? row.assigned_recruiter_id === null : row.assigned_recruiter_id === recruiterParam;
}
