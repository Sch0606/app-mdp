use super::*;
use crate::cloud::storage::DeviceWriteError;
use std::fs::{self, File};
use std::io::{Read, Write};

const MARKER: &str = "device-v1.json";
const MAX_MARKER: u64 = 8192;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Identity {
    pub id: Id,
    pub signing: Vec<u8>,
    pub receiving: Vec<u8>,
}

impl Identity {
    // Consulter la liaison depuis l’écran verrouillé sans créer d’identité
    // ni charger les clés privées de l’appareil.
    pub(super) fn read<'a>(
        dir: &Path,
        backend: &'a dyn Backend,
    ) -> Result<Option<(Self, &'a dyn Backend)>> {
        let path = dir.join(MARKER);
        if !path.try_exists()? {
            return Ok(None);
        }
        let mut raw = Vec::new();
        File::open(path)?
            .take(MAX_MARKER + 1)
            .read_to_end(&mut raw)?;
        if raw.len() as u64 > MAX_MARKER {
            return Err(Error::Invalid);
        }
        let marker: Marker = serde_json::from_slice(&raw).map_err(|_| Error::Invalid)?;
        marker.public.verify(
            installation_domain(marker.login_keychain),
            &marker.public,
            &marker.signature,
        )?;
        let backend = if marker.login_keychain {
            backend.login_keychain().ok_or(Error::Keychain)?
        } else {
            backend
        };
        Ok(Some((marker.public, backend)))
    }

    pub(super) fn slot(&self) -> String {
        format!("device.v1.{}", data_encoding::HEXLOWER.encode(&self.id))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Marker {
    public: Identity,
    signature: Vec<u8>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    login_keychain: bool,
}

// Le choix du trousseau est signé localement. Les marqueurs existants
// gardent leur domaine et ne peuvent pas changer de trousseau.
fn installation_domain(login_keychain: bool) -> &'static str {
    if login_keychain {
        "installation-macos-login"
    } else {
        "installation"
    }
}

pub(super) struct Device {
    pub public: Identity,
    pub keys: Keys,
}

impl From<std::io::Error> for Error {
    fn from(_: std::io::Error) -> Self {
        Self::Storage
    }
}

impl Device {
    pub(super) fn load(
        dir: &Path,
        backend: &impl Backend,
        unlocked: impl Fn() -> bool,
    ) -> Result<Self> {
        Self::open(dir, backend, unlocked, false).map(|(device, _)| device)
    }

    pub(super) fn open<'a>(
        dir: &Path,
        backend: &'a dyn Backend,
        unlocked: impl Fn() -> bool,
        allow_login: bool,
    ) -> Result<(Self, &'a dyn Backend)> {
        if !unlocked() {
            return Err(Error::Denied);
        }
        fs::create_dir_all(dir)?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join("device-v1.lock"))?;
        lock.lock()?;
        let path = dir.join(MARKER);
        if !unlocked() {
            return Err(Error::Denied);
        }
        let (public, backend) = if let Some(existing) = Identity::read(dir, backend)? {
            existing
        } else {
            let (public, bytes) = Keys::generate()?;
            let slot = public.slot();
            let keys = Keys::restore(&public, &bytes)?;
            let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
            if !unlocked() {
                return Err(Error::Denied);
            }
            let (backend, login_keychain) = match backend.add_device(&slot, &bytes) {
                Ok(()) => (backend, false),
                Err(DeviceWriteError::MissingEntitlement) => {
                    if !allow_login {
                        return Err(Error::LoginKeychainRequired);
                    }
                    let login = backend.login_keychain().ok_or(Error::Keychain)?;
                    login
                        .add_device(&slot, &bytes)
                        .map_err(|_| Error::Keychain)?;
                    (login, true)
                }
                Err(DeviceWriteError::Unavailable) => return Err(Error::Keychain),
            };
            // La publication d’un marqueur sans privées vérifiées est interdite.
            let publish = || -> Result<Identity> {
                let saved = backend
                    .read(&slot)
                    .map_err(|_| Error::Keychain)?
                    .ok_or(Error::Keychain)?;
                if !bool::from(subtle::ConstantTimeEq::ct_eq(
                    bytes.as_slice(),
                    saved.as_slice(),
                )) {
                    return Err(Error::Keychain);
                }
                let signature = keys.sign(installation_domain(login_keychain), &public)?;
                let marker = Marker {
                    public,
                    signature,
                    login_keychain,
                };
                tmp.write_all(&serde_json::to_vec(&marker).map_err(|_| Error::Invalid)?)?;
                tmp.as_file().sync_all()?;
                if !unlocked() {
                    return Err(Error::Denied);
                }
                tmp.persist_noclobber(&path).map_err(|_| Error::Storage)?;
                Ok(marker.public)
            };
            let public = publish().inspect_err(|_| {
                let _ = backend.delete(&slot);
            })?;
            #[cfg(unix)]
            File::open(dir)?.sync_all()?;
            (public, backend)
        };

        // Un marqueur existant sans son trousseau ne crée jamais de remplaçant.
        let bytes = backend
            .read(&public.slot())
            .map_err(|_| Error::Keychain)?
            .ok_or(Error::LostIdentity)?;
        if !unlocked() {
            return Err(Error::Denied);
        }
        let keys = Keys::restore(&public, &bytes)?;
        Ok((Self { public, keys }, backend))
    }
}
