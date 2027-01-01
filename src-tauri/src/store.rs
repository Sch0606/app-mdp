mod breach_cache;
mod clave_access;
pub(crate) use clave_access::ClaveChange;
mod edit;
pub(crate) mod offline;
mod rotation;
pub(crate) use rotation::archive::Context as SyncContext;
mod causal;

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use pbkdf2::pbkdf2_hmac;
use rand::{distributions::Alphanumeric, rngs::OsRng, Rng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use subtle::ConstantTimeEq;
use thiserror::Error;
use zeroize::{Zeroize, Zeroizing};

type SecretKey = Zeroizing<[u8; 32]>;

const AUTH_VERSION: u8 = 3;
const BACKUP_VERSION: u8 = 6;
const TAGS_BACKUP_VERSION: u8 = 5;
const GENERATION_BACKUP_VERSION: u8 = 4;
const ARGON_BACKUP_VERSION: u8 = 3;
const LEGACY_BACKUP_VERSION: u8 = 1;
/// v4 : le document logique complet (entrées, catégories, favoris, dates,
/// historique, corbeille) est chiffré en un seul bloc AES-256-GCM dont la
/// version et le format sont authentifiés (données associées).
const VAULT_VERSION: u8 = 4;
const VAULT_FORMAT: &str = "clave-vault";
const VAULT_CIPHER: &str = "AES-256-GCM";
// Second profil de la RFC 9106. Le fichier ne choisit jamais la mémoire allouée.
const KDF_NAME: &str = "Argon2id-v19-m65536-p4";
const KDF_ITERATIONS: u32 = 3;
const MAX_AUTH_BYTES: u64 = 16 * 1024;
const MAX_VAULT_BYTES: u64 = 256 * 1024 * 1024;
/// Bornes appliquées à tout paramètre KDF lu depuis un fichier, avant dérivation.
const MIN_KDF_ITERATIONS: u32 = 100_000;
const MAX_KDF_ITERATIONS: u32 = 5_000_000;
const MIN_SALT_BYTES: usize = 16;
const MAX_SALT_BYTES: usize = 64;
/// Taille maximale d’une sauvegarde ou d’un fichier d’import.
pub const MAX_IMPORT_BYTES: usize = 32 * 1024 * 1024;
const AUTH_VERIFIER: &[u8] = b"clave-auth-v1";
const LEGACY_KDF: &str = "PBKDF2-HMAC-SHA256";
const RECOVERY_KEY_BYTES: usize = 20;
const MAX_TAGS: usize = 12;
const MAX_TAG_LENGTH: usize = 32;
pub const PURGE_AFTER_SECONDS: u64 = 30 * 24 * 60 * 60;

pub type CategoryMap = BTreeMap<String, Vec<PasswordEntry>>;

impl PasswordEntry {
    pub fn wipe(&mut self) {
        self.mdp.zeroize();
        self.notes.zeroize();
        self.totp_secret.zeroize();
    }
}

impl std::fmt::Debug for PasswordEntry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PasswordEntry { … }")
    }
}

#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PasswordEntry {
    // Champ facultatif du document chiffré v4. Seule une sauvegarde Clave
    // vérifiée peut transmettre une filiation libre lors d’une restauration.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub lineage: String,
    pub plateforme: String,
    pub email: String,
    pub mdp: String,
    #[serde(default)]
    pub site: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub totp_secret: String,
    #[serde(default)]
    pub icon_url: String,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
    #[serde(default)]
    pub last_accessed: u64,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ActivityRecord {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    id: String,
    pub categorie: String,
    pub action: String,
    pub entry: PasswordEntry,
    pub timestamp: u64,
    #[serde(default)]
    pub entry_index: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct TrashRecord {
    pub categorie: String,
    pub entry: PasswordEntry,
    pub timestamp: u64,
    // Migration paresseuse v4 : les anciennes suppressions restent individuelles.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct TrashedCategory {
    pub id: String,
    pub categorie: String,
    pub timestamp: u64,
}

pub enum TrashTarget {
    Entry(usize),
    Category(String),
}

impl From<usize> for TrashTarget {
    fn from(index: usize) -> Self {
        Self::Entry(index)
    }
}

// La couleur automatique reste calculée par l’interface. Seuls les choix
// explicites sont conservés, indépendamment des nuances du thème courant.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TagColor {
    Green,
    Blue,
    Orange,
    Purple,
    Pink,
    Olive,
}

#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct VaultState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    causal: Option<causal::Ledger>,
    categories: CategoryMap,
    // Dans le document chiffré, indépendamment des accès qui portent ces étiquettes.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    tags: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    tag_colors: BTreeMap<String, TagColor>,
    #[serde(default)]
    history: Vec<ActivityRecord>,
    #[serde(default)]
    trash: Vec<TrashRecord>,
    // La catégorie existe aussi quand elle ne contenait aucun accès.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    trashed_categories: Vec<TrashedCategory>,
}

pub(crate) struct VaultContents {
    pub categories: CategoryMap,
    pub tags: BTreeSet<String>,
    pub tag_colors: BTreeMap<String, TagColor>,
}

impl VaultState {
    fn reserved_lineages(&self) -> BTreeSet<String> {
        self.categories
            .values()
            .flatten()
            .chain(self.trash.iter().map(|r| &r.entry))
            .chain(self.history.iter().map(|r| &r.entry))
            .filter(|entry| !entry.lineage.is_empty())
            .map(|entry| entry.lineage.clone())
            .chain(self.causal.iter().flat_map(|m| m.identities().cloned()))
            .collect()
    }

    fn into_contents(mut self) -> VaultContents {
        VaultContents {
            categories: std::mem::take(&mut self.categories),
            tags: std::mem::take(&mut self.tags),
            tag_colors: std::mem::take(&mut self.tag_colors),
        }
    }

    fn remove_trashed_entry(&mut self, index: usize) -> TrashRecord {
        let item = self.trash.remove(index);
        if let Some(id) = &item.group {
            if !self.trash.iter().any(|other| other.group == item.group) {
                self.trashed_categories.retain(|group| &group.id != id);
            }
        }
        item
    }

    fn take_trash(
        &mut self,
        target: TrashTarget,
    ) -> Result<(String, Vec<TrashRecord>), StoreError> {
        match target {
            TrashTarget::Entry(index) => {
                if index >= self.trash.len() {
                    return Err(StoreError::NotFound);
                }
                let item = self.remove_trashed_entry(index);
                Ok((item.categorie.clone(), vec![item]))
            }
            TrashTarget::Category(id) => {
                let index = self
                    .trashed_categories
                    .iter()
                    .position(|g| g.id == id)
                    .ok_or(StoreError::NotFound)?;
                let category = self.trashed_categories.remove(index);
                let (items, remaining) = std::mem::take(&mut self.trash)
                    .into_iter()
                    .partition(|item| item.group.as_ref() == Some(&id));
                self.trash = remaining;
                Ok((category.categorie, items))
            }
        }
    }
}

// Les collections transférées à un autre propriétaire sont extraites avec mem::take.
impl Drop for VaultState {
    fn drop(&mut self) {
        for entry in self.categories.values_mut().flatten() {
            entry.wipe();
        }
        for record in &mut self.history {
            record.entry.wipe();
        }
        for record in &mut self.trash {
            record.entry.wipe();
        }
    }
}

/// Coffre v4 sur disque : seul l’en-tête est lisible, et il est authentifié.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SealedVault {
    version: u8,
    encrypted: bool,
    format: String,
    cipher: String,
    payload: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AuthStatus {
    pub configured: bool,
    pub unlocked: bool,
    pub recovery_configured: bool,
    pub kit_id: Option<String>,
    pub storage_warning: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ouverture: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct AuthFile {
    version: u8,
    kdf: String,
    iterations: u32,
    salt: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    verifier: String,
    wrapped_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    recovery: Option<KeySlot>,
}

/// Second emplacement de clé : la clé du coffre chiffrée par la clé de récupération.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct KeySlot {
    kdf: String,
    iterations: u32,
    salt: String,
    wrapped_key: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct BackupFile {
    version: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    generation: Option<String>,
    kdf: String,
    iterations: u32,
    salt: String,
    payload: String,
}

pub(crate) struct VerifiedBackup {
    pub notice: String,
    destination: String,
    entries: crate::vault_view::Scoped,
    tags: BTreeSet<String>,
    tag_colors: BTreeMap<String, TagColor>,
}

#[derive(Debug, Serialize, Deserialize)]
struct EncryptedVault {
    version: u8,
    encrypted: bool,
    categories: BTreeMap<String, Vec<EncryptedEntry>>,
    #[serde(default)]
    history: Vec<EncryptedActivityRecord>,
    #[serde(default)]
    trash: Vec<EncryptedTrashRecord>,
}

#[derive(Debug, Serialize, Deserialize)]
struct EncryptedEntry {
    plateforme: String,
    email: String,
    mdp: String,
    #[serde(default)]
    site: String,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    totp_secret: String,
    #[serde(default)]
    icon_url: String,
    #[serde(default)]
    favorite: bool,
    #[serde(default)]
    created_at: u64,
    #[serde(default)]
    updated_at: u64,
    #[serde(default)]
    last_accessed: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    tags: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct EncryptedActivityRecord {
    categorie: String,
    action: String,
    entry: EncryptedEntry,
    timestamp: u64,
    #[serde(default)]
    entry_index: usize,
}
#[derive(Debug, Serialize, Deserialize)]
struct EncryptedTrashRecord {
    categorie: String,
    entry: EncryptedEntry,
    timestamp: u64,
}

#[derive(Debug, Error)]
pub enum StoreError {
    #[error("Lecture ou écriture du fichier impossible.")]
    Io(#[from] std::io::Error),
    #[error("Le contenu du fichier est invalide.")]
    Json(#[from] serde_json::Error),
    #[error("Erreur cryptographique.")]
    Crypto,
    #[error("Clé de chiffrement invalide.")]
    InvalidKey,
    #[error("Le coffre est verrouillé.")]
    Locked,
    #[error("Mot de passe maître déjà configuré.")]
    AuthAlreadyConfigured,
    #[error("Mot de passe maître non configuré.")]
    AuthNotConfigured,
    #[error("Utilisez au moins 15 caractères. Évitez les suites, les répétitions et les mots de passe courants.")]
    WeakPassword,
    #[error("Mot de passe incorrect ou fichier altéré.")]
    InvalidPassword,
    #[error("Plusieurs anciens accès partagent le même historique. Restaurez les autres accès avant de supprimer celui-ci.")]
    AmbiguousHistory,
    #[error("Élément introuvable.")]
    NotFound,
    #[error("Cet accès a changé. Sélectionnez-le de nouveau.")]
    StaleEntry,
    #[error("Deux modifications sont incompatibles. Le brouillon reste ouvert et le coffre n’a pas été modifié.")]
    EditConflict,
    #[error(
        "Les versions du coffre sont incohérentes. Conservez les fichiers et leurs sauvegardes."
    )]
    InvalidVersion,
    #[error("L’enregistrement a été interrompu. Rouvrez le coffre pour vérifier son état.")]
    UncertainWrite,
    #[error("Saisissez la clé du kit actuel. Si elle est perdue, créez un nouveau kit avant de continuer.")]
    KitRequired,
    #[error(
        "Le PDF ne correspond pas au fichier provisoire enregistré. Le kit actif reste inchangé."
    )]
    InvalidKitFile,
    #[error("Impossible d’enregistrer ce kit dans Téléchargements. Le kit actif reste inchangé.")]
    KitSave,
    #[error("Les données du coffre sont absentes. Restaurez les fichiers correspondants avant de récupérer le coffre.")]
    MissingData,
    #[error("Choisissez un mot de passe différent de l’ancien.")]
    SamePassword,
    #[error("La préparation a expiré ou a été annulée. Recommencez depuis les paramètres.")]
    InvalidRotation,
    #[error("Clé de récupération incorrecte.")]
    InvalidRecoveryKey,
    #[error("Aucune clé de récupération n’est configurée pour ce coffre.")]
    RecoveryNotConfigured,
    #[error("Paramètres de dérivation de clé refusés.")]
    UnsupportedKdf,
    #[error("Format de fichier non pris en charge.")]
    UnsupportedFormat,
    #[error("Fichier trop volumineux.")]
    TooLarge,
    #[error("Cet espace existe déjà.")]
    AlreadyExists,
    #[error("Saisissez un nom d’étiquette sans virgule ni point-virgule.")]
    InvalidTag,
    #[error("Cette étiquette existe déjà.")]
    TagAlreadyExists,
}

/// `entry_index` d'un enregistrement d'historique dont l'accès n'est plus
/// à sa place dans le coffre (supprimé, fusionné, espace supprimé).
const DETACHED_INDEX: usize = usize::MAX;

/// Recale l'historique après le retrait de `categorie[index]` : les accès
/// suivants reculent d'une place et l'accès retiré est détaché. Sans cela, une
/// restauration viserait l'index d'origine et écraserait un autre accès.
fn reindex_history_after_removal(history: &mut [ActivityRecord], categorie: &str, index: usize) {
    for record in history
        .iter_mut()
        .filter(|record| record.categorie == categorie && record.entry_index != DETACHED_INDEX)
    {
        if record.entry_index == index {
            record.entry_index = DETACHED_INDEX;
        } else if record.entry_index > index {
            record.entry_index -= 1;
        }
    }
}

/// Contenu hors dates et liens d’étiquettes, comparés à part selon l’opération.
fn same_entry_content(left: &PasswordEntry, right: &PasswordEntry) -> bool {
    left.plateforme == right.plateforme
        && left.email == right.email
        && left.mdp == right.mdp
        && left.site == right.site
        && left.notes == right.notes
        && left.totp_secret == right.totp_secret
        && left.icon_url == right.icon_url
        && left.favorite == right.favorite
}

struct Opening {
    ticket: String,
    loaded: bool,
}

pub struct PasswordStore {
    pub(crate) on_commit: Option<Box<dyn Fn() + Send + Sync>>,
    pub(crate) on_lock: Option<Box<dyn Fn() + Send + Sync>>,
    data_file: PathBuf,
    legacy_file: PathBuf,
    key_file: PathBuf,
    auth_file: PathBuf,
    vault_key: Option<SecretKey>,
    // Dérivée à l'ouverture, effacée à la publication ou à la réception.
    enrollment_key: Option<(String, Instant, SecretKey)>,
    pub(crate) enrollment_checked: Option<String>,
    pending_kit: Option<rotation::PendingKit>,
    lock_epoch: u64,
    idle_deadline: Option<Instant>,
    opening: Option<Opening>,
    legacy_timestamp: u64,
    autofill_session: String,
    pub(crate) view_key: SecretKey,
    pub(crate) pending_backup: Option<crate::importers::PendingBackup>,
    pub(crate) import_batch: Option<crate::vault_view::Batch>,
}

impl PasswordStore {
    pub fn new(data_file: PathBuf, key_file: PathBuf, auth_file: PathBuf) -> Self {
        Self {
            on_commit: None,
            on_lock: None,
            data_file: data_file.with_added_extension("v6.clave"),
            legacy_file: data_file,
            key_file,
            auth_file,
            vault_key: None,
            enrollment_key: None,
            enrollment_checked: None,
            pending_kit: None,
            lock_epoch: 0,
            idle_deadline: None,
            opening: None,
            legacy_timestamp: Self::now(),
            autofill_session: Self::new_lineage(),
            view_key: Self::generate_key(),
            import_batch: None,
            pending_backup: None,
        }
    }

    fn pending_auth(&self) -> PathBuf {
        self.auth_file.with_extension("pending")
    }

    /// Une interruption entre les deux écritures ne doit ni simuler un coffre
    /// vide ni empêcher de reprendre la configuration sur les données initiales.
    fn auth_path(&self) -> Result<Option<PathBuf>, StoreError> {
        if self.has_bundle()? {
            return Ok(Some(self.source_path()?.to_path_buf()));
        }
        if self.auth_file.try_exists()? {
            return Ok(Some(self.auth_file.clone()));
        }
        let pending = self.pending_auth();
        if !pending.try_exists()? || !self.legacy_file.try_exists()? {
            return Ok(None);
        }
        let raw = Zeroizing::new(read_bounded(&self.legacy_file, MAX_VAULT_BYTES)?);
        // Le format seul sélectionne l’enveloppe. Seul open_verified pourra la
        // publier après authentification du coffre par la clé correspondante.
        Ok(serde_json::from_str::<SealedVault>(&raw)
            .is_ok()
            .then_some(pending))
    }

    pub fn auth_status(&self) -> AuthStatus {
        let (kit_id, mut storage_warning) = self.recovery_status();
        let auth = self.read_auth_file();
        if auth.is_err() && !matches!(self.auth_path(), Ok(None)) {
            storage_warning=Some("Impossible de lire les informations de récupération. Conservez vos fichiers et vos kits.");
        }
        AuthStatus {
            kit_id,
            storage_warning,
            ouverture: None,
            configured: !matches!(self.auth_path(), Ok(None)),
            unlocked: self.require_unlocked().is_ok(),
            recovery_configured: auth.map(|auth| auth.recovery.is_some()).unwrap_or(false),
        }
    }

