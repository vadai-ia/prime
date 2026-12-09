"use client";

import { useEffect, useRef, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

/**
 * Buscador en vivo: al dejar de escribir (300 ms) pone `q` en la URL, conserva los demás filtros y la
 * página se vuelve a pintar con la búsqueda. Va dentro del formulario GET de filtros con name="q", así
 * que Enter y el botón de filtrar siguen funcionando igual (y sin JavaScript).
 */
export function LiveSearch({ defaultValue, placeholder, className, ariaLabel }: { defaultValue?: string; placeholder?: string; className?: string; ariaLabel?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  function onChange(value: string) {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const params = new URLSearchParams(window.location.search);
      const q = value.trim();
      if ((params.get("q") ?? "") === q) return;
      if (q) params.set("q", q);
      else params.delete("q");
      const query = params.toString();
      startTransition(() => router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false }));
    }, 300);
  }

  return (
    <span className="relative inline-block">
      <input
        type="search"
        name="q"
        defaultValue={defaultValue}
        placeholder={placeholder}
        aria-label={ariaLabel}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        className={`${className ?? ""} pr-8`}
      />
      {pending && <Loader2 className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 animate-spin text-ink-muted" aria-label="Buscando" />}
    </span>
  );
}
