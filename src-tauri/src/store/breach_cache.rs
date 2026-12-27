//! Cache facultatif, indépendant du format du coffre et de ses sauvegardes.
use super::{
    read_bounded, write_private_file, PasswordStore, SecretKey, Sha256, StoreError, Zeroizing,
};
use crate::breach::Cache;

const AAD: &[u8] = b"clave-breach-cache-v1";
const MAX_BYTES: u64 = 16 * 1024 * 1024;

impl PasswordStore {
    pub(crate) fn breach_index_key(&self) -> Result<SecretKey, StoreError> {
        let mut key = SecretKey::default();
        hkdf::Hkdf::<Sha256>::new(None, self.require_key()?)
            .expand(b"clave-breach-index-v1", &mut *key)
            .map_err(|_| StoreError::Crypto)?;
        Ok(key)
    }

    pub(crate) fn load_breach_cache(&self) -> Result<Cache, StoreError> {
        let raw = read_bounded(&self.legacy_file.with_extension("breaches"), MAX_BYTES)?;
        let data = Zeroizing::new(Self::decrypt_payload_with_aad(
            self.require_key()?,
            &raw,
            AAD,
        )?);
        Ok(serde_json::from_slice(&data)?)
    }

    pub(crate) fn save_breach_cache(&self, cache: &Cache) -> Result<(), StoreError> {
        let data = Zeroizing::new(serde_json::to_vec(cache)?);
        let encrypted = Self::encrypt_payload_with_aad(self.require_key()?, &data, AAD)?;
        if encrypted.len() as u64 > MAX_BYTES {
            return Err(StoreError::TooLarge);
        }
        write_private_file(
            &self.legacy_file.with_extension("breaches"),
            encrypted.as_bytes(),
        )?;
        Ok(())
    }
}
