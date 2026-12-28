//! Les enveloppes v5 et v6 sont authentifiées intégralement. Toutes les
//! publications courantes passent par la relecture du même document v6.
use super::*;
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) mod archive;
mod kit;
mod migration;
mod sync;

pub(super) const PREFIX: &str = "{\"header\":{";
const VERSION: u8 = 6;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Header {
    format: String,
    version: u8,
    cipher: String,
    generation: String,
    pub(super) auth: AuthFile,
    biometric: Option<String>,
    // Omission indispensable pour reproduire exactement les données associées des premières v5.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kit_id: Option<String>,
    // Absent en v5. Une ancienne inscription v4 peut encore contenir la DEK
    // ou le maître. La première rotation désactive cette compatibilité.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    legacy_access: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Bundle {
    header: Header,
    payload: String,
}

impl Header {
    fn validate(&self) -> Result<(), StoreError> {
        // Une ouverture par le maître ne déchiffre pas l'emplacement de
        // secours. Refuser au moins toute enveloppe tronquée avant migration.
        let valid_wrap = |value: &str| {
            STANDARD
                .decode(value)
                .is_ok_and(|bytes| bytes.len() == 12 + 32 + 16)
        };
        let valid_salt = |salt: &str, legacy: bool| {
            STANDARD.decode(salt.trim()).is_ok_and(|bytes| {
                if legacy {
                    (MIN_SALT_BYTES..=MAX_SALT_BYTES).contains(&bytes.len())
                } else {
                    bytes.len() == MIN_SALT_BYTES && STANDARD.encode(bytes) == salt
                }
            })
        };
        let legacy_master = self.legacy_access
            && matches!(self.auth.version, 1 | 2)
            && self.auth.kdf == LEGACY_KDF
            && !self.auth.verifier.is_empty()
            && (MIN_KDF_ITERATIONS..=MAX_KDF_ITERATIONS).contains(&self.auth.iterations);
        if !matches!(self.version, 5 | VERSION)
            || (self.legacy_access && (self.version != VERSION || self.biometric.is_some()))
            || self.format != VAULT_FORMAT
            || self.cipher != VAULT_CIPHER
            || !valid_wrap(&self.auth.wrapped_key)
            || !valid_salt(&self.auth.salt, legacy_master)
            || self.biometric.as_ref().is_some_and(|s| !valid_wrap(s))
            || self.auth.recovery.as_ref().is_some_and(|s| {
                !valid_wrap(&s.wrapped_key) || !valid_salt(&s.salt, s.kdf == LEGACY_KDF)
            })
            || (!legacy_master
                && (self.auth.version != AUTH_VERSION
                    || !self.auth.verifier.is_empty()
                    || self.auth.kdf != KDF_NAME
                    || self.auth.iterations != KDF_ITERATIONS))
            || self.auth.recovery.as_ref().is_some_and(|s| {
                !(self.legacy_access
                    && s.kdf == LEGACY_KDF
                    && (MIN_KDF_ITERATIONS..=MAX_KDF_ITERATIONS).contains(&s.iterations))
                    && (s.kdf != KDF_NAME || s.iterations != KDF_ITERATIONS)
            })
            || self.kit_id.as_ref().is_some_and(|id| {
                self.auth.recovery.is_none()
                    || id.len() != 20
                    || !id.bytes().all(|b| b.is_ascii_hexdigit())
            })
            || self.generation.len() != 44
            || STANDARD
                .decode(&self.generation)
                .map_or(true, |v| v.len() != 32)
            || serde_json::to_vec(self)?.len() as u64 >= MAX_AUTH_BYTES
        {
            return Err(StoreError::UnsupportedFormat);
        }
        Ok(())
    }

    fn biometric_aad(&self) -> Vec<u8> {
        format!("clave-vault|v5|biometry|{}", self.generation).into_bytes()
    }

