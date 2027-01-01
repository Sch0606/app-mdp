//! Les données locales ne franchissent cette frontière que sous forme chiffrée.
//! Aucune dépendance au réseau, à la session Auth ou au trousseau.
use super::*;
use hkdf::Hkdf;
use sha2::Digest;

const LIMIT: usize = 4 * 1024 * 1024;
const HEADER: usize = 52;

// Espace causal, modification locale, document à publier et empreinte persistée.
type Reconciliation = (String, bool, Option<Vec<u8>>, [u8; 32]);

impl archive::Context {
    // Changer seulement l’époque et la révision du contenu vérifié.
    // Ne jamais inclure les changements locaux pendant une révocation.
    pub(crate) fn rotate(
        self,
        old: &[u8],
        new: &[u8],
        document: &[u8],
    ) -> Result<Vec<u8>, StoreError> {
        let state = self.open_state(old, document)?;
        Self {
            epoch: self.epoch + 1,
            revision: self.revision + 1,
            ..self
        }
        .seal_state(new, &state)
    }

    fn sync_header(self, salt: &[u8]) -> Result<Vec<u8>, StoreError> {
        if salt.len() != 32
            || !(1..=i64::MAX as u64).contains(&self.revision)
            || !(1..=i64::MAX as u64).contains(&self.epoch)
        {
            return Err(StoreError::InvalidVersion);
        }
        let mut header = b"CLS6".to_vec();
        header.extend(self.epoch.to_be_bytes());
        header.extend(self.revision.to_be_bytes());
        header.extend(salt);
        Ok(header)
    }

    fn sync_key(self, secret: &[u8], header: &[u8]) -> Result<(SecretKey, Vec<u8>), StoreError> {
        if secret.len() != 32 {
            return Err(StoreError::InvalidKey);
        }
        let mut aad = b"clave/cloud/sync/v1".to_vec();
        aad.extend(self.project);
        aad.extend(self.owner);
        aad.extend(self.vault);
        aad.extend(header);
        let mut key = Zeroizing::new([0u8; 32]);
        Hkdf::<Sha256>::new(Some(&header[20..]), secret)
            .expand(&aad, key.as_mut())
            .map_err(|_| StoreError::Crypto)?;
        Ok((key, aad))
    }

    fn seal_state(self, secret: &[u8], state: &VaultState) -> Result<Vec<u8>, StoreError> {
        let mut salt = [0; 32];
        OsRng
            .try_fill_bytes(&mut salt)
            .map_err(|_| StoreError::Crypto)?;
        let mut doc = self.sync_header(&salt)?;
        let (key, aad) = self.sync_key(secret, &doc)?;
        let plain = Zeroizing::new(serde_json::to_vec(state)?);
        if plain.len() > LIMIT - HEADER - 28 {
            return Err(StoreError::TooLarge);
        }
        let payload = PasswordStore::encrypt_payload_with_aad(&key, &plain, &aad)?;
        doc.extend(STANDARD.decode(payload).map_err(|_| StoreError::Crypto)?);
        Ok(doc)
    }

    fn open_state(self, secret: &[u8], doc: &[u8]) -> Result<VaultState, StoreError> {
        if !(HEADER + 29..=LIMIT).contains(&doc.len())
            || self.sync_header(&doc[20..HEADER])? != doc[..HEADER]
        {
            return Err(StoreError::InvalidVersion);
        }
        let (key, aad) = self.sync_key(secret, &doc[..HEADER])?;
        let plain = Zeroizing::new(PasswordStore::decrypt_payload_with_aad(
            &key,
            &STANDARD.encode(&doc[HEADER..]),
            &aad,
        )?);
        let state: VaultState = serde_json::from_slice(&plain)?;
        causal::Ledger::validate(&state)?;
        Ok(state)
    }
}

impl PasswordStore {
    // Un point quotidien est un document CLS6, jamais un fichier local CLV6.
    // Rejouer les valeurs admissibles comme de nouvelles éditions, sans
    // remplacer le journal courant ni écraser une édition locale concurrente.
    pub(crate) fn restore_sync_point(
        &self,
        context: archive::Context,
        secret: &[u8],
        document: &[u8],
        expected: &[u8; 32],
    ) -> Result<bool, StoreError> {
        let backup = context.open_state(secret, document)?;
        let _writer = self.writer()?;
        let key = self.require_key()?;
        let raw = Zeroizing::new(read_bounded(&self.data_file, MAX_VAULT_BYTES)?);
        if Sha256::digest(raw.as_bytes()).as_slice() != expected {
            return Err(StoreError::StaleEntry);
        }
        let current = Bundle::parse(&raw)?;
        let before = current.open(key)?;
        let state = causal::Ledger::restore(&before, &backup)?;
        // La restauration avance aussi l’horloge causale sans changer de valeur.
        // Ne pas publier de révision ni annoncer un succès dans ce cas.
        if before.categories == state.categories {
            return Ok(false);
        }
        context.seal_state(secret, &state)?;
        let bytes = Bundle::seal(current.header, key, &state)?;
        if !self.verified_replace(bytes, &state, Some(key), |_, _| Ok(()))? {
            return Err(StoreError::UncertainWrite);
        }
        Ok(true)
    }

    pub(crate) fn sync_identity(&self) -> Result<(String, bool), StoreError> {
        let state = self.load_state()?;
        let ledger = state.causal.as_ref().ok_or(StoreError::InvalidVersion)?;
        Ok((
            ledger.space().into(),
            ledger.pristine()
                && state.history.is_empty()
                && state.trash.is_empty()
                && state.trashed_categories.is_empty(),
        ))
    }

