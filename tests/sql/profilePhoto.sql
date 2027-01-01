-- Deux comptes et trois sessions éphémères. Aucune lecture des profils existants.
begin;
do $$
declare
  alice uuid := gen_random_uuid();
  bob uuid := gen_random_uuid();
  pc1 uuid := gen_random_uuid();
  pc2 uuid := gen_random_uuid();
  pc3 uuid := gen_random_uuid();
  claims jsonb := jsonb_build_object('role','authenticated','aud','authenticated',
    'is_anonymous',false,'aal','aal1','amr','[{"method":"password"}]'::jsonb,
    'exp',extract(epoch from now())::bigint + 60);
  first_photo text := 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  second_photo text := 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';
begin
  if has_function_privilege('anon','public.clave_profile_photo(text,text)','execute')
    then raise exception 'Accès anonyme'; end if;
  insert into auth.users(id) values (alice),(bob);
  insert into auth.sessions(id,user_id,aal) values (pc1,alice,'aal1'),(pc2,alice,'aal2'),(pc3,bob,'aal1');
  set local role authenticated;
  perform set_config('request.jwt.claims',(claims || jsonb_build_object('sub',alice,'session_id',pc1))::text,true);
  if public.clave_profile_photo('lire') is distinct from '{"photo":null}'::jsonb
    then raise exception 'Profil déjà rempli'; end if;
  perform public.clave_profile_photo('importer',first_photo);
  perform set_config('request.jwt.claims',(claims || jsonb_build_object('sub',alice,'session_id',pc2,'aal','aal2'))::text,true);
  if public.clave_profile_photo('lire')->>'photo' is distinct from first_photo
    then raise exception 'Photo absente sur le deuxième ordinateur'; end if;
  perform public.clave_profile_photo('enregistrer',second_photo);
  if public.clave_profile_photo('importer',first_photo)->>'photo' is distinct from second_photo
    then raise exception 'Ancienne photo réimportée'; end if;
  perform set_config('request.jwt.claims',(claims || jsonb_build_object('sub',bob,'session_id',pc3))::text,true);
  if exists (select from clave_profiles.photos where owner_id = alice)
     or public.clave_profile_photo('lire') is distinct from '{"photo":null}'::jsonb
    then raise exception 'Photo visible par un autre compte'; end if;
  begin
    insert into clave_profiles.photos(owner_id,photo) values (alice,second_photo);
    raise exception 'Écriture intercompte autorisée';
  exception when insufficient_privilege then null;
  end;
  reset role;
  insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at)
    values(gen_random_uuid(),alice,'totp','verified',now(),now());
  set local role authenticated;
  perform set_config('request.jwt.claims',(claims || jsonb_build_object('sub',alice,'session_id',pc1))::text,true);
  begin
    perform public.clave_profile_photo('lire');
    raise exception 'Double authentification ignorée';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims',(claims || jsonb_build_object('sub',alice,'session_id',pc2,'aal','aal2'))::text,true);
  perform public.clave_profile_photo('enregistrer','');
  if public.clave_profile_photo('importer',first_photo)->>'photo' is distinct from ''
    then raise exception 'Photo supprimée réapparue'; end if;
  reset role;
end $$;
select 'ok' as test_photo;
rollback;
