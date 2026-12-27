-- Proposition 3.3B hors des migrations automatiques. Ne pas exécuter en plus
-- de clave_device_transactions. Remplacement à examiner en une transaction.
-- Le rôle de vérification est réservé au service ayant authentifié la session
-- et les preuves. Aucun booléen de validation, aucune clé de service en entrée.
-- Une approbation ne supprime aucune enveloppe. Conserver les identifiants
-- et limiter la mise à jour aux données chiffrées et à leur numéro de lot.
grant update (distribution_seq,kem,nonce,ciphertext)
  on clave_internal.device_envelopes to clave_registry_writer;

-- Cette barrière s’ajoute à registry_account. Même une suppression mal
-- filtrée par l’écrivain ne doit pas atteindre un appareil encore actif.
create policy envelope_delete_revoked_only on clave_internal.device_envelopes
  as restrictive for delete to clave_registry_writer
  using (exists (
    select from clave_internal.devices d
    where d.owner_id = device_envelopes.owner_id and d.vault_id = device_envelopes.vault_id
      and d.device_id = device_envelopes.recipient
      and d.revoked_at is not null and d.device_role is null
  ));

grant clave_registry_writer to current_user with inherit false, set true;
grant create on schema clave_internal to clave_registry_writer;
set local role clave_registry_writer;
alter default privileges revoke execute on functions from public;

-- Les tableaux d’octets sont ceux des structures serde v1. Aucun passage
-- par un objet libre { statut, rôle, signature_valide } fourni par une vue.
create function clave_internal.device_bytes(value jsonb, size integer)
returns bytea language plpgsql immutable security invoker set search_path = ''
as $$
declare
  result bytea;
begin
  if jsonb_typeof(value) is distinct from 'array' or jsonb_array_length(value) <> size then
    raise exception 'Longueur incorrecte';
  end if;
  select decode(string_agg(lpad(to_hex(b::text::integer), 2, '0'), '' order by i), 'hex')
    into result from jsonb_array_elements(value) with ordinality as a(b,i)
    where jsonb_typeof(b) = 'number' and b::text ~ '^[0-9]{1,3}$' and b::integer between 0 and 255;
  if octet_length(result) is distinct from size then raise exception 'Octet incorrect'; end if;
  return result;
end $$;

create function clave_internal.device_fields(value jsonb, fields text[])
returns boolean language sql immutable security invoker set search_path = ''
as $$
  select coalesce(jsonb_typeof(value) = 'object' and value ?& fields and value - fields = '{}', false)
$$;

-- Usage interne au vérificateur pour reconstruire les identités et la chaîne.
-- Filtrer sa réponse avant tout retour au client, même pour un candidat.
create function clave_internal.registry_history(p_project uuid, p_vault uuid)
returns setof clave_internal.device_entries
language sql stable security definer set search_path = ''
as $$
  select e.* from clave_internal.device_heads h
    join clave_internal.device_entries e using (owner_id, vault_id)
    where h.owner_id = (select clave_internal.account_id()) and h.project_id = p_project and h.vault_id = p_vault
    order by e.seq
$$;

-- L’identité de l’appelant provient de la preuve fraîche vérifiée par le
-- service, jamais d’un paramètre transmis directement depuis le bureau.
create function clave_internal.registry_batch(p_project uuid, p_vault uuid, p_actor uuid, p_head bytea)
returns setof clave_internal.device_envelopes
language plpgsql security definer set search_path = ''
as $$
declare
  h clave_internal.device_heads;
begin
  select * into h from clave_internal.device_heads
    where owner_id = clave_internal.account_id() and project_id = p_project and vault_id = p_vault
    for share;
  if not found or h.head_hash is distinct from p_head or not exists (
    select from clave_internal.devices d
    where d.owner_id = h.owner_id and d.vault_id = p_vault and d.device_id = p_actor
      and d.device_role is not null and d.revoked_at is null and d.first_epoch <= h.epoch
  ) then raise exception 'Accès refusé'; end if;
  return query select e.* from clave_internal.device_envelopes e
    where e.owner_id = h.owner_id and e.vault_id = p_vault and e.distribution_seq = h.distribution_seq
    order by e.recipient;
end $$;

-- Une seule opération v1, après contrôle ECDSA, du défi et des empreintes
-- par le vérificateur. p_next = digest("head", (scope, change, batch)).
-- Ne jamais recalculer la signature sur la représentation texte de jsonb.
create function clave_internal.registry_append(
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
  if kind not in ('Request','Grant','Refuse','Rename','Revoke')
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

revoke all on function clave_internal.device_bytes(jsonb,integer),
  clave_internal.device_fields(jsonb,text[]),
  clave_internal.registry_history(uuid,uuid),
  clave_internal.registry_batch(uuid,uuid,uuid,bytea),
  clave_internal.registry_append(uuid,uuid,uuid,bytea,jsonb,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function clave_internal.registry_history(uuid,uuid),
  clave_internal.registry_batch(uuid,uuid,uuid,bytea),
  clave_internal.registry_append(uuid,uuid,uuid,bytea,jsonb,jsonb)
  to clave_verifier;

reset role;
revoke create on schema clave_internal from clave_registry_writer;
revoke clave_registry_writer from current_user;
