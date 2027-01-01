-- Les changements de rôle sont des événements signés du registre.
-- Les anciennes fonctions conservent leurs propriétaires et leurs privilèges.
alter table clave_internal.devices add column last_sync timestamptz;
alter table clave_internal.device_entries drop constraint device_entries_action_check,
  add constraint device_entries_action_check check
  (action in ('Create','Request','Grant','Refuse','Rename','Revoke','Promote','Demote'));

create or replace function clave_internal.sync_vault(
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
  if not conflict and p_operation in ('pull','publish') then
    update clave_internal.devices set last_sync = clock_timestamp()
      where owner_id = account and vault_id = p_vault and device_id = p_actor;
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

grant clave_registry_writer to current_user;
grant create on schema clave_internal to clave_registry_writer;
set role clave_registry_writer;

create or replace function clave_internal.registry_append(
  p_project uuid, p_vault uuid, p_actor uuid, p_next bytea, p_entry jsonb, p_batch jsonb
) returns bigint language plpgsql security definer set search_path = ''
as $$
declare
  h clave_internal.device_heads;
  d clave_internal.devices;
  req clave_internal.device_requests;
  c jsonb := p_entry->'change';
  act jsonb := c->'action';
  kind text;
  data jsonb;
  profile jsonb;
  identity_data jsonb;
  target uuid;
  requested text;
  signed_time bigint;
  epoch_next bigint;
  n bigint;
  at_server timestamptz;
  recipients uuid[];
  item jsonb;
  ix integer := 0;
  new_kem bytea;
  new_nonce bytea;
  new_ciphertext bytea;
begin
  select * into h from clave_internal.device_heads
    where owner_id = clave_internal.account_id() and project_id = p_project and vault_id = p_vault
    for update;
  if not found or p_actor is null or octet_length(p_next) is distinct from 32 then
    raise exception 'Accès refusé';
  end if;
  -- Évaluer l’expiration après l’attente du verrou.
  at_server := clock_timestamp();
  if not clave_internal.device_fields(p_entry, array['change','signature','batch'])
    or octet_length(p_entry::text) > 16384
    or not clave_internal.device_fields(c, array['actor','parent','action','at','epoch'])
    or not clave_internal.device_fields(c->'parent', array['number','hash'])
    or jsonb_typeof(act) is distinct from 'object'
    or jsonb_typeof(c->'at') is distinct from 'number'
    or jsonb_typeof(c->'epoch') is distinct from 'number'
    or jsonb_typeof(c#>'{parent,number}') is distinct from 'number'
    or encode(clave_internal.device_bytes(c->'actor',16),'hex')::uuid <> p_actor
  then raise exception 'Entrée incorrecte'; end if;
  perform clave_internal.device_bytes(p_entry->'signature',64);
  select key into strict kind from jsonb_object_keys(act) as keys(key);
  data := act->kind;
  signed_time := (c->>'at')::bigint;
  epoch_next := (c->>'epoch')::bigint;
  n := h.seq + 1;
  if kind not in ('Request','Grant','Refuse','Rename','Revoke','Promote','Demote')
    or (c#>>'{parent,number}')::bigint <> h.seq
    or clave_internal.device_bytes(c#>'{parent,hash}',32) <> h.head_hash
    or epoch_next <> h.epoch + (kind = 'Revoke')::int
    or signed_time > floor(extract(epoch from at_server))
    or signed_time + 300 <= floor(extract(epoch from at_server))
    or not exists (select from clave_internal.device_entries e
      where e.owner_id = h.owner_id and e.vault_id = p_vault and e.seq = h.seq
        and e.head_hash = h.head_hash and e.epoch = h.epoch and e.signed_at <= signed_time)
  then raise exception 'Transition périmée ou inconnue'; end if;

  select * into d from clave_internal.devices
    where owner_id = h.owner_id and vault_id = p_vault and device_id = p_actor;
  if kind = 'Request' then
    if d.revoked_at is not null or d.authorized_at is not null then raise exception 'Identité indisponible'; end if;
    profile := data->'profile';
    identity_data := profile->'identity';
    requested := profile->>'role';
    if not clave_internal.device_fields(data, array['profile','nonce'])
      or not clave_internal.device_fields(profile, array['identity','name','platform','role'])
      or not clave_internal.device_fields(identity_data, array['id','signing','receiving'])
      or encode(clave_internal.device_bytes(identity_data->'id',16),'hex')::uuid <> p_actor
      or jsonb_typeof(profile->'name') is distinct from 'string'
      or requested is null or requested not in ('Member','Admin')
    then raise exception 'Profil incorrect'; end if;
    -- Une nouvelle demande après expiration ou refus conserve les deux clés.
    update clave_internal.device_requests set decision = 'Expired'
      where owner_id = h.owner_id and vault_id = p_vault and candidate = p_actor
        and decision is null and expires_at <= to_timestamp(signed_time);
    insert into clave_internal.devices as old
      (owner_id, vault_id, device_id, signing, receiving, display_name, platform)
      values (h.owner_id, p_vault, p_actor, clave_internal.device_bytes(identity_data->'signing',65),
        clave_internal.device_bytes(identity_data->'receiving',1184), profile->>'name', profile->>'platform')
      on conflict (owner_id, vault_id, device_id) do update
        set display_name = excluded.display_name, platform = excluded.platform
        where old.signing = excluded.signing and old.receiving = excluded.receiving
          and old.authorized_at is null and old.revoked_at is null;
    if not found then raise exception 'Identité remplacée'; end if;
  elsif d.device_role is null or d.revoked_at is not null
    or (kind <> 'Rename' and d.device_role <> 'Admin') then
    raise exception 'Autorisation absente';
  end if;

  if kind in ('Grant','Revoke') then
    perform clave_internal.device_bytes(p_entry->'batch',32);
    if jsonb_typeof(p_batch) is distinct from 'array' or jsonb_array_length(p_batch) not between 1 and 64
      or octet_length(p_batch::text) > 524288
    then raise exception 'Lot manquant ou trop grand'; end if;
  elsif p_entry->'batch' is distinct from 'null'::jsonb or p_batch is not null then
    raise exception 'Lot inattendu';
  end if;

  insert into clave_internal.device_entries
    (owner_id,vault_id,seq,head_hash,actor,action,epoch,signed_at,entry)
    values (h.owner_id,p_vault,n,p_next,p_actor,kind,epoch_next,signed_time,p_entry);
  case kind
    when 'Request' then
      insert into clave_internal.device_requests
        (owner_id,vault_id,nonce,candidate,requested_role,request_seq,created_at,expires_at)
        values (h.owner_id,p_vault,clave_internal.device_bytes(data->'nonce',32),p_actor,
          requested,n,to_timestamp(signed_time),to_timestamp(signed_time) + interval '300 seconds');
    when 'Grant','Refuse' then
      if kind = 'Grant' then
        if not clave_internal.device_fields(data, array['candidate','challenge','response','signature'])
        then raise exception 'Preuve incorrecte'; end if;
        perform clave_internal.device_bytes(data->'challenge',32),
          clave_internal.device_bytes(data->'response',32), clave_internal.device_bytes(data->'signature',64);
        target := encode(clave_internal.device_bytes(data->'candidate',16),'hex')::uuid;
      else
        target := encode(clave_internal.device_bytes(data,16),'hex')::uuid;
      end if;
      update clave_internal.device_requests set decision = kind, decision_seq = n
        where owner_id = h.owner_id and vault_id = p_vault and candidate = target
          and decision is null and expires_at > clock_timestamp()
        returning * into req;
      if not found then raise exception 'Demande absente ou expirée'; end if;
      if kind = 'Grant' then
        update clave_internal.devices set authorized_at = at_server,
          device_role = req.requested_role, first_epoch = epoch_next
          where owner_id = h.owner_id and vault_id = p_vault and device_id = target
            and authorized_at is null and revoked_at is null;
        if not found then raise exception 'Appareil indisponible'; end if;
      end if;
    when 'Promote','Demote' then
      target := encode(clave_internal.device_bytes(data,16),'hex')::uuid;
      if target = p_actor or (clave_internal.claims()->>'aal') is distinct from 'aal2'
      then raise exception 'Modification de rôle refusée'; end if;
      update clave_internal.devices set device_role = case kind when 'Promote' then 'Admin' else 'Member' end
        where owner_id = h.owner_id and vault_id = p_vault and device_id = target
          and device_role = case kind when 'Promote' then 'Member' else 'Admin' end
          and revoked_at is null and last_sync is not null;
      if not found then raise exception 'Ordinateur indisponible'; end if;
    when 'Rename' then
      if jsonb_typeof(data) <> 'string' then raise exception 'Nom incorrect'; end if;
      update clave_internal.devices set display_name = data #>> '{}'
        where owner_id = h.owner_id and vault_id = p_vault and device_id = p_actor;
    when 'Revoke' then
      target := encode(clave_internal.device_bytes(data,16),'hex')::uuid;
      update clave_internal.devices set revoked_at = at_server, device_role = null
        where owner_id = h.owner_id and vault_id = p_vault and device_id = target
          and device_id <> p_actor and device_role is not null and revoked_at is null;
      if not found then raise exception 'Révocation refusée'; end if;
      update clave_internal.device_requests set decision = 'Revoke', decision_seq = n
        where owner_id = h.owner_id and vault_id = p_vault and decision is null;
  end case;

  if kind in ('Grant','Revoke') then
    select array_agg(device_id order by device_id) into recipients from clave_internal.devices
      where owner_id = h.owner_id and vault_id = p_vault and device_role is not null;
    if cardinality(recipients) is distinct from jsonb_array_length(p_batch)
    then raise exception 'Lot incomplet'; end if;
    for item in select value from jsonb_array_elements(p_batch) loop
      ix := ix + 1;
      if jsonb_array_length(item) <> 2
        or encode(clave_internal.device_bytes(item->0,16),'hex')::uuid <> recipients[ix]
        or not clave_internal.device_fields(item->1, array['kem','nonce','ciphertext'])
      then raise exception 'Destinataire ou enveloppe incorrects'; end if;
      new_kem := clave_internal.device_bytes(item#>'{1,kem}',1088);
      new_nonce := clave_internal.device_bytes(item#>'{1,nonce}',12);
      new_ciphertext := clave_internal.device_bytes(item#>'{1,ciphertext}',48);
      if kind = 'Grant' and recipients[ix] = target then
        insert into clave_internal.device_envelopes
          (owner_id,vault_id,recipient,distribution_seq,kem,nonce,ciphertext)
          values (h.owner_id,p_vault,target,n,new_kem,new_nonce,new_ciphertext);
      else
        update clave_internal.device_envelopes
          set distribution_seq = n, kem = new_kem, nonce = new_nonce, ciphertext = new_ciphertext
          where owner_id = h.owner_id and vault_id = p_vault and recipient = recipients[ix]
            and distribution_seq = h.distribution_seq;
        if not found then raise exception 'Enveloppe précédente absente ou périmée'; end if;
      end if;
    end loop;
    if kind = 'Revoke' then
      -- Après écriture du lot complet des survivants. La clé primaire borne
      -- cette suppression à une ligne. La politique exige la révocation.
      delete from clave_internal.device_envelopes
        where owner_id = h.owner_id and vault_id = p_vault and recipient = target
          and distribution_seq = h.distribution_seq;
      if not found then raise exception 'Enveloppe à révoquer absente ou périmée'; end if;
    end if;
    if exists (
      select from clave_internal.device_envelopes
        where owner_id = h.owner_id and vault_id = p_vault and distribution_seq <> n
    ) then raise exception 'Enveloppe résiduelle inattendue'; end if;
    h.distribution_seq := n;
  end if;
  update clave_internal.devices set last_seen = at_server
    where owner_id = h.owner_id and vault_id = p_vault and device_id = p_actor;
  update clave_internal.device_heads set seq = n, head_hash = p_next, epoch = epoch_next,
      distribution_seq = h.distribution_seq
    where owner_id = h.owner_id and vault_id = p_vault and seq = h.seq and head_hash = h.head_hash;
  if not found then raise exception 'Tête modifiée'; end if;
  return n;
end $$;

create or replace function clave_internal.complete_challenge(
  p_project uuid,p_vault uuid,p_token uuid,p_actor uuid,p_candidate uuid,p_observed jsonb,
  p_operation text,p_next bytea,p_entry jsonb,p_batch jsonb
) returns bigint language plpgsql security definer set search_path = ''
as $$
declare
  number bigint;
  consumed uuid;
begin
  perform clave_internal.lock_challenge(p_project,p_vault,p_token,p_actor,p_candidate,p_observed);
  number := (p_observed->>'seq')::bigint;
  if p_operation = 'append' then
    if p_entry is null or p_next is null or p_candidate is distinct from
      (case when p_entry#>'{change,action}' ? 'Grant' then
        encode(clave_internal.device_bytes(p_entry#>'{change,action,Grant,candidate}',16),'hex')::uuid end)
    then raise exception 'Opération incohérente'; end if;
    number := clave_internal.registry_append(p_project,p_vault,p_actor,p_next,p_entry,p_batch);
    if number is distinct from (p_observed->>'seq')::bigint + 1 then raise exception 'Transition refusée'; end if;
  elsif p_operation in ('history','batch','activity','points','point') then
    if p_next is not null or p_entry is not null or p_batch is not null or p_candidate is not null
      or p_observed->>'device_role' is null
      or (p_operation in ('points','point') and p_observed->>'device_role' <> 'Admin')
    then raise exception 'Lecture refusée'; end if;
  else
    raise exception 'Opération inconnue';
  end if;
  -- Une erreur ou zéro ligne annule aussi les changements du registre.
  if clave_internal.session_active() is not true then raise exception 'Session refusée'; end if;
  delete from clave_internal.device_challenges c
    where c.owner_id = clave_internal.account_id() and c.vault_id = p_vault
      and c.session_id = (clave_internal.claims()->>'session_id')::uuid and c.nonce = p_token
      and c.deadline > clock_timestamp() returning c.nonce into strict consumed;
  return number;
end $$;

create function clave_internal.device_activity(p_project uuid,p_vault uuid,p_actor uuid,p_head bytea)
returns table (device uuid, synced bigint)
language sql security definer set search_path = ''
as $$
  select d.device_id, floor(extract(epoch from d.last_sync))::bigint
    from clave_internal.device_heads h join clave_internal.devices d using (owner_id,vault_id)
    where h.owner_id = clave_internal.account_id() and h.project_id = p_project
      and h.vault_id = p_vault and h.head_hash = p_head and d.device_role is not null
      and d.revoked_at is null and clave_internal.session_active() is true
      and exists (select from clave_internal.devices a where a.owner_id=h.owner_id
        and a.vault_id=h.vault_id and a.device_id=p_actor and a.device_role is not null
        and a.revoked_at is null)
$$;
revoke all on function clave_internal.device_activity(uuid,uuid,uuid,bytea)
  from public,anon,authenticated,service_role;
grant execute on function clave_internal.device_activity(uuid,uuid,uuid,bytea) to clave_verifier;

reset role;
revoke create on schema clave_internal from clave_registry_writer;
revoke clave_registry_writer from current_user;