    fn biometric_key(&self, credential: &[u8; 32]) -> Result<SecretKey, StoreError> {
        let wrapped = self.biometric.as_ref().ok_or(StoreError::InvalidKey)?;
        let bytes = Zeroizing::new(
            PasswordStore::decrypt_payload_with_aad(credential, wrapped, &self.biometric_aad())
                .map_err(|_| StoreError::InvalidKey)?,
        );
        Ok(Zeroizing::new(
            bytes
                .as_slice()
                .try_into()
                .map_err(|_| StoreError::InvalidKey)?,
        ))
    }

    // La relecture vérifie que le secret système ouvrira bien le coffre.
    fn set_biometric(&mut self, credential: &[u8; 32], key: &SecretKey) -> Result<(), StoreError> {
        self.biometric = Some(PasswordStore::encrypt_payload_with_aad(
            credential,
            &key[..],
            &self.biometric_aad(),
        )?);
        if !bool::from(self.biometric_key(credential)?.ct_eq(&**key)) {
            return Err(StoreError::InvalidKey);
        }
        Ok(())
    }

    fn master_key(&self, password: &str) -> Result<SecretKey, StoreError> {
        let a = &self.auth;
        let kek = PasswordStore::derive_key(password, false, &a.kdf, a.iterations, &a.salt)?;
        PasswordStore::unwrap_key(&kek, &a.wrapped_key, false, "master", &a.salt)
    }
}

impl Bundle {
    // Seulement après ouverture vérifiée. Le préfixe aléatoire du document
    // permet de reconnaître les anciennes fiches jusqu’à leur première écriture.
    pub(super) fn document_nonce(&self) -> &str {
        &self.payload[..16]
    }

    pub(super) fn parse(raw: &str) -> Result<Self, StoreError> {
        let bundle: Self = serde_json::from_str(raw)?;
        bundle.header.validate()?;
        Ok(bundle)
    }

    pub(super) fn open(&self, key: &[u8; 32]) -> Result<VaultState, StoreError> {
        let plain = Zeroizing::new(PasswordStore::decrypt_payload_with_aad(
            key,
            &self.payload,
            &serde_json::to_vec(&self.header)?,
        )?);
        let state: VaultState = serde_json::from_slice(&plain)?;
        if self.header.version == VERSION {
            causal::Ledger::validate(&state)?;
        } else if state.causal.is_some() {
            return Err(StoreError::InvalidVersion);
        }
        Ok(state)
    }

    fn seal(header: Header, key: &[u8; 32], state: &VaultState) -> Result<Vec<u8>, StoreError> {
        header.validate()?;
        let plain = Zeroizing::new(serde_json::to_vec(state)?);
        let payload =
            PasswordStore::encrypt_payload_with_aad(key, &plain, &serde_json::to_vec(&header)?)?;
        let bytes = serde_json::to_vec(&Self { header, payload })?;
        if bytes.len() as u64 > MAX_VAULT_BYTES {
            return Err(StoreError::TooLarge);
        }
        Ok(bytes)
    }
}

pub(crate) struct Rotation {
    header: Header,
    key: SecretKey,
    epoch: u64,
}

pub(super) struct PendingKit {
    rotation: Rotation,
    created: Instant,
    wall: SystemTime,
    saved: Option<PathBuf>,
}

impl PendingKit {
    pub(super) fn expired(&self) -> bool {
        let ttl = Duration::from_secs(300);
        self.created.elapsed() >= ttl || self.wall.elapsed().map_or(true, |age| age >= ttl)
    }
}

impl PasswordStore {
    // Le sérialiseur v5 écrit toujours header en première position. Une
    // enveloppe lue pour orienter une ouverture ne fait jamais foi seule.
    pub(super) fn has_bundle(&self) -> Result<bool, StoreError> {
        let path = self.source_path()?;
        if path == self.data_file {
            return Ok(true);
        }
        if !path.try_exists()? {
            return Ok(false);
        }
        if !fs::symlink_metadata(path)?.is_file() {
            return Err(StoreError::UnsupportedFormat);
        }
        let mut bytes = Vec::new();
        fs::File::open(path)?
            .take(PREFIX.len() as u64)
            .read_to_end(&mut bytes)?;
        Ok(bytes == PREFIX.as_bytes())
    }

