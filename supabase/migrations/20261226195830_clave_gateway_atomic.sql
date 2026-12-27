-- Installer une seule fois en transaction après clave_device_transactions.
-- Les signatures v1 sont vérifiées par la passerelle sur les octets reçus.
-- Inspection sans mutation, puis relecture sous verrou avant toute décision.
-- L’accès au chiffré reste indépendant du droit d’obtenir une enveloppe.
-- Un futur ajout permissif ne doit jamais élargir le périmètre du compte.
create policy clave_owner_boundary on public.clave_vaults as restrictive
  for select to authenticated using (
    owner_id = (select auth.uid()) and (select auth.jwt() ->> 'is_anonymous') = 'false'
  );
create policy clave_no_client_insert on public.clave_vaults as restrictive
  for insert to anon,authenticated with check (false);
create policy clave_no_client_update on public.clave_vaults as restrictive
  for update to anon,authenticated using (false) with check (false);
create policy clave_no_client_delete on public.clave_vaults as restrictive
  for delete to anon,authenticated using (false);

-- Utiliser le déclencheur existant. Ne pas publier la ligne, même partiellement.
create or replace function clave_internal.notify_vault_change()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  perform realtime.send(jsonb_build_object('revision',new.revision::text),
    'vault_changed','clave:' || new.owner_id::text,true);
  return new;
end $$;

-- Les politiques permissives d’autres produits s’additionnent. Réserver le
-- préfixe Clave même si un autre canal accorde plus tard des droits larges.
create policy clave_bound_channel on realtime.messages as restrictive
  for select to anon, authenticated using (
    topic not like 'clave:%' or (
      current_user = 'authenticated' and extension = 'broadcast'
      and topic = (select realtime.topic())
      and topic = 'clave:' || (select auth.uid())::text
      and (select auth.jwt() ->> 'is_anonymous') = 'false'
    )
  );
create policy clave_server_only on realtime.messages as restrictive
  for insert to anon, authenticated with check (topic not like 'clave:%');
create policy clave_no_client_rewrite on realtime.messages as restrictive
  for update to anon, authenticated using (topic not like 'clave:%') with check (topic not like 'clave:%');
create policy clave_no_client_delete on realtime.messages as restrictive
  for delete to anon, authenticated using (topic not like 'clave:%');

-- Consultation minimale de l’état Auth géré par Supabase. Seul ce prédicat
-- a besoin du propriétaire de migration. Ne jamais exposer auth.sessions.
create function clave_internal.session_active()
returns boolean language sql volatile security definer set search_path = ''
as $$
  select (select auth.jwt()->>'aal') = 'aal2'
    and (select auth.jwt()->>'is_anonymous') = 'false'
    and (select auth.jwt()->>'exp')::bigint > extract(epoch from clock_timestamp())
    and exists (
      select from auth.sessions s where s.id = (select auth.jwt()->>'session_id')::uuid
        and s.user_id = (select auth.uid()) and s.aal::text = 'aal2'
        and (s.not_after is null or s.not_after > clock_timestamp())
    )
$$;
revoke all on function clave_internal.session_active() from public, anon, authenticated, service_role;
grant execute on function clave_internal.session_active() to clave_registry_writer;

-- Stabiliser la session pendant la décision, sans conférer de droit sur Auth.
-- Seul le propriétaire de la migration accède à la table gérée.
create function clave_internal.lock_session()
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from auth.sessions s where s.id = (auth.jwt()->>'session_id')::uuid
    and s.user_id = auth.uid() for share;
  if not found or clave_internal.session_active() is not true then raise exception 'Session refusée'; end if;
end $$;
revoke all on function clave_internal.lock_session() from public,anon,authenticated,service_role,clave_verifier;
grant execute on function clave_internal.lock_session() to clave_registry_writer;