    // Refus local uniquement. Aucune phrase ni empreinte n’est envoyée à un service.
    pub(crate) fn common_password(password: &str) -> bool {
        let compact = Zeroizing::new(password.chars().filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase).collect::<String>());
        let stem = compact.trim_matches(|c: char| c.is_ascii_digit());
        let common = [
            "password", "passw0rd", "p4ssw0rd", "motdepasse", "monmotdepasse",
            "motdepassemaitre", "motdepassemaître", "admin", "administrateur",
            "administrator", "bienvenue", "welcome", "iloveyou", "letmein", "changeme",
            "qwerty", "azerty", "qwertyuiop", "azertyuiop", "azertyuiopqsdfghjklm",
            "qwertyuiopasdfghjkl", "abcdefghijklmnopqrstuvwxyz", "jesuislemotdepasse",
        ];
        if common.contains(&stem) { return true; }
        let bytes = password.as_bytes();
        (1..=bytes.len().min(32) / 2).any(|n| {
            bytes.len() >= 2 * n && bytes[n..] == bytes[..bytes.len() - n]
        }) || ["123456789012345678901234567890", "098765432109876543210987654321",
            "abcdefghijklmnopqrstuvwxyz", "azertyuiopqsdfghjklmwxcvbn", "qwertyuiopasdfghjklzxcvbnm"]
            .iter().any(|sequence| compact.len() >= 8 && sequence.contains(compact.as_str()))
    }

    fn validate_new_password(password: &str) -> Result<(), StoreError> {
        let value = password.trim();
        if value.chars().count() < 15 || Self::common_password(value) {
            return Err(StoreError::WeakPassword);
        }
        Ok(())
    }

    /// Crée le coffre et renvoie la clé de récupération à imprimer.
    pub fn setup_master_password(&mut self, password: String) -> Result<String, StoreError> {
        let password = Zeroizing::new(password);
        if self.auth_path()?.is_some() {
            return Err(StoreError::AuthAlreadyConfigured);
        }
        Self::validate_new_password(&password)?;
        let key = self.load_legacy_key()?.unwrap_or_else(Self::generate_key);
        let recovery_key = Self::generate_recovery_key();
        let recovery = Self::build_key_slot(&Self::normalize_recovery_key(&recovery_key), &key)?;
        let auth = Self::build_auth_file(&password, &key, Some(recovery))?;
        // Valider l’existant avant toute écriture. L’enveloppe doit être durable
        // avant de remplacer un éventuel fichier en clair par le coffre scellé.
        self.vault_key = Some(key);
        self.idle_deadline = Some(Instant::now() + Duration::from_secs(300));
        let result = self.configure(&auth);
        if let Err(error) = result {
            self.lock();
            return Err(error);
        }
        self.erase_legacy_key_copy();
        Ok(recovery_key)
    }

    pub fn unlock(&mut self, password: String) -> Result<(), StoreError> {
        let password = Zeroizing::new(password);
        let auth = self.read_auth_file()?;
        let legacy = auth.version < AUTH_VERSION;
        let kek = Self::derive_key(&password, legacy, &auth.kdf, auth.iterations, &auth.salt)?;
        if legacy {
            let verifier = Self::decrypt_payload(&kek, &auth.verifier)
                .map_err(|_| StoreError::InvalidPassword)?;
            if verifier != AUTH_VERIFIER {
                return Err(StoreError::InvalidPassword);
            }
        }
        let key = Self::unwrap_key(&kek, &auth.wrapped_key, legacy, "master", &auth.salt)
            .map_err(|_| StoreError::InvalidPassword)?;
        let upgraded = if legacy {
            Some(Self::build_auth_file(
                &password,
                &key,
                auth.recovery.clone(),
            )?)
        } else {
            None
        };
        self.open_verified(key, legacy, upgraded.as_ref(), &auth)
    }

    /// Une enveloppe valide ne suffit pas : la clé doit ouvrir le coffre associé.
    /// En cas d’échec, aucune nouvelle session ni nouvelle enveloppe n’est publiée.
    fn open_verified(
        &mut self,
        key: SecretKey,
        legacy: bool,
        replacement: Option<&AuthFile>,
        expected: &AuthFile,
    ) -> Result<(), StoreError> {
        let previous = self.vault_key.replace(key);
        let old_deadline = self.idle_deadline;
        if previous.is_none() || self.idle_expired() {
            self.idle_deadline = Some(Instant::now() + Duration::from_secs(300));
        }
        let result = self.open_or_migrate(legacy, replacement, expected);
        if let Err(error) = result {
            self.vault_key = previous;
            self.idle_deadline = old_deadline;
            return Err(error);
        }
        self.erase_legacy_key_copy();
        Ok(())
    }

    #[cfg(test)]
    fn vault_key_for_biometry(&self) -> Result<String, StoreError> {
        Ok(STANDARD.encode(self.require_key()?))
    }

    /// Seule l’activité de la fenêtre principale prolonge le délai.
    /// Les lectures du coffre par le remplissage ne le prolongent jamais.
    pub fn record_activity(&mut self, delay_ms: u64) -> Result<(), StoreError> {
        self.require_unlocked()?;
        self.idle_deadline = match delay_ms {
            0 => None,
            60_000 | 300_000 | 600_000 | 1_800_000 => {
                Some(Instant::now() + Duration::from_millis(delay_ms))
            }
            _ => Some(Instant::now() + Duration::from_secs(300)),
        };
        Ok(())
    }

    fn idle_expired(&self) -> bool {
        self.idle_deadline
            .is_some_and(|deadline| Instant::now() >= deadline)
    }

    pub fn lock_if_idle(&mut self) -> bool {
        if self
            .enrollment_key
            .as_ref()
            .is_some_and(|(_, at, _)| at.elapsed() >= Duration::from_secs(300))
        {
            self.enrollment_key = None;
        }
        if self.pending_kit.as_ref().is_some_and(|kit| kit.expired()) {
            self.pending_kit = None;
        }
        if self
            .pending_backup
            .as_ref()
            .is_some_and(|b| b.expires <= Instant::now())
        {
            self.pending_backup = None;
        }
        if self
            .import_batch
            .as_ref()
            .is_some_and(|b| b.expires <= Instant::now())
        {
            self.import_batch = None;
        }
        if !self.idle_expired() {
            return false;
        }
        self.lock();
        true
    }

    pub fn autofill_session(&self) -> Option<&str> {
        self.require_key()
            .ok()
            .map(|_| self.autofill_session.as_str())
    }

    pub fn revoke_autofill(&mut self) {
        self.autofill_session = Self::new_lineage();
    }

    pub fn has_session_key(&self) -> bool {
        self.vault_key.is_some()
    }

    pub fn lock_epoch(&self) -> u64 {
        self.lock_epoch
    }

    // L’authentification seule ne donne aucun droit au remplissage ou aux autres IPC.
    pub fn prepare_open(&mut self) -> AuthStatus {
        let ticket = STANDARD.encode(*Self::generate_key());
        self.opening = Some(Opening {
            ticket: ticket.clone(),
            loaded: false,
        });
        self.idle_deadline = Some(Instant::now() + Duration::from_secs(30));
        AuthStatus {
            ouverture: Some(ticket),
            ..self.auth_status()
        }
    }

    pub fn finish_open(&mut self, ticket: Option<String>) -> Result<VaultContents, StoreError> {
        if self.opening.as_ref().is_some_and(|o| o.loaded)
            || self.opening.as_ref().map(|o| &o.ticket) != ticket.as_ref()
        {
            return Err(StoreError::Locked);
        }
        let opening = self.opening.take();
        let data = self.load_state().and_then(|state| {
            self.require_unlocked()?;
            Ok(state.into_contents())
        });
        match data {
            Ok(data) => {
                // La WebView doit confirmer la réception avant toute autre lecture.
                self.opening = opening.map(|mut o| {
                    o.loaded = true;
                    o
                });
                Ok(data)
            }
            Err(error) => {
                self.lock();
                Err(error)
            }
        }
    }

    pub fn confirm_open(&mut self, ticket: &str) -> Result<(), StoreError> {
        if !self
            .opening
            .as_ref()
            .is_some_and(|o| o.loaded && o.ticket == ticket)
        {
            return Err(StoreError::Locked);
        }
        if self.idle_expired() {
            self.lock();
            return Err(StoreError::Locked);
        }
        self.opening = None;
        self.idle_deadline = Some(Instant::now() + Duration::from_secs(300));
        Ok(())
    }

    pub fn lock(&mut self) -> bool {
        if let Some(notify) = &self.on_lock {
            notify();
        }
        self.pending_kit = None;
        self.pending_backup = None;
        self.enrollment_key = None;
        self.enrollment_checked = None;
        self.opening = None;
        self.import_batch = None;
        self.view_key = Self::generate_key();
        self.revoke_autofill();
        self.lock_epoch = self.lock_epoch.wrapping_add(1);
        self.idle_deadline = None;
        self.vault_key.take().is_some()
    }

    pub fn load(&self) -> Result<CategoryMap, StoreError> {
        let mut state = self.load_state()?;
        Ok(std::mem::take(&mut state.categories))
    }

    fn load_state(&self) -> Result<VaultState, StoreError> {
        let (mut state, _) = self.read_state(false)?;
        if state.causal.is_none() {
            return Err(StoreError::InvalidVersion);
        }
        if Self::expire_trash(&mut state) {
            self.save_expiration(&state)?;
            return self.read_state(false).map(|(state, _)| state);
        }
        Ok(state)
    }

    /// La migration doit voir les suppressions avant le filtrage des 30 jours.
    fn read_state(&self, allow_legacy: bool) -> Result<(VaultState, bool), StoreError> {
        self.require_key()?;
        let path = self.source_path()?;
        if allow_legacy && !path.try_exists()? {
            // Les anciens coffres n’écrivaient aucune donnée avant le premier ajout.
            return Ok((VaultState::default(), true));
        }
        let raw = Zeroizing::new(read_bounded(path, MAX_VAULT_BYTES)?);
        if raw.starts_with(rotation::PREFIX) {
            let bundle = rotation::Bundle::parse(&raw)?;
            let mut state = bundle.open(self.require_key()?)?;
            if (path == self.data_file) != state.causal.is_some() {
                return Err(StoreError::UnsupportedFormat);
            }
            if state.causal.is_some() {
                return Ok((state, false));
            }
            self.normalize_state(&mut state, Some(bundle.document_nonce()));
            return Ok((state, false));
        }
        if path == self.data_file {
            return Err(StoreError::UnsupportedFormat);
        }
        if !allow_legacy {
            let sealed: SealedVault = serde_json::from_str(&raw)?;
            let mut state = self.open_sealed_vault(&sealed)?;
            self.normalize_state(&mut state, Some(&sealed.payload[..16]));
            return Ok((state, false));
        }
        let value: serde_json::Value = serde_json::from_str(&raw)?;
        let encrypted = value
            .get("encrypted")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false);
        let version = value
            .get("version")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(0);
        if encrypted && version == u64::from(VAULT_VERSION) {
            let sealed: SealedVault = serde_json::from_value(value)?;
            let mut state = self.open_sealed_vault(&sealed)?;
            self.normalize_state(&mut state, Some(&sealed.payload[..16]));
            return Ok((state, false));
        }
        if encrypted && version > u64::from(VAULT_VERSION) {
            return Err(StoreError::UnsupportedFormat);
        }
        if encrypted {
            // Coffre v3 et antérieurs (métadonnées en clair) : lu puis
            // immédiatement réécrit au format scellé v4.
            let vault: EncryptedVault = serde_json::from_value(value)?;
            let categories = self.decrypt_categories(vault.categories)?;
            let history = vault
                .history
                .into_iter()
                .map(|r| {
                    Ok(ActivityRecord {
                        id: Self::new_lineage(),
                        categorie: r.categorie,
                        action: r.action,
                        entry: self.decrypt_entry(r.entry)?,
                        timestamp: r.timestamp,
                        entry_index: r.entry_index,
                    })
                })
                .collect::<Result<Vec<_>, StoreError>>()?;
            let trash = vault
                .trash
                .into_iter()
                .map(|r| {
                    Ok(TrashRecord {
                        categorie: r.categorie,
                        entry: self.decrypt_entry(r.entry)?,
                        timestamp: r.timestamp,
                        group: None,
                    })
                })
                .collect::<Result<Vec<_>, StoreError>>()?;
            let mut state = VaultState {
                causal: None,
                categories,
                tags: BTreeSet::new(),
                tag_colors: BTreeMap::new(),
                history,
                trash,
                trashed_categories: vec![],
            };
            self.normalize_state(&mut state, None);
            return Ok((state, true));
        }

        let plaintext: CategoryMap = serde_json::from_str(&raw)?;
        let mut state = VaultState {
            causal: None,
            categories: plaintext,
            tags: BTreeSet::new(),
            tag_colors: BTreeMap::new(),
            history: vec![],
            trash: vec![],
            trashed_categories: vec![],
        };
        self.normalize_state(&mut state, None);
        Ok((state, true))
    }

    #[cfg(test)]
    pub fn save(&self, categories: &CategoryMap) -> Result<(), StoreError> {
        // Une lecture en échec ne doit jamais remplacer historique et corbeille par du vide.
        let mut state = self.load_state()?;
        state.categories = categories.clone();
        self.normalize_state(&mut state, None);
        self.save_state(&state)
    }

    fn new_lineage() -> String {
        let mut bytes = [0; 16];
        OsRng.fill_bytes(&mut bytes);
        STANDARD.encode(bytes)
    }

    fn fresh_lineage(reserved: &mut BTreeSet<String>) -> String {
        loop {
            let id = Self::new_lineage();
            if reserved.insert(id.clone()) {
                return id;
            }
        }
    }

    fn normalize_state(&self, state: &mut VaultState, document_nonce: Option<&str>) {
        for entries in state.categories.values_mut() {
            for entry in entries {
                // Migration paresseuse des coffres où seules les fiches avaient des
                // étiquettes. Le catalogue survit ensuite au retrait du dernier lien.
                state.tags.extend(entry.tags.iter().cloned());
                if entry.created_at == 0 {
                    // Une date absente ne doit pas périmer la référence à chaque lecture.
                    entry.created_at = self.legacy_timestamp;
                }
                if entry.updated_at == 0 {
                    entry.updated_at = entry.created_at;
                }
            }
        }
        // Migration paresseuse des accès encore attachés. Aucun changement de
        // l’enveloppe ni écriture à la simple ouverture d’un ancien coffre.
        // v4/v5 : les 16 premiers caractères base64 représentent les 12 octets
        // aléatoires de ce document authentifié. L’ordre ne sert qu’à attribuer
        // une fois les filiations manquantes, AVANT tout déplacement. L’écriture
        // ordinaire suivante les conserve déjà. Aucun champ métier en entrée.
        let missing = state
            .categories
            .values()
            .flatten()
            .any(|e| e.lineage.is_empty())
            || state.trash.iter().any(|t| t.entry.lineage.is_empty());
        let mut ids = if missing {
            state.reserved_lineages()
        } else {
            BTreeSet::new()
        };
        let mut ordinal = 0u64;
        let mut assign = || {
            use sha2::Digest;
            let Some(nonce) = document_nonce else {
                return Self::fresh_lineage(&mut ids);
            };
            loop {
                ordinal += 1;
                let digest = Sha256::new()
                    .chain_update(b"clave/lineage/v1")
                    .chain_update(nonce.as_bytes())
                    .chain_update(ordinal.to_be_bytes())
                    .finalize();
                let id = STANDARD.encode(&digest[..16]);
                if ids.insert(id.clone()) {
                    return id;
                }
            }
        };
        for entry in state.categories.values_mut().flatten() {
            if entry.lineage.is_empty() {
                entry.lineage = assign();
            }
        }
        for record in &mut state.history {
            if record.entry.lineage.is_empty() && record.action != "suppression" {
                if let Some(entry) = state
                    .categories
                    .get(&record.categorie)
                    .and_then(|entries| entries.get(record.entry_index))
                    .filter(|entry| {
                        entry.created_at == record.entry.created_at || record.entry.created_at == 0
                    })
                {
                    record.entry.lineage.clone_from(&entry.lineage);
                }
            }
        }
        // Relier aussi la corbeille historique avant une restauration suivie
        // d’une nouvelle suppression. Les groupes ambigus restent sans identifiant.
        let mut groups = BTreeMap::new();
        for (index, item) in state.trash.iter().enumerate() {
            if item.entry.lineage.is_empty() {
                groups
                    .entry((item.categorie.clone(), item.entry.created_at))
                    .and_modify(|position| *position = None)
                    .or_insert(Some(index));
            }
        }
        for index in groups.values().flatten() {
            state.trash[*index].entry.lineage = assign();
        }
        if !groups.is_empty() {
            for record in &mut state.history {
                if record.entry.lineage.is_empty() {
                    if let Some(Some(index)) =
                        groups.get(&(record.categorie.clone(), record.entry.created_at))
                    {
                        record
                            .entry
                            .lineage
                            .clone_from(&state.trash[*index].entry.lineage);
                    }
                }
            }
        }
    }

    fn expire_trash(state: &mut VaultState) -> bool {
        let now = Self::now();
        let recent = |timestamp| now.saturating_sub(timestamp) < PURGE_AFTER_SECONDS;
        let count = state.trash.len() + state.trashed_categories.len();
        state.trash.retain(|item| recent(item.timestamp));
        state
            .trashed_categories
            .retain(|group| recent(group.timestamp));
        count != state.trash.len() + state.trashed_categories.len()
    }

    fn vault_associated_data() -> Vec<u8> {
        format!("{VAULT_FORMAT}|v{VAULT_VERSION}|{VAULT_CIPHER}").into_bytes()
    }

    fn open_sealed_vault(&self, sealed: &SealedVault) -> Result<VaultState, StoreError> {
        if sealed.version != VAULT_VERSION
            || sealed.format != VAULT_FORMAT
            || sealed.cipher != VAULT_CIPHER
            || !sealed.encrypted
        {
            return Err(StoreError::UnsupportedFormat);
        }
        let plaintext = Zeroizing::new(Self::decrypt_payload_with_aad(
            self.require_key()?,
            &sealed.payload,
            &Self::vault_associated_data(),
        )?);
        Ok(serde_json::from_slice(&plaintext)?)
    }

    fn save_state(&self, state: &VaultState) -> Result<(), StoreError> {
        self.save_version(state, None, false)
    }

    fn seal_v4(&self, state: &VaultState) -> Result<SealedVault, StoreError> {
        let plaintext = Zeroizing::new(serde_json::to_vec(state)?);
        Ok(SealedVault {
            version: VAULT_VERSION,
            encrypted: true,
            format: VAULT_FORMAT.to_string(),
            cipher: VAULT_CIPHER.to_string(),
            payload: Self::encrypt_payload_with_aad(
                self.require_key()?,
                &plaintext,
                &Self::vault_associated_data(),
            )?,
        })
    }

    pub fn add_password(
        &self,
        categorie: String,
        mut entry: PasswordEntry,
    ) -> Result<(), StoreError> {
        let mut state = self.load_state()?;
        let now = Self::now();
        entry.lineage = Self::fresh_lineage(&mut state.reserved_lineages());
        entry.tags = normalize_tags(&entry.tags);
        state.tags.extend(entry.tags.iter().cloned());
        if entry.created_at == 0 {
            entry.created_at = now;
        }
        entry.updated_at = now;
        let entry_index = state.categories.get(&categorie).map_or(0, Vec::len);
        state
            .categories
            .entry(categorie.clone())
            .or_default()
            .push(entry.clone());
        state.history.push(ActivityRecord {
            id: Self::new_lineage(),
            categorie,
            action: "creation".into(),
            entry,
            timestamp: now,
            entry_index,
        });
        self.save_state(&state)
    }

    /// Ajoute plusieurs accès en une seule écriture (imports).
    pub fn add_passwords(
        &self,
        items: Vec<(String, PasswordEntry)>,
    ) -> Result<CategoryMap, StoreError> {
        let mut state = self.load_state()?;
        let now = Self::now();
        let mut reserved = state.reserved_lineages();
        for (categorie, mut entry) in items {
            entry.lineage = Self::fresh_lineage(&mut reserved);
            entry.tags = normalize_tags(&entry.tags);
            state.tags.extend(entry.tags.iter().cloned());
            if entry.created_at == 0 {
                entry.created_at = now;
            }
            entry.updated_at = now;
            let entries = state.categories.entry(categorie.clone()).or_default();
            let entry_index = entries.len();
            entries.push(entry.clone());
            state.history.push(ActivityRecord {
                id: Self::new_lineage(),
                categorie,
                action: "creation".into(),
                entry,
                timestamp: now,
                entry_index,
            });
        }
        self.save_state(&state)?;
        Ok(std::mem::take(&mut state.categories))
    }

    pub fn update_password(
        &self,
        categorie: String,
        index: usize,
        entry: PasswordEntry,
    ) -> Result<(), StoreError> {
        self.save_edit(self.load_state()?, categorie, index, entry)
    }

    fn save_edit(
        &self,
        mut state: VaultState,
        categorie: String,
        index: usize,
        mut entry: PasswordEntry,
    ) -> Result<(), StoreError> {
        let entries = state
            .categories
            .get_mut(&categorie)
            .ok_or(StoreError::NotFound)?;
        let current = entries.get_mut(index).ok_or(StoreError::NotFound)?;
        // La limite de saisie n'efface pas les liens d'une union concurrente.
        if entry.tags.len() > MAX_TAGS {
            if entry.tags.iter().any(|tag| !current.tags.contains(tag)) {
                return Err(StoreError::InvalidTag);
            }
        } else {
            entry.tags = normalize_tags(&entry.tags);
        }
        // Un renvoi identique ne crée pas de version ni de date artificielle.
        entry.favorite = current.favorite;
        if same_entry_content(current, &entry) && entry.tags == current.tags {
            entry.wipe();
            return Ok(());
        }
        let previous = std::mem::take(current);
        state.tags.extend(entry.tags.iter().cloned());
        entry.lineage.clone_from(&previous.lineage);
        entry.created_at = previous.created_at;
        entry.updated_at = Self::now();
        entry.last_accessed = previous.last_accessed;
        *current = entry;
        state.history.push(ActivityRecord {
            id: Self::new_lineage(),
            categorie,
            action: "modification".into(),
            entry: previous,
            timestamp: Self::now(),
            entry_index: index,
        });
        self.save_state(&state)
    }

    pub fn delete_password(&self, categorie: String, index: usize) -> Result<(), StoreError> {
        let mut state = self.load_state()?;
        let entries = state
            .categories
            .get_mut(&categorie)
            .ok_or(StoreError::NotFound)?;

        if index >= entries.len() {
            return Err(StoreError::NotFound);
        }

        let entry = entries.remove(index);
        let timestamp = Self::now();
        reindex_history_after_removal(&mut state.history, &categorie, index);
        state.history.push(ActivityRecord {
            id: Self::new_lineage(),
            categorie: categorie.clone(),
            action: "suppression".into(),
            entry: entry.clone(),
            timestamp,
            entry_index: index,
        });
        state.trash.push(TrashRecord {
            categorie,
            entry,
            timestamp,
            group: None,
        });
        self.save_state(&state)
    }

    /// Fusionne deux doublons : `keep` reçoit le mot de passe le plus récent,
    /// les notes combinées et le secret 2FA manquant ; `drop` part à la
    /// corbeille. L'ancienne version de `keep` reste dans l'historique.
    pub fn merge_duplicates(
        &self,
        keep_category: String,
        keep_index: usize,
        drop_category: String,
        drop_index: usize,
    ) -> Result<(), StoreError> {
        if keep_category == drop_category && keep_index == drop_index {
            return Err(StoreError::NotFound);
        }
        let mut state = self.load_state()?;
        let dropped = state
            .categories
            .get(&drop_category)
            .and_then(|entries| entries.get(drop_index))
            .cloned()
            .ok_or(StoreError::NotFound)?;
        let current = state
            .categories
            .get_mut(&keep_category)
            .and_then(|entries| entries.get_mut(keep_index))
            .ok_or(StoreError::NotFound)?;
        let previous = current.clone();
        let now = Self::now();

        let mut merged = merge_entries(&previous, &dropped);
        merged.updated_at = now;
        *current = merged;

        state.history.push(ActivityRecord {
            id: Self::new_lineage(),
            categorie: keep_category,
            action: "modification".into(),
            entry: previous,
            timestamp: now,
            entry_index: keep_index,
        });
        // Retrait après la mise à jour : `keep_index` reste valide même si
        // les deux entrées partagent la catégorie.
        let removed = state
            .categories
            .get_mut(&drop_category)
            .ok_or(StoreError::NotFound)?
            .remove(drop_index);
        reindex_history_after_removal(&mut state.history, &drop_category, drop_index);
        state.history.push(ActivityRecord {
            id: Self::new_lineage(),
            categorie: drop_category.clone(),
            action: "suppression".into(),
            entry: removed.clone(),
            timestamp: now,
            entry_index: drop_index,
        });
        state.trash.push(TrashRecord {
            categorie: drop_category,
            entry: removed,
            timestamp: now,
            group: None,
        });
        self.save_state(&state)
    }

    pub fn history(&self) -> Result<Vec<ActivityRecord>, StoreError> {
        Ok(std::mem::take(&mut self.load_state()?.history))
    }
    pub fn trash_contents(&self) -> Result<(Vec<TrashRecord>, Vec<TrashedCategory>), StoreError> {
        let mut state = self.load_state()?;
        Ok((
            std::mem::take(&mut state.trash),
            std::mem::take(&mut state.trashed_categories),
        ))
    }

    #[cfg(test)]
    fn trash(&self) -> Result<Vec<TrashRecord>, StoreError> {
        self.trash_contents().map(|(entries, _)| entries)
    }

    pub fn restore_trash(&self, target: impl Into<TrashTarget>) -> Result<CategoryMap, StoreError> {
        let mut state = self.load_state()?;
        let (category, items) = state.take_trash(target.into())?;
        let mut occupied: BTreeSet<_> = state
            .categories
            .values()
            .flatten()
            .chain(state.trash.iter().map(|t| &t.entry))
            .map(|e| e.lineage.clone())
            .collect();
        let entries = state.categories.entry(category.clone()).or_default();
        let timestamp = Self::now();
        for item in items {
            if item.entry.lineage.is_empty() || !occupied.insert(item.entry.lineage.clone()) {
                return Err(StoreError::InvalidVersion);
            }
            state.tags.extend(item.entry.tags.iter().cloned());
            let entry_index = entries.len();
            entries.push(item.entry.clone());
            state.history.push(ActivityRecord {
                id: Self::new_lineage(),
                categorie: category.clone(),
                action: "restauration".into(),
                entry: item.entry,
                timestamp,
                entry_index,
            });
        }
        self.save_state(&state)?;
        Ok(std::mem::take(&mut state.categories))
    }

    fn purge_versions(state: &mut VaultState, removed: &[TrashRecord]) -> Result<(), StoreError> {
        // Avant les identifiants, deux entrées pouvaient être créées à la même
        // seconde. En cas d’ambiguïté, ne valider aucune suppression partielle.
        let legacy: std::collections::HashSet<_> = removed
            .iter()
            .filter(|item| item.entry.lineage.is_empty())
            .map(|r| (r.categorie.as_str(), r.entry.created_at))
            .collect();
        if state.trash.iter().any(|other| {
            other.entry.lineage.is_empty()
                && legacy.contains(&(other.categorie.as_str(), other.entry.created_at))
        }) {
            return Err(StoreError::AmbiguousHistory);
        }
        let ids: std::collections::HashSet<_> = removed
            .iter()
            .map(|r| r.entry.lineage.as_str())
            .filter(|id| !id.is_empty())
            .collect();
        state.history.retain(|record| {
            if !record.entry.lineage.is_empty() {
                return !ids.contains(record.entry.lineage.as_str());
            }
            // Anciennes copies détachées sans identifiant. Ne jamais utiliser
            // le seul index, qui peut désormais désigner un autre compte.
            !legacy.contains(&(record.categorie.as_str(), record.entry.created_at))
        });
        Ok(())
    }

    pub fn empty_trash(&self) -> Result<(), StoreError> {
        let mut state = self.load_state()?;
        let removed = std::mem::take(&mut state.trash);
        state.trashed_categories.clear();
        Self::purge_versions(&mut state, &removed)?;
        self.save_state(&state)
    }

    pub fn delete_trash(&self, target: impl Into<TrashTarget>) -> Result<(), StoreError> {
        let mut state = self.load_state()?;
        let (_, removed) = state.take_trash(target.into())?;
        Self::purge_versions(&mut state, &removed)?;
        self.save_state(&state)
    }

    pub fn restore_history(&self, index: usize) -> Result<CategoryMap, StoreError> {
        let mut state = self.load_state()?;
        let item = state
            .history
            .get(index)
            .cloned()
            .ok_or(StoreError::NotFound)?;
        let mut restored = item.entry;
        let timestamp = Self::now();
        let active = state.categories.iter().find_map(|(name, rows)| {
            rows.iter()
                .position(|row| row.lineage == restored.lineage)
                .map(|i| (name.clone(), i))
        });
        state.tags.extend(restored.tags.iter().cloned());
        let (category, entry_index) = if let Some((name, i)) = active {
            // Le déplacement d'un voisin ou une restauration précédente peut
            // avoir changé l'index. Seule la filiation désigne l'original.
            let row = &mut state
                .categories
                .get_mut(&name)
                .ok_or(StoreError::NotFound)?[i];
            if item.action == "suppression"
                && same_entry_content(row, &restored)
                && row.tags == restored.tags
            {
                return Ok(std::mem::take(&mut state.categories));
            }
            restored.updated_at = timestamp;
            let previous = std::mem::replace(row, restored.clone());
            state.history.push(ActivityRecord {
                id: Self::new_lineage(),
                categorie: name.clone(),
                action: "modification".into(),
                entry: previous,
                timestamp,
                entry_index: i,
            });
            (name, i)
        } else {
            if let Some(i) = state
                .trash
                .iter()
                .position(|t| t.entry.lineage == restored.lineage)
            {
                state.remove_trashed_entry(i);
            }
            restored.updated_at = timestamp;
            let rows = state.categories.entry(item.categorie.clone()).or_default();
            rows.push(restored.clone());
            (item.categorie, rows.len() - 1)
        };
        state.history.push(ActivityRecord {
            id: Self::new_lineage(),
            categorie: category,
            action: "restauration historique".into(),
            entry: restored,
            timestamp: Self::now(),
            entry_index,
        });
        self.save_state(&state)?;
        Ok(std::mem::take(&mut state.categories))
    }

    pub fn set_favorite(
        &self,
        categorie: String,
        index: usize,
        favorite: bool,
    ) -> Result<CategoryMap, StoreError> {
        let mut state = self.load_state()?;
        let entry = state
            .categories
            .get_mut(&categorie)
            .and_then(|entries| entries.get_mut(index))
            .ok_or(StoreError::NotFound)?;
        entry.favorite = favorite;
        entry.updated_at = Self::now();
        self.save_state(&state)?;
        Ok(std::mem::take(&mut state.categories))
    }

    pub fn create_tag(
        &self,
        name: String,
        color: Option<TagColor>,
    ) -> Result<VaultContents, StoreError> {
        let tag = tag_name(&name)?;
        let mut state = self.load_state()?;
        if !state.tags.insert(tag.clone()) {
            return Err(StoreError::TagAlreadyExists);
        }
        if let Some(color) = color {
            state.tag_colors.insert(tag, color);
        }
        self.save_state(&state)?;
        Ok(state.into_contents())
    }

    /// Le catalogue et les liens des accès actifs changent dans la même écriture.
    /// Les dates des mots de passe et les anciennes versions restent intactes.
    pub fn change_tag(
        &self,
        tag: &str,
        name: Option<String>,
        color: Option<TagColor>,
    ) -> Result<VaultContents, StoreError> {
        let replacement = name.as_deref().map(tag_name).transpose()?;
        let mut state = self.load_state()?;
        if !state.tags.remove(tag) {
            return Err(StoreError::NotFound);
        }
        state.tag_colors.remove(tag);
        if let Some(new) = &replacement {
            // Une fusion respecte toujours la couleur de la cible, même automatique.
            if state.tags.insert(new.clone()) {
                if let Some(color) = color {
                    state.tag_colors.insert(new.clone(), color);
                }
            }
        }
        if replacement.as_deref() != Some(tag) {
            for entry in state.categories.values_mut().flatten() {
                let Some(index) = entry.tags.iter().position(|value| value == tag) else {
                    continue;
                };
                if let Some(new) = replacement.as_ref().filter(|new| !entry.tags.contains(new)) {
                    entry.tags[index].clone_from(new);
                } else {
                    entry.tags.remove(index);
                }
            }
        }
        self.save_version(
            &state,
            replacement
                .as_deref()
                .map(|new| causal::Rename::Tag(tag, new)),
            false,
        )?;
        Ok(state.into_contents())
    }

    pub fn mark_accessed(&self, categorie: String, index: usize) -> Result<(), StoreError> {
        let mut state = self.load_state()?;
        let entry = state
            .categories
            .get_mut(&categorie)
            .and_then(|entries| entries.get_mut(index))
            .ok_or(StoreError::NotFound)?;
        entry.last_accessed = Self::now();
        self.save_state(&state)
    }

    pub fn add_category(&self, categorie: String) -> Result<(), StoreError> {
        let mut state = self.load_state()?;
        state.categories.entry(categorie).or_default();
        self.save_state(&state)
    }

    pub fn rename_category(&self, old_name: String, new_name: String) -> Result<(), StoreError> {
        let mut state = self.load_state()?;
        if old_name == new_name || new_name.trim().is_empty() {
            return Ok(());
        }
        // Renommer vers un espace existant écraserait ses accès.
        if state.categories.contains_key(&new_name) {
            return Err(StoreError::AlreadyExists);
        }

        if let Some(entries) = state.categories.remove(&old_name) {
            state.categories.insert(new_name.clone(), entries);
            // Une catégorie déjà supprimée est indépendante d’une nouvelle homonyme.
            let grouped: std::collections::HashSet<_> = state
                .trash
                .iter()
                .filter(|item| item.group.is_some())
                .map(|item| item.entry.lineage.as_str())
                .collect();
            for record in state.history.iter_mut().filter(|record| {
                record.categorie == old_name && !grouped.contains(record.entry.lineage.as_str())
            }) {
                record.categorie = new_name.clone();
            }
            for item in state
                .trash
                .iter_mut()
                .filter(|item| item.categorie == old_name && item.group.is_none())
            {
                item.categorie = new_name.clone();
            }
            self.save_version(
                &state,
                Some(causal::Rename::Category(&old_name, &new_name)),
                false,
            )?;
        }

        Ok(())
    }

    /// Supprime un espace : ses accès partent à la corbeille, comme une
    /// suppression unitaire, et restent récupérables pendant 30 jours.
    pub fn delete_category(&self, categorie: String) -> Result<(), StoreError> {
        let mut state = self.load_state()?;
        if let Some(entries) = state.categories.remove(&categorie) {
            let timestamp = Self::now();
            let id = Self::new_lineage();
            state.trashed_categories.push(TrashedCategory {
                id: id.clone(),
                categorie: categorie.clone(),
                timestamp,
            });
            for record in state
                .history
                .iter_mut()
                .filter(|record| record.categorie == categorie)
            {
                record.entry_index = DETACHED_INDEX;
            }
            for entry in entries {
                state.history.push(ActivityRecord {
                    id: Self::new_lineage(),
                    categorie: categorie.clone(),
                    action: "suppression".into(),
                    entry: entry.clone(),
                    timestamp,
                    entry_index: DETACHED_INDEX,
                });
                state.trash.push(TrashRecord {
                    categorie: categorie.clone(),
                    entry,
                    timestamp,
                    group: Some(id.clone()),
                });
            }
        }

        if state.categories.is_empty() {
            state.categories.insert("Perso".to_string(), Vec::new());
        }

        self.save_version(
            &state,
            Some(causal::Rename::DeleteCategory(&categorie)),
            false,
        )
    }

    fn backup_associated_data(version: u8, kdf: &str, iterations: u32, salt: &str) -> Vec<u8> {
        format!("clave-backup|v{version}|{kdf}|{iterations}|{salt}").into_bytes()
    }

    fn backup_generation(&self) -> Result<String, StoreError> {
        use sha2::Digest;
        Ok(match self.pairing_generation()? {
            Some(id) => id,
            // Avant v5, empreinte publique de l’enveloppe, sans rattachement à la DEK brute.
            None => STANDARD.encode(Sha256::digest(
                self.read_auth_file()?.wrapped_key.as_bytes(),
            )),
        })
    }

    pub fn export_backup(&self, password: String) -> Result<String, StoreError> {
        let password = Zeroizing::new(password);
        Self::validate_new_password(&password)?;
        let VaultContents {
            categories,
            mut tags,
            tag_colors,
        } = self.load_state()?.into_contents();
        let categories = crate::vault_view::Scoped(categories);
        // Les accès contiennent déjà leurs étiquettes. Conserver le format le
        // plus ancien qui représente les étiquettes et leurs couleurs sans perte.
        for entry in categories.values().flatten() {
            for tag in &entry.tags {
                tags.remove(tag);
            }
        }
        let (version, payload) = if !tag_colors.is_empty() {
            (
                BACKUP_VERSION,
                serde_json::to_vec(&(&categories.0, tags, tag_colors))?,
            )
        } else if tags.is_empty() {
            (
                GENERATION_BACKUP_VERSION,
                serde_json::to_vec(&categories.0)?,
            )
        } else {
            (
                TAGS_BACKUP_VERSION,
                serde_json::to_vec(&(&categories.0, tags))?,
            )
        };
        let payload = Zeroizing::new(payload);
        drop(categories);
        let mut salt = [0u8; 16];
        OsRng.fill_bytes(&mut salt);
        let key = Self::argon_key(&password, &salt)?;
        let salt = STANDARD.encode(salt);
        let generation = self.backup_generation()?;
        let mut aad = Self::backup_associated_data(version, KDF_NAME, KDF_ITERATIONS, &salt);
        aad.extend_from_slice(generation.as_bytes());

        let backup = BackupFile {
            version,
            generation: Some(generation),
            kdf: KDF_NAME.to_string(),
            iterations: KDF_ITERATIONS,
            payload: Self::encrypt_payload_with_aad(&key, &payload, &aad)?,
            salt,
        };

        let json = serde_json::to_string_pretty(&backup)?;
        if json.len() > MAX_IMPORT_BYTES {
            return Err(StoreError::TooLarge);
        }
        Ok(json)
    }

    #[cfg(test)]
    pub fn import_backup(
        &self,
        password: String,
        json: impl AsRef<str>,
    ) -> Result<CategoryMap, StoreError> {
        let backup = self.verify_backup(password, json)?;
        self.merge_backup(backup).map(|(data, _)| data.categories)
    }

    pub(crate) fn verify_backup(
        &self,
        password: String,
        backup_json: impl AsRef<str>,
    ) -> Result<VerifiedBackup, StoreError> {
        let backup_json = backup_json.as_ref();
        let password = Zeroizing::new(password);
        self.require_key()?;
        if backup_json.len() > MAX_IMPORT_BYTES {
            return Err(StoreError::TooLarge);
        }
        // Tous les paramètres sont validés avant la moindre dérivation coûteuse.
        let backup: BackupFile =
            serde_json::from_str(backup_json).map_err(|_| StoreError::UnsupportedFormat)?;
        if !(LEGACY_BACKUP_VERSION..=BACKUP_VERSION).contains(&backup.version)
            || (backup.version >= GENERATION_BACKUP_VERSION) != backup.generation.is_some()
            || backup.generation.as_ref().is_some_and(|id| {
                id.len() != 44
                    || STANDARD
                        .decode(id)
                        .map_or(true, |v| v.len() != 32 || STANDARD.encode(v) != *id)
            })
        {
            return Err(StoreError::UnsupportedFormat);
        }
        let key = Self::derive_key(
            &password,
            backup.version < ARGON_BACKUP_VERSION,
            &backup.kdf,
            backup.iterations,
            &backup.salt,
        )?;
        let decrypted = if backup.version == LEGACY_BACKUP_VERSION {
            Self::decrypt_payload(&key, &backup.payload)
        } else {
            let mut aad = Self::backup_associated_data(
                backup.version,
                &backup.kdf,
                backup.iterations,
                backup.salt.trim(),
            );
            if let Some(id) = &backup.generation {
                aad.extend_from_slice(id.as_bytes());
            }
            Self::decrypt_payload_with_aad(&key, &backup.payload, &aad)
        }
        .map_err(|_| StoreError::InvalidPassword)?;
        let decrypted = Zeroizing::new(decrypted);
        let (categories, tags, tag_colors) = match backup.version {
            BACKUP_VERSION => {
                serde_json::from_slice(&decrypted).map_err(|_| StoreError::UnsupportedFormat)?
            }
            TAGS_BACKUP_VERSION => {
                let (entries, tags) = serde_json::from_slice(&decrypted)
                    .map_err(|_| StoreError::UnsupportedFormat)?;
                (entries, tags, BTreeMap::new())
            }
            _ => {
                let entries = serde_json::from_slice(&decrypted)
                    .map_err(|_| StoreError::UnsupportedFormat)?;
                (entries, BTreeSet::<String>::new(), BTreeMap::new())
            }
        };
        let categories = crate::vault_view::Scoped(categories);
        drop(decrypted);
        let tags = tags
            .iter()
            .map(|name| tag_name(name))
            .collect::<Result<_, _>>()?;

        let destination = self.backup_generation()?;
        let origin = match backup.generation {
            None => "Génération inconnue, ancien format.".to_string(),
            Some(id) if id == destination => format!(
                "Même génération ({}), contenu potentiellement ancien.",
                &id[..12]
            ),
            Some(id) => format!(
                "Génération différente ({}), copie historique ou autre coffre.",
                &id[..12]
            ),
        };
        let notice = format!("Sauvegarde v{} vérifiée. {origin}\nFusionner les accès sans remplacer le coffre ni ses clés ? Des mots de passe anciens ou supprimés peuvent réapparaître.",backup.version);
        Ok(VerifiedBackup {
            notice,
            destination,
            entries: categories,
            tags,
            tag_colors,
        })
    }

    pub(crate) fn merge_backup(
        &self,
        backup: VerifiedBackup,
    ) -> Result<(VaultContents, bool), StoreError> {
        if backup.destination != self.backup_generation()? {
            return Err(StoreError::InvalidRotation);
        }
        let mut categories = backup.entries;
        // Fusion, jamais remplacement : les accès déjà présents sont conservés
        // et ceux de la sauvegarde qui existent déjà ne sont pas dupliqués.
        let mut state = self.load_state()?;
        state.tags.extend(backup.tags);
        let now = Self::now();
        let mut reserved = state.reserved_lineages();
        for (categorie, imported) in std::mem::take(&mut categories.0) {
            // Correspondance un pour un. Réserver les jumeaux déjà identifiés
            // avant de tenter le rapprochement historique par contenu.
            let incoming: BTreeSet<_> = imported.iter().map(|e| e.lineage.clone()).collect();
            let entries = state.categories.entry(categorie.clone()).or_default();
            let mut matched = BTreeSet::new();
            for mut entry in imported {
                entry.tags = normalize_all_tags(&entry.tags);
                state.tags.extend(entry.tags.iter().cloned());
                let same = |e: &PasswordEntry| {
                    // Si l’union dépasse la capacité de la fiche, conserver
                    // les deux variantes plutôt que tronquer silencieusement.
                    !matched.contains(&e.lineage)
                        && same_entry_content(e, &entry)
                        && (e.tags == entry.tags
                            || e.tags
                                .iter()
                                .chain(&entry.tags)
                                .collect::<BTreeSet<_>>()
                                .len()
                                <= MAX_TAGS)
                };
                let position = entries
                    .iter()
                    .position(|e| e.lineage == entry.lineage && same(e))
                    .or_else(|| {
                        entries
                            .iter()
                            .position(|e| !incoming.contains(&e.lineage) && same(e))
                    });
                if let Some(index) = position {
                    let current = &mut entries[index];
                    matched.insert(current.lineage.clone());
                    current.tags.append(&mut entry.tags);
                    current.tags = normalize_all_tags(&current.tags);
                    entry.wipe();
                    continue;
                }
                if entry.lineage.len() != 24
                    || !STANDARD
                        .decode(&entry.lineage)
                        .is_ok_and(|bytes| bytes.len() == 16)
                    || !reserved.insert(entry.lineage.clone())
                {
                    entry.lineage = Self::fresh_lineage(&mut reserved);
                }
                matched.insert(entry.lineage.clone());
                if entry.created_at == 0 {
                    entry.created_at = now;
                }
                if entry.updated_at == 0 {
                    entry.updated_at = entry.created_at;
                }
                let entry_index = entries.len();
                entries.push(entry.clone());
                state.history.push(ActivityRecord {
                    id: Self::new_lineage(),
                    categorie: categorie.clone(),
                    action: "creation".into(),
                    entry,
                    timestamp: now,
                    entry_index,
                });
            }
        }
        for (tag, color) in backup.tag_colors {
            if state.tags.contains(&tag) {
                state.tag_colors.entry(tag).or_insert(color);
            }
        }
        let durable = self.save_restoration(&state)?;
        Ok((state.into_contents(), durable))
    }

    fn derive_key(
        password: &str,
        legacy: bool,
        kdf: &str,
        iterations: u32,
        encoded_salt: &str,
    ) -> Result<SecretKey, StoreError> {
        if encoded_salt.len() > MAX_SALT_BYTES * 2 {
            return Err(StoreError::UnsupportedKdf);
        }
        let salt = STANDARD
            .decode(encoded_salt.trim())
            .map_err(|_| StoreError::UnsupportedKdf)?;
        if !legacy {
            if kdf != KDF_NAME
                || iterations != KDF_ITERATIONS
                || salt.len() != MIN_SALT_BYTES
                || STANDARD.encode(&salt) != encoded_salt
            {
                return Err(StoreError::UnsupportedKdf);
            }
            return Self::argon_key(password, &salt);
        }
        if kdf != LEGACY_KDF
            || !(MIN_KDF_ITERATIONS..=MAX_KDF_ITERATIONS).contains(&iterations)
            || !(MIN_SALT_BYTES..=MAX_SALT_BYTES).contains(&salt.len())
        {
            return Err(StoreError::UnsupportedKdf);
        }
        let mut key = SecretKey::default();
        pbkdf2_hmac::<Sha256>(password.as_bytes(), &salt, iterations, &mut *key);
        Ok(key)
    }

    pub(crate) fn cache_enrollment_key(&mut self, owner: Option<String>, password: &str) {
        self.enrollment_checked = None;
        self.enrollment_key = owner.and_then(|owner| {
            let key = Self::derive_enrollment_key(&owner, password).ok()?;
            Some((owner, Instant::now(), key))
        });
    }

    pub(crate) fn enrollment_key(&self, owner: &str) -> Option<SecretKey> {
        self.enrollment_key
            .as_ref()
            .filter(|(id, at, _)| id == owner && at.elapsed() < Duration::from_secs(300))
            .map(|(_, _, key)| key.clone())
    }

    pub(crate) fn finish_enrollment(&mut self, owner: Option<String>) {
        self.enrollment_key = None;
        self.enrollment_checked = owner;
    }

    // Le sel public change avec le mot de passe maître. Le trousseau ne
    // conserve ainsi aucun vérificateur de mot de passe supplémentaire.
    pub(crate) fn enrollment_version(&self) -> Result<String, StoreError> {
        self.require_unlocked()?;
        Ok(self.read_auth_file()?.salt)
    }

    pub(crate) fn derive_enrollment_key(
        account: &str,
        password: &str,
    ) -> Result<SecretKey, StoreError> {
        Self::argon_key(
            password,
            format!("clave/enrollment/v1/{account}").as_bytes(),
        )
    }

    fn argon_key(secret: &str, salt: &[u8]) -> Result<SecretKey, StoreError> {
        use argon2::{Algorithm, Argon2, Block, Params, Version};
        let params = Params::new(65_536, KDF_ITERATIONS, 4, Some(32))
            .map_err(|_| StoreError::UnsupportedKdf)?;
        let mut key = SecretKey::default();
        // L’allocation interne d’Argon2 n’efface pas les blocs à la libération.
        let mut blocks = Zeroizing::new(Vec::new());
        blocks
            .try_reserve_exact(params.block_count())
            .map_err(|_| StoreError::Crypto)?;
        blocks.resize(params.block_count(), Block::default());
        Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
            .hash_password_into_with_memory(
                secret.as_bytes(),
                salt,
                &mut *key,
                blocks.as_mut_slice(),
            )
            .map_err(|_| StoreError::Crypto)?;
        Ok(key)
    }

    pub fn generate_password() -> String {
        rand::thread_rng()
            .sample_iter(&Alphanumeric)
            .take(20)
            .map(char::from)
            .collect()
    }

    fn write_auth_file(&self, auth: &AuthFile) -> Result<(), StoreError> {
        Self::write_auth_at(&self.auth_file, auth)
    }

    fn write_auth_at(path: &Path, auth: &AuthFile) -> Result<(), StoreError> {
        let bytes = serde_json::to_vec_pretty(auth)?;
        if bytes.len() as u64 > MAX_AUTH_BYTES {
            return Err(StoreError::TooLarge);
        }
        Self::write_atomically(path, &bytes)
    }

    fn write_atomically(path: &Path, bytes: &[u8]) -> Result<(), StoreError> {
        Ok(write_private_file(path, bytes)?)
    }

    fn read_auth_file(&self) -> Result<AuthFile, StoreError> {
        if let Some(header) = self.bundle_header()? {
            return Ok(header.auth);
        }
        let path = self.auth_path()?.ok_or(StoreError::AuthNotConfigured)?;
        let raw = read_bounded(&path, MAX_AUTH_BYTES)?;
        let auth: AuthFile =
            serde_json::from_str(&raw).map_err(|_| StoreError::UnsupportedFormat)?;
        if !(1..=AUTH_VERSION).contains(&auth.version)
            || (path != self.auth_file && auth.version != AUTH_VERSION)
            || (auth.version == AUTH_VERSION && (!auth.verifier.is_empty() || auth.kdf != KDF_NAME))
            || (auth.version < AUTH_VERSION && auth.kdf != LEGACY_KDF)
        {
            return Err(StoreError::UnsupportedFormat);
        }
        Ok(auth)
    }

    fn build_auth_file(
        password: &str,
        vault_key: &[u8; 32],
        recovery: Option<KeySlot>,
    ) -> Result<AuthFile, StoreError> {
        let mut salt = [0u8; 16];
        OsRng.fill_bytes(&mut salt);
        let kek = Self::argon_key(password, &salt)?;
        let salt = STANDARD.encode(salt);
        Ok(AuthFile {
            version: AUTH_VERSION,
            kdf: KDF_NAME.to_string(),
            iterations: KDF_ITERATIONS,
            verifier: String::new(),
            wrapped_key: Self::encrypt_payload_with_aad(
                &kek,
                vault_key,
                &Self::slot_aad("master", &salt),
            )?,
            salt,
            recovery,
        })
    }

    fn build_key_slot(secret: &str, vault_key: &[u8; 32]) -> Result<KeySlot, StoreError> {
        let mut salt = [0u8; 16];
        OsRng.fill_bytes(&mut salt);
        let kek = Self::argon_key(secret, &salt)?;
        let salt = STANDARD.encode(salt);
        Ok(KeySlot {
            kdf: KDF_NAME.to_string(),
            iterations: KDF_ITERATIONS,
            wrapped_key: Self::encrypt_payload_with_aad(
                &kek,
                vault_key,
                &Self::slot_aad("recovery", &salt),
            )?,
            salt,
        })
    }

    fn slot_aad(role: &str, salt: &str) -> Vec<u8> {
        format!("clave-auth|v{AUTH_VERSION}|{role}|{KDF_NAME}|{KDF_ITERATIONS}|{salt}").into_bytes()
    }

    fn unwrap_key(
        kek: &[u8; 32],
        wrapped: &str,
        legacy: bool,
        role: &str,
        salt: &str,
    ) -> Result<SecretKey, StoreError> {
        let aad = if legacy {
            Vec::new()
        } else {
            Self::slot_aad(role, salt)
        };
        let raw = Zeroizing::new(Self::decrypt_payload_with_aad(kek, wrapped, &aad)?);
        Ok(Zeroizing::new(
            raw.as_slice()
                .try_into()
                .map_err(|_| StoreError::InvalidKey)?,
        ))
    }

    /// 160 bits aléatoires en Base32, groupés par 4 : `ABCD-EFGH-…` (8 groupes).
    fn generate_recovery_key() -> String {
        let mut bytes = Zeroizing::new([0u8; RECOVERY_KEY_BYTES]);
        OsRng.fill_bytes(&mut *bytes);
        let encoded = Zeroizing::new(data_encoding::BASE32_NOPAD.encode(&*bytes));
        let mut grouped = String::with_capacity(39);
        for (index, c) in encoded.chars().enumerate() {
            if index != 0 && index % 4 == 0 {
                grouped.push('-');
            }
            grouped.push(c);
        }
        grouped
    }

    /// Tolère tirets, espaces, minuscules et confusions 0/O, 1/I, 8/B à la saisie.
    fn normalize_recovery_key(value: &str) -> Zeroizing<String> {
        Zeroizing::new(
            value
                .chars()
                .filter(|character| character.is_ascii_alphanumeric())
                .map(|character| match character.to_ascii_uppercase() {
                    '0' => 'O',
                    '1' => 'I',
                    '8' => 'B',
                    other => other,
                })
                .collect(),
        )
    }

    fn decrypt_categories(
        &self,
        categories: BTreeMap<String, Vec<EncryptedEntry>>,
    ) -> Result<CategoryMap, StoreError> {
        let mut decrypted = CategoryMap::new();

        for (category, entries) in categories {
            let decrypted_entries = entries
                .into_iter()
                .map(|entry| self.decrypt_entry(entry))
                .collect::<Result<Vec<_>, StoreError>>()?;

            decrypted.insert(category, decrypted_entries);
        }

        Ok(decrypted)
    }

    fn decrypt_entry(&self, entry: EncryptedEntry) -> Result<PasswordEntry, StoreError> {
        Ok(PasswordEntry {
            lineage: String::new(),
            plateforme: entry.plateforme,
            email: entry.email,
            mdp: self.decrypt_text(&entry.mdp)?,
            site: entry.site,
            notes: if entry.notes.is_empty() {
                String::new()
            } else {
                self.decrypt_text(&entry.notes)?
            },
            totp_secret: if entry.totp_secret.is_empty() {
                String::new()
            } else {
                self.decrypt_text(&entry.totp_secret)?
            },
            icon_url: entry.icon_url,
            favorite: entry.favorite,
            created_at: entry.created_at,
            updated_at: entry.updated_at,
            last_accessed: entry.last_accessed,
            tags: entry.tags,
        })
    }

    fn now() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
    }

    fn decrypt_text(&self, value: &str) -> Result<String, StoreError> {
        let decrypted = Self::decrypt_payload(self.require_key()?, value)?;
        String::from_utf8(decrypted).map_err(|_| StoreError::Crypto)
    }

    pub fn require_unlocked(&self) -> Result<(), StoreError> {
        self.require_key().map(|_| ())
    }

    fn require_key(&self) -> Result<&[u8; 32], StoreError> {
        if self.opening.is_some() || self.idle_expired() {
            return Err(StoreError::Locked);
        }
        self.vault_key.as_deref().ok_or(StoreError::Locked)
    }

    #[cfg(test)]
    fn encrypt_payload(key: &[u8; 32], value: &[u8]) -> Result<String, StoreError> {
        Self::encrypt_payload_with_aad(key, value, &[])
    }

    fn encrypt_payload_with_aad(
        key: &[u8; 32],
        value: &[u8],
        aad: &[u8],
    ) -> Result<String, StoreError> {
        let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| StoreError::InvalidKey)?;
        let mut nonce_bytes = [0u8; 12];
        OsRng.fill_bytes(&mut nonce_bytes);
        let encrypted = cipher
            .encrypt(Nonce::from_slice(&nonce_bytes), Payload { msg: value, aad })
            .map_err(|_| StoreError::Crypto)?;
        let mut payload = nonce_bytes.to_vec();
        payload.extend(encrypted);
        Ok(STANDARD.encode(payload))
    }

    fn decrypt_payload_with_aad(
        key: &[u8; 32],
        value: &str,
        aad: &[u8],
    ) -> Result<Vec<u8>, StoreError> {
        let payload = STANDARD.decode(value).map_err(|_| StoreError::Crypto)?;
        if payload.len() < 12 + 16 {
            return Err(StoreError::Crypto);
        }
        let (nonce_bytes, encrypted) = payload.split_at(12);
        let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| StoreError::InvalidKey)?;
        cipher
            .decrypt(
                Nonce::from_slice(nonce_bytes),
                Payload {
                    msg: encrypted,
                    aad,
                },
            )
            .map_err(|_| StoreError::Crypto)
    }

    fn decrypt_payload(key: &[u8; 32], value: &str) -> Result<Vec<u8>, StoreError> {
        Self::decrypt_payload_with_aad(key, value, &[])
    }

    fn generate_key() -> SecretKey {
        let mut key = SecretKey::default();
        OsRng.fill_bytes(&mut *key);
        key
    }

    fn decode_key(encoded: &str) -> Result<SecretKey, StoreError> {
        let raw = Zeroizing::new(
            STANDARD
                .decode(encoded.trim())
                .map_err(|_| StoreError::InvalidKey)?,
        );
        Ok(Zeroizing::new(
            raw.as_slice()
                .try_into()
                .map_err(|_| StoreError::InvalidKey)?,
        ))
    }

    fn load_legacy_key(&self) -> Result<Option<SecretKey>, StoreError> {
        if !self.key_file.try_exists()? {
            return Ok(None);
        }
        let raw = Zeroizing::new(read_bounded(&self.key_file, 1024)?);
        Self::decode_key(&raw).map(Some)
    }

    /// Les versions sans mot de passe maître gardaient la clé du coffre en clair
    /// dans `secret.key`. Une copie restée sur le disque ouvrirait le coffre sans
    /// mot de passe : elle est écrasée puis supprimée dès que le coffre est ouvert.
    /// Un fichier qui ne contient pas la clé du coffre est laissé en place.
    fn erase_legacy_key_copy(&self) {
        let Some(vault_key) = self.vault_key.as_ref() else {
            return;
        };
        let Ok(Some(legacy)) = self.load_legacy_key() else {
            return;
        };
        if bool::from(legacy.ct_eq(&**vault_key)) {
            if let Err(error) = erase_file(&self.key_file) {
                eprintln!("Ancienne clé du coffre impossible à supprimer : {error}");
            }
        }
    }
}

