-- Substituts locaux des interfaces hébergées, avec les anciens droits par défaut.
create role anon;
create role authenticated;
create role service_role bypassrls;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
create schema auth;
create table auth.users (id uuid primary key, raw_user_meta_data jsonb, is_anonymous boolean default false);
create function auth.jwt() returns jsonb language sql stable as $$
  select current_setting('request.jwt.claims', true)::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$
  select (auth.jwt()->>'sub')::uuid $$;
create schema realtime;
create table realtime.messages (extension text, topic text, private boolean, event text, payload jsonb);
alter table realtime.messages enable row level security;
grant usage on schema realtime, auth to authenticated;
grant select, insert on realtime.messages to authenticated;
create function realtime.topic() returns text language sql stable as $$
  select current_setting('realtime.topic', true) $$;
create function realtime.send(jsonb,text,text,boolean) returns void language sql as $$
  insert into realtime.messages values ('broadcast',$3,$4,$2,$1) $$;
