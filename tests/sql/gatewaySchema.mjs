// Installation dans les bases jetables créées par localDatabase uniquement.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import * as migrations from './migrations.mjs'

export async function installGateway(db, connect) {
  const file = path => readFile(new URL(path, import.meta.url), 'utf8')
  const rows = async q => (await db.query(q)).rows
  await db.exec(await file('./hosted.sql'))
  await db.exec(`create table auth.sessions(id uuid primary key,user_id uuid references auth.users on delete cascade,
    aal text, not_after timestamptz);
    create table auth.mfa_factors(id uuid primary key,user_id uuid references auth.users on delete cascade,
      factor_type text, status text, created_at timestamptz, updated_at timestamptz);
    create role deployer createrole bypassrls;
    grant create on schema public to deployer;
    grant usage on schema realtime to deployer;
    grant usage on schema auth to deployer;
    grant select,references,trigger on auth.users,auth.sessions to deployer;
    grant select on auth.mfa_factors to deployer;
    -- Droit du propriétaire hébergé nécessaire pour FOR SHARE sur la session.
    grant update(aal) on auth.sessions to deployer;
    alter table realtime.messages owner to deployer;
    grant create on database "${(await rows('select current_database() as name'))[0].name}" to deployer;
    ${connect ? 'set session authorization deployer' : 'set role deployer'};`)
  for (const name of [migrations.vault, migrations.devices, migrations.transactions, migrations.gateway, migrations.sync, migrations.realtime, migrations.pairing, migrations.enrollment, migrations.photos, migrations.emailSync, migrations.daily, migrations.roles, migrations.privateVault]) {
    await db.exec('begin; set local role deployer;\n' + await migrations.sql(name) + '\ncommit;')
  }
  await db.exec(connect ? 'reset session authorization' : 'reset role')
  if (connect) assert.deepEqual(await rows(`select pg_has_role('deployer','clave_verifier','SET') as verifier,
    pg_has_role('deployer','clave_registry_writer','SET') as writer`), [{ verifier: true, writer: false }])
}
