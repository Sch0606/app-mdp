//! Le fichier local ne contient qu’un identifiant aléatoire de trousseau.
//! Une écriture interrompue laisse le marqueur en attente et interdit la reprise.
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

use super::transport::AUTH;
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;
use zeroize::{Zeroize, Zeroizing};

pub(super) type Secret = Zeroizing<Vec<u8>>;

pub(super) enum DeviceWriteError {
    Unavailable,
    #[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
    MissingEntitlement,
}

pub(super) trait Backend: Send {
    fn read(&self, slot: &str) -> Result<Option<Secret>, ()>;
    fn write(&self, slot: &str, data: &[u8]) -> Result<(), ()>;
    fn delete(&self, slot: &str) -> Result<(), ()>;

    fn add_device(&self, slot: &str, data: &[u8]) -> Result<(), DeviceWriteError> {
        if !matches!(self.read(slot), Ok(None)) {
            return Err(DeviceWriteError::Unavailable);
        }
        self.write(slot, data)
            .map_err(|_| DeviceWriteError::Unavailable)
    }

    fn login_keychain(&self) -> Option<&dyn Backend> {
        None
    }
}

#[cfg(target_os = "macos")]
pub(super) use macos::Keychain::DataProtection as Native;
#[cfg(not(target_os = "macos"))]
pub(super) struct Native;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Record {
    project: String,
    slot: String,
    pub user: String,
    pub refresh: String,
}

impl Drop for Record {
    fn drop(&mut self) {
        self.refresh.zeroize();
    }
}

pub(super) struct Storage {
    active: PathBuf,
    pending: PathBuf,
    slot: Option<String>,
    backend: Box<dyn Backend>,
}

impl Storage {
    pub fn new(dir: PathBuf, backend: impl Backend + 'static) -> Self {
        Self {
            active: dir.join("cloud-session-v1"),
            pending: dir.join("cloud-session-v1.pending"),
            slot: None,
            backend: Box::new(backend),
        }
    }

    pub fn enabled(&self) -> bool {
        self.slot.is_some()
    }

    // Le marqueur provisoire ne sert qu’au nettoyage. Il ne faut ni réutiliser
    // son emplacement pour un autre compte, ni annoncer une déconnexion locale
    // tant qu’un marqueur actif peut encore être repris au démarrage.
    pub fn cleanup_pending(&self) -> bool {
        self.enabled()
            && matches!(self.active.try_exists(), Ok(false))
            && matches!(self.pending.try_exists(), Ok(true))
            && self.sync_dir().is_ok()
    }

    pub fn sync_status(&self, account: &str) -> super::Status {
        match self.active.parent() {
            Some(dir) => super::devices::sync_status(dir, &*self.backend, account),
            None => super::Status::Indisponible,
        }
    }

    pub fn load(&mut self) -> Result<Option<Record>, ()> {
        let interrupted = self.pending.try_exists().map_err(|_| ())?;
        let path = if interrupted {
            &self.pending
        } else {
            &self.active
        };
        if !path.try_exists().map_err(|_| ())? {
            return Ok(None);
        }
        let mut id = String::new();
        fs::File::open(path)
            .map_err(|_| ())?
            .take(33)
            .read_to_string(&mut id)
            .map_err(|_| ())?;
        if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(());
        }
        let slot = format!("v1.{id}");
        self.slot = Some(slot.clone());
        if interrupted {
            return Ok(None);
        }
        let Some(bytes) = self.backend.read(&slot)? else {
            return Ok(None);
        };
        let Ok(record) = serde_json::from_slice::<Record>(&bytes) else {
            return Ok(None);
        };
        if record.slot != slot
            || record.project != AUTH
            || record.user.is_empty()
            || record.refresh.is_empty()
        {
            return Ok(None);
        }
        Ok(Some(record))
    }

    // Suspendre la reprise pendant une écriture, une association ou une déconnexion.
    pub fn suspend(&self) -> Result<(), ()> {
        fs::rename(&self.active, &self.pending).map_err(|_| ())?;
        self.sync_dir()
    }

    pub fn resume(&self) -> Result<(), ()> {
        fs::rename(&self.pending, &self.active).map_err(|_| ())?;
        self.sync_dir()
    }

    fn sync_dir(&self) -> Result<(), ()> {
        #[cfg(unix)]
        fs::File::open(self.active.parent().ok_or(())?)
            .and_then(|d| d.sync_all())
            .map_err(|_| ())?;
        Ok(())
    }

    pub fn save(&mut self, user: &str, refresh: &str) -> Result<(), ()> {
        if self.slot.is_none() {
            if self.active.try_exists().map_err(|_| ())? {
                return Err(());
            }
            let mut random = [0; 16];
            OsRng.try_fill_bytes(&mut random).map_err(|_| ())?;
            let id = data_encoding::HEXLOWER.encode(&random);
            let slot = format!("v1.{id}");
            // Tester la disponibilité avant de créer un fichier de reprise.
            if self.backend.read(&slot)?.is_some() {
                return Err(());
            }
            let dir = self.active.parent().ok_or(())?;
            fs::create_dir_all(dir).map_err(|_| ())?;
            let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|_| ())?;
            file.write_all(id.as_bytes()).map_err(|_| ())?;
            file.as_file().sync_all().map_err(|_| ())?;
            file.persist_noclobber(&self.pending).map_err(|_| ())?;
            self.slot = Some(slot);
            self.sync_dir()?;
        }
        let slot = self.slot.as_ref().ok_or(())?;
        let record = Record {
            slot: slot.clone(),
            project: AUTH.to_owned(),
            user: user.to_owned(),
            refresh: refresh.to_owned(),
        };
        let bytes = Secret::new(serde_json::to_vec(&record).map_err(|_| ())?);
        self.backend.write(slot, &bytes)?;
        if self.backend.read(slot)?.as_deref() != Some(&*bytes) {
            return Err(());
        }
        self.resume()
    }

    pub fn clear(&mut self) -> Result<(), ()> {
        // Même si le trousseau est verrouillé, un marqueur suspendu ne sera jamais repris.
        if self.active.try_exists().map_err(|_| ())?
            && !self.pending.try_exists().map_err(|_| ())?
        {
            let _ = self.suspend();
        }
        if let Some(slot) = &self.slot {
            // Après un premier enregistrement refusé, la suppression peut
            // être refusée elle aussi alors que l’emplacement est resté vide.
            // Seule une relecture confirmant l’absence autorise l’oubli.
            let _ = self.backend.delete(slot);
            if self.backend.read(slot)?.is_some() {
                return Err(());
            }
        }
        for path in [&self.active, &self.pending] {
            if path.try_exists().map_err(|_| ())? {
                fs::remove_file(path).map_err(|_| ())?;
            }
        }
        self.sync_dir()?;
        self.slot = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "Accès au trousseau natif du profil de validation"]
    fn native_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let storage = || Storage::new(dir.path().into(), Native);
        let mut store = storage();
        assert!(store.load().unwrap().is_none());
        let result = (|| {
            store.save("synthetique", "essai-1")?;
            let mut restart = storage();
            let record = restart.load()?.ok_or(())?;
            assert!(record.refresh == "essai-1");
            restart.suspend()?;
            restart.save("synthetique", "essai-2")?;
            assert!(storage().load()?.ok_or(())?.refresh == "essai-2");
            Ok::<_, ()>(())
        })();
        store.clear().expect("Nettoyage du trousseau refusé");
        result.expect("Test du trousseau refusé");
        assert!(storage().load().unwrap().is_none());
    }
}
