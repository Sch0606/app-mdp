-- Recette du premier compte uniquement. Zéro ligne si le projet est vide
-- ou comporte plusieurs comptes. Aucun identifiant, contenu ou secret en sortie.
with compte as (
  select id from auth.users where (select count(*) from auth.users) = 1
), origine as (
  select c.id, o.commitment, h.head_hash, h.seq, h.epoch, h.distribution_seq,
         e.head_hash as tete_initiale, e.entry, d.device_role, d.authorized_at,
         d.revoked_at, d.first_epoch, b.recipient is not null as enveloppe,
         -- Reconstituer le JSON compact dans l’ordre exact du protocole Rust v1.
         array_to_json(array(select get_byte(uuid_send(d.device_id), i)
           from generate_series(0, 15) i order by i)) as identifiant,
         array_to_json(array(select get_byte(d.signing, i)
           from generate_series(0, 64) i order by i)) as signature,
         array_to_json(array(select get_byte(d.receiving, i)
           from generate_series(0, 1183) i order by i)) as reception
  from compte c
  left join clave_internal.device_origins o on o.owner_id = c.id
  left join clave_internal.device_heads h on (h.owner_id, h.vault_id) = (o.owner_id, o.vault_id)
    and h.project_id = '01a2b39c-5985-74e8-9d0f-1a50a5f3d79c'::uuid
  left join clave_internal.device_entries e on (e.owner_id, e.vault_id) = (h.owner_id, h.vault_id)
    and e.seq = 1 and e.action = 'Create' and e.epoch = 1
  left join clave_internal.devices d on (d.owner_id, d.vault_id, d.device_id) = (e.owner_id, e.vault_id, e.actor)
  left join clave_internal.device_envelopes b on (b.owner_id, b.vault_id, b.recipient) = (d.owner_id, d.vault_id, d.device_id)
    and b.distribution_seq = 1
), controle as (
  select *, format('{"id":%s,"signing":%s,"receiving":%s}', identifiant, signature, reception) as identite
  from origine
)
select device_role as role,
       case when commitment is null then 'origine absente'
            when revoked_at is not null then 'révoqué'
            when authorized_at is null then 'en attente'
            else 'actif' end as etat,
       (entry #> '{change,action,Create,identity}' = identite::jsonb
         and commitment = sha256(convert_to(format(
           '["clave/device/v1/p256-sha256/mlkem768/hkdf-sha256/aes256gcm","signup",%s]',
           identite), 'UTF8'))) is true as identite_conforme,
       (seq = 1 and epoch = 1 and first_epoch = 1 and distribution_seq = 1
         and head_hash = tete_initiale and entry #>> '{change,action,Create,role}' = 'Admin'
         and enveloppe) is true as racine_complete,
       (select count(*) from clave_internal.devices where owner_id = c.id) as appareils,
       (select count(*) from clave_internal.device_entries where owner_id = c.id) as entrees,
       (select count(*) from clave_internal.device_envelopes where owner_id = c.id) as enveloppes,
       (select count(*) from clave_internal.origin_challenges where owner_id = c.id) as defis,
       (select count(*) from public.clave_vaults where owner_id = c.id) as coffres
from controle c;
