//! Contrat local de transport d’un document v6 complet. Pas de commande
//! Tauri ni de réseau. Le contexte provient du registre épinglé par Rust.
use super::*;
use sha2::Digest;

#[derive(Clone, Copy)]
pub(crate) struct Context {
    pub project: [u8; 16],
    pub owner: [u8; 16],
    pub vault: [u8; 16],
    pub epoch: u64,
    pub revision: u64,
}

impl Context {
    fn prefix(self) -> Result<Vec<u8>, StoreError> {
        let valid = 1..=i64::MAX as u64;
        if !valid.contains(&self.epoch) || !valid.contains(&self.revision) {
            return Err(StoreError::InvalidVersion);
        }
        let mut prefix = b"CLV6".to_vec();
        prefix.extend(self.epoch.to_be_bytes());
        prefix.extend(self.revision.to_be_bytes());
        Ok(prefix)
    }

    fn aad(self) -> Result<Vec<u8>, StoreError> {
        let mut aad = b"clave/cloud/document/v1".to_vec();
        aad.extend(self.project);
        aad.extend(self.owner);
        aad.extend(self.vault);
        aad.extend(self.prefix()?);
        Ok(aad)
    }
}

impl Header {
    // configure() utilise aussi le marqueur de compatibilité legacy_access
    // pour les créations v6. Vérifier les profils réels de chaque emplacement.
    fn archivable(&self) -> bool {
        self.version == VERSION
            && self.auth.version == AUTH_VERSION
            && self.auth.kdf == KDF_NAME
            && self
                .auth
                .recovery
                .as_ref()
                .is_none_or(|slot| slot.kdf == KDF_NAME)
    }
}

impl PasswordStore {
    pub(crate) fn cloud_document(
        &self,
        context: Context,
        sync: &[u8; 32],
    ) -> Result<Vec<u8>, StoreError> {
        let _writer = self.writer()?;
        let key = self.require_key()?;
        let raw = Zeroizing::new(read_bounded(&self.data_file, MAX_VAULT_BYTES)?);
        let bundle = Bundle::parse(&raw)?;
        if !bundle.header.archivable() {
            return Err(StoreError::InvalidVersion);
        }
        bundle.open(key)?;
        let encrypted = Self::encrypt_payload_with_aad(sync, raw.as_bytes(), &context.aad()?)?;
        let mut document = context.prefix()?;
        document.extend(STANDARD.decode(encrypted).map_err(|_| StoreError::Crypto)?);
        Ok(document)
    }

    /// La révision du point est distincte de celle du coffre courant.
    /// L’appelant devra publier par comparaison de révision après cette opération.
    pub(crate) fn restore_cloud_point(
        &self,
        context: Context,
        sync: &[u8; 32],
        document: &[u8],
        digest: &[u8; 32],
        expected_local: &[u8; 32],
    ) -> Result<(), StoreError> {
        if document.len() as u64 > MAX_VAULT_BYTES + 48
            || document.len() <= 48
            || !document.starts_with(&context.prefix()?)
            || Sha256::digest(document).as_slice() != digest
        {
            return Err(StoreError::InvalidVersion);
        }
        let raw = Zeroizing::new(Self::decrypt_payload_with_aad(
            sync,
            &STANDARD.encode(&document[20..]),
            &context.aad()?,
        )?);
        let archived =
            Bundle::parse(std::str::from_utf8(&raw).map_err(|_| StoreError::UnsupportedFormat)?)?;
        let _writer = self.writer()?;
        let key = self.require_key()?;
        let local = Zeroizing::new(read_bounded(&self.data_file, MAX_VAULT_BYTES)?);
        if Sha256::digest(local.as_bytes()).as_slice() != expected_local {
            return Err(StoreError::StaleEntry);
        }
        let current = Bundle::parse(&local)?;
        if !current.header.archivable()
            || !archived.header.archivable()
            || current.header.generation != archived.header.generation
        {
            return Err(StoreError::InvalidVersion);
        }
        let state = causal::Ledger::restore(&current.open(key)?, &archived.open(key)?)?;
        let bytes = Bundle::seal(current.header, key, &state)?;
        if !self.verified_replace(bytes, &state, Some(key), |_, _| Ok(()))? {
            return Err(StoreError::UncertainWrite);
        }
        Ok(())
    }
}
