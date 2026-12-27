use super::*;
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
    pub(super) fn read(dir: &Path) -> Result<Option<Self>> {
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
        marker
            .public
            .verify("installation", &marker.public, &marker.signature)?;
        Ok(Some(marker.public))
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
        let public = if let Some(public) = Identity::read(dir)? {
            public
        } else {
            let (public, bytes) = Keys::generate()?;
            let slot = public.slot();
            if backend.read(&slot).map_err(|_| Error::Storage)?.is_some() || !unlocked() {
                return Err(Error::Denied);
            }
            let signature = Keys::restore(&public, &bytes)?.sign("installation", &public)?;
            let marker = Marker { public, signature };
            let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
            tmp.write_all(&serde_json::to_vec(&marker).map_err(|_| Error::Invalid)?)?;
            tmp.as_file().sync_all()?;
            backend.write(&slot, &bytes).map_err(|_| Error::Storage)?;
            // La publication d’un marqueur sans privées vérifiées est interdite.
            let publish = || -> Result<()> {
                let saved = backend
                    .read(&slot)
                    .map_err(|_| Error::Storage)?
                    .ok_or(Error::Storage)?;
                if !bool::from(subtle::ConstantTimeEq::ct_eq(
                    bytes.as_slice(),
                    saved.as_slice(),
                )) {
                    return Err(Error::Storage);
                }
                tmp.persist_noclobber(&path).map_err(|_| Error::Storage)?;
                Ok(())
            };
            if let Err(error) = publish() {
                let _ = backend.delete(&slot);
                return Err(error);
            }
            #[cfg(unix)]
            File::open(dir)?.sync_all()?;
            marker.public
        };

        // Un marqueur existant sans son trousseau ne crée jamais de remplaçant.
        let bytes = backend
            .read(&public.slot())
            .map_err(|_| Error::Storage)?
            .ok_or(Error::LostIdentity)?;
        if !unlocked() {
            return Err(Error::Denied);
        }
        let keys = Keys::restore(&public, &bytes)?;
        Ok(Self { public, keys })
    }
}
