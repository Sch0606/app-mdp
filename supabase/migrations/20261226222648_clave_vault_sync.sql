-- Uniquement depuis la transaction du vérificateur, après validation ECDSA.
-- Le propriétaire est nécessaire pour le déclencheur realtime.send existant.
-- Aucun droit de table, changement de rôle ou paramètre de propriétaire client.
create function clave_internal.sync_vault(
  p_project uuid, p_vault uuid, p_nonce uuid, p_actor uuid, p_observed jsonb,
  p_operation text, p_base bigint, p_next bigint, p_epoch bigint, p_digest bytea, p_document bytea
) returns table (revision text, digest text, document bytea, conflict boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  account uuid := auth.uid();
  sid uuid := (auth.jwt()->>'session_id')::uuid;
  h clave_internal.device_heads;
  d clave_internal.devices;
  current_revision bigint;
  current_document bytea;
begin
  perform clave_internal.lock_session();
  -- Même ordre que lock_challenge, y compris si la première ligne reste à créer.
  select * into strict h from clave_internal.device_heads
    where owner_id = account and vault_id = p_vault and project_id = p_project for update;
  perform 1 from clave_internal.device_challenges
    where owner_id = account and vault_id = p_vault and session_id = sid
      and nonce = p_nonce and deadline > clock_timestamp() for update;
  if not found then raise exception 'Défi refusé'; end if;
  select * into strict d from clave_internal.devices
    where owner_id = account and vault_id = p_vault and device_id = p_actor
      and authorized_at is not null and revoked_at is null and device_role in ('Admin','Member')
      and first_epoch <= h.epoch for share;
  if (p_observed->>'seq')::bigint is distinct from h.seq
    or (p_observed->>'head_hash')::bytea is distinct from h.head_hash
    or (p_observed->>'epoch')::bigint is distinct from h.epoch
    or (p_observed->>'signing')::bytea is distinct from d.signing
    or p_observed->>'device_role' is distinct from d.device_role
    or p_epoch is distinct from h.epoch + (p_operation = 'rotate')::int
    or (p_operation = 'rotate' and d.device_role <> 'Admin')
  then raise exception 'Autorisation périmée'; end if;

  select v.revision, v.ciphertext into current_revision, current_document
    from public.clave_vaults v where v.owner_id = account for update;
  if current_revision is not null and (
    octet_length(current_document) not between 81 and 4194304 or
    substring(current_document from 1 for 20) <> '\x434c5336'::bytea || int8send(h.epoch) || int8send(current_revision))
  then raise exception 'Document incompatible'; end if;
  conflict := false;
  if p_operation in ('publish','rotate') then
    if p_base is null or p_base < 0 or p_next is distinct from p_base + 1
      or p_document is null or octet_length(p_document) not between 81 and 4194304
      or sha256(p_document) is distinct from p_digest
      or substring(p_document from 1 for 20) <> '\x434c5336'::bytea || int8send(p_epoch) || int8send(p_next)
      or (p_operation = 'rotate' and p_base = 0)
    then raise exception 'Publication invalide'; end if;
    if coalesce(current_revision,0) <> p_base then
      conflict := true;
    elsif current_revision is null then
      insert into public.clave_vaults(owner_id,revision,ciphertext) values (account,p_next,p_document);
    else
      update public.clave_vaults v set revision = p_next, ciphertext = p_document
        where v.owner_id = account and v.revision = p_base;
      if not found then raise exception 'Révision modifiée'; end if;
    end if;
    if not conflict then
      revision := p_next::text;
      digest := encode(p_digest,'hex');
    end if;
  elsif p_operation = 'pull' and p_base is null and p_next is null and p_document is null and p_digest is null then
    revision := coalesce(current_revision,0)::text;
    document := current_document;
    digest := encode(sha256(document),'hex');
  else raise exception 'Opération inconnue';
  end if;
  -- En rotation, complete_challenge consomme le même défi avec Revoke.
  -- La contrainte différée interdit de valider le chiffré seul.
  if p_operation = 'rotate' and not conflict then
    return next;
    return;
  end if;
  delete from clave_internal.device_challenges
    where owner_id = account and vault_id = p_vault and session_id = sid
      and nonce = p_nonce and deadline > clock_timestamp();
  if not found or clave_internal.session_active() is not true then raise exception 'Défi expiré'; end if;
  return next;
end $$;
revoke all on function clave_internal.sync_vault(uuid,uuid,uuid,uuid,jsonb,text,bigint,bigint,bigint,bytea,bytea)
  from public,anon,authenticated,service_role,clave_registry_writer;
grant execute on function clave_internal.sync_vault(uuid,uuid,uuid,uuid,jsonb,text,bigint,bigint,bigint,bytea,bytea)
  to clave_verifier;

-- Une rotation isolée supprimerait les seules enveloppes ouvrant le document.
-- Refuser cette transition tant qu’elle ne transporte pas aussi le nouveau chiffré.
create function clave_internal.guard_vault_epoch()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.epoch <> old.epoch and exists (
    select from public.clave_vaults where owner_id = old.owner_id
      and substring(ciphertext from 1 for 12) is distinct from '\x434c5336'::bytea || int8send(new.epoch)
  ) then raise exception 'Rechiffrement requis'; end if;
  return new;
end $$;
revoke all on function clave_internal.guard_vault_epoch()
  from public,anon,authenticated,service_role,clave_registry_writer,clave_verifier;
create trigger clave_vault_epoch before update of epoch on clave_internal.device_heads
  for each row execute function clave_internal.guard_vault_epoch();

create function clave_internal.guard_document_epoch()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select from clave_internal.device_heads h where h.owner_id = new.owner_id
      and substring(new.ciphertext from 1 for 20) = '\x434c5336'::bytea || int8send(h.epoch) || int8send(new.revision)
  ) then raise exception 'Génération non confirmée'; end if;
  return null;
end $$;
revoke all on function clave_internal.guard_document_epoch()
  from public,anon,authenticated,service_role,clave_registry_writer,clave_verifier;
create constraint trigger clave_document_epoch after insert or update on public.clave_vaults
  deferrable initially deferred for each row execute function clave_internal.guard_document_epoch();
