-- 0051 · Estado general de la IA de Whaapy (22 dic 2026)
--
-- Si la IA de Whaapy está apagada para todo el negocio, encenderla en una conversación no sirve. Whaapy no
-- documenta cómo leer ese estado general (solo cambiarlo, POST /agent/v1/toggle), así que se guarda aquí lo
-- último que un admin puso en Configuración → Integraciones.
--
-- enabled: true encendida, false apagada, null sin definir (nadie la ha puesto desde Prime). Con null la
-- ficha se comporta como antes. Staff la lee (la ficha deshabilita el botón); solo un admin la cambia.

create table public.app_switches (
  key         text primary key check (key in ('whaapy_ai')),
  enabled     boolean,
  updated_by  uuid references public.users (id) on delete set null,
  updated_at  timestamptz not null default now()
);

alter table public.app_switches enable row level security;

create policy app_switches_select_staff on public.app_switches for select to authenticated
  using ((select app.is_staff()));

create policy app_switches_update_admin on public.app_switches for update to authenticated
  using ((select app.is_admin())) with check ((select app.is_admin()));

insert into public.app_switches (key) values ('whaapy_ai')
on conflict (key) do nothing;
