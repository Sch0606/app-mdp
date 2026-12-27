-- Étape 3.3B uniquement, après contrôle de la capacité, de pg_cron et du rôle.
-- Nom stable par utilisateur. Fréquence indépendante de la zone de cron.
-- La fonction détermine elle-même la journée UTC et ne recrée pas une copie.
select cron.schedule('clave-v6-daily','*/15 * * * *',
  'select * from clave_internal.archive_daily()');
