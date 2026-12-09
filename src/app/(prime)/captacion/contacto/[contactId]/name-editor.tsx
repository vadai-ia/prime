"use client";

import { useActionState, useState } from "react";
import { Pencil } from "lucide-react";
import { renameSocialContact, type ContactNameState } from "@/actions/social";
import { inputClass } from "@/components/ui/form";
import { Button } from "@/components/ui/button";

/** Título de la conversación con lápiz para corregir el nombre del contacto (se guarda en Whaapy). */
export function ContactNameEditor({ contactId, name }: { contactId: string; name: string | null }) {
  const [editing, setEditing] = useState(false);
  const [state, action, pending] = useActionState(async (prev: ContactNameState, formData: FormData) => {
    const r = await renameSocialContact(prev, formData);
    if (r?.ok) setEditing(false);
    return r;
  }, undefined);

  if (!editing) {
    return (
      <span className="inline-flex items-center gap-2">
        {name?.trim() || "Sin nombre"}
        <button type="button" onClick={() => setEditing(true)} title="Editar nombre" aria-label="Editar nombre" className="rounded-md p-1 text-ink-muted transition hover:bg-canvas hover:text-forest">
          <Pencil className="size-4" aria-hidden />
        </button>
      </span>
    );
  }

  return (
    <form action={action} className="flex flex-wrap items-center gap-2 text-base font-normal">
      <input type="hidden" name="contact_id" value={contactId} />
      <input name="name" defaultValue={name ?? ""} required maxLength={120} autoFocus aria-label="Nombre del contacto" className={`${inputClass} w-72 max-w-full`} />
      <Button type="submit" disabled={pending} className="px-3 py-1.5 text-sm">
        {pending ? "Guardando…" : "Guardar"}
      </Button>
      <Button type="button" variant="secondary" disabled={pending} onClick={() => setEditing(false)} className="px-3 py-1.5 text-sm">
        Cancelar
      </Button>
      {state?.error && (
        <p role="alert" className="w-full text-xs text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}
