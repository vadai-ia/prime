-- 0048 · Filtros guardados (16 dic 2026)
--
-- Pedido del usuario: en Vacantes, guardar combinaciones de filtros con un nombre; cada quien ve solo los
-- suyos. Se guarda la parte de la URL con los filtros (`query`, sin "?"); la página la valida al abrirla
-- igual que si se tecleara, así que un filtro guardado nunca deja ver más de lo que RLS permite.
--
--   saved_filters  filtros de una página (`page`) de un usuario. Solo los lee y cambia su dueño.
--   Por ahora page = 'perfiles' (Vacantes); 'candidatos' queda permitido para usar lo mismo ahí.

create table public.saved_filters (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references public.users (id) on delete cascade,
  page       text not null check (page in ('perfiles', 'candidatos')),
  name       text not null check (length(btrim(name)) between 1 and 60),
  query      text not null default '' check (length(query) <= 1000),
  created_at timestamptz not null default now(),
  constraint saved_filters_user_page_name_key unique (user_id, page, name)
);

alter table public.saved_filters enable row level security;

-- Cada quien los suyos; nadie (ni el admin) lee los de otro.
create policy saved_filters_all_own on public.saved_filters for all to authenticated
  using (user_id = (select auth.uid()) and (select app.is_staff()))
  with check (user_id = (select auth.uid()) and (select app.is_staff()));
