-- 0042 · Campana en tiempo real (8 dic 2026)
--
-- La campana escucha los cambios de public.notifications con Supabase Realtime: un aviso nuevo (o el de
-- WhatsApp que se actualiza) aparece sin recargar. Realtime respeta RLS (notifications_select_own): cada
-- usuario solo recibe los suyos. Si la publicación no existe (base local sin Realtime), no hace nada.

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;
