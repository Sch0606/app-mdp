-- Accès chiffré à usage unique, publié avec le coffre. Le relais ne reçoit aucune clé
-- en clair et n'a aucun droit d'écriture sur le registre des appareils.
create table clave_internal.enrollments (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  vault_id uuid not null,
  member_id uuid not null,
  packet jsonb not null check (octet_length(packet::text) <= 24576),
  challenge uuid,
  requested_by uuid,
  requested_at bigint,
  previous_totp bigint,
  claimed_by uuid,
  installation uuid,
  foreign key (owner_id,vault_id,member_id) references clave_internal.devices(owner_id,vault_id,device_id) on delete cascade
);
alter table clave_internal.enrollments enable row level security;
alter table clave_internal.enrollments force row level security;
revoke all on clave_internal.enrollments from public,anon,authenticated,service_role,clave_verifier,clave_registry_writer;

-- Effacer aussi la copie chiffrée lors d'une révocation, dans la transaction
-- qui renouvelle les enveloppes des autres ordinateurs.
create function clave_internal.drop_revoked_enrollment()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  delete from clave_internal.enrollments
    where owner_id = new.owner_id and vault_id = new.vault_id and member_id = new.device_id;
  return new;
end $$;
revoke all on function clave_internal.drop_revoked_enrollment() from public,anon,authenticated,service_role,clave_verifier,clave_registry_writer;
create trigger drop_revoked_enrollment after update of revoked_at on clave_internal.devices
  for each row when (new.revoked_at is not null) execute function clave_internal.drop_revoked_enrollment();

create function public.clave_enrollment(p_action text, p_id uuid, p_packet jsonb)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  owner uuid := auth.uid();
  claims jsonb := auth.jwt();
  sid uuid := (claims->>'session_id')::uuid;
  item clave_internal.enrollments;
  verified bigint;
  current_time_s bigint := floor(extract(epoch from clock_timestamp()));
  vault uuid;
begin
  perform clave_internal.lock_session();
  if (owner is not null and sid is not null and claims->>'role' = 'authenticated'
      and claims->>'aud' = 'authenticated'
      and claims->'amr' @> '[{"method":"password"},{"method":"totp"}]'::jsonb
      and not (claims->'amr' @> '[{"method":"recovery"}]'::jsonb)
      and jsonb_typeof(p_packet) = 'object' and octet_length(p_packet::text) <= 24576) is not true
    then raise exception 'Association refusée'; end if;

  -- Déposer avant Grant. Une coupure laisse au plus une demande sans droit.
  -- Un membre déjà autorisé ne peut pas faire remplacer son accès.
  if p_action = 'preparer' then
    select r.vault_id into vault from clave_internal.device_requests r
      where r.owner_id = owner and r.candidate = p_id and r.requested_role = 'Member'
        and r.decision is null and r.expires_at > clock_timestamp();
    if not found or not (p_packet ?& array['identity','head','nonce','ciphertext'])
       or p_packet - array['identity','head','nonce','ciphertext'] <> '{}'::jsonb
       or jsonb_typeof(p_packet->'ciphertext') <> 'string'
       or length(p_packet->>'ciphertext') not between 3200 and 4096
       or not exists (select from public.clave_vaults v where v.owner_id = owner)
      then raise exception 'Invitation invalide'; end if;
    insert into clave_internal.enrollments as e(owner_id,vault_id,member_id,packet)
      values(owner,vault,p_id,p_packet)
    on conflict(owner_id) do update set vault_id = excluded.vault_id,
      member_id = excluded.member_id, packet = excluded.packet, installation = null,
      challenge = null, requested_by = null, requested_at = null, previous_totp = null, claimed_by = null
      where not exists (select from clave_internal.devices d where d.owner_id = owner
        and d.device_id = e.member_id and d.device_role = 'Member' and d.revoked_at is null)
      and not exists (select from clave_internal.device_requests r where r.owner_id = owner
        and r.candidate = e.member_id and r.decision is null and r.expires_at > clock_timestamp());
    if not found then return '{"etape":"occupe"}'::jsonb; end if;
    return '{"etape":"prepare"}'::jsonb;
  end if;

  select * into item from clave_internal.enrollments where owner_id = owner for update;
  if not found then return '{"etape":"absent"}'::jsonb; end if;
  if not exists (select from clave_internal.devices d
      where d.owner_id = owner and d.vault_id = item.vault_id and d.device_id = item.member_id
        and d.device_role = 'Member' and d.revoked_at is null)
  then
    if p_action = 'statut' and exists (select from clave_internal.device_requests r
        where r.owner_id = owner and r.candidate = item.member_id and r.decision is null
          and r.expires_at > clock_timestamp()) then return '{"etape":"attente"}'::jsonb; end if;
    return '{"etape":"absent"}'::jsonb;
  end if;
  if p_action = 'statut' and p_id is null and p_packet = '{}'::jsonb then
    return jsonb_build_object('etape','prepare','id',item.member_id,
      'retire',item.packet = '{}'::jsonb, 'utilise',item.claimed_by is not null);
  end if;
  -- Changement de maître. Interdire tout retrait concurrent avant de
  -- renouveler les clés du registre. Ne jamais retirer un poste déjà servi.
  if p_action = 'retirer' and p_id = item.member_id and item.claimed_by is null
      and p_packet = '{}'::jsonb then
    update clave_internal.enrollments set packet = '{}', challenge = null where owner_id = owner;
    return '{"etape":"retire"}'::jsonb;
  end if;
  if p_action = 'confirmer' and item.claimed_by = sid and p_id = item.member_id and p_packet = '{}'::jsonb then
    delete from clave_internal.enrollments where owner_id = owner;
    return '{"etape":"confirme"}'::jsonb;
  end if;
  if item.packet = '{}'::jsonb then return '{"etape":"absent"}'::jsonb; end if;

  select max((m->>'timestamp')::bigint) into verified
    from jsonb_array_elements(claims->'amr') m where m->>'method' = 'totp';
  -- Une interruption après réception peut nécessiter une nouvelle session
  -- sur la même installation. Chaque reprise exige un nouveau TOTP.
  if p_action = 'chercher' and p_id is not null and verified is not null and p_packet = '{}'::jsonb
      and (item.claimed_by is null or item.installation = p_id) then
    update clave_internal.enrollments set challenge = gen_random_uuid(), requested_by = sid,
      requested_at = current_time_s, previous_totp = verified, installation = p_id
      where owner_id = owner returning * into item;
    return jsonb_build_object('etape','validation','id',item.challenge,'membre',item.member_id,'coffre',item.vault_id);
  end if;
  -- Un simple renouvellement du JWT ne change pas l'heure du facteur.
  if p_action = 'recevoir' and p_id = item.challenge and item.requested_by = sid and p_packet = '{}'::jsonb
      and current_time_s - item.requested_at between 0 and 299
      and verified between item.requested_at and current_time_s + 5 and verified > item.previous_totp then
    update clave_internal.enrollments set claimed_by = sid, challenge = null where owner_id = owner;
    return jsonb_build_object('etape','recu','paquet',item.packet);
  end if;
  return '{"etape":"absent"}'::jsonb;
end $$;
revoke all on function public.clave_enrollment(text,uuid,jsonb) from public,anon,authenticated,service_role,clave_verifier,clave_registry_writer;
grant execute on function public.clave_enrollment(text,uuid,jsonb) to authenticated;
notify pgrst, 'reload schema';