pub(crate) fn read_bounded(path: &Path, limit: u64) -> Result<String, StoreError> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() || metadata.len() > limit {
        return Err(StoreError::TooLarge);
    }
    let mut raw = String::new();
    fs::File::open(path)?
        .take(limit + 1)
        .read_to_string(&mut raw)?;
    if raw.len() as u64 > limit {
        return Err(StoreError::TooLarge);
    }
    Ok(raw)
}

fn erase_file(path: &Path) -> std::io::Result<()> {
    let mut file = fs::OpenOptions::new().write(true).open(path)?;
    let length = file.metadata()?.len().min(1024);
    file.write_all(&[0u8; 1024][..length as usize])?;
    file.sync_all()?;
    drop(file);
    fs::remove_file(path)
}

/// Création exclusive dans le même dossier, mode 0600 sous Unix, puis remplacement atomique.
pub fn write_private_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|error| error.error)?;
    #[cfg(unix)]
    if let Ok(directory) = fs::File::open(parent) {
        // Après le renommage, ne pas annoncer un échec qui déclencherait un retour arrière.
        let _ = directory.sync_all();
    }
    Ok(())
}

/// Étiquettes en minuscules, sans `#`, sans doublon, en nombre et longueur bornés.
fn merge_entries(keep: &PasswordEntry, other: &PasswordEntry) -> PasswordEntry {
    let fill = |primary: &str, fallback: &str| {
        if primary.trim().is_empty() {
            fallback.to_string()
        } else {
            primary.to_string()
        }
    };
    let mut merged = keep.clone();
    if (other.updated_at > keep.updated_at && !other.mdp.is_empty()) || keep.mdp.is_empty() {
        merged.mdp = other.mdp.clone();
    }
    let (a, b) = (keep.notes.trim(), other.notes.trim());
    merged.notes = if b.is_empty() || a.contains(b) {
        keep.notes.clone()
    } else if a.is_empty() || b.contains(a) {
        other.notes.clone()
    } else {
        format!("{a}\n\n{b}")
    };
    merged.totp_secret = fill(&keep.totp_secret, &other.totp_secret);
    merged.site = fill(&keep.site, &other.site);
    merged.plateforme = fill(&keep.plateforme, &other.plateforme);
    merged.icon_url = fill(&keep.icon_url, &other.icon_url);
    merged.favorite = keep.favorite || other.favorite;
    merged.created_at = match (keep.created_at, other.created_at) {
        (0, other) => other,
        (own, 0) => own,
        (own, other) => own.min(other),
    };
    merged.last_accessed = keep.last_accessed.max(other.last_accessed);
    let tags: Vec<String> = keep.tags.iter().chain(&other.tags).cloned().collect();
    merged.tags = normalize_tags(&tags);
    merged
}