-- Un seul défi en attente par session. Un nouveau défi invalide le précédent.
create table clave_internal.device_challenges (
  owner_id uuid not null,
  vault_id uuid not null,
  session_id uuid not null references auth.sessions(id) on delete cascade,
  nonce uuid not null default gen_random_uuid(),
  deadline timestamptz not null default clock_timestamp() + interval '60 seconds',
  primary key (owner_id,vault_id,session_id),
  foreign key (owner_id,vault_id) references clave_internal.device_heads(owner_id,vault_id) on delete cascade
);
create index challenge_session on clave_internal.device_challenges(session_id);
alter table clave_internal.device_challenges enable row level security;
alter table clave_internal.device_challenges force row level security;
revoke all on clave_internal.device_challenges from public, anon, authenticated, service_role, clave_verifier;
create policy challenge_scope on clave_internal.device_challenges to clave_registry_writer
  using (owner_id = (select clave_internal.account_id()) and session_id = (select clave_internal.claims()->>'session_id')::uuid
    and (select clave_internal.claims()->>'is_anonymous') = 'false');
grant select,insert,update (nonce,deadline),delete on clave_internal.device_challenges to clave_registry_writer;

-- L’empreinte est figée dans la transaction Auth. Aucune mise à jour des
-- métadonnées ni première connexion tardive ne peut créer ou remplacer ce lien.
create table clave_internal.device_origins (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  vault_id uuid unique not null default gen_random_uuid(),
  commitment bytea not null check (octet_length(commitment) = 32),
  registered_at timestamptz not null default clock_timestamp()
);
alter table clave_internal.device_origins enable row level security;
alter table clave_internal.device_origins force row level security;
revoke all on clave_internal.device_origins from public,anon,authenticated,service_role,clave_verifier;
grant select on clave_internal.device_origins to clave_registry_writer;
create policy origin_owner on clave_internal.device_origins for select to clave_registry_writer
  using (owner_id = (select clave_internal.account_id()) and (select clave_internal.claims()->>'is_anonymous') = 'false');

-- Ce déclencheur du propriétaire a pour seul effet une insertion sans conflit
-- autorisé. Aucun appel réseau, aucune donnée privée et aucun droit pour Auth.
create function clave_internal.capture_device_origin()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare fingerprint text := new.raw_user_meta_data->>'clave_device_v1';
begin
  if new.is_anonymous is false and jsonb_typeof(new.raw_user_meta_data->'clave_device_v1') = 'string'
    and fingerprint ~ '^[0-9a-f]{64}$' then
    insert into clave_internal.device_origins(owner_id,commitment) values(new.id,decode(fingerprint,'hex'));
  end if;
  return new;
end $$;
revoke all on function clave_internal.capture_device_origin() from public,anon,authenticated,service_role;
create trigger clave_device_origin after insert on auth.users
  for each row execute function clave_internal.capture_device_origin();

create table clave_internal.origin_challenges (
  owner_id uuid not null references clave_internal.device_origins(owner_id) on delete cascade,
  session_id uuid not null references auth.sessions(id) on delete cascade,
  nonce uuid not null default gen_random_uuid(),
  deadline timestamptz not null default clock_timestamp() + interval '60 seconds',
  primary key (owner_id,session_id)
);
create index origin_session on clave_internal.origin_challenges(session_id);
alter table clave_internal.origin_challenges enable row level security;
alter table clave_internal.origin_challenges force row level security;
revoke all on clave_internal.origin_challenges from public,anon,authenticated,service_role,clave_verifier;
create policy origin_session_scope on clave_internal.origin_challenges to clave_registry_writer
  using (owner_id = (select clave_internal.account_id()) and session_id = (select clave_internal.claims()->>'session_id')::uuid
    and (select clave_internal.claims()->>'is_anonymous') = 'false');
grant select,insert,update (nonce,deadline),delete on clave_internal.origin_challenges to clave_registry_writer;
grant insert on clave_internal.device_heads to clave_registry_writer;

-- Connexion interne de la fonction hébergée. Le rôle ne s’hérite pas.
grant clave_verifier to current_user with inherit false, set true;
grant clave_registry_writer to current_user with inherit false, set true;
grant create on schema clave_internal to clave_registry_writer;
set local role clave_registry_writer;

-- Inspection avant la preuve de possession. L’empreinte sera recalculée par
-- la passerelle, puis comparée à l’origine immuable par register_origin.
create function clave_internal.inspect_origin(p_project uuid,p_vault uuid,p_token uuid)
returns boolean language sql volatile security definer set search_path = ''
as $$
  select p_project = '01a2b39c-5985-74e8-9d0f-1a50a5f3d79c'::uuid
    and clave_internal.session_active() is true and exists (
      select from clave_internal.origin_challenges t
        join clave_internal.device_origins o using(owner_id)
        where t.owner_id = clave_internal.account_id() and o.vault_id = p_vault
          and t.session_id = (clave_internal.claims()->>'session_id')::uuid
          and t.nonce = p_token and t.deadline > clock_timestamp()
    )
