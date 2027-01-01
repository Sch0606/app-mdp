-- Les clients lisent via la passerelle signée (session renforcée et appareil actif).
-- Même un éventuel futur GRANT ne doit pas rétablir la lecture REST.
revoke select on public.clave_vaults from public, anon, authenticated;
drop policy clave_read_own_vault on public.clave_vaults;
create policy clave_no_direct_read on public.clave_vaults as restrictive
  for select to anon,authenticated using (false);
