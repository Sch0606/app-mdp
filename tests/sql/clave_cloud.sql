-- Uniquement dans une base de test jetable, après la migration.
-- Les deux utilisateurs sont synthétiques. Ne pas exécuter sur le projet hébergé.
begin;
insert into auth.users (id) values
  ('00000000-0000-4000-8000-000000000001'),
  ('00000000-0000-4000-8000-000000000002');
insert into public.clave_vaults values
  ('00000000-0000-4000-8000-000000000001', 1, decode('01','hex')),
  ('00000000-0000-4000-8000-000000000002', 2, decode('02','hex'));

do $$
begin
  if has_table_privilege('anon','public.clave_vaults','select')
    or has_table_privilege('service_role','public.clave_vaults','select,insert,update,delete,truncate')
    or has_table_privilege('authenticated','public.clave_vaults','insert,update,delete,truncate')
    or has_function_privilege('authenticated','clave_internal.notify_vault_change()','execute')
  then raise exception 'Privilèges excessifs'; end if;
end $$;

set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","is_anonymous":false}';
do $$
begin
  if (select count(*) from public.clave_vaults) <> 1
    or not exists (select from public.clave_vaults where revision=1)
  then raise exception 'Isolation du premier compte'; end if;
  begin
    update public.clave_vaults set revision=3;
    raise exception 'Écriture non autorisée';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into realtime.messages (extension, topic, private)
      values ('broadcast', 'clave:00000000-0000-4000-8000-000000000001', true);
    raise exception 'Émission cliente non autorisée';
  exception when insufficient_privilege then null;
  end;
end $$;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000002","is_anonymous":false}';
do $$
begin
  if (select count(*) from public.clave_vaults) <> 1
    or not exists (select from public.clave_vaults where revision=2)
  then raise exception 'Isolation du second compte'; end if;
end $$;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000002","is_anonymous":true}';
do $$
begin
  if exists (select from public.clave_vaults) then raise exception 'Compte anonyme'; end if;
end $$;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000002"}';
do $$
begin
  if exists (select from public.clave_vaults) then raise exception 'Jeton incomplet'; end if;
end $$;
reset role;
rollback;
