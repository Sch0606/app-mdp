-- La lecture du chiffré par son propriétaire et les signaux restent inchangés.

-- Deux capacités distinctes. Ne jamais les accorder à authenticator ou à un
-- rôle accessible par PostgREST. Le vérificateur n’a aucun droit de table.
create role clave_verifier nologin noinherit nobypassrls;
create role clave_registry_writer nologin noinherit nobypassrls;
grant usage on schema clave_internal to clave_registry_writer, clave_verifier;

-- Le propriétaire hébergé ne peut pas déléguer l’accès au schéma auth.
-- Les seules données de session utilisées par le registre proviennent du
-- SET LOCAL paramétré du vérificateur, après validation par Auth.
create function clave_internal.claims() returns jsonb
language sql stable security invoker set search_path = ''
as $$ select nullif(current_setting('request.jwt.claims',true),'')::jsonb $$;
create function clave_internal.account_id() returns uuid
language sql stable security invoker set search_path = ''
as $$ select (clave_internal.claims()->>'sub')::uuid $$;
revoke all on function clave_internal.claims(),clave_internal.account_id()
  from public,anon,authenticated,service_role,clave_verifier;
grant execute on function clave_internal.claims(),clave_internal.account_id() to clave_registry_writer;

-- Une tête par propriétaire, comme clave_vaults. Le registre peut précéder
-- le premier instantané. Aucune ligne factice dans la table des coffres.
create table clave_internal.device_heads (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  project_id uuid not null,
  vault_id uuid not null unique,
  protocol smallint not null default 1 check (protocol = 1),
  seq bigint not null check (seq between 1 and 1024),
  head_hash bytea not null check (octet_length(head_hash) = 32),
  epoch bigint not null check (epoch between 1 and seq),
  distribution_seq bigint not null check (distribution_seq between epoch and seq),
  unique (owner_id, vault_id)
);

-- Les clés d’une installation ne changent pas. Une demande n’accorde aucun
-- droit. Le rôle effectif est nul avant Grant et après Revoke.
create table clave_internal.devices (
  owner_id uuid not null,
  vault_id uuid not null,
  device_id uuid not null,
  signing bytea not null check (octet_length(signing) = 65 and get_byte(signing, 0) = 4),
  receiving bytea not null check (octet_length(receiving) = 1184),
  fingerprint bytea generated always as (sha256(signing || receiving)) stored,
  display_name text not null check (octet_length(display_name) between 1 and 80
    and display_name !~ '[[:cntrl:]]' and btrim(display_name) <> ''),
  platform text not null check (platform in ('windows','macos','linux')),
  registered_at timestamptz not null default clock_timestamp(),
  last_seen timestamptz not null default clock_timestamp(),
  authorized_at timestamptz,
  revoked_at timestamptz,
  device_role text check (device_role in ('Admin','Member')),
  first_epoch bigint check (first_epoch > 0),
  primary key (owner_id, vault_id, device_id),
  foreign key (owner_id, vault_id) references clave_internal.device_heads (owner_id, vault_id) on delete cascade,
  unique (owner_id, vault_id, signing),
  unique (owner_id, vault_id, receiving),
  check ((authorized_at is null) = (first_epoch is null)),
  check (revoked_at is null or (authorized_at is not null and revoked_at >= authorized_at)),
  check ((device_role is not null) = (authorized_at is not null and revoked_at is null))
);

-- Journal append-only et source des futurs signaux. Les octets de signature,
-- la preuve et le changement sont conservés dans Entry v1. Aucun lot historique.
create table clave_internal.device_entries (
  owner_id uuid not null,
  vault_id uuid not null,
  seq bigint not null check (seq between 1 and 1024),
  head_hash bytea not null check (octet_length(head_hash) = 32),
  actor uuid not null,
  action text not null check (action in ('Create','Request','Grant','Refuse','Rename','Revoke')),
  epoch bigint not null check (epoch between 1 and seq),
  signed_at bigint not null check (signed_at >= 0),
  entry jsonb not null check (jsonb_typeof(entry) = 'object' and octet_length(entry::text) <= 16384),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (owner_id, vault_id, seq),
  unique (owner_id, vault_id, head_hash),
  foreign key (owner_id, vault_id, actor) references clave_internal.devices on delete cascade
);
create index device_entries_actor on clave_internal.device_entries (owner_id, vault_id, actor);

