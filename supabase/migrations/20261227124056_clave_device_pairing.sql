-- Un seul rendez-vous par compte. Les preuves publiques sont inaccessibles
-- après cinq minutes. Aucun droit sur le registre, les enveloppes ou le coffre.
create table clave_internal.device_pairing (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  rendezvous uuid not null,
  initiator uuid not null,
  peer uuid,
  candidate uuid,
  stage text not null check (stage in ('appel','offre','demande','defi','preuve','accord','annule')),
  packet jsonb not null check (octet_length(packet::text) <= 1048576),
  deadline timestamptz not null
);
alter table clave_internal.device_pairing enable row level security;
alter table clave_internal.device_pairing force row level security;
revoke all on clave_internal.device_pairing from public,anon,authenticated,service_role,clave_verifier,clave_registry_writer;

-- L'autorité reste le protocole signé de clave-gateway. Le relais n'accorde
-- aucun appareil et ne livre jamais de clé. Chaque ordinateur vérifie
-- l’empreinte du même défi signé avant de donner sa confiance.
create function public.clave_pairing(p_action text, p_id uuid, p_packet jsonb)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  owner uuid := auth.uid();
  claims jsonb := auth.jwt();
  sid uuid := (claims->>'session_id')::uuid;
  item clave_internal.device_pairing;
  peer_id uuid;