    pub(crate) fn sync_stamp(&self) -> Result<[u8; 32], StoreError> {
        self.require_unlocked()?;
        Ok(Sha256::digest(read_bounded(&self.data_file, MAX_VAULT_BYTES)?.as_bytes()).into())
    }

    // Seule la première réception par un membre autorisé peut réunir deux
    // espaces différents. Le fichier est relu sous verrou après le téléchargement.
    pub(crate) fn reconcile(
        &self,
        context: archive::Context,
        secret: &[u8],
        incoming: Option<&[u8]>,
        bound: &str,
        joining: bool,
    ) -> Result<Reconciliation, StoreError> {
        let remote = incoming
            .map(|doc| context.open_state(secret, doc))
            .transpose()?;
        let _writer = self.writer()?;
        let key = self.require_key()?;
        let current = Bundle::parse(&read_bounded(&self.data_file, MAX_VAULT_BYTES)?)?;
        let before = current.open(key)?;
        let local = before.causal.as_ref().ok_or(StoreError::InvalidVersion)?;
        let mut publish = true;
        let state = if let Some(other) = remote {
            let space = other
                .causal
                .as_ref()
                .ok_or(StoreError::InvalidVersion)?
                .space();
            let merged = if joining && local.space() == bound && bound != space {
                if local.pristine()
                    && before.history.is_empty()
                    && before.trash.is_empty()
                    && before.trashed_categories.is_empty()
                {
                    let mut replica = other.clone();
                    causal::Ledger::fork(&mut replica)?;
                    replica
                } else {
                    causal::Ledger::associate(&before, &other)?
                }
            } else {
                // Après une interruption, la copie locale peut déjà contenir
                // la fusion alors que la file indique encore l’ancien espace.
                if local.space() != bound && !(joining && local.space() == space) {
                    return Err(StoreError::InvalidVersion);
                }
                causal::Ledger::merge(&before, &other)?
            };
            publish = !causal::Ledger::same_state(&merged, &other)?;
            merged
        } else {
            if joining || context.revision != 0 || local.space() != bound {
                return Err(StoreError::InvalidVersion);
            }
            before.clone()
        };
        // Vérifier aussi la taille de l’union avant de modifier le coffre local.
        let outgoing = if publish {
            let next = archive::Context {
                revision: context.revision + 1,
                ..context
            };
            Some(next.seal_state(secret, &state)?)
        } else {
            None
        };
        let changed = state != before;
        if changed {
            let bytes = Bundle::seal(current.header, key, &state)?;
            if !self.verified_replace(bytes, &state, Some(key), |_, _| Ok(()))? {
                return Err(StoreError::UncertainWrite);
            }
        }
        Ok((
            state
                .causal
                .as_ref()
                .ok_or(StoreError::InvalidVersion)?
                .space()
                .into(),
            changed,
            outgoing,
            self.sync_stamp()?,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oversized_union_keeps_original_vault_and_binding() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let mut store =
            PasswordStore::new(path.join("data"), path.join("legacy"), path.join("auth"));
        store
            .setup_master_password("mot de passe fictif".into())
            .unwrap();
        store
            .add_password(
                "Local".into(),
                PasswordEntry {
                    notes: "x".repeat(4096),
                    ..Default::default()
                },
            )
            .unwrap();
        let before = store.sync_stamp().unwrap();
        let bound = store.sync_identity().unwrap().0;
        let context = archive::Context {
            project: [1; 16],
            owner: [2; 16],
            vault: [3; 16],
            epoch: 1,
            revision: 1,
        };
        let mut remote = VaultState::default();
        remote.categories.insert(
            "Distant".into(),
            vec![PasswordEntry {
                lineage: PasswordStore::new_lineage(),
                ..Default::default()
            }],
        );
        causal::Ledger::initialize(&mut remote).unwrap();
        let size = serde_json::to_vec(&remote).unwrap().len();
        remote.categories.get_mut("Distant").unwrap()[0].notes = "x".repeat(LIMIT - size - 100);
        let doc = context.seal_state(&[7; 32], &remote).unwrap();
        assert!(matches!(
            store.reconcile(context, &[7; 32], Some(&doc), &bound, true),
            Err(StoreError::TooLarge)
        ));
        assert_eq!(store.sync_stamp().unwrap(), before);
        assert_eq!(store.sync_identity().unwrap().0, bound);
    }

    #[test]
    fn context_integrity_and_independent_keys() {
        let c = archive::Context {
            project: [1; 16],
            owner: [2; 16],
            vault: [3; 16],
            epoch: 1,
            revision: 1,
        };
        let mut s = VaultState::default();
        causal::Ledger::initialize(&mut s).unwrap();
        let k = [7; 32];
        let mut d = c.seal_state(&k, &s).unwrap();
        assert!(c.open_state(&k, &d).unwrap() == s);
        let d2 = c.seal_state(&k, &s).unwrap();
        assert_ne!(&d[20..52], &d2[20..52]);
        assert_ne!(&d[52..64], &d2[52..64]);
        for bad in [
            archive::Context {
                project: [0; 16],
                ..c
            },
            archive::Context {
                owner: [0; 16],
                ..c
            },
            archive::Context {
                vault: [0; 16],
                ..c
            },
            archive::Context { epoch: 2, ..c },
            archive::Context { revision: 2, ..c },
        ] {
            assert!(bad.open_state(&k, &d).is_err());
        }
        for at in [0, 11, 19, 20, 52, 64, d.len() - 1] {
            d[at] ^= 1;
            assert!(c.open_state(&k, &d).is_err());
            d[at] ^= 1;
        }
        assert!(c.open_state(&[8; 32], &d).is_err());
        assert!(c.open_state(&k, &d[..80]).is_err());
    }
}
