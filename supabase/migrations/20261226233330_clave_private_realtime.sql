-- Le déclencheur AFTER de 20261220193234 reste unique. L’insertion
-- dans realtime.messages participe à la transaction de publication.
create or replace function clave_internal.notify_vault_change()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.revision <= old.revision then
    return new;
  end if;
  perform realtime.send(jsonb_build_object('revision', new.revision::text),
    'vault_changed', 'clave:' || new.owner_id::text, true);
  return new;
end $$;

-- Une tête par propriétaire, même avant le premier document. Ne donner
-- aucun accès direct au registre ni à auth.sessions. Le JWT Supabase ne
-- lie pas session_id à une identité d’appareil du registre.
create function clave_internal.owns_realtime_channel()
returns boolean language sql volatile security definer set search_path = ''
as $$
  select auth.uid() is not null
    and realtime.topic() = 'clave:' || auth.uid()::text
    and clave_internal.session_active() is true
    and exists (select from clave_internal.device_heads h where h.owner_id = auth.uid())
$$;
revoke all on function clave_internal.owns_realtime_channel()
  from public, anon, authenticated, service_role, clave_registry_writer, clave_verifier;
grant execute on function clave_internal.owns_realtime_channel() to authenticated;

-- Conserver la frontière existante pour anon sans lui donner EXECUTE.
-- Ce contrôle supplémentaire ne peut accorder aucun droit de réception.
create policy clave_registered_session on realtime.messages as restrictive
  for select to authenticated using (
    topic not like 'clave:%' or (select clave_internal.owns_realtime_channel())
  );