begin
  perform clave_internal.lock_session();
  if (owner is not null and sid is not null and claims->>'role' = 'authenticated'
      and claims->>'aud' = 'authenticated'
      and claims->'amr' @> '[{"method":"password"},{"method":"totp"}]'::jsonb
      and not (claims->'amr' @> '[{"method":"recovery"}]'::jsonb)) is not true
     or p_action is null or p_packet is null or jsonb_typeof(p_packet) <> 'object'
     or octet_length(p_packet::text) > 1048576 then
    raise exception 'Association refusée';
  end if;
  if p_action = 'chercher' and p_id is null and p_packet = '{}'::jsonb then
    -- Un signal privé vide au plus toutes les quinze secondes par compte.
    -- Le premier PC doit déjà avoir publié son coffre.
    if not exists (select from public.clave_vaults v where v.owner_id = owner)
      then return '{"etape":"absent"}'::jsonb; end if;
    insert into clave_internal.device_pairing as current_pair(owner_id,rendezvous,initiator,stage,packet,deadline)
      values (owner,gen_random_uuid(),sid,'appel','{}',clock_timestamp()+interval '15 seconds')
    on conflict(owner_id) do update set rendezvous = excluded.rendezvous, initiator = sid,
      peer = null, candidate = null, stage = 'appel', packet = '{}', deadline = excluded.deadline
      where current_pair.deadline <= clock_timestamp() or current_pair.stage = 'accord';
    if found then
      perform realtime.send('{}'::jsonb, 'device_pair_requested', 'clave:' || owner::text, true);
      return '{"etape":"absent"}'::jsonb;
    end if;
  end if;
  if p_action = 'offre' then
    if p_id is not null or not (p_packet ?& array['scope','head','entries','challenge'])
       or (p_packet - array['scope','head','entries','challenge']) <> '{}'::jsonb
       or p_packet->'challenge' <> 'null'::jsonb or jsonb_typeof(p_packet->'entries') <> 'array'
       or not exists (select from clave_internal.device_heads h where h.owner_id = owner
         and h.seq = (p_packet->'head'->>'number')::bigint
         and jsonb_array_length(p_packet->'entries') = h.seq
         and h.head_hash = decode((select string_agg(lpad(to_hex(v::int),2,'0'),'' order by n)
           from jsonb_array_elements_text(p_packet->'head'->'hash') with ordinality as x(v,n)), 'hex'))
       then raise exception 'Invitation invalide'; end if;
    insert into clave_internal.device_pairing as current_pair(owner_id,rendezvous,initiator,stage,packet,deadline)
      values (owner,gen_random_uuid(),sid,'offre',p_packet,clock_timestamp()+interval '5 minutes')
    on conflict(owner_id) do update set rendezvous = excluded.rendezvous, initiator = sid,
      peer = null, candidate = null, stage = 'offre', packet = excluded.packet, deadline = excluded.deadline
      where current_pair.stage in ('appel','accord','annule') or current_pair.deadline <= clock_timestamp()
        or current_pair.initiator = sid
    returning * into item;
    if not found then return '{"etape":"absent"}'::jsonb; end if;
    return jsonb_build_object('id',item.rendezvous,'etape','offre');
  end if;
  select * into item from clave_internal.device_pairing where owner_id = owner for update;
  if not found or item.deadline <= clock_timestamp() or item.stage = 'annule'
     or (p_action <> 'chercher' and p_id is distinct from item.rendezvous)
     or not exists (select from auth.sessions s where s.id = item.initiator
       and s.user_id = owner and s.aal::text = 'aal2' and (s.not_after is null or s.not_after > clock_timestamp()))
     or (item.peer is not null and not exists (select from auth.sessions s where s.id = item.peer
       and s.user_id = owner and s.aal::text = 'aal2' and (s.not_after is null or s.not_after > clock_timestamp())))
     then return '{"etape":"absent"}'::jsonb; end if;
  if p_action = 'chercher' then
    if sid = item.initiator or item.stage <> 'offre' or p_id is not null or p_packet <> '{}'::jsonb then
      return '{"etape":"absent"}'::jsonb;
    end if;
    return jsonb_build_object('id',item.rendezvous,'etape','offre','paquet',item.packet);
  end if;
  if p_action = 'demande' and item.stage = 'offre' and sid <> item.initiator then
    peer_id := (p_packet->>'candidat')::uuid;
    if not exists (select from clave_internal.device_requests r where r.owner_id = owner
      and r.candidate = peer_id and r.requested_role = 'Member' and r.decision is null
      and r.expires_at > clock_timestamp()) then raise exception 'Demande invalide'; end if;
    update clave_internal.device_pairing set peer = sid, candidate = peer_id,
      stage = 'demande', packet = jsonb_build_object('candidat',peer_id) where owner_id = owner;
    return '{"etape":"demande"}'::jsonb;
  end if;
  if sid <> item.initiator and sid is distinct from item.peer then raise exception 'Association refusée'; end if;
  if p_action = 'annuler' then
    update clave_internal.device_pairing set stage = 'annule',packet = '{}',
      deadline = clock_timestamp()+interval '15 seconds' where owner_id = owner;
    return '{"etape":"annule"}'::jsonb;
  end if;
  if p_action = 'suivre' then
    if item.peer = sid and item.stage = 'accord' then return '{"etape":"accord"}'::jsonb; end if;
    if item.stage = 'preuve' and item.peer = sid and exists (
        select from clave_internal.devices d where d.owner_id = owner and d.device_id = item.candidate
        and d.device_role = 'Member' and d.revoked_at is null) then
      update clave_internal.device_pairing set stage = 'accord',packet = '{}' where owner_id = owner;
      return '{"etape":"accord"}'::jsonb;
    end if;
    if (item.initiator = sid and item.stage in ('demande','preuve'))
        or (item.peer = sid and item.stage = 'defi') then
      return jsonb_build_object('etape',item.stage,'paquet',item.packet);
    end if;
    return '{"etape":"attente"}'::jsonb;
  end if;
  if (p_action = 'defi' and item.stage = 'demande' and item.initiator = sid
      and p_packet ?& array['scope','head','entries','challenge']
      and p_packet - array['scope','head','entries','challenge'] = '{}'::jsonb
      and jsonb_typeof(p_packet->'challenge') = 'object')
    or (p_action = 'preuve' and item.stage = 'defi' and item.peer = sid
      and p_packet ?& array['candidate','challenge','response','signature']
      and p_packet - array['candidate','challenge','response','signature'] = '{}'::jsonb
      and octet_length(p_packet::text) <= 4096) then
    update clave_internal.device_pairing set stage = p_action,packet = p_packet where owner_id = owner;
    return jsonb_build_object('etape',p_action);
  end if;
  raise exception 'Association refusée';
end $$;
revoke all on function public.clave_pairing(text,uuid,jsonb) from public,anon,authenticated,service_role,clave_verifier,clave_registry_writer;
grant execute on function public.clave_pairing(text,uuid,jsonb) to authenticated;
notify pgrst, 'reload schema';