    pub(super) fn bundle_header(&self) -> Result<Option<Header>, StoreError> {
        if !self.has_bundle()? {
            return Ok(None);
        }
        let mut bytes = Vec::new();
        let path = self.source_path()?;
        if !fs::symlink_metadata(path)?.is_file() {
            return Err(StoreError::UnsupportedFormat);
        }
        fs::File::open(path)?
            .take(MAX_AUTH_BYTES + PREFIX.len() as u64)
            .read_to_end(&mut bytes)?;
        let raw = bytes
            .strip_prefix(b"{\"header\":".as_slice())
            .ok_or(StoreError::InvalidKey)?;
        let header = Header::deserialize(&mut serde_json::Deserializer::from_slice(raw))?;
        header.validate()?;
        if (path == self.data_file) != (header.version == VERSION) {
            return Err(StoreError::UnsupportedFormat);
        }
        Ok(Some(header))
    }

    pub(super) fn save_version(
        &self,
        state: &VaultState,
        rename: Option<causal::Rename<'_>>,
        expiration: bool,
    ) -> Result<(), StoreError> {
        if !self.write_change(state, rename, expiration)? {
            return Err(StoreError::UncertainWrite);
        }
        Ok(())
    }

    pub(super) fn save_expiration(&self, state: &VaultState) -> Result<(), StoreError> {
        self.save_version(state, None, true)
    }

    /// Service local sans commande IPC ni transport. Uniquement une réplique
    /// complète, authentifiée avec la clé courante, du même espace causal.
    pub(crate) fn merge_snapshot(&self, encrypted: &str) -> Result<(), StoreError> {
        if encrypted.len() as u64 > MAX_VAULT_BYTES {
            return Err(StoreError::TooLarge);
        }
        let _writer = self.writer()?;
        let key = self.require_key()?;
        let current = Bundle::parse(&read_bounded(&self.data_file, MAX_VAULT_BYTES)?)?;
        let remote = Bundle::parse(encrypted)?;
        if current.header.version != VERSION
            || remote.header.version != VERSION
            || current.header.generation != remote.header.generation
        {
            return Err(StoreError::InvalidVersion);
        }
        let before = current.open(key)?;
        let state = causal::Ledger::merge(&before, &remote.open(key)?)?;
        if state != before {
            let bytes = Bundle::seal(current.header, key, &state)?;
            if !self.verified_replace(bytes, &state, Some(key), |_, _| Ok(()))? {
                return Err(StoreError::UncertainWrite);
            }
        }
        Ok(())
    }

    fn write_change(
        &self,
        state: &VaultState,
        rename: Option<causal::Rename<'_>>,
        expiration: bool,
    ) -> Result<bool, StoreError> {
        let _writer = self.writer()?;
        let key = self.require_key()?;
        let current = Bundle::parse(&read_bounded(&self.data_file, MAX_VAULT_BYTES)?)?;
        let before = current.open(key)?;
        if current.header.version != VERSION {
            return Err(StoreError::UnsupportedFormat);
        }
        let mut candidate = state.clone();
        let expired = if expiration {
            before
                .trash
                .iter()
                .map(|t| t.entry.lineage.clone())
                .collect()
        } else {
            BTreeSet::new()
        };
        causal::Ledger::record(&before, &mut candidate, rename, &expired)?;
        let bytes = Bundle::seal(current.header, key, &candidate)?;
        self.verified_replace(bytes, &candidate, Some(key), |_, _| Ok(()))
    }

    pub(crate) fn pairing_generation(&self) -> Result<Option<String>, StoreError> {
        Ok(self
            .bundle_header()?
            .filter(|h| !h.legacy_access)
            .map(|header| header.generation))
    }

    pub(crate) fn biometric_enrollment(&self) -> Result<Option<bool>, StoreError> {
        Ok(self
            .bundle_header()?
            .filter(|h| !h.legacy_access)
            .map(|header| header.biometric.is_some()))
    }

    pub fn unlock_with_vault_key(&mut self, encoded: &str) -> Result<(), StoreError> {
        let auth = self.read_auth_file()?;
        let key = if let Some(header) = self.bundle_header()?.filter(|h| !h.legacy_access) {
            header.biometric_key(&*Self::decode_key(encoded)?)?
        } else {
            Self::decode_key(encoded)?
        };
        self.open_verified(key, false, None, &auth)
            .map_err(|error| match error {
                StoreError::Crypto => StoreError::InvalidKey,
                other => other,
            })
    }