$$;

-- Un défi ne confère aucun droit. Sa valeur est liée au compte, à la session
-- et à l’empreinte initiale. Deux connexions peuvent avoir chacune un défi.
create function clave_internal.origin_ticket(p_commitment bytea)
returns table(vault uuid, nonce uuid, at bigint)
language plpgsql security definer set search_path = ''
as $$
declare origin clave_internal.device_origins;
begin
  if clave_internal.session_active() is not true then raise exception 'Accès refusé'; end if;
  select * into strict origin from clave_internal.device_origins o
    where o.owner_id = clave_internal.account_id() and o.commitment = p_commitment;
  vault := origin.vault_id;
  insert into clave_internal.origin_challenges as c(owner_id,session_id)
    values(origin.owner_id,(clave_internal.claims()->>'session_id')::uuid)
    on conflict(owner_id,session_id) do update set nonce = excluded.nonce, deadline = excluded.deadline
    returning c.nonce into nonce;
  at := floor(extract(epoch from clock_timestamp()))::bigint;
  return next;
end $$;

-- La passerelle a vérifié la signature de transport, celle de l’entrée,
-- l’engagement sur le lot et l’empreinte de l’identité. Le verrou de transaction
-- sérialise les sessions avant même que la ligne device_heads n’existe.
create function clave_internal.register_origin(
  p_project uuid,p_vault uuid,p_token uuid,p_commitment bytea,p_actor uuid,
  p_next bytea,p_entry jsonb,p_batch jsonb
) returns bigint language plpgsql security definer set search_path = ''
as $$
declare
  account uuid := clave_internal.account_id();
  origin clave_internal.device_origins;
  c jsonb := p_entry->'change';
  profile jsonb := c#>'{action,Create}';
  identity_data jsonb := profile->'identity';
  envelope jsonb := p_batch#>'{0,1}';
  stamp bigint := (c->>'at')::bigint;
  moment timestamptz;
  consumed uuid;
