"use client";

import { useActionState, useEffect, useRef } from "react";
import { createSocialPhrase, deleteSocialPhrase, startGenericTagging } from "@/actions/social";
import { Button } from "@/components/ui/button";
import { inputClass, labelClass } from "@/components/ui/form";

type ProfileOption = { id: string; label: string };

/** Asociar frase a vacante: el texto del mensaje con el que llegan de un anuncio. */
export function PhraseForm({ profiles }: { profiles: ProfileOption[] }) {
  const [state, action, pending] = useActionState(createSocialPhrase, undefined);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) form.current?.reset();
  }, [state]);

  return (
    <form ref={form} action={action} className="grid gap-3 rounded-card border border-line bg-surface p-4 md:grid-cols-[1fr_16rem_auto] md:items-end">
      <label className={labelClass}>
        Frase del mensaje inicial
        <input name="phrase" required minLength={3} maxLength={300} placeholder="Ej. me interesa la vacante Retención" className={inputClass} />
      </label>
      <label className={labelClass}>
        Vacante
        <select name="profile_id" required defaultValue="" className={inputClass}>
          <option value="" disabled>
            Elige…
          </option>
          {profiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <Button type="submit" disabled={pending}>
        {pending ? "Guardando…" : "Asociar"}
      </Button>
      {(state?.error || state?.message) && <p className={`text-sm md:col-span-3 ${state.error ? "text-danger" : "text-forest"}`}>{state.error ?? state.message}</p>}
    </form>
  );
}

export function DeletePhraseButton({ id, phrase }: { id: string; phrase: string }) {
  const [state, action, pending] = useActionState(deleteSocialPhrase, undefined);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!confirm(`¿Quitar la frase "${phrase}"? Los contactos que ya entraron no cambian.`)) e.preventDefault();
      }}
      className="inline-flex flex-col items-end gap-1"
    >
      <input type="hidden" name="id" value={id} />
      <button type="submit" disabled={pending} className="rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink transition hover:bg-canvas disabled:opacity-60">
        {pending ? "Quitando…" : "Quitar"}
      </button>
      {state?.error && <span className="text-xs text-danger">{state.error}</span>}
    </form>
  );
}

/**
 * Manda con el filtro la pestaña que está abierta (Tabs la guarda en ?tab= al cambiarla). Se escribe
 * directo en el campo al enviar: un setState no alcanza a llegar antes de que el navegador arme el GET.
 */
export function TabField({ fallback }: { fallback: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = ref.current;
    const form = input?.form;
    if (!input || !form) return;
    const sync = () => {
      input.value = new URL(window.location.href).searchParams.get("tab") ?? fallback;
    };
    form.addEventListener("submit", sync, { capture: true });
    return () => form.removeEventListener("submit", sync, { capture: true });
  }, [fallback]);
  return <input ref={ref} type="hidden" name="tab" defaultValue={fallback} />;
}

/** Revisa en Whaapy el mensaje inicial de los contactos que ya llegaron y marca los genéricos con sin_vacante. */
export function GenericTagButton({ tag }: { tag: string }) {
  const [state, action, pending] = useActionState(startGenericTagging, undefined);
  return (
    <form action={action} className="inline-flex flex-col items-end gap-1">
      <button
        type="submit"
        disabled={pending}
        title={`Lee el primer mensaje de cada contacto en Whaapy y pone el tag "${tag}" a los que llegaron con un mensaje genérico, sin vacante`}
        className="rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium text-ink transition hover:bg-canvas disabled:opacity-60"
      >
        {pending ? "Iniciando…" : `Marcar los que llegaron sin vacante`}
      </button>
      {(state?.error || state?.message) && <span className={`max-w-sm text-right text-xs ${state.error ? "text-danger" : "text-forest"}`}>{state.error ?? state.message}</span>}
    </form>
  );
}
