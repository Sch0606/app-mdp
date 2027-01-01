-- Une ligne par compte, indépendante du coffre et du registre des ordinateurs.
-- L’absence de ligne autorise un premier import. Une ligne vide marque un retrait.
create schema clave_profiles;
revoke all on schema clave_profiles from public, anon, service_role;
grant usage on schema clave_profiles to authenticated;

-- Seul ce contrôle a besoin de lire les sessions et les facteurs gérés par Auth.
-- Ne donner au client ni accès à ces tables ni moyen de choisir un propriétaire.
create function clave_profiles.current_owner()
returns uuid language sql stable security definer set search_path = ''
as $$
  select s.user_id from auth.sessions s
  where s.user_id = auth.uid()
    and s.id = (auth.jwt()->>'session_id')::uuid
    and auth.jwt()->>'role' = 'authenticated'
    and auth.jwt()->>'aud' = 'authenticated'
    and auth.jwt()->>'is_anonymous' = 'false'
    and (auth.jwt()->>'exp')::bigint > extract(epoch from now())
    and (s.not_after is null or s.not_after > now())
    and not (auth.jwt()->'amr' @> '[{"method":"recovery"}]'::jsonb)
    and (
      (s.aal::text = 'aal2' and auth.jwt()->>'aal' = 'aal2')
      or not exists (select from auth.mfa_factors f
                     where f.user_id = s.user_id and f.status = 'verified')
    )
$$;
revoke all on function clave_profiles.current_owner() from public, anon, service_role;
grant execute on function clave_profiles.current_owner() to authenticated;

create table clave_profiles.photos (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  photo text not null check (
    octet_length(photo) <= 400000 and (
      photo = '' or photo like 'data:image/webp;base64,UklGR%'
      or photo like 'data:image/png;base64,iVBORw0KGgo%'
    )
  )
);
alter table clave_profiles.photos enable row level security;
alter table clave_profiles.photos force row level security;
revoke all on clave_profiles.photos from public, anon, authenticated, service_role;
grant select, insert, update (photo) on clave_profiles.photos to authenticated;
create policy photo_du_compte on clave_profiles.photos for all to authenticated
  using (owner_id = (select clave_profiles.current_owner()))
  with check (owner_id = (select clave_profiles.current_owner()));

create function public.clave_profile_photo(p_action text, p_photo text default null)
returns jsonb language plpgsql volatile security invoker set search_path = ''
as $$
declare
  account uuid := clave_profiles.current_owner();
  thumbnail text;
begin
  if account is null then raise exception 'Session refusée' using errcode = '42501'; end if;
  if p_action = 'importer' and p_photo <> '' then
    insert into clave_profiles.photos (owner_id, photo) values (account, p_photo)
      on conflict (owner_id) do nothing;
  elsif p_action = 'enregistrer' and p_photo is not null then
    insert into clave_profiles.photos (owner_id, photo) values (account, p_photo)
      on conflict (owner_id) do update set photo = excluded.photo;
  elsif p_action is distinct from 'lire' or p_photo is not null then
    raise exception 'Opération non valide';
  end if;
  select photo into thumbnail from clave_profiles.photos where owner_id = account;
  return jsonb_build_object('photo', thumbnail);
end
$$;
revoke all on function public.clave_profile_photo(text, text) from public, anon, service_role;
grant execute on function public.clave_profile_photo(text, text) to authenticated;