begin
  if account is null or p_actor is null or p_project is distinct from '01a2b39c-5985-74e8-9d0f-1a50a5f3d79c'::uuid
    or octet_length(p_next) is distinct from 32 then raise exception 'Accès refusé'; end if;
  perform clave_internal.lock_session();
  perform pg_advisory_xact_lock(hashtextextended(account::text, 0));
  select * into strict origin from clave_internal.device_origins o where o.owner_id = account
    and o.vault_id = p_vault and o.commitment = p_commitment;
  perform 1 from clave_internal.origin_challenges t where t.owner_id = account
    and t.session_id = (clave_internal.claims()->>'session_id')::uuid and t.nonce = p_token
    and t.deadline > clock_timestamp() for update;
  if not found then raise exception 'Défi refusé'; end if;
  moment := clock_timestamp();
  if not clave_internal.device_fields(p_entry,array['change','signature','batch'])
    or not clave_internal.device_fields(c,array['parent','at','actor','epoch','action'])
    or not clave_internal.device_fields(c->'action',array['Create'])
    or not clave_internal.device_fields(c->'parent',array['number','hash'])
    or c#>'{parent,number}' is distinct from '0'::jsonb
    or clave_internal.device_bytes(c#>'{parent,hash}',32) <> decode(repeat('00',32),'hex')
    or c->'epoch' is distinct from '1'::jsonb
    or jsonb_typeof(c->'at') is distinct from 'number'
    or stamp < floor(extract(epoch from origin.registered_at))
    or stamp > floor(extract(epoch from moment))
    or not clave_internal.device_fields(profile,array['identity','name','role','platform'])
    or profile->>'role' is distinct from 'Admin'
    or jsonb_typeof(profile->'name') is distinct from 'string'
    or not clave_internal.device_fields(identity_data,array['id','signing','receiving'])
    or encode(clave_internal.device_bytes(identity_data->'id',16),'hex')::uuid <> p_actor
    or c->'actor' is distinct from identity_data->'id'
    or jsonb_array_length(p_batch) is distinct from 1
    or jsonb_array_length(p_batch->0) is distinct from 2
    or p_batch#>'{0,0}' is distinct from identity_data->'id'
    or not clave_internal.device_fields(envelope,array['kem','nonce','ciphertext'])
  then raise exception 'Racine incorrecte'; end if;
  perform clave_internal.device_bytes(p_entry->'signature',64), clave_internal.device_bytes(p_entry->'batch',32);

  -- Réponse perdue après COMMIT. Exiger une preuve fraîche de la même
  -- proposition et un appareil toujours actif. Ne jamais rétablir un rôle.
  if exists (select from clave_internal.device_heads h where h.owner_id = account) then
    if not exists (
      select from clave_internal.device_heads h
      join clave_internal.device_entries e using(owner_id,vault_id)
      join clave_internal.devices d using(owner_id,vault_id)
      where h.owner_id = account and h.vault_id = p_vault and h.project_id = p_project
        and e.seq = 1 and e.action = 'Create' and e.actor = p_actor
        and e.entry = p_entry and e.head_hash = p_next
        and d.device_id = p_actor and d.device_role = 'Admin' and d.revoked_at is null
    ) then raise exception 'Registre déjà créé'; end if;
  else
    insert into clave_internal.device_heads(owner_id,project_id,vault_id,seq,head_hash,epoch,distribution_seq)
      values(account,p_project,p_vault,1,p_next,1,1);
    insert into clave_internal.devices(owner_id,vault_id,device_id,signing,receiving,display_name,
      platform,registered_at,last_seen,authorized_at,device_role,first_epoch)
      values(account,p_vault,p_actor,clave_internal.device_bytes(identity_data->'signing',65),
        clave_internal.device_bytes(identity_data->'receiving',1184),profile->>'name',profile->>'platform',
        moment,moment,moment,'Admin',1);
    insert into clave_internal.device_entries(owner_id,vault_id,seq,head_hash,actor,action,epoch,signed_at,entry)
      values(account,p_vault,1,p_next,p_actor,'Create',1,stamp,p_entry);
    insert into clave_internal.device_envelopes(owner_id,vault_id,recipient,distribution_seq,kem,nonce,ciphertext)
      values(account,p_vault,p_actor,1,clave_internal.device_bytes(envelope->'kem',1088),
        clave_internal.device_bytes(envelope->'nonce',12),clave_internal.device_bytes(envelope->'ciphertext',48));
  end if;
  -- Création complète ou accusé frais de la même racine. Aucune sortie anticipée.
  if clave_internal.session_active() is not true then raise exception 'Session refusée'; end if;
  delete from clave_internal.origin_challenges t where t.owner_id = account
    and t.session_id = (clave_internal.claims()->>'session_id')::uuid and t.nonce = p_token
    and t.deadline > clock_timestamp() returning t.nonce into strict consumed;
  return 1;
end $$;

revoke all on function clave_internal.inspect_origin(uuid,uuid,uuid),
  clave_internal.origin_ticket(bytea),
  clave_internal.register_origin(uuid,uuid,uuid,bytea,uuid,bytea,jsonb,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function clave_internal.inspect_origin(uuid,uuid,uuid),
  clave_internal.origin_ticket(bytea),
  clave_internal.register_origin(uuid,uuid,uuid,bytea,uuid,bytea,jsonb,jsonb) to clave_verifier;

create function clave_internal.issue_challenge(p_project uuid,p_vault uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare token uuid;
begin
  if clave_internal.session_active() is not true then raise exception 'Accès refusé'; end if;
  insert into clave_internal.device_challenges(owner_id,vault_id,session_id)
    select owner_id,vault_id,(clave_internal.claims()->>'session_id')::uuid from clave_internal.device_heads
    where owner_id = clave_internal.account_id() and vault_id = p_vault and project_id = p_project
    on conflict (owner_id,vault_id,session_id) do update
      set nonce = excluded.nonce, deadline = excluded.deadline
    returning nonce into strict token;
  return token;
end $$;

-- Lecture sans verrou ni consommation avant contrôle des signatures.
-- Le vérificateur garde cette projection côté serveur pour la comparaison finale.
create function clave_internal.inspect_challenge(
  p_project uuid,p_vault uuid,p_token uuid,p_actor uuid,p_candidate uuid
) returns table (seq bigint, head_hash bytea, epoch bigint, signing bytea, device_role text,
  candidate_key bytea, members bigint)
language plpgsql security definer set search_path = ''
as $$
declare h clave_internal.device_heads;
begin
  if clave_internal.session_active() is not true then raise exception 'Session refusée'; end if;
  select * into strict h from clave_internal.device_heads
    where owner_id = clave_internal.account_id() and vault_id = p_vault and project_id = p_project;
  perform 1 from clave_internal.device_challenges c where c.owner_id = h.owner_id and c.vault_id = p_vault
    and c.session_id = (clave_internal.claims()->>'session_id')::uuid and c.nonce = p_token
    and c.deadline > clock_timestamp();
  if not found then raise exception 'Défi refusé'; end if;
  return query select h.seq,h.head_hash,h.epoch,d.signing,d.device_role,k.signing,
    (select count(*) from clave_internal.devices m where m.owner_id = h.owner_id and m.vault_id = p_vault
      and (m.authorized_at is not null or exists (
        select from clave_internal.device_requests r where r.owner_id = h.owner_id and r.vault_id = p_vault
          and r.candidate = m.device_id and r.decision is null and r.expires_at > clock_timestamp())))
    from (select 1) anchor
    left join clave_internal.devices d on d.owner_id = h.owner_id and d.vault_id = p_vault
      and d.device_id = p_actor and d.device_role is not null and d.revoked_at is null
    left join clave_internal.devices k on k.owner_id = h.owner_id and k.vault_id = p_vault
      and k.device_id = p_candidate and k.authorized_at is null and k.revoked_at is null;
end $$;

-- L’ordre des verrous est toujours session, tête, défi. La valeur observée
-- est produite par PostgreSQL et ne provient jamais d’un champ du client.
create function clave_internal.lock_challenge(
  p_project uuid,p_vault uuid,p_token uuid,p_actor uuid,p_candidate uuid,p_observed jsonb
) returns void language plpgsql security definer set search_path = ''
as $$
declare
  account uuid := clave_internal.account_id();
  current_state jsonb;
begin
  perform clave_internal.lock_session();
  perform 1 from clave_internal.device_heads h
    where h.owner_id = account and h.vault_id = p_vault and h.project_id = p_project for update;
  if not found then raise exception 'Registre absent'; end if;
  perform 1 from clave_internal.device_challenges c where c.owner_id = account and c.vault_id = p_vault
    and c.session_id = (clave_internal.claims()->>'session_id')::uuid and c.nonce = p_token
    and c.deadline > clock_timestamp() for update;
  if not found then raise exception 'Défi refusé'; end if;
  -- Nouvelle lecture après toute attente, y compris les clés, les rôles,
  -- la génération, le nombre de membres et l’empreinte de la tête.
  select to_jsonb(s) into strict current_state from clave_internal.inspect_challenge(
    p_project,p_vault,p_token,p_actor,p_candidate) s;
  if current_state is distinct from p_observed then raise exception 'Registre modifié'; end if;
end $$;

-- Une écriture appelle registry_append uniquement ici. Pour une lecture,
-- la passerelle verrouille avant la lecture et finalise après vérification
-- du résultat. Refaire les contrôles même si le verrou est déjà détenu.
create function clave_internal.complete_challenge(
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
  elsif p_operation in ('history','batch','points','point') then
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

-- L’ancienne entrée d’écriture reste privée au rôle écrivain.
revoke execute on function clave_internal.registry_append(uuid,uuid,uuid,bytea,jsonb,jsonb) from clave_verifier;
revoke all on function clave_internal.issue_challenge(uuid,uuid),
  clave_internal.inspect_challenge(uuid,uuid,uuid,uuid,uuid),
  clave_internal.lock_challenge(uuid,uuid,uuid,uuid,uuid,jsonb),
  clave_internal.complete_challenge(uuid,uuid,uuid,uuid,uuid,jsonb,text,bytea,jsonb,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function clave_internal.issue_challenge(uuid,uuid),
  clave_internal.inspect_challenge(uuid,uuid,uuid,uuid,uuid),
  clave_internal.lock_challenge(uuid,uuid,uuid,uuid,uuid,jsonb),
  clave_internal.complete_challenge(uuid,uuid,uuid,uuid,uuid,jsonb,text,bytea,jsonb,jsonb)
  to clave_verifier;
reset role;
revoke create on schema clave_internal from clave_registry_writer;
revoke clave_registry_writer from current_user;