-- Le nonce signé est aussi l’identifiant. Garder les nonces consommés.
-- Une ligne ouverte n’est utilisable que tant que clock_timestamp() < expires_at.
create table clave_internal.device_requests (
  owner_id uuid not null,
  vault_id uuid not null,
  nonce bytea not null check (octet_length(nonce) = 32),
  candidate uuid not null,
  requested_role text not null check (requested_role in ('Admin','Member')),
  request_seq bigint not null,
  created_at timestamptz not null,
  expires_at timestamptz not null,
  decision text check (decision in ('Grant','Refuse','Revoke','Expired')),
  decision_seq bigint,
  primary key (owner_id, vault_id, nonce),
  foreign key (owner_id, vault_id, candidate) references clave_internal.devices on delete cascade,
  foreign key (owner_id, vault_id, request_seq) references clave_internal.device_entries on delete cascade,
  foreign key (owner_id, vault_id, decision_seq) references clave_internal.device_entries on delete cascade,
  check (expires_at = created_at + interval '300 seconds'),
  check ((decision_seq is not null) = (decision is not null and decision <> 'Expired')),
  check (decision_seq > request_seq)
);
create unique index device_request_open on clave_internal.device_requests
  (owner_id, vault_id, candidate) where decision is null;
create index device_request_history on clave_internal.device_requests (owner_id, vault_id, candidate);
create unique index device_request_origin on clave_internal.device_requests (owner_id, vault_id, request_seq);
create index device_request_decision on clave_internal.device_requests (owner_id, vault_id, decision_seq);

-- Seul le lot courant est servi. L’entrée de distribution identifie émetteur,
-- génération et engagement signé. Grant republie à génération constante.
create table clave_internal.device_envelopes (
  owner_id uuid not null,
  vault_id uuid not null,
  recipient uuid not null,
  distribution_seq bigint not null,
  kem bytea not null check (octet_length(kem) = 1088),
  nonce bytea not null check (octet_length(nonce) = 12),
  ciphertext bytea not null check (octet_length(ciphertext) = 48),
  primary key (owner_id, vault_id, recipient),
  foreign key (owner_id, vault_id, recipient) references clave_internal.devices on delete cascade,
  foreign key (owner_id, vault_id, distribution_seq) references clave_internal.device_entries on delete cascade
);
create index device_envelope_origin on clave_internal.device_envelopes (owner_id, vault_id, distribution_seq);

-- Aucun accès direct, même via un futur GRANT aux rôles de l’API.
-- RLS isole les comptes, les fonctions contrôlent le coffre et les appareils.
do $$
declare
  t text;
  predicate constant text := $p$owner_id = (select clave_internal.account_id())
    and (select clave_internal.claims() ->> 'is_anonymous') = 'false'$p$;
begin
  foreach t in array array['device_heads','devices','device_entries','device_requests','device_envelopes']
  loop
    execute format('alter table clave_internal.%I enable row level security', t);
    execute format('alter table clave_internal.%I force row level security', t);
    execute format('revoke all on clave_internal.%I from public, anon, authenticated, service_role, clave_verifier', t);
    execute format('create policy registry_account on clave_internal.%I to clave_registry_writer
      using (%s) with check (%s)', t, predicate, predicate);
    execute format('grant select on clave_internal.%I to clave_registry_writer', t);
  end loop;
end $$;

grant update (seq, head_hash, epoch, distribution_seq) on clave_internal.device_heads to clave_registry_writer;
grant insert, update (display_name, platform, last_seen, authorized_at, revoked_at, device_role, first_epoch)
  on clave_internal.devices to clave_registry_writer;
grant insert on clave_internal.device_entries to clave_registry_writer;
grant insert, update (decision, decision_seq) on clave_internal.device_requests to clave_registry_writer;
grant insert, delete on clave_internal.device_envelopes to clave_registry_writer;
