-- À appliquer en une seule transaction. Aucune écriture depuis l’application
-- avant validation du protocole E2EE, des appareils et des conflits de révision.
create table public.clave_vaults (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  revision bigint not null check (revision > 0),
  ciphertext bytea not null check (octet_length(ciphertext) > 0)
);

alter table public.clave_vaults enable row level security;
alter table public.clave_vaults force row level security;
revoke all on public.clave_vaults from public, anon, authenticated, service_role;
grant select on public.clave_vaults to authenticated;

create policy clave_read_own_vault on public.clave_vaults
  for select to authenticated
  using (
    owner_id = (select auth.uid())
    and (select auth.jwt() ->> 'is_anonymous') = 'false'
  );

-- Une notification privée sans copie de la ligne ni de son chiffré.
-- Ne pas ajouter la table à la publication Postgres Changes.
create schema clave_internal;
revoke all on schema clave_internal from public, anon, authenticated, service_role;

create function clave_internal.notify_vault_change()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  perform realtime.send('{}'::jsonb, 'vault_changed', 'clave:' || new.owner_id::text, true);
  return new;
end;
$$;
revoke all on function clave_internal.notify_vault_change()
  from public, anon, authenticated, service_role;

create trigger clave_vault_changed
  after insert or update on public.clave_vaults
  for each row execute function clave_internal.notify_vault_change();

create policy clave_receive_own_changes on realtime.messages
  for select to authenticated
  using (
    extension = 'broadcast'
    and topic = (select realtime.topic())
    and (select realtime.topic()) = 'clave:' || (select auth.uid())::text
    and (select auth.jwt() ->> 'is_anonymous') = 'false'
  );