    pub(crate) fn unlock_biometric(&mut self, secret: &str) -> Result<(), StoreError> {
        match self.unlock_with_vault_key(secret) {
            Err(StoreError::InvalidKey) if self.biometric_enrollment()?.is_none() => {
                self.unlock(secret.to_owned())
            }
            result => result,
        }
    }

    /// Vérifie le mot de passe maître du coffre ouvert, sans modifier la session.
    pub(crate) fn confirm_password(&self, password: &str) -> Result<(), StoreError> {
        let current = self.require_key()?;
        let auth = self.read_auth_file()?;
        let legacy = auth.version < AUTH_VERSION;
        let kek = Self::derive_key(password, legacy, &auth.kdf, auth.iterations, &auth.salt)?;
        let key = Self::unwrap_key(&kek, &auth.wrapped_key, legacy, "master", &auth.salt)
            .map_err(|_| StoreError::InvalidPassword)?;
        if !bool::from(key.ct_eq(current)) {
            return Err(StoreError::InvalidPassword);
        }
        Ok(())
    }

    /// Même contrôle avec le secret remis par le déverrouillage rapide.
    pub(crate) fn confirm_biometric(&self, secret: &str) -> Result<(), StoreError> {
        let current = self.require_key()?;
        if let Some(header) = self.bundle_header()?.filter(|h| !h.legacy_access) {
            let key = header.biometric_key(&*Self::decode_key(secret)?)?;
            return bool::from(key.ct_eq(current))
                .then_some(())
                .ok_or(StoreError::InvalidKey);
        }
        // Anciens coffres : la clé elle-même, ou le mot de passe maître.
        match Self::decode_key(secret) {
            Ok(key) if bool::from(key.ct_eq(current)) => Ok(()),
            _ => self.confirm_password(secret),
        }
    }

    fn recovery_dek(auth: &AuthFile, code: &str) -> Result<SecretKey, StoreError> {
        let slot = auth
            .recovery
            .as_ref()
            .ok_or(StoreError::RecoveryNotConfigured)?;
        let normalized = Self::normalize_recovery_key(code);
        if normalized.is_empty() {
            return Err(StoreError::KitRequired);
        }
        if normalized.len() != 32 {
            return Err(StoreError::InvalidRecoveryKey);
        }
        let legacy = slot.kdf == LEGACY_KDF;
        let kek = Self::derive_key(&normalized, legacy, &slot.kdf, slot.iterations, &slot.salt)?;
        Self::unwrap_key(&kek, &slot.wrapped_key, legacy, "recovery", &slot.salt)
            .map_err(|_| StoreError::InvalidRecoveryKey)
    }

