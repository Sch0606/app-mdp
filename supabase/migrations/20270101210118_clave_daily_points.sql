-- Aucune extension installée, aucun abonnement Cron ici.
-- Sept copies indépendantes. Une corruption ne doit pas contaminer sept dates.
create role clave_archivist nologin noinherit nobypassrls;
grant usage on schema clave_internal,public to clave_archivist;
grant select on public.clave_vaults to clave_archivist;
grant select (owner_id,vault_id,epoch) on clave_internal.device_heads to clave_archivist;
create policy archive_sources on public.clave_vaults for select to clave_archivist using (true);
create policy archive_scopes on clave_internal.device_heads for select to clave_archivist using (true);

create table clave_internal.vault_points (
  owner_id uuid not null,
  vault_id uuid not null,
  day_utc date not null,
  created_at timestamptz not null,
  revision bigint not null check (revision > 0),
  epoch bigint not null check (epoch > 0),
  format smallint not null default 6 check (format = 6),
  size_bytes integer not null check (size_bytes between 81 and 4194304),
  digest bytea not null check (octet_length(digest) = 32),
  document bytea not null,
  verified_at timestamptz,
  primary key (owner_id,vault_id,day_utc),
  foreign key (owner_id,vault_id) references clave_internal.device_heads(owner_id,vault_id) on delete cascade,
  check (day_utc = (created_at at time zone 'UTC')::date),
  check (verified_at is null or verified_at >= created_at)
);
alter table clave_internal.vault_points enable row level security;
alter table clave_internal.vault_points force row level security;
revoke all on clave_internal.vault_points from public,anon,authenticated,service_role,clave_verifier;
create policy archive_worker on clave_internal.vault_points to clave_archivist using (true) with check (true);
grant select,insert,delete,update (verified_at) on clave_internal.vault_points to clave_archivist;
create policy archive_reader on clave_internal.vault_points for select to clave_registry_writer
  using (owner_id = (select clave_internal.account_id()) and (select clave_internal.claims()->>'is_anonymous') = 'false'
    and verified_at is not null);
grant select on clave_internal.vault_points to clave_registry_writer;

-- Marqueur de reprise sans donnée du coffre, une ligne au plus par compte.
create table clave_internal.archive_failures (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  attempted_at timestamptz not null
);
alter table clave_internal.archive_failures enable row level security;
alter table clave_internal.archive_failures force row level security;
revoke all on clave_internal.archive_failures from public,anon,authenticated,service_role,clave_verifier;
create policy archive_retry on clave_internal.archive_failures to clave_archivist using (true) with check (true);
grant select,insert,update,delete on clave_internal.archive_failures to clave_archivist;

-- CLS6, époque et révision en ordre réseau, nonce et chiffré authentifié.
-- L’authenticité et le format interne restent à vérifier par le poste.
create function clave_internal.point_valid(p clave_internal.vault_points)
returns boolean language sql immutable strict security invoker set search_path = ''
as $$
  select p.format = 6 and p.size_bytes = octet_length(p.document)
    and substring(p.document from 1 for 20) = '\x434c5336'::bytea || int8send(p.epoch) || int8send(p.revision)
    and sha256(p.document) = p.digest
$$;
revoke all on function clave_internal.point_valid(clave_internal.vault_points)
  from public,anon,authenticated,service_role,clave_verifier;
grant execute on function clave_internal.point_valid(clave_internal.vault_points)
  to clave_archivist,clave_registry_writer;

grant clave_archivist,clave_registry_writer to current_user;
grant create on schema clave_internal to clave_archivist,clave_registry_writer;
set role clave_archivist;

-- Une exécution = une transaction bornée. Pas de date injectable, même par Cron.
create function clave_internal.archive_daily()
returns table (saved integer, failed integer)
language plpgsql security definer set search_path = ''
as $$
declare
  started constant timestamptz := clock_timestamp();
  today constant date := (started at time zone 'UTC')::date;
  source record;
  copy clave_internal.vault_points;