fn normalize_tag(tag: &str) -> String {
    tag.trim()
        .trim_start_matches('#')
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
        .to_lowercase()
        .chars()
        .take(MAX_TAG_LENGTH)
        .collect()
}

fn tag_name(tag: &str) -> Result<String, StoreError> {
    let name = normalize_tag(tag);
    if name.is_empty() || tag.contains([',', ';']) {
        return Err(StoreError::InvalidTag);
    }
    Ok(name)
}

pub fn normalize_tags(tags: &[String]) -> Vec<String> {
    normalized_links(tags, MAX_TAGS)
}

fn normalize_all_tags(tags: &[String]) -> Vec<String> {
    normalized_links(tags, tags.len())
}

fn normalized_links(tags: &[String], limit: usize) -> Vec<String> {
    let mut normalized: Vec<String> = Vec::new();
    for tag in tags {
        let value = normalize_tag(tag);
        if !value.is_empty() && !normalized.contains(&value) {
            normalized.push(value);
        }
        if normalized.len() >= limit {
            break;
        }
    }
    normalized
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn vault_metadata_is_sealed_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store
            .add_password(
                "Banque secrète".to_string(),
                PasswordEntry {
                    plateforme: "MaBanque".to_string(),
                    email: "lea@example.fr".to_string(),
                    mdp: "secret-123".to_string(),
                    site: "https://banque.example".to_string(),
                    tags: vec!["finances".to_string()],
                    favorite: true,
                    ..Default::default()
                },
            )
            .unwrap();
        let raw = fs::read_to_string(&store.data_file).unwrap();
        for leaked in [
            "MaBanque",
            "lea@example.fr",
            "banque.example",
            "finances",
            "secrète",
            "creation",
            "favorite",
        ] {
            assert!(!raw.contains(leaked), "{leaked} est lisible");
        }
        let value: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["header"]["version"], 6);

        // La version est authentifiée : la modifier rend le coffre illisible.
        let tampered = raw.replace("\"format\":\"clave-vault\"", "\"format\":\"autre\"");
        fs::write(&store.data_file, tampered).unwrap();
        assert!(store.load().is_err());
    }

    #[test]
    fn legacy_v3_vault_is_migrated_to_the_sealed_format() {
        let dir = tempfile::tempdir().unwrap();
        let key = PasswordStore::generate_key();
        fs::write(
            dir.path().join("secret.key"),
            STANDARD.encode(key.as_slice()),
        )
        .unwrap();
        let legacy = serde_json::json!({
            "version": 3,
            "encrypted": true,
            "categories": { "Perso": [{
                "plateforme": "Gmail",
                "email": "user@example.com",
                "mdp": PasswordStore::encrypt_payload(&key, b"ancien").unwrap(),
            }]}
        });
        fs::write(dir.path().join("passwords.json"), legacy.to_string()).unwrap();
        let store = unlocked_store(dir.path());
        let categories = store.load().unwrap();
        assert_eq!(categories["Perso"][0].mdp, "ancien");
        let raw = fs::read_to_string(&store.data_file).unwrap();
        assert!(!raw.contains("Gmail"));
    }

    #[test]
    fn backup_with_absurd_kdf_parameters_is_rejected_before_derivation() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        let salt = STANDARD.encode([7u8; 16]);
        for (kdf, iterations) in [
            (KDF_NAME, u32::MAX),
            (KDF_NAME, 1),
            ("scrypt", KDF_ITERATIONS),
        ] {
            let backup = serde_json::json!({
                "version": 2, "kdf": kdf, "iterations": iterations,
                "salt": salt, "payload": "AAAA"
            });
            let started = std::time::Instant::now();
            assert!(matches!(
                store.import_backup("x".repeat(12), backup.to_string()),
                Err(StoreError::UnsupportedKdf)
            ));
            assert!(started.elapsed() < std::time::Duration::from_secs(1));
        }
        let unknown = serde_json::json!({
            "version": 2, "kdf": KDF_NAME, "iterations": KDF_ITERATIONS,
            "salt": salt, "payload": "AAAA", "memory": 999999
        });
        assert!(matches!(
            store.import_backup("x".repeat(12), unknown.to_string()),
            Err(StoreError::UnsupportedFormat)
        ));
        assert!(matches!(
            store.import_backup("x".repeat(12), " ".repeat(MAX_IMPORT_BYTES + 1)),
            Err(StoreError::TooLarge)
        ));
    }

    fn store_in(path: &Path) -> PasswordStore {
        PasswordStore::new(
            path.join("passwords.json"),
            path.join("secret.key"),
            path.join("auth.json"),
        )
    }

    fn unlocked_store(path: &Path) -> PasswordStore {
        let mut store = store_in(path);
        store
            .setup_master_password("mot-de-passe-solide".to_string())
            .unwrap();
        store
    }

    #[test]
    fn opening_is_private_single_use_and_cancellable() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = unlocked_store(dir.path());
        let ticket = store.prepare_open().ouverture;
        assert!(store.load().is_err());
        assert!(!store.auth_status().unlocked);
        assert!(store.finish_open(None).is_err());
        assert!(store.confirm_open(ticket.as_deref().unwrap()).is_err());
        assert!(store.finish_open(ticket.clone()).is_ok());
        assert!(store.autofill_session().is_none());
        assert!(store.load().is_err());
        assert!(store.finish_open(ticket.clone()).is_err());
        let ticket = ticket.unwrap();
        assert!(store.confirm_open("autre").is_err());
        store.confirm_open(&ticket).unwrap();
        assert!(store.confirm_open(&ticket).is_err());
        assert!(store.load().is_ok());
        let delayed = store.prepare_open().ouverture;
        store.finish_open(delayed.clone()).unwrap();
        store.idle_deadline = Some(Instant::now());
        assert!(store.confirm_open(&delayed.unwrap()).is_err());
        assert!(!store.has_session_key());
        store.unlock("mot-de-passe-solide".into()).unwrap();
        let ticket = store.prepare_open().ouverture;
        store.lock();
        assert!(store.finish_open(ticket).is_err());
        assert!(store.unlock("incorrect".into()).is_err());
        assert!(!store.auth_status().unlocked);
        store.unlock("mot-de-passe-solide".into()).unwrap();
        let ticket = store.prepare_open().ouverture;
        fs::write(&store.data_file, b"{}").unwrap();
        assert!(store.finish_open(ticket).is_err());
        assert!(store.vault_key.is_none());
    }

    #[test]
    fn interrupted_setup_resumes_only_after_authentication_of_sealed_data() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = store_in(dir.path());
        store.fixture_v4("mot-de-passe-solide", &VaultState::default());
        let sealed = fs::read(&store.legacy_file).unwrap();
        fs::rename(&store.auth_file, store.pending_auth()).unwrap();
        let mut restarted = store_in(dir.path());
        fs::remove_file(&store.legacy_file).unwrap();
        assert!(!restarted.auth_status().configured);
        fs::write(&store.legacy_file, "{}").unwrap();
        assert!(!restarted.auth_status().configured);
        fs::write(&store.legacy_file, &sealed).unwrap();
        assert!(restarted.auth_status().configured);
        assert!(restarted.unlock("erreur".into()).is_err());
        assert!(!store.auth_file.exists());
        restarted.unlock("mot-de-passe-solide".into()).unwrap();
        assert!(store.auth_file.exists());
        assert!(!store.pending_auth().exists());
        assert!(store.data_file.exists());
        assert!(
            fs::read(
                store
                    .legacy_file
                    .with_added_extension("pre-v6.clave-backup")
            )
            .unwrap()
                == sealed
        );
    }

    #[test]
    fn corrupted_ciphertext_blocks_selection_and_relocks_on_reload() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = unlocked_store(dir.path());
        store
            .add_password(
                "Test".into(),
                PasswordEntry {
                    plateforme: "Portail".into(),
                    mdp: "secret-synthétique".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        let data = crate::vault_view::Scoped(store.load().unwrap());
        let target = crate::vault_view::Target {
            categorie: "Test".into(),
            index: 0,
            reference: crate::vault_view::reference(
                &store.view_key[..],
                "Test",
                0,
                &data["Test"][0],
            ),
        };
        store.idle_deadline = Some(Instant::now());
        assert!(crate::vault_view::selected(&store, &target, |_| Ok(())).is_err());
        store.lock_if_idle();
        store.unlock("mot-de-passe-solide".into()).unwrap();
        let mut sealed: serde_json::Value =
            serde_json::from_slice(&fs::read(&store.data_file).unwrap()).unwrap();
        let mut payload = sealed["payload"].as_str().unwrap().to_string();
        let replacement = if payload.starts_with('A') { "B" } else { "A" };
        payload.replace_range(..1, replacement);
        sealed["payload"] = payload.into();
        let broken = serde_json::to_vec(&sealed).unwrap();
        fs::write(&store.data_file, &broken).unwrap();
        assert!(store.finish_open(None).is_err());
        assert!(!store.has_session_key());
        assert_eq!(fs::read(&store.data_file).unwrap(), broken);
    }

    #[test]
    fn expired_sessions_cannot_read_or_extend_the_deadline() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = unlocked_store(dir.path());
        store.record_activity(0).unwrap();
        assert_eq!(store.idle_deadline, None);
        store.record_activity(u64::MAX).unwrap();
        assert!(store.idle_deadline.is_some());
        store.idle_deadline = Some(Instant::now());
        assert!(matches!(store.load(), Err(StoreError::Locked)));
        assert!(store.record_activity(0).is_err());
        assert!(store.lock_if_idle());
        assert!(store.vault_key.is_none());
        assert!(!store.lock_if_idle());
    }

    #[test]
    fn save_refuses_to_overwrite_an_unreadable_vault() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store.add_category("Perso".to_string()).unwrap();
        fs::write(&store.data_file, "{ corrompu").unwrap();

        assert!(store.save(&CategoryMap::new()).is_err());
        assert_eq!(fs::read_to_string(&store.data_file).unwrap(), "{ corrompu");
    }

    #[test]
    fn biometric_vault_key_unlocks_and_a_wrong_key_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = unlocked_store(dir.path());
        store.add_category("Perso".to_string()).unwrap();
        let key = store.vault_key_for_biometry().unwrap();
        store.lock();
        assert!(store.vault_key_for_biometry().is_err());

        let wrong = STANDARD.encode([9u8; 32]);
        assert!(matches!(
            store.unlock_with_vault_key(&wrong),
            Err(StoreError::InvalidKey)
        ));
        assert!(!store.auth_status().unlocked);
        assert!(matches!(
            store.unlock_with_vault_key("mot-de-passe-solide"),
            Err(StoreError::InvalidKey)
        ));

        store.unlock_with_vault_key(&key).unwrap();
        assert!(store.load().unwrap().contains_key("Perso"));
    }

    #[test]
    fn private_files_are_written_atomically_without_leftovers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sous-dossier").join("reglage.json");
        write_private_file(&path, b"{}").unwrap();
        write_private_file(&path, b"{\"a\":1}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"a\":1}");
        assert!(!dir
            .path()
            .join("sous-dossier")
            .join("reglage.json.tmp")
            .exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn master_password_sets_up_auth_and_unlocks_again() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = store_in(dir.path());

        assert!(!store.auth_status().configured);
        store
            .setup_master_password("mot-de-passe-solide".to_string())
            .unwrap();

        assert!(store.auth_status().configured);
        assert!(store.auth_status().unlocked);
        assert!(dir.path().join("auth.json").exists());

        let mut locked_store = store_in(dir.path());
        assert!(!locked_store.auth_status().unlocked);
        assert!(locked_store
            .unlock("mauvais-mot-de-passe".to_string())
            .is_err());
        locked_store
            .unlock("mot-de-passe-solide".to_string())
            .unwrap();
        assert!(locked_store.auth_status().unlocked);

        locked_store.lock();
        assert!(!locked_store.auth_status().unlocked);
        assert!(matches!(locked_store.load(), Err(StoreError::Locked)));
    }

    #[test]
    fn master_password_can_be_changed_with_current_password() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = store_in(dir.path());

        let kit = store
            .setup_master_password("ancien-secret-long".to_string())
            .unwrap();
        store
            .add_password(
                "Perso".to_string(),
                PasswordEntry {
                    plateforme: "Gmail".to_string(),
                    email: "user@example.com".to_string(),
                    mdp: "secret-123".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();

        assert!(store
            .change_master_password(
                "mauvais-secret".to_string(),
                "nouveau-secret-long".to_string(),
                &kit
            )
            .is_err());
        store
            .change_master_password(
                "ancien-secret-long".to_string(),
                "nouveau-secret-long".to_string(),
                &kit,
            )
            .unwrap();

        let mut locked_store = store_in(dir.path());
        assert!(locked_store
            .unlock("ancien-secret-long".to_string())
            .is_err());
        locked_store
            .unlock("nouveau-secret-long".to_string())
            .unwrap();
        assert_eq!(locked_store.load().unwrap()["Perso"][0].mdp, "secret-123");
    }

    #[test]
    fn locked_store_cannot_read_or_write_vault() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = store_in(dir.path());
        store
            .setup_master_password("mot-de-passe-solide".to_string())
            .unwrap();
        store.add_category("Perso".to_string()).unwrap();

        let locked_store = store_in(dir.path());
        assert!(matches!(locked_store.load(), Err(StoreError::Locked)));
        assert!(matches!(
            locked_store.add_category("Pro".to_string()),
            Err(StoreError::Locked)
        ));
    }

    #[test]
    fn legacy_key_is_wrapped_then_removed() {
        let dir = tempfile::tempdir().unwrap();
        let key_file = dir.path().join("secret.key");
        fs::write(&key_file, STANDARD.encode(PasswordStore::generate_key())).unwrap();

        let mut store = store_in(dir.path());
        store
            .setup_master_password("mot-de-passe-solide".to_string())
            .unwrap();

        assert!(dir.path().join("auth.json").exists());
        assert!(!key_file.exists());
    }

    /// Copie en clair de la clé restée à côté d’un coffre déjà protégé
    /// (version antérieure, suppression échouée) : effacée à l’ouverture.
    fn vault_with_leftover_key(path: &Path) -> (PathBuf, [u8; 32]) {
        let key_file = path.join("secret.key");
        let key = *PasswordStore::generate_key();
        fs::write(&key_file, STANDARD.encode(key)).unwrap();
        store_in(path)
            .setup_master_password("mot-de-passe-solide".to_string())
            .unwrap();
        fs::write(&key_file, STANDARD.encode(key)).unwrap();
        (key_file, key)
    }

    #[test]
    fn leftover_legacy_key_is_erased_when_the_vault_is_unlocked() {
        let dir = tempfile::tempdir().unwrap();
        let (key_file, _) = vault_with_leftover_key(dir.path());

        store_in(dir.path())
            .unlock("mot-de-passe-solide".to_string())
            .unwrap();

        assert!(!key_file.exists());
    }

    #[test]
    fn leftover_legacy_key_is_erased_after_a_biometric_unlock() {
        let dir = tempfile::tempdir().unwrap();
        let (key_file, key) = vault_with_leftover_key(dir.path());

        store_in(dir.path())
            .unlock_with_vault_key(&STANDARD.encode(key))
            .unwrap();

        assert!(!key_file.exists());
    }

    #[test]
    fn key_file_that_does_not_open_the_vault_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let key_file = dir.path().join("secret.key");
        let _store = unlocked_store(dir.path());
        let other = STANDARD.encode(PasswordStore::generate_key());
        fs::write(&key_file, &other).unwrap();

        store_in(dir.path())
            .unlock("mot-de-passe-solide".to_string())
            .unwrap();

        assert_eq!(fs::read_to_string(&key_file).unwrap(), other);
    }

    #[test]
    fn added_password_is_encrypted_on_disk_and_decrypted_on_load() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());

        store
            .add_password(
                "Perso".to_string(),
                PasswordEntry {
                    plateforme: "Gmail".to_string(),
                    email: "user@example.com".to_string(),
                    mdp: "secret-123".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();

        let raw = fs::read_to_string(&store.data_file).unwrap();
        assert!(raw.contains("\"version\":6"));
        assert!(!raw.contains("secret-123"));

        let loaded = store.load().unwrap();
        assert_eq!(loaded["Perso"][0].mdp, "secret-123");
    }

    #[test]
    fn plaintext_file_is_migrated_to_encrypted_format() {
        let dir = tempfile::tempdir().unwrap();
        let data_file = dir.path().join("passwords.json");
        fs::write(
            &data_file,
            r#"{"Perso":[{"plateforme":"Mail","email":"me@example.com","mdp":"plain-password"}]}"#,
        )
        .unwrap();

        let store = unlocked_store(dir.path());
        assert_eq!(store.load().unwrap()["Perso"][0].mdp, "plain-password");

        let raw = fs::read_to_string(&store.data_file).unwrap();
        assert!(raw.contains("\"version\":6"));
        assert!(!fs::read_to_string(data_file)
            .unwrap()
            .contains("plain-password"));
        assert!(!raw.contains("plain-password"));
    }

    #[test]
    fn category_can_be_renamed_without_losing_entries() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());

        store
            .add_password(
                "Perso".to_string(),
                PasswordEntry {
                    plateforme: "Gmail".to_string(),
                    email: "user@example.com".to_string(),
                    mdp: "secret-123".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();
        store
            .rename_category("Perso".to_string(), "Prive".to_string())
            .unwrap();

        let loaded = store.load().unwrap();
        assert!(!loaded.contains_key("Perso"));
        assert_eq!(loaded["Prive"][0].mdp, "secret-123");
    }

    #[test]
    fn category_can_be_deleted_and_last_delete_recreates_default_category() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());

        store.add_category("Perso".to_string()).unwrap();
        store.add_category("Pro".to_string()).unwrap();
        store.delete_category("Pro".to_string()).unwrap();

        let loaded = store.load().unwrap();
        assert!(loaded.contains_key("Perso"));
        assert!(!loaded.contains_key("Pro"));

        store.delete_category("Perso".to_string()).unwrap();
        let loaded = store.load().unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded["Perso"].len(), 0);
    }

    #[test]
    fn entry_can_be_updated_and_deleted_by_index() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());

        store
            .add_password(
                "Perso".to_string(),
                PasswordEntry {
                    plateforme: "Gmail".to_string(),
                    email: "user@example.com".to_string(),
                    mdp: "secret-123".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();

        store
            .update_password(
                "Perso".to_string(),
                0,
                PasswordEntry {
                    plateforme: "GitHub".to_string(),
                    email: "dev@example.com".to_string(),
                    mdp: "better-secret-456".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();

        let loaded = store.load().unwrap();
        assert_eq!(loaded["Perso"][0].plateforme, "GitHub");
        assert_eq!(loaded["Perso"][0].mdp, "better-secret-456");

        store.delete_password("Perso".to_string(), 0).unwrap();
        let loaded = store.load().unwrap();
        assert!(loaded["Perso"].is_empty());
    }

    #[test]
    fn lineage_survives_legacy_reload_edits_and_reopening_without_an_open_write() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = unlocked_store(dir.path());
        let legacy = CategoryMap::from([("C".into(), vec![named("A"), named("A")])]);
        store.save(&legacy).unwrap();
        let original = fs::read(&store.data_file).unwrap();
        let rows = store.load().unwrap();
        let id = &rows["C"][1].lineage;
        assert!(!id.is_empty() && *id != rows["C"][0].lineage);
        assert!(*id == store.load().unwrap()["C"][1].lineage);
        store.lock();
        drop(store);
        let mut reopened = store_in(dir.path());
        reopened.unlock("mot-de-passe-solide".into()).unwrap();
        assert!(fs::read(&reopened.data_file).unwrap() == original);
        assert!(*id == reopened.load().unwrap()["C"][1].lineage);
        reopened.delete_password("C".into(), 0).unwrap();
        let mut changed = named("B");
        changed.lineage.clone_from(&rows["C"][0].lineage);
        changed.email = "b@example.invalid".into();
        changed.site = "https://example.invalid".into();
        changed.notes = "x".into();
        changed.mdp = "y".into();
        changed.totp_secret = "z".into();
        changed.icon_url = "icone".into();
        changed.tags = vec!["tag".into()];
        reopened.update_password("C".into(), 0, changed).unwrap();
        reopened.rename_category("C".into(), "D".into()).unwrap();
        reopened.set_favorite("D".into(), 0, true).unwrap();
        reopened.mark_accessed("D".into(), 0).unwrap();
        let expected = reopened.load().unwrap();
        assert!(expected["D"][0].lineage == *id);
        reopened.delete_password("D".into(), 0).unwrap();
        reopened.restore_trash(1).unwrap();
        reopened.lock();
        reopened.unlock("mot-de-passe-solide".into()).unwrap();
        assert!(reopened.load().unwrap() == expected);
    }

    #[test]
    fn lineage_round_trip_preserves_twins_and_never_steals_an_existing_id() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let source = unlocked_store(a.path());
        let target = unlocked_store(b.path());
        source
            .add_passwords(vec![("C".into(), named("A")), ("C".into(), named("A"))])
            .unwrap();
        let backup = source.export_backup("export synthétique".into()).unwrap();
        let import = || {
            target
                .import_backup("export synthétique".into(), backup.clone())
                .unwrap()
        };
        assert!(source.load().unwrap() == import());
        assert!(source.load().unwrap() == import());
        target.update_password("C".into(), 0, named("B")).unwrap();
        let rows = import();
        assert_eq!(rows["C"].len(), 3);
        assert_eq!(
            rows["C"]
                .iter()
                .map(|e| &e.lineage)
                .collect::<BTreeSet<_>>()
                .len(),
            3
        );
        assert!(import() == rows);
    }

    #[test]
    fn backup_preserves_incompatible_metadata_without_truncating_links() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let source = unlocked_store(a.path());
        let target = unlocked_store(b.path());
        let mut originals = Vec::new();
        let mut local = Vec::new();
        for i in 0..3 {
            let mut item = named(&i.to_string());
            let mut alternative = item.clone();
            match i {
                0 => item.favorite = true,
                1 => item.icon_url = "illustration".into(),
                _ => {
                    item.tags = (0..MAX_TAGS).map(|i| format!("t{i}")).collect();
                    alternative.tags.push("autre".into());
                }
            }
            originals.push(("C".into(), item));
            local.push(("C".into(), alternative));
        }
        source.add_passwords(originals).unwrap();
        target.add_passwords(local).unwrap();
        let backup = source.export_backup("export synthétique".into()).unwrap();
        let before = target.load().unwrap();
        let expected = source.load().unwrap();
        for _ in 0..2 {
            let rows = target
                .import_backup("export synthétique".into(), backup.clone())
                .unwrap();
            assert_eq!(rows["C"].len(), 6);
            assert!(rows["C"].starts_with(&before["C"]));
            assert!(rows["C"].ends_with(&expected["C"]));
        }
    }

    #[test]
    fn vault_can_be_exported_and_imported_with_backup_password() {
        let source_dir = tempfile::tempdir().unwrap();
        let source = unlocked_store(source_dir.path());
        source
            .add_password(
                "Perso".to_string(),
                PasswordEntry {
                    plateforme: "Mail".to_string(),
                    email: "me@example.com".to_string(),
                    mdp: "secret-123".to_string(),
                    ..Default::default()
                },
            )
            .unwrap();

        let backup = source
            .export_backup("mot-de-passe-export".to_string())
            .unwrap();
        assert!(!backup.contains("secret-123"));
        assert!(source
            .import_backup("mauvais-export".to_string(), backup.clone())
            .is_err());

        let target_dir = tempfile::tempdir().unwrap();
        let target = unlocked_store(target_dir.path());
        let imported = target
            .import_backup("mot-de-passe-export".to_string(), backup)
            .unwrap();

        assert_eq!(imported["Perso"][0].plateforme, "Mail");
        assert_eq!(imported["Perso"][0].mdp, "secret-123");
    }

    #[test]
    fn permanent_deletion_removes_versions_but_preserves_neighbours_and_backup() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store
            .add_passwords(vec![("C".into(), named("A")), ("C".into(), named("B"))])
            .unwrap();
        let backup = store.export_backup("test sauvegarde".into()).unwrap();
        store.update_password("C".into(), 0, named("A2")).unwrap();
        store.delete_password("C".into(), 0).unwrap();
        store.delete_trash(0).unwrap();
        assert_eq!(store.history().unwrap().len(), 1);
        assert!(store.restore_history(1).is_err());
        assert!(store.restore_trash(0).is_err());
        assert_eq!(names(&store, "C"), vec!["B"]);
        store.delete_category("C".into()).unwrap();
        store.empty_trash().unwrap();
        assert!(store.history().unwrap().is_empty());
        assert!(store.restore_history(0).is_err());
        assert!(store.restore_trash(0).is_err());
        store
            .import_backup("test sauvegarde".into(), backup)
            .unwrap();
        assert_eq!(names(&store, "C"), vec!["A", "B"]);
    }

    #[test]
    fn legacy_trash_without_lineage_cannot_be_restored_after_purge() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store.add_password("C".into(), named("A")).unwrap();
        store.update_password("C".into(), 0, named("A2")).unwrap();
        store.delete_password("C".into(), 0).unwrap();
        let mut old = store.load_state().unwrap();
        for r in &mut old.history {
            r.entry.lineage.clear();
        }
        old.trash[0].entry.lineage.clear();
        old.causal = None;
        let legacy = tempfile::tempdir().unwrap();
        let mut store = store_in(legacy.path());
        store.fixture_v4("ancien fictif", &old);
        store.lock();
        store.unlock("ancien fictif".into()).unwrap();
        store.restore_trash(0).unwrap();
        store.add_category("Autre".into()).unwrap();
        store.delete_password("C".into(), 0).unwrap();
        store.delete_trash(0).unwrap();
        assert!(store.history().unwrap().is_empty());
    }

    #[test]
    fn ambiguous_legacy_purge_is_transactional() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store
            .add_passwords(vec![("C".into(), named("A")), ("C".into(), named("B"))])
            .unwrap();
        store.delete_category("C".into()).unwrap();
        let mut old = store.load_state().unwrap();
        for r in &mut old.history {
            r.entry.lineage.clear();
        }
        for r in &mut old.trash {
            r.entry.lineage.clear();
        }
        old.causal = None;
        let legacy = tempfile::tempdir().unwrap();
        let mut source = store_in(legacy.path());
        source.fixture_v4("ancien fictif", &old);
        source.lock();
        let raw = fs::read(&source.legacy_file).unwrap();
        assert!(matches!(
            source.unlock("ancien fictif".into()),
            Err(StoreError::AmbiguousHistory)
        ));
        assert!(!source.data_file.exists() && fs::read(&source.legacy_file).unwrap() == raw);
        let item = old.trash.remove(0);
        assert!(matches!(
            PasswordStore::purge_versions(&mut old, &[item]),
            Err(StoreError::AmbiguousHistory)
        ));
        assert_eq!(old.history.len(), 4);
        assert_eq!(store.trash().unwrap().len(), 2);
        assert_eq!(store.history().unwrap().len(), 4);
        store.empty_trash().unwrap();
        assert!(store.history().unwrap().is_empty());
    }

    #[test]
    fn history_favorites_and_trash_lifecycle_are_persisted() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store
            .add_password(
                "Perso".into(),
                PasswordEntry {
                    plateforme: "Google".into(),
                    email: "a@b.fr".into(),
                    mdp: "first".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        store.set_favorite("Perso".into(), 0, true).unwrap();
        store
            .update_password(
                "Perso".into(),
                0,
                PasswordEntry {
                    plateforme: "Google".into(),
                    email: "a@b.fr".into(),
                    mdp: "second".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(store.load().unwrap()["Perso"][0].favorite);
        assert_eq!(store.load().unwrap()["Perso"][0].mdp, "second");
        store.restore_history(1).unwrap();
        assert_eq!(store.load().unwrap()["Perso"][0].mdp, "first");
        store.delete_password("Perso".into(), 0).unwrap();
        assert_eq!(store.trash().unwrap().len(), 1);
        store.delete_trash(0).unwrap();
        assert!(store.trash().unwrap().is_empty());
    }

    #[test]
    fn trash_older_than_thirty_days_is_purged() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store
            .add_password(
                "Perso".into(),
                PasswordEntry {
                    plateforme: "Ancien".into(),
                    mdp: "secret".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        store.delete_password("Perso".into(), 0).unwrap();
        let mut state = store.load_state().unwrap();
        state.trash[0].timestamp = PasswordStore::now() - PURGE_AFTER_SECONDS - 1;
        store.save_state(&state).unwrap();
        assert!(store.trash().unwrap().is_empty());
    }

    #[test]
    fn recovery_key_resets_the_master_password_and_stays_valid() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = store_in(dir.path());
        let recovery_key = store
            .setup_master_password("mot-de-passe-oublie".to_string())
            .unwrap();
        assert_eq!(recovery_key.split('-').count(), 8);
        assert!(store.auth_status().recovery_configured);
        store
            .add_password(
                "Perso".into(),
                PasswordEntry {
                    plateforme: "Banque".into(),
                    mdp: "secret-bancaire".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        let raw_auth = fs::read_to_string(dir.path().join("auth.json")).unwrap();
        assert!(!raw_auth.contains(&recovery_key));

        let mut locked = store_in(dir.path());
        assert!(matches!(
            locked.recover_with_key("AAAA-BBBB".into(), "nouveau-secret-long".into()),
            Err(StoreError::InvalidRecoveryKey)
        ));
        let typed = recovery_key.to_lowercase().replace('-', " ");
        locked
            .recover_with_key(typed, "nouveau-secret-long".into())
            .unwrap();
        assert_eq!(locked.load().unwrap()["Perso"][0].mdp, "secret-bancaire");

        let mut reopened = store_in(dir.path());
        assert!(reopened.unlock("mot-de-passe-oublie".into()).is_err());
        reopened.unlock("nouveau-secret-long".into()).unwrap();
        reopened.lock();
        reopened
            .recover_with_key(recovery_key, "troisieme-secret".into())
            .unwrap();
    }

    fn install_legacy_auth(store: &PasswordStore, password: &str, recovery: Option<KeySlot>) {
        let salt = STANDARD.encode([1; 16]);
        let key = PasswordStore::derive_key(password, true, LEGACY_KDF, MIN_KDF_ITERATIONS, &salt)
            .unwrap();
        store
            .write_auth_file(&AuthFile {
                version: if recovery.is_some() { 2 } else { 1 },
                kdf: LEGACY_KDF.into(),
                iterations: MIN_KDF_ITERATIONS,
                salt,
                verifier: PasswordStore::encrypt_payload(&key, AUTH_VERIFIER).unwrap(),
                wrapped_key: PasswordStore::encrypt_payload(&key, store.require_key().unwrap())
                    .unwrap(),
                recovery,
            })
            .unwrap();
    }

    #[test]
    fn argon2id_matches_independent_reference() {
        // Vecteur obtenu avec node:crypto, Argon2id v19, 65536 Kio, t=3, p=4.
        let key = PasswordStore::argon_key("clave reference vector", &[7; 16]).unwrap();
        assert_eq!(
            STANDARD.encode(key.as_slice()),
            "U3BWaymYNCDycc6Wn+pV1z72yAP47Q8mjtr1Z0Zu+mA="
        );
    }

    #[test]
    fn migrates_pbkdf2_and_preserves_old_recovery_and_biometry() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = store_in(dir.path());
        let mut state = VaultState::default();
        state
            .categories
            .insert("Test".into(), vec![named("Original")]);
        store.fixture_v4("mot-de-passe-solide", &state);
        let biometric = store.vault_key_for_biometry().unwrap();
        let salt = STANDARD.encode([2; 16]);
        let code = "A".repeat(32);
        let key =
            PasswordStore::derive_key(&code, true, LEGACY_KDF, MIN_KDF_ITERATIONS, &salt).unwrap();
        let slot = KeySlot {
            kdf: LEGACY_KDF.into(),
            iterations: MIN_KDF_ITERATIONS,
            salt,
            wrapped_key: PasswordStore::encrypt_payload(&key, store.require_key().unwrap())
                .unwrap(),
        };
        let original = fs::read(&store.legacy_file).unwrap();
        install_legacy_auth(&store, "ancien12", Some(slot));
        store.lock();
        assert!(store.unlock("incorrect".into()).is_err());
        assert_eq!(store.read_auth_file().unwrap().version, 2);
        store.unlock("ancien12".into()).unwrap();
        assert_eq!(store.read_auth_file().unwrap().kdf, KDF_NAME);
        assert!(
            fs::read(
                store
                    .legacy_file
                    .with_added_extension("pre-v6.clave-backup")
            )
            .unwrap()
                == original
        );
        store.lock();
        store.unlock_with_vault_key(&biometric).unwrap();
        store.lock();
        store
            .recover_with_key(code, "nouveau mot de passe".into())
            .unwrap();
        assert_eq!(
            store.read_auth_file().unwrap().recovery.unwrap().kdf,
            KDF_NAME
        );
        assert_eq!(store.load().unwrap()["Test"][0].plateforme, "Original");
        store.lock();
        store.unlock("nouveau mot de passe".into()).unwrap();
    }

    #[test]
    fn v3_rejects_missing_truncated_and_downgraded_vaults_without_writing() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = unlocked_store(dir.path());
        let saved = fs::read(&store.auth_file).unwrap();
        let key = store.vault_key_for_biometry().unwrap();
        store.lock();
        fs::remove_file(&store.data_file).unwrap();
        assert!(store.unlock_with_vault_key(&key).is_err());
        for malformed in [
            "",
            "{}",
            r#"{"version":3,"encrypted":true,"categories":{}}"#,
        ] {
            fs::write(&store.data_file, malformed).unwrap();
            assert!(store.unlock_with_vault_key(&key).is_err());
            assert!(store.unlock("mot-de-passe-solide".into()).is_err());
            assert!(!store.auth_status().unlocked);
            assert_eq!(fs::read_to_string(&store.data_file).unwrap(), malformed);
            assert_eq!(fs::read(&store.auth_file).unwrap(), saved);
        }
    }

    #[test]
    fn mixed_vault_and_recovery_files_cannot_reset_the_password() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = store_in(dir.path());
        let code = store
            .setup_master_password("mot-de-passe-solide".into())
            .unwrap();
        let saved = fs::read(&store.auth_file).unwrap();
        let other_dir = tempfile::tempdir().unwrap();
        let other = unlocked_store(other_dir.path());
        fs::copy(&other.data_file, &store.data_file).unwrap();
        store.lock();
        assert!(store
            .recover_with_key(code, "nouveau mot de passe".into())
            .is_err());
        assert!(!store.auth_status().unlocked);
        assert_eq!(fs::read(&store.auth_file).unwrap(), saved);
    }

    #[test]
    fn kdf_parameters_and_key_roles_are_bound() {
        let key = [3u8; 32];
        let salt = STANDARD.encode([1; 16]);
        let aad = PasswordStore::slot_aad("master", &salt);
        let wrapped = PasswordStore::encrypt_payload_with_aad(&key, &[2; 32], &aad).unwrap();
        assert!(PasswordStore::unwrap_key(&key, &wrapped, false, "recovery", &salt).is_err());
        assert!(PasswordStore::unwrap_key(&key, &wrapped, false, "master", "other").is_err());
        for (kdf, cost) in [(KDF_NAME, u32::MAX), (LEGACY_KDF, 600_000), (KDF_NAME, 1)] {
            assert!(matches!(
                PasswordStore::derive_key("x", false, kdf, cost, &salt),
                Err(StoreError::UnsupportedKdf)
            ));
        }
        assert!(PasswordStore::validate_new_password("ééééééé").is_err());
        assert!(PasswordStore::validate_new_password(" 1234567 ").is_err());
        for weak in ["ééééééééééééééé", "123456789012345", "Mot de passe 123456!", "Password123456789", "abcdefghijklmno"] {
            assert!(PasswordStore::validate_new_password(weak).is_err());
        }
        assert!(PasswordStore::validate_new_password("pluie sur l’été").is_ok());
    }

    #[test]
    fn legacy_backups_remain_readable_with_short_passwords() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        let salt = STANDARD.encode([3; 16]);
        let key =
            PasswordStore::derive_key("ancien12", true, LEGACY_KDF, MIN_KDF_ITERATIONS, &salt)
                .unwrap();
        for version in [1, 2] {
            let aad = if version == 1 {
                vec![]
            } else {
                PasswordStore::backup_associated_data(
                    version,
                    LEGACY_KDF,
                    MIN_KDF_ITERATIONS,
                    &salt,
                )
            };
            let json = serde_json::to_string(&BackupFile {
                version,
                generation: None,
                kdf: LEGACY_KDF.into(),
                iterations: MIN_KDF_ITERATIONS,
                salt: salt.clone(),
                payload: PasswordStore::encrypt_payload_with_aad(
                    &key,
                    br#"{"Test":[{"plateforme":"Exemple","email":"","mdp":"abc"}]}"#,
                    &aad,
                )
                .unwrap(),
            })
            .unwrap();
            let entries = store.import_backup("ancien12".into(), json).unwrap();
            assert_eq!(entries["Test"][0].mdp, "abc");
        }
    }

    #[test]
    fn legacy_auth_file_without_recovery_slot_is_migrated_on_demand() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = store_in(dir.path());
        store.fixture_v4("mot-de-passe-solide", &VaultState::default());
        install_legacy_auth(&store, "mot-de-passe-solide", None);
        assert!(!store.auth_status().recovery_configured);

        let mut locked = store_in(dir.path());
        assert!(matches!(
            locked.recover_with_key("AAAA".into(), "nouveau-secret-long".into()),
            Err(StoreError::RecoveryNotConfigured)
        ));
        assert!(locked.create_recovery_key("mauvais-secret".into()).is_err());
        let key = locked
            .create_recovery_key("mot-de-passe-solide".into())
            .unwrap();
        assert!(!locked.auth_status().recovery_configured);
        locked.confirm_kit(&key).unwrap();
        assert!(locked.auth_status().recovery_configured);
        assert_eq!(locked.read_auth_file().unwrap().version, AUTH_VERSION);

        locked
            .change_master_password(
                "mot-de-passe-solide".into(),
                "autre-secret-long".into(),
                &key,
            )
            .unwrap();
        let mut again = store_in(dir.path());
        again
            .recover_with_key(key, "final-secret-long".into())
            .unwrap();
    }

    #[test]
    fn standalone_tags_persist_across_sessions_and_can_be_changed_without_credentials() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = unlocked_store(dir.path());
        assert!(matches!(
            store.create_tag(" # ".into(), None),
            Err(StoreError::InvalidTag)
        ));
        assert!(store.create_tag("a,b".into(), None).is_err());
        store
            .create_tag(" #Équipe Produit ".into(), Some(TagColor::Green))
            .unwrap();
        assert!(matches!(
            store.create_tag("équipe-produit".into(), Some(TagColor::Blue)),
            Err(StoreError::TagAlreadyExists)
        ));
        store.lock();
        assert!(store.create_tag("test".into(), None).is_err());
        let mut reopened = store_in(dir.path());
        reopened.unlock("mot-de-passe-solide".into()).unwrap();
        let contents = reopened.finish_open(None).unwrap();
        assert!(contents.categories.values().all(Vec::is_empty));
        assert!(contents.tags.contains("équipe-produit"));
        assert_eq!(contents.tag_colors["équipe-produit"], TagColor::Green);
        reopened
            .change_tag(
                "équipe-produit",
                Some("Comptes partagés".into()),
                Some(TagColor::Green),
            )
            .unwrap();
        let renamed = reopened.finish_open(None).unwrap();
        assert_eq!(
            renamed.tags,
            BTreeSet::from(["comptes-partagés".to_string()])
        );
        assert_eq!(
            renamed.tag_colors,
            BTreeMap::from([("comptes-partagés".into(), TagColor::Green)])
        );
        reopened.change_tag("comptes-partagés", None, None).unwrap();
        assert!(reopened.finish_open(None).unwrap().tags.is_empty());
        assert!(reopened.change_tag("comptes-partagés", None, None).is_err());
        assert!(reopened
            .create_tag("comptes-partagés".into(), None)
            .unwrap()
            .tag_colors
            .is_empty());
    }

    #[test]
    fn legacy_entry_tags_migrate_and_survive_unassignment_and_deletion() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = unlocked_store(dir.path());
        let mut entry = named("Portail");
        entry.tags = vec!["travail".into(), "ancien".into()];
        let mut old = store.load_state().unwrap();
        old.categories.insert("Pro".into(), vec![entry.clone()]);
        assert!(serde_json::to_value(&old).unwrap().get("tags").is_none());
        assert!(serde_json::to_value(&old)
            .unwrap()
            .get("tag_colors")
            .is_none());
        store.normalize_state(&mut old, None);
        store.save_state(&old).unwrap();
        let migrated = store.finish_open(None).unwrap();
        assert_eq!(migrated.tags.len(), 2);
        assert!(migrated.tag_colors.is_empty());
        store
            .change_tag("travail", Some("travail".into()), Some(TagColor::Blue))
            .unwrap();
        let colored = store.finish_open(None).unwrap();
        assert_eq!(colored.tag_colors["travail"], TagColor::Blue);
        assert_eq!(colored.categories["Pro"][0].tags, ["travail", "ancien"]);
        store
            .change_tag("travail", Some("travail".into()), None)
            .unwrap();
        let automatic = store.finish_open(None).unwrap();
        assert!(automatic.tag_colors.is_empty());
        assert!(colored.categories == automatic.categories);
        entry.tags = vec!["travail".into(), "nouveau".into()];
        store.update_password("Pro".into(), 0, entry).unwrap();
        let contents = store.finish_open(None).unwrap();
        assert_eq!(contents.categories["Pro"][0].tags, ["travail", "nouveau"]);
        assert_eq!(contents.tags.len(), 3);
        store.delete_category("Pro".into()).unwrap();
        store.empty_trash().unwrap();
        assert_eq!(store.finish_open(None).unwrap().tags, contents.tags);
    }

    #[test]
    fn backups_preserve_unassigned_tags_and_merge_links_on_matching_credentials() {
        let source_dir = tempfile::tempdir().unwrap();
        let source = unlocked_store(source_dir.path());
        let mut entry = named("Portail");
        entry.tags = vec!["bureau".into()];
        source.add_password("Pro".into(), entry.clone()).unwrap();
        source.create_tag("vacances".into(), None).unwrap();
        let backup = source.export_backup("export-test fictif".into()).unwrap();
        assert!(!backup.contains("vacances"));
        assert_eq!(
            serde_json::from_str::<BackupFile>(&backup).unwrap().version,
            5
        );

        let target_dir = tempfile::tempdir().unwrap();
        let mut target = unlocked_store(target_dir.path());
        entry.tags = vec!["famille".into()];
        target.add_password("Pro".into(), entry).unwrap();
        target.import_backup("export-test fictif".into(), backup).unwrap();
        let contents = target.finish_open(None).unwrap();
        assert_eq!(contents.tags.len(), 3);
        assert!(contents.tags.contains("vacances"));
        assert_eq!(contents.categories["Pro"].len(), 1);
        assert_eq!(contents.categories["Pro"][0].tags, ["famille", "bureau"]);
    }

    #[test]
    fn backup_preserves_tag_colors_without_overwriting_local_choices() {
        let source_dir = tempfile::tempdir().unwrap();
        let source = unlocked_store(source_dir.path());
        let mut entry = named("Portail");
        entry.tags = vec!["bureau".into()];
        source.add_password("Pro".into(), entry).unwrap();
        source
            .change_tag("bureau", Some("bureau".into()), Some(TagColor::Purple))
            .unwrap();
        source
            .create_tag("voyage".into(), Some(TagColor::Orange))
            .unwrap();
        source
            .create_tag("famille".into(), Some(TagColor::Pink))
            .unwrap();
        let backup = source.export_backup("export-test fictif".into()).unwrap();
        assert_eq!(
            serde_json::from_str::<BackupFile>(&backup).unwrap().version,
            6
        );
        assert!(!backup.contains("voyage"));
        assert!(!backup.contains("purple"));

        let target_dir = tempfile::tempdir().unwrap();
        let mut target = unlocked_store(target_dir.path());
        target
            .create_tag("famille".into(), Some(TagColor::Olive))
            .unwrap();
        target.import_backup("export-test fictif".into(), backup).unwrap();
        let contents = target.finish_open(None).unwrap();
        assert_eq!(contents.tag_colors["bureau"], TagColor::Purple);
        assert_eq!(contents.tag_colors["voyage"], TagColor::Orange);
        assert_eq!(contents.tag_colors["famille"], TagColor::Olive);
        assert_eq!(contents.categories["Pro"][0].tags, ["bureau"]);
    }

    #[test]
    fn changing_a_tag_merges_across_categories_without_changing_passwords_or_trash() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        let mut a = named("A");
        a.tags = vec!["ancienne".into(), "travail".into()];
        let mut b = named("B");
        b.tags = vec!["ancienne".into()];
        store
            .add_passwords(vec![
                ("Perso".into(), a.clone()),
                ("Pro".into(), b.clone()),
                ("Pro".into(), b),
            ])
            .unwrap();
        store.delete_password("Pro".into(), 1).unwrap();
        let before = store.load().unwrap();
        assert!(store
            .change_tag("ancienne", Some("#".into()), None)
            .is_err());
        assert_eq!(store.load().unwrap(), before);
        store
            .change_tag("travail", Some("travail".into()), Some(TagColor::Blue))
            .unwrap();
        store
            .change_tag("ancienne", Some("ancienne".into()), Some(TagColor::Pink))
            .unwrap();
        let contents = store
            .change_tag("ancienne", Some("#Travail".into()), Some(TagColor::Pink))
            .unwrap();
        assert_eq!(contents.tags, BTreeSet::from(["travail".to_string()]));
        assert_eq!(
            contents.tag_colors,
            BTreeMap::from([("travail".into(), TagColor::Blue)])
        );
        let renamed = contents.categories;
        for category in ["Perso", "Pro"] {
            assert_eq!(renamed[category][0].tags, ["travail"]);
            assert_eq!(renamed[category][0].mdp, before[category][0].mdp);
            assert_eq!(
                renamed[category][0].updated_at,
                before[category][0].updated_at
            );
        }
        store.change_tag("travail", None, None).unwrap();
        assert!(store.load_state().unwrap().tags.is_empty());
        assert!(store
            .load()
            .unwrap()
            .values()
            .flatten()
            .all(|e| e.tags.is_empty()));
        assert_eq!(store.trash().unwrap()[0].entry.tags, ["ancienne"]);
    }

    #[test]
    fn tags_are_normalized_and_persisted() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store
            .add_password(
                "Perso".into(),
                PasswordEntry {
                    plateforme: "Banque".into(),
                    mdp: "secret".into(),
                    tags: vec![
                        "#Banque".into(),
                        " travail ".into(),
                        "banque".into(),
                        "  ".into(),
                        "carte bleue".into(),
                    ],
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            store.load().unwrap()["Perso"][0].tags,
            vec!["banque", "travail", "carte-bleue"]
        );
    }

    #[test]
    fn duplicates_merge_into_the_kept_entry_and_send_the_other_to_trash() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        let mut state = store.load_state().unwrap();
        state.categories.insert(
            "Perso".into(),
            vec![
                PasswordEntry {
                    plateforme: "GitHub".into(),
                    email: "moi@x.fr".into(),
                    mdp: "nouveau".into(),
                    site: "https://github.com".into(),
                    notes: "Compte perso".into(),
                    tags: vec!["dev".into()],
                    created_at: 50,
                    updated_at: 200,
                    ..Default::default()
                },
                PasswordEntry {
                    plateforme: "GitHub".into(),
                    email: "moi@x.fr".into(),
                    mdp: "ancien".into(),
                    site: "www.github.com".into(),
                    notes: "Import Edge".into(),
                    totp_secret: "JBSWY3DPEHPK3PXP".into(),
                    tags: vec!["import".into()],
                    favorite: true,
                    created_at: 10,
                    updated_at: 100,
                    ..Default::default()
                },
            ],
        );
        store.normalize_state(&mut state, None);
        store.save_state(&state).unwrap();

        // Garde l'entrée d'index 1 : le mot de passe le plus récent vient de l'autre.
        store
            .merge_duplicates("Perso".into(), 1, "Perso".into(), 0)
            .unwrap();
        let loaded = store.load().unwrap();
        assert_eq!(loaded["Perso"].len(), 1);
        let merged = &loaded["Perso"][0];
        assert_eq!(merged.mdp, "nouveau");
        assert_eq!(
            merged.notes,
            "Import Edge

Compte perso"
        );
        assert_eq!(merged.totp_secret, "JBSWY3DPEHPK3PXP");
        assert_eq!(merged.tags, vec!["import", "dev"]);
        assert!(merged.favorite);
        assert_eq!(merged.created_at, 10);

        let trash = store.trash().unwrap();
        assert_eq!(trash.len(), 1);
        assert_eq!(trash[0].entry.mdp, "nouveau");
        let history = store.history().unwrap();
        assert_eq!(history.last().unwrap().action, "suppression");
        assert_eq!(history[history.len() - 2].entry.mdp, "ancien");

        assert!(store
            .merge_duplicates("Perso".into(), 0, "Perso".into(), 0)
            .is_err());
    }

    fn named(name: &str) -> PasswordEntry {
        PasswordEntry {
            plateforme: name.into(),
            email: format!("{name}@example.fr"),
            mdp: format!("{name}-secret-123"),
            ..Default::default()
        }
    }

    fn names(store: &PasswordStore, categorie: &str) -> Vec<String> {
        store.load().unwrap()[categorie]
            .iter()
            .map(|entry| entry.plateforme.clone())
            .collect()
    }

    #[test]
    fn deleting_a_category_moves_its_entries_to_the_trash() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store.add_password("Pro".into(), named("GitLab")).unwrap();
        store.add_password("Pro".into(), named("Jira")).unwrap();

        store.delete_category("Pro".into()).unwrap();

        assert!(!store.load().unwrap().contains_key("Pro"));
        let trash: Vec<_> = store
            .trash()
            .unwrap()
            .into_iter()
            .map(|item| (item.categorie, item.entry.plateforme))
            .collect();
        assert_eq!(
            trash,
            [
                ("Pro".to_string(), "GitLab".to_string()),
                ("Pro".to_string(), "Jira".to_string())
            ]
        );

        // La restauration recrée l'espace.
        store.restore_trash(0).unwrap();
        assert_eq!(names(&store, "Pro"), ["GitLab"]);
        let (_, mut groups) = store.trash_contents().unwrap();
        let id = groups.pop().unwrap().id;
        store.restore_trash(TrashTarget::Category(id)).unwrap();
        assert_eq!(names(&store, "Pro"), ["GitLab", "Jira"]);
        assert!(store.trash_contents().unwrap().1.is_empty());
    }

    #[test]
    fn category_batches_do_not_capture_neighbours_or_overwrite_recreated_categories() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store.add_password("Pro".into(), named("Isolé")).unwrap();
        store.delete_password("Pro".into(), 0).unwrap();
        let mut favorite = named("A");
        favorite.favorite = true;
        store
            .add_passwords(vec![("Pro".into(), favorite), ("Pro".into(), named("B"))])
            .unwrap();
        store.delete_category("Pro".into()).unwrap();
        store.add_password("Pro".into(), named("C")).unwrap();
        store.delete_category("Pro".into()).unwrap();
        store.add_password("Pro".into(), named("D")).unwrap();

        let (_, groups) = store.trash_contents().unwrap();
        assert_eq!(groups.len(), 2);
        assert_ne!(groups[0].id, groups[1].id);
        let first = || TrashTarget::Category(groups[0].id.clone());
        let restored = store.restore_trash(first()).unwrap();
        assert_eq!(names(&store, "Pro"), ["D", "A", "B"]);
        assert!(restored["Pro"][1].favorite);
        assert_eq!(restored["Pro"][1].mdp, "A-secret-123");
        assert!(store.restore_trash(first()).is_err());
        store
            .delete_trash(TrashTarget::Category(groups[1].id.clone()))
            .unwrap();
        assert!(store
            .history()
            .unwrap()
            .iter()
            .all(|r| r.entry.plateforme != "C"));
        let (remaining, groups) = store.trash_contents().unwrap();
        assert!(groups.is_empty());
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].entry.plateforme, "Isolé");
    }

    #[test]
    fn empty_categories_can_be_restored_emptied_and_expired() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store.add_category("Vide".into()).unwrap();
        store.delete_category("Vide".into()).unwrap();
        let group = store.trash_contents().unwrap().1.pop().unwrap();
        let restored = store
            .restore_trash(TrashTarget::Category(group.id))
            .unwrap();
        assert!(restored["Vide"].is_empty());
        store.delete_category("Vide".into()).unwrap();
        let mut state = store.load_state().unwrap();
        state.trashed_categories[0].timestamp = PasswordStore::now() - PURGE_AFTER_SECONDS;
        store.save_state(&state).unwrap();
        assert!(store.trash_contents().unwrap().1.is_empty());
        store.delete_category("Perso".into()).unwrap();
        store.empty_trash().unwrap();
        assert!(store.trash_contents().unwrap().1.is_empty());
    }

    #[test]
    fn migration_of_ungrouped_v4_trash_preserves_individual_access() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store.add_password("Pro".into(), named("Ancien")).unwrap();
        store.delete_password("Pro".into(), 0).unwrap();
        let old = serde_json::to_value(store.load_state().unwrap()).unwrap();
        assert!(old.get("trashed_categories").is_none());
        assert!(old["trash"][0].get("group").is_none());
        store.delete_category("Pro".into()).unwrap();
        let (records, groups) = store.trash_contents().unwrap();
        assert!(records[0].group.is_none());
        assert_eq!(groups.len(), 1);
        store.restore_trash(0).unwrap();
        assert_eq!(names(&store, "Pro"), ["Ancien"]);
    }

    #[test]
    fn restoring_a_deletion_from_history_never_overwrites_another_entry() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        for name in ["A", "B", "C"] {
            store.add_password("Perso".into(), named(name)).unwrap();
        }
        store.delete_password("Perso".into(), 0).unwrap();
        let deletion = store
            .history()
            .unwrap()
            .iter()
            .rposition(|record| record.action == "suppression")
            .unwrap();

        store.restore_history(deletion).unwrap();

        assert_eq!(names(&store, "Perso"), ["B", "C", "A"]);
        assert!(
            store.trash().unwrap().is_empty(),
            "A ne doit plus être dans la corbeille"
        );

        // Restaurer deux fois la même suppression ne duplique pas l'accès.
        store.restore_history(deletion).unwrap();
        assert_eq!(names(&store, "Perso"), ["B", "C", "A"]);
    }

    #[test]
    fn restoring_a_modification_follows_the_entry_after_an_earlier_deletion() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        for name in ["A", "B", "C"] {
            store.add_password("Perso".into(), named(name)).unwrap();
        }
        store
            .update_password("Perso".into(), 2, named("C-modifie"))
            .unwrap();
        store.delete_password("Perso".into(), 0).unwrap();
        let modification = store
            .history()
            .unwrap()
            .iter()
            .position(|record| record.action == "modification")
            .unwrap();

        store.restore_history(modification).unwrap();

        assert_eq!(names(&store, "Perso"), ["B", "C"]);
    }

    #[test]
    fn restoring_the_version_of_a_deleted_entry_is_added_back() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store.add_password("Perso".into(), named("A")).unwrap();
        store.add_password("Perso".into(), named("B")).unwrap();
        store
            .update_password("Perso".into(), 0, named("A-modifie"))
            .unwrap();
        store.delete_password("Perso".into(), 0).unwrap();
        let modification = store
            .history()
            .unwrap()
            .iter()
            .position(|record| record.action == "modification")
            .unwrap();

        store.restore_history(modification).unwrap();

        assert_eq!(names(&store, "Perso"), ["B", "A"]);
    }

    #[test]
    fn renaming_a_category_keeps_existing_spaces_and_their_history() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store.add_password("Perso".into(), named("X")).unwrap();
        store.add_password("Pro".into(), named("Y")).unwrap();

        assert!(matches!(
            store.rename_category("Perso".into(), "Pro".into()),
            Err(StoreError::AlreadyExists)
        ));
        assert_eq!(names(&store, "Pro"), ["Y"]);

        store
            .rename_category("Perso".into(), "Maison".into())
            .unwrap();
        assert!(store
            .history()
            .unwrap()
            .iter()
            .all(|record| record.categorie != "Perso"));
    }

    #[test]
    fn importing_a_backup_merges_without_losing_or_duplicating_entries() {
        let dir = tempfile::tempdir().unwrap();
        let store = unlocked_store(dir.path());
        store.add_password("Perso".into(), named("Ancien")).unwrap();
        let backup = store.export_backup("sauvegarde-1234".into()).unwrap();
        store
            .add_password("Perso".into(), named("Nouveau"))
            .unwrap();
        store.add_password("Pro".into(), named("Slack")).unwrap();
        store.delete_category("Perso".into()).unwrap();
        store
            .add_password("Perso".into(), named("Nouveau"))
            .unwrap();

        let imported = store
            .import_backup("sauvegarde-1234".into(), backup.clone())
            .unwrap();

        assert_eq!(names(&store, "Perso"), ["Nouveau", "Ancien"]);
        assert_eq!(names(&store, "Pro"), ["Slack"]);
        assert_eq!(imported["Perso"].len(), 2);

        // Un second import de la même sauvegarde ne change rien.
        store
            .import_backup("sauvegarde-1234".into(), backup)
            .unwrap();
        assert_eq!(names(&store, "Perso"), ["Nouveau", "Ancien"]);
    }
}
