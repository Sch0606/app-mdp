//! Stockage du code d’appairage local, indépendant des sessions Cloud.
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub(crate) fn reference(token: &str) -> String {
    data_encoding::HEXLOWER.encode(&Sha256::digest(token.as_bytes()))
}

fn name(id: &str) -> Result<String, ()> {
    if id.len() != 64 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(());
    }
    Ok(format!("autofill.v1.{id}"))
}

pub(crate) fn read(id: &str) -> Result<Zeroizing<String>, ()> {
    let bytes = backend::read(&name(id)?)?;
    if bytes.len() != 48 || !bytes.iter().all(u8::is_ascii_alphanumeric) {
        return Err(());
    }
    let token = Zeroizing::new(std::str::from_utf8(&bytes).map_err(|_| ())?.to_owned());
    if reference(&token) != id {
        return Err(());
    }
    Ok(token)
}

pub(crate) fn save(token: &str) -> Result<String, ()> {
    let id = reference(token);
    backend::write(&name(&id)?, token.as_bytes())?;
    if read(&id)?.as_str() != token {
        return Err(());
    }
    Ok(id)
}

pub(crate) fn remove(id: &str) {
    if let Ok(slot) = name(id) {
        backend::delete(&slot);
    }
}

#[cfg(not(test))]
mod backend {
    use crate::cloud::storage::{Backend, Native, Secret};

    fn keychain() -> &'static dyn Backend {
        // Le trousseau de session macOS fonctionne aussi sans signature Apple.
        Native.login_keychain().unwrap_or(&Native)
    }

    pub(super) fn read(slot: &str) -> Result<Secret, ()> {
        keychain().read(slot)?.ok_or(())
    }
    pub(super) fn write(slot: &str, data: &[u8]) -> Result<(), ()> {
        keychain().write(slot, data)
    }
    pub(super) fn delete(slot: &str) {
        let _ = keychain().delete(slot);
    }
}

#[cfg(test)]
mod backend {
    use crate::cloud::storage::Secret;
    use std::{
        collections::HashMap,
        sync::{LazyLock, Mutex},
    };

    static ITEMS: LazyLock<Mutex<HashMap<String, Secret>>> = LazyLock::new(Default::default);

    pub(super) fn read(slot: &str) -> Result<Secret, ()> {
        ITEMS.lock().unwrap().get(slot).cloned().ok_or(())
    }
    pub(super) fn write(slot: &str, data: &[u8]) -> Result<(), ()> {
        ITEMS
            .lock()
            .unwrap()
            .insert(slot.into(), Secret::new(data.to_vec()));
        Ok(())
    }
    pub(super) fn delete(slot: &str) {
        ITEMS.lock().unwrap().remove(slot);
    }
}