begin
  saved := 0;
  failed := 0;
  if not pg_try_advisory_xact_lock(332, 61226) then return next; return; end if;
  for source in
    select v.owner_id,h.vault_id,h.epoch,v.revision,v.ciphertext
      from public.clave_vaults v
      left join clave_internal.device_heads h on h.owner_id = v.owner_id
      left join clave_internal.archive_failures f on f.owner_id = v.owner_id
      where not exists (select from clave_internal.vault_points p
        where p.owner_id = v.owner_id and p.vault_id = h.vault_id
          and p.day_utc = today and p.verified_at is not null)
      order by f.attempted_at nulls first,v.owner_id limit 16
  loop
    begin
      insert into clave_internal.vault_points
        (owner_id,vault_id,day_utc,created_at,revision,epoch,size_bytes,digest,document)
        values (source.owner_id,source.vault_id,today,started,source.revision,source.epoch,
          octet_length(source.ciphertext),sha256(source.ciphertext),source.ciphertext);
      select * into strict copy from clave_internal.vault_points p
        where p.owner_id = source.owner_id and p.vault_id = source.vault_id and p.day_utc = today;
      if copy.verified_at is not null or copy.revision <> source.revision or copy.epoch <> source.epoch
        or copy.document <> source.ciphertext or clave_internal.point_valid(copy) is not true
      then raise exception 'Copie invalide'; end if;
      update clave_internal.vault_points p set verified_at = clock_timestamp()
        where p.owner_id = copy.owner_id and p.vault_id = copy.vault_id and p.day_utc = today
        returning * into strict copy;
      if copy.verified_at is null or copy.document <> source.ciphertext
        or clave_internal.point_valid(copy) is not true then raise exception 'Vérification impossible'; end if;

      -- Inclure le huitième jour dans la transaction avant toute éviction.
      delete from clave_internal.vault_points p
        where p.owner_id = source.owner_id and p.vault_id = source.vault_id and p.day_utc in (
          select a.day_utc from clave_internal.vault_points a
            where a.owner_id = source.owner_id and a.vault_id = source.vault_id
              and a.verified_at is not null and clave_internal.point_valid(a) order by a.day_utc desc offset 7
        );
      delete from clave_internal.archive_failures where owner_id = source.owner_id;
      saved := saved + 1;
    exception when others then
      -- Le sous-bloc annule aussi toute éviction. Ne jamais journaliser SQLERRM.
      insert into clave_internal.archive_failures values (source.owner_id,clock_timestamp())
        on conflict (owner_id) do update set attempted_at = excluded.attempted_at;
      failed := failed + 1;
    end;
  end loop;
  return next;
end $$;
revoke all on function clave_internal.archive_daily() from public,anon,authenticated,service_role,clave_verifier;
reset role;
grant execute on function clave_internal.archive_daily() to current_user;
set role clave_registry_writer;

-- Aucun chemin SQL de restauration en écriture. L’administrateur actif doit
-- avoir été admis au plus tard à l’époque de la copie demandée.
create function clave_internal.read_points(p_project uuid,p_vault uuid,p_actor uuid,p_head bytea,p_day date)
returns table (day_utc date,created_at timestamptz,revision bigint,epoch bigint,format smallint,
  size_bytes integer,digest bytea,verified_at timestamptz,document bytea)
language plpgsql security definer set search_path = ''
as $$
declare first_allowed bigint; current_epoch bigint;
begin
  if (clave_internal.claims()->>'aal') is distinct from 'aal2' then raise exception 'Validation requise'; end if;
  select d.first_epoch,h.epoch into strict first_allowed,current_epoch from clave_internal.device_heads h
    join clave_internal.devices d using (owner_id,vault_id)
    where h.owner_id = clave_internal.account_id() and h.vault_id = p_vault and h.project_id = p_project
      and h.head_hash = p_head and d.device_id = p_actor and d.device_role = 'Admin'
      and d.revoked_at is null for share of h;
  return query select p.day_utc,p.created_at,p.revision,p.epoch,p.format,p.size_bytes,p.digest,p.verified_at,
      case when p_day is not null then p.document end
    from clave_internal.vault_points p where p.owner_id = clave_internal.account_id() and p.vault_id = p_vault
      and p.verified_at is not null and p.epoch >= first_allowed and p.epoch = current_epoch
      and (p_day is null or p.day_utc = p_day) and clave_internal.point_valid(p)
    order by p.day_utc desc;
end $$;
revoke all on function clave_internal.read_points(uuid,uuid,uuid,bytea,date)
  from public,anon,authenticated,service_role;
grant execute on function clave_internal.read_points(uuid,uuid,uuid,bytea,date) to clave_verifier;
reset role;
revoke create on schema clave_internal from clave_archivist,clave_registry_writer;
revoke clave_archivist,clave_registry_writer from current_user;

-- Le banc PGlite ne possède pas pg_cron. Une base hébergée le planifie à la migration.
do $job$
begin
  if exists (select from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('clave-v6-daily','*/15 * * * *',
      'select * from clave_internal.archive_daily()');
  end if;
end $job$;
