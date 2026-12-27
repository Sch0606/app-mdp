//! Le fichier *.v6.clave est le seul point de publication. Les sauvegardes
//! pré-v6 restent les octets chiffrés originaux (deux fichiers pour v4).
//! Le verrou de profil n'est ni un journal ni un second magasin. Son témoin
//! interdit de traiter la disparition du document publié comme une création.
use super::*;
use sha2::Digest;

#[cfg(test)]
mod tests;

fn backup_path(path: &Path) -> PathBuf {
    path.with_added_extension("pre-v6.clave-backup")
}

// Sous Windows, interdire aussi l'ouverture en écriture et le remplacement
// par un ancien programme qui ignorerait le verrou de profil. Sous Unix le
// verrou est coopératif. Dans les deux cas, la destination est indépendante.
fn protect(path: &Path) -> Result<fs::File, StoreError> {
    if !fs::symlink_metadata(path)?.is_file() {
        return Err(StoreError::UnsupportedFormat);
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ);
    }
    let file = options.open(path)?;
    #[cfg(unix)]
    file.try_lock_shared().map_err(std::io::Error::from)?;
    Ok(file)
}

fn verified_copy(path: &Path, raw: &[u8], limit: u64) -> Result<(), StoreError> {
    let target = backup_path(path);
    if !target.try_exists()? {
        let mut temp =
            tempfile::NamedTempFile::new_in(path.parent().ok_or(StoreError::InvalidKey)?)?;
        temp.write_all(raw)?;
        temp.as_file().sync_all()?;
        if !replace(temp, &target, false)? {
            return Err(StoreError::UncertainWrite);
        }
    }
    if read_bounded(&target, limit)?.as_bytes() != raw {
        return Err(StoreError::InvalidVersion);
    }
    Ok(())
}

#[cfg(test)]
pub(super) fn interrupt(stage: &str) -> Result<(), StoreError> {
    if std::env::var("CLAVE_TEST_V6_EXIT").as_deref() == Ok(stage) {
        let dir = std::env::current_dir()?.canonicalize()?;
        assert!(dir.starts_with(std::env::temp_dir().canonicalize()?));
        assert!(dir
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("clave-v6-test-"));
        std::process::exit(49);
    }
    Ok(())
}

impl PasswordStore {
    fn lock_path(&self) -> PathBuf {
        self.data_file.with_added_extension("lock")
    }