    fn existing_kit<'a>(&self, code: &'a str) -> Result<Option<&'a str>, StoreError> {
        let auth = self.read_auth_file()?;
        if auth.recovery.is_none() {
            return Ok(None);
        }
        let key = Self::recovery_dek(&auth, code)?;
        if !bool::from(key.ct_eq(self.require_key()?)) {
            return Err(StoreError::InvalidRecoveryKey);
        }
        Ok(Some(code))
    }

    fn prepare_rotation(
        &self,
        password: &str,
        code: Option<&str>,
        biometric: Option<&[u8; 32]>,
    ) -> Result<Rotation, StoreError> {
        self.require_unlocked()?;
        let key = Self::generate_key();
        let recovery = code
            .map(|c| Self::build_key_slot(&Self::normalize_recovery_key(c), &key))
            .transpose()?;
        let mut header = Header {
            generation: STANDARD.encode(*Self::generate_key()),
            format: VAULT_FORMAT.into(),
            version: VERSION,
            cipher: VAULT_CIPHER.into(),
            auth: Self::build_auth_file(password, &key, recovery)?,
            biometric: None,
            kit_id: code.map(kit::identifier),
            legacy_access: false,
        };
        if let Some(credential) = biometric {
            header.set_biometric(credential, &key)?;
        }
        if !bool::from(header.master_key(password)?.ct_eq(&*key)) {
            return Err(StoreError::InvalidKey);
        }
        if let Some(code) = code {
            if !bool::from(Self::recovery_dek(&header.auth, code)?.ct_eq(&*key)) {
                return Err(StoreError::InvalidRecoveryKey);
            }
        }
        Ok(Rotation {
            header,
            key,
            epoch: self.lock_epoch(),
        })
    }

    pub fn change_master_password(
        &mut self,
        current: String,
        next: String,
        kit: &str,
    ) -> Result<(), StoreError> {
        let next = Zeroizing::new(next);
        Self::validate_new_password(&next)?;
        let current = Zeroizing::new(current);
        self.unlock(current.to_string())?;
        if *current == *next {
            return Err(StoreError::SamePassword);
        }
        let rotation = self.prepare_rotation(&next, self.existing_kit(kit)?, None)?;
        self.commit_rotation(rotation)
    }

    pub fn create_recovery_key(&mut self, password: String) -> Result<String, StoreError> {
        let password = Zeroizing::new(password);
        self.unlock(password.to_string())?;
        let code = Zeroizing::new(Self::generate_recovery_key());
        let rotation = self.prepare_rotation(&password, Some(&code), None)?;
        self.pending_kit = Some(PendingKit {
            rotation,
            created: Instant::now(),
            wall: SystemTime::now(),
            saved: None,
        });
        Ok(code.to_string())
    }

    pub fn cancel_kit(&mut self) {
        self.pending_kit = None;
    }

    pub fn recover_with_key(&mut self, code: String, password: String) -> Result<(), StoreError> {
        let code = Zeroizing::new(code);
        let password = Zeroizing::new(password);
        Self::validate_new_password(&password)?;
        let auth = self.read_auth_file()?;
        let old = Self::recovery_dek(&auth, &code)?;
        // Un ancien coffre vide et des données perdues seraient indiscernables.
        if !self.source_path()?.try_exists()? {
            return Err(StoreError::MissingData);
        }
        let legacy = auth.version < AUTH_VERSION;
        if Self::derive_key(&password, legacy, &auth.kdf, auth.iterations, &auth.salt)
            .and_then(|kek| Self::unwrap_key(&kek, &auth.wrapped_key, legacy, "master", &auth.salt))
            .is_ok_and(|key| bool::from(key.ct_eq(&*old)))
        {
            return Err(StoreError::SamePassword);
        }
        // La session de travail n’est jamais publiée en cas d’échec de la rotation.
        let mut work = Self::new(
            self.legacy_file.clone(),
            self.key_file.clone(),
            self.auth_file.clone(),
        );
        work.open_verified(old, legacy, None, &auth)?;
        let rotation = work.prepare_rotation(&password, Some(&code), None)?;
        let new_key = rotation.key.clone();
        work.publish(rotation, legacy, |_, _| Ok(()))?;
        self.lock();
        self.vault_key = Some(new_key);
        self.idle_deadline = Some(Instant::now() + Duration::from_secs(300));
        self.erase_legacy_key_copy();
        Ok(())
    }

    pub(crate) fn prepare_biometry(
        &mut self,
        password: String,
        kit: &str,
        credential: Option<&str>,
    ) -> Result<Rotation, StoreError> {
        let password = Zeroizing::new(password);
        self.unlock(password.to_string())?;
        let secret = credential.map(Self::decode_key).transpose()?;
        if let Some(secret) = secret.as_deref() {
            if let Some(enrollment) = self.first_enrollment(&password, secret)? {
                return Ok(enrollment);
            }
        }
        self.prepare_rotation(&password, self.existing_kit(kit)?, secret.as_deref())
    }

    /// Ajoute un accès au coffre sans rien révoquer : la clé et le kit restent les mêmes,
    /// le mot de passe maître suffit. Remplacer un accès existant ou garder un kit de
    /// l’ancien format impose en revanche une rotation, donc la clé du kit.
    fn first_enrollment(
        &self,
        password: &str,
        credential: &[u8; 32],
    ) -> Result<Option<Rotation>, StoreError> {
        let key = Zeroizing::new(*self.require_key()?);
        let bundle = Bundle::parse(&read_bounded(&self.data_file, MAX_VAULT_BYTES)?)?;
        // L’en-tête repris doit être celui authentifié avec le contenu.
        bundle.open(&key)?;
        let mut header = bundle.header;
        if header.version != VERSION || header.biometric.is_some() {
            return Ok(None);
        }
        // Un coffre jamais modifié depuis sa création porte encore cette compatibilité.
        // La retirer interdit l’ouverture par un ancien secret du trousseau.
        if header.legacy_access {
            header.legacy_access = false;
            header.generation = STANDARD.encode(*Self::generate_key());
            if header.validate().is_err() {
                return Ok(None);
            }
        }
        if !bool::from(header.master_key(password)?.ct_eq(&*key)) {
            return Err(StoreError::InvalidKey);
        }
        header.set_biometric(credential, &key)?;
        Ok(Some(Rotation {
            header,
            key,
            epoch: self.lock_epoch(),
        }))
    }

    /// Vrai si le kit actif vient d’un ancien format, à convertir avec sa clé.
    pub(crate) fn enrollment_needs_kit(&self) -> Result<bool, StoreError> {
        let auth = match self.bundle_header()? {
            Some(header) => Some(header.auth),
            None => self.read_auth_file().ok(),
        };
        Ok(auth
            .and_then(|auth| auth.recovery)
            .is_some_and(|slot| slot.kdf == LEGACY_KDF))
    }

    pub(crate) fn new_biometric_credential() -> Zeroizing<String> {
        Zeroizing::new(STANDARD.encode(*Self::generate_key()))
    }

    pub(crate) fn commit_rotation(&mut self, rotation: Rotation) -> Result<(), StoreError> {
        self.publish(rotation, false, |_, _| Ok(()))?;
        self.lock();
        Ok(())
    }

    fn publish(
        &self,
        rotation: Rotation,
        legacy: bool,
        mut checkpoint: impl FnMut(Stage, &Path) -> Result<(), StoreError>,
    ) -> Result<(), StoreError> {
        let _writer = self.writer()?;
        if rotation.epoch != self.lock_epoch() {
            return Err(StoreError::InvalidRotation);
        }
        // Relire au dernier moment. Un kit peut rester plusieurs minutes à l’écran.
        // Si un autre changement est passé, l’ancienne clé échoue ici.
        let (state, _) = self.read_state(legacy)?;
        let generation = rotation.header.generation.clone();
        let bytes = Bundle::seal(rotation.header, &rotation.key, &state)?;
        let durable = self.verified_replace(bytes, &state, Some(&rotation.key), &mut checkpoint)?;
        #[cfg(test)]
        let _ = checkpoint(Stage::Published, &self.data_file);
        // L’en-tête publié fait foi même si l’arrêt précède ces deux nettoyages.
        // Un témoin absent ou divergent reste visible, sans réécriture à l’ouverture.
        if durable {
            let _ = write_private_file(&self.generation_path(), generation.as_bytes());
            if !self.has_retired_marker() {
                let _ = write_private_file(&self.auth_file, RETIRED);
            }
        }
        Ok(())
    }

    fn generation_path(&self) -> PathBuf {
        self.legacy_file.with_extension("generation")
    }

    pub(super) fn recovery_status(&self) -> (Option<String>, Option<&'static str>) {
        let header = match self.bundle_header() {
            Ok(h) => h,
            Err(_) => {
                return (
                    None,
                    Some("En-tête illisible. Conservez les fichiers et vos kits."),
                )
            }
        };
        let path = self.generation_path();
        let warning = match (header.as_ref().filter(|h| !h.legacy_access), read_bounded(&path,64)) {
            (Some(h),Ok(g)) if g==h.generation => None,
            (None,Err(StoreError::Io(e))) if e.kind()==std::io::ErrorKind::NotFound => None,
            (Some(_),Err(_)) => Some("Génération sans témoin local lisible. Conservez vos kits et vérifiez le numéro actif après redémarrage."),
            _ => Some("Génération différente du dernier état enregistré. Restauration ou interruption possible. Conservez vos deux kits et vérifiez le coffre avant toute modification."),
        };
        (header.and_then(|h| h.kit_id), warning)
    }

    pub(super) fn save_restoration(&self, state: &VaultState) -> Result<bool, StoreError> {
        self.write_change(state, None, false)
    }

    fn verified_replace(
        &self,
        bytes: Vec<u8>,
        state: &VaultState,
        bundle_key: Option<&[u8; 32]>,
        mut checkpoint: impl FnMut(Stage, &Path) -> Result<(), StoreError>,
    ) -> Result<bool, StoreError> {
        checkpoint(Stage::Sealed, &self.data_file)?;
        let parent = self.data_file.parent().ok_or(StoreError::InvalidKey)?;
        let mut temp = tempfile::NamedTempFile::new_in(parent)?;
        checkpoint(Stage::Created, temp.path())?;
        temp.write_all(&bytes)?;
        checkpoint(Stage::Written, temp.path())?;
        temp.as_file().sync_all()?;
        checkpoint(Stage::Synced, temp.path())?;
        let raw = read_bounded(temp.path(), MAX_VAULT_BYTES)?;
        if raw.as_bytes() != bytes {
            return Err(StoreError::Crypto);
        }
        drop(bytes);
        let reopened = match bundle_key {
            Some(key) => Bundle::parse(&raw)?.open(key)?,
            None => self.open_sealed_vault(&serde_json::from_str(&raw)?)?,
        };
        if &reopened != state {
            return Err(StoreError::Crypto);
        }
        checkpoint(Stage::Verified, temp.path())?;
        #[cfg(test)]
        migration::interrupt("vérifié")?;
        self.require_unlocked()?;
        let result = replace(temp, &self.data_file, true)?;
        if result {
            if let Some(notify) = &self.on_commit {
                notify();
            }
        }
        #[cfg(test)]
        migration::interrupt("écrit")?;
        Ok(result)
    }

    fn has_retired_marker(&self) -> bool {
        read_bounded(&self.auth_file, MAX_AUTH_BYTES).is_ok_and(|s| s.as_bytes() == RETIRED)
    }
}