    pub(in crate::store) fn writer(&self) -> Result<fs::File, StoreError> {
        let parent = self.data_file.parent().ok_or(StoreError::InvalidKey)?;
        fs::create_dir_all(parent)?;
        let path = self.lock_path();
        if path.try_exists()? && !fs::symlink_metadata(&path)?.is_file() {
            return Err(StoreError::UnsupportedFormat);
        }
        let file = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path)?;
        file.lock()?;
        Ok(file)
    }

    pub(in crate::store) fn source_path(&self) -> Result<&Path, StoreError> {
        if self.data_file.try_exists()? {
            return Ok(&self.data_file);
        }
        let lock = self.lock_path();
        if (lock.try_exists()? && fs::metadata(lock)?.len() != 0)
            || fs::symlink_metadata(&self.data_file).is_ok()
        {
            return Err(StoreError::MissingData);
        }
        Ok(&self.legacy_file)
    }

    fn header_v4(auth: &AuthFile) -> Header {
        Header {
            generation: STANDARD.encode(Sha256::digest(auth.wrapped_key.as_bytes())),
            version: VERSION,
            format: VAULT_FORMAT.into(),
            cipher: VAULT_CIPHER.into(),
            auth: auth.clone(),
            biometric: None,
            kit_id: None,
            legacy_access: true,
        }
    }

    pub(in crate::store) fn configure(&self, auth: &AuthFile) -> Result<(), StoreError> {
        let mut writer = self.writer()?;
        if self.auth_path()?.is_some() {
            return Err(StoreError::AuthAlreadyConfigured);
        }
        let (mut state, seal) = self.read_state(true)?;
        if self.legacy_file.try_exists()? {
            // Conversion antérieure à v4 : ne jamais archiver du texte en clair.
            if seal {
                Self::write_auth_at(&self.pending_auth(), auth)?;
                self.seal_legacy(&state)?;
                fs::rename(self.pending_auth(), &self.auth_file)?;
            } else {
                self.write_auth_file(auth)?;
            }
            return self.migrate(&mut writer, auth, None, |_, _| Ok(()));
        }
        causal::Ledger::initialize(&mut state)?;
        self.install(
            &mut writer,
            Self::header_v4(auth),
            &state,
            Vec::new(),
            || {
                if self.legacy_file.try_exists()? || self.auth_path()?.is_some() {
                    return Err(StoreError::AuthAlreadyConfigured);
                }
                Ok(())
            },
            |_, _| Ok(()),
        )
    }

    fn seal_legacy(&self, state: &VaultState) -> Result<(), StoreError> {
        let bytes = serde_json::to_vec_pretty(&self.seal_v4(state)?)?;
        if bytes.len() as u64 > MAX_VAULT_BYTES {
            return Err(StoreError::TooLarge);
        }
        let mut tmp = tempfile::NamedTempFile::new_in(
            self.legacy_file.parent().ok_or(StoreError::InvalidKey)?,
        )?;
        tmp.write_all(&bytes)?;
        tmp.as_file().sync_all()?;
        let raw = read_bounded(tmp.path(), MAX_VAULT_BYTES)?;
        if raw.as_bytes() != bytes
            || self.open_sealed_vault(&serde_json::from_str(&raw)?)? != *state
        {
            return Err(StoreError::Crypto);
        }
        if !replace(tmp, &self.legacy_file, true)? {
            return Err(StoreError::UncertainWrite);
        }
        Ok(())
    }

    pub(in crate::store) fn open_or_migrate(
        &self,
        legacy: bool,
        upgrade: Option<&AuthFile>,
        expected: &AuthFile,
    ) -> Result<(), StoreError> {
        let mut writer = self.writer()?;
        if self.read_auth_file()? != *expected {
            return Err(StoreError::InvalidRotation);
        }
        if !self.data_file.try_exists()? {
            if legacy {
                let (state, seal) = self.read_state(true)?;
                if seal {
                    self.seal_legacy(&state)?;
                }
            }
            self.migrate(&mut writer, expected, upgrade, |_, _| Ok(()))?;
        } else {
            let bundle = Bundle::parse(&read_bounded(&self.data_file, MAX_VAULT_BYTES)?)?;
            let key = self.require_key()?;
            let mut state = bundle.open(key)?;
            if bundle.header.version != VERSION {
                return Err(StoreError::UnsupportedFormat);
            }
            // Un document copié dans un profil vierge ne continue pas la série
            // d'opérations de son auteur d'origine.
            let new_writer = writer.metadata()?.len() == 0;
            if new_writer || upgrade.is_some() {
                let mut header = bundle.header;
                if let Some(auth) = upgrade {
                    header.auth = auth.clone();
                }
                if new_writer {
                    causal::Ledger::fork(&mut state)?;
                }
                let bytes = Bundle::seal(header, key, &state)?;
                if !self.verified_replace(bytes, &state, Some(key), |_, _| Ok(()))? {
                    return Err(StoreError::UncertainWrite);
                }
            }
            self.finish_migration(&mut writer)?;
        }
        drop(writer);
        self.load_state()?;
        Ok(())
    }

    fn migrate(
        &self,
        writer: &mut fs::File,
        auth: &AuthFile,
        upgrade: Option<&AuthFile>,
        mut check: impl FnMut(&str, &Path) -> Result<(), StoreError>,
    ) -> Result<(), StoreError> {
        let mut guards = vec![protect(&self.legacy_file)?];
        let raw = read_bounded(&self.legacy_file, MAX_VAULT_BYTES)?;
        let mut envelope = None;
        let (header, mut state) = if raw.starts_with(PREFIX) {
            let bundle = Bundle::parse(&raw)?;
            if bundle.header.version != 5 || bundle.header.auth != *auth {
                return Err(StoreError::InvalidVersion);
            }
            let mut state = bundle.open(self.require_key()?)?;
            self.normalize_state(&mut state, Some(bundle.document_nonce()));
            let mut header = bundle.header;
            header.version = VERSION;
            (header, state)
        } else {
            let sealed: SealedVault = serde_json::from_str(&raw)?;
            let mut state = self.open_sealed_vault(&sealed)?;
            let path = self.auth_path()?.ok_or(StoreError::AuthNotConfigured)?;
            guards.push(protect(&path)?);
            let source = read_bounded(&path, MAX_AUTH_BYTES)?;
            if serde_json::from_str::<AuthFile>(&source)? != *auth {
                return Err(StoreError::InvalidRotation);
            }
            self.normalize_state(&mut state, Some(&sealed.payload[..16]));
            envelope = Some((path, source));
            (Self::header_v4(upgrade.unwrap_or(auth)), state)
        };
        header.validate()?;
        check("source", &self.legacy_file)?;
        verified_copy(&self.legacy_file, raw.as_bytes(), MAX_VAULT_BYTES)?;
        if let Some((path, bytes)) = &envelope {
            verified_copy(&self.auth_file, bytes.as_bytes(), MAX_AUTH_BYTES)?;
            if path != &self.auth_file && path != &self.pending_auth() {
                return Err(StoreError::InvalidVersion);
            }
        }
        check("sauvegarde", &self.legacy_file)?;
        #[cfg(test)]
        interrupt("sauvegarde")?;
        causal::Ledger::initialize(&mut state)?;
        let before = state.clone();
        if Self::expire_trash(&mut state) {
            let expired = before
                .trash
                .iter()
                .map(|t| t.entry.lineage.clone())
                .collect();
            causal::Ledger::record(&before, &mut state, None, &expired)?;
        }
        drop(before);
        self.install(
            writer,
            header,
            &state,
            guards,
            || {
                if read_bounded(&self.legacy_file, MAX_VAULT_BYTES)? != raw
                    || self.read_auth_file()? != *auth
                {
                    return Err(StoreError::StaleEntry);
                }
                if let Some((path, original)) = envelope {
                    if read_bounded(&path, MAX_AUTH_BYTES)? != original {
                        return Err(StoreError::StaleEntry);
                    }
                }
                Ok(())
            },
            check,
        )
    }

    fn install(
        &self,
        writer: &mut fs::File,
        header: Header,
        state: &VaultState,
        guards: Vec<fs::File>,
        recheck: impl FnOnce() -> Result<(), StoreError>,
        mut check: impl FnMut(&str, &Path) -> Result<(), StoreError>,
    ) -> Result<(), StoreError> {
        let key = self.require_key()?;
        let bytes = Bundle::seal(header, key, state)?;
        let parent = self.data_file.parent().ok_or(StoreError::InvalidKey)?;
        let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
        tmp.write_all(&bytes[..bytes.len() / 2])?;
        check("écriture", tmp.path())?;
        #[cfg(test)]
        interrupt("écriture")?;
        tmp.write_all(&bytes[bytes.len() / 2..])?;
        tmp.as_file().sync_all()?;
        check("synchronisé", tmp.path())?;
        let verify = |path: &Path| -> Result<(), StoreError> {
            let raw = read_bounded(path, MAX_VAULT_BYTES)?;
            if raw.as_bytes() != bytes || Bundle::parse(&raw)?.open(key)? != *state {
                return Err(StoreError::Crypto);
            }
            Ok(())
        };
        check("validation", tmp.path())?;
        verify(tmp.path())?;
        recheck()?;
        self.require_unlocked()?;
        if !replace(tmp, &self.data_file, false)? {
            return Err(StoreError::UncertainWrite);
        }
        #[cfg(test)]
        interrupt("publication")?;
        verify(&self.data_file)?;
        drop(guards);
        self.finish_migration(writer)
    }

    fn finish_migration(&self, writer: &mut fs::File) -> Result<(), StoreError> {
        #[cfg(unix)]
        fs::File::open(self.data_file.parent().ok_or(StoreError::InvalidKey)?)?.sync_all()?;
        if writer.metadata()?.len() == 0 {
            writer.write_all(b"6")?;
            writer.sync_all()?;
        }
        // Un ancien processus a pu écrire dans son ancien chemin. Ne jamais
        // effacer une version différente de celle archivée lors du basculement.
        for path in [&self.legacy_file, &self.auth_file, &self.pending_auth()] {
            if path.try_exists()? {
                if read_bounded(path, MAX_AUTH_BYTES).is_ok_and(|s| s.as_bytes() == RETIRED) {
                    continue;
                }
                if path == &self.auth_file
                    && read_bounded(path, MAX_AUTH_BYTES)
                        .is_ok_and(|s| s == r#"{"version":5,"format":"clave-vault"}"#)
                {
                    write_private_file(path, RETIRED)?;
                    continue;
                }
                let data = path == &self.legacy_file;
                let archive = backup_path(if data {
                    &self.legacy_file
                } else {
                    &self.auth_file
                });
                let limit = if data {
                    MAX_VAULT_BYTES
                } else {
                    MAX_AUTH_BYTES
                };
                if !archive.try_exists()?
                    || read_bounded(path, limit)? != read_bounded(&archive, limit)?
                {
                    // En v5 l'ancienne enveloppe, parfois encore présente, est déjà révoquée.
                    continue;
                }
            } else if path == &self.pending_auth() {
                continue;
            }
            if path == &self.pending_auth() {
                // L'enveloppe a été copiée, vérifiée et intégrée. Ce chemin
                // de reprise ne doit plus jamais être sélectionné comme source.
                fs::remove_file(path)?;
            } else {
                write_private_file(path, RETIRED)?;
            }
        }
        Ok(())
    }
}