const RETIRED: &[u8] = br#"{"version":6,"format":"clave-vault"}"#;

#[cfg(not(windows))]
fn replace(
    temp: tempfile::NamedTempFile,
    target: &Path,
    overwrite: bool,
) -> Result<bool, StoreError> {
    let dir = fs::File::open(target.parent().ok_or(StoreError::InvalidKey)?)?;
    if overwrite {
        temp.persist(target).map_err(|e| e.error)?;
    } else {
        temp.persist_noclobber(target).map_err(|e| e.error)?;
    }
    Ok(dir.sync_all().is_ok())
}

#[cfg(windows)]
fn replace(
    mut temp: tempfile::NamedTempFile,
    target: &Path,
    overwrite: bool,
) -> Result<bool, StoreError> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, SetFileAttributesW, FILE_ATTRIBUTE_NORMAL, MOVEFILE_REPLACE_EXISTING,
        MOVEFILE_WRITE_THROUGH,
    };
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    };
    let src = wide(temp.path());
    let dst = wide(target);
    // SAFETY : chemins UTF-16 terminés, conservés pendant les appels. Comme
    // tempfile::persist, retirer l’attribut temporaire avant le renommage.
    // Les deux fichiers sont voisins, aucune copie inter-volume autorisée.
    unsafe {
        if SetFileAttributesW(src.as_ptr(), FILE_ATTRIBUTE_NORMAL) == 0
            || MoveFileExW(
                src.as_ptr(),
                dst.as_ptr(),
                MOVEFILE_WRITE_THROUGH
                    | if overwrite {
                        MOVEFILE_REPLACE_EXISTING
                    } else {
                        0
                    },
            ) == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    temp.disable_cleanup(true);
    Ok(true)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stage {
    Sealed,
    Created,
    Written,
    Synced,
    Verified,
    #[cfg(test)]
    Published,
}

#[cfg(test)]
mod tests;
