//! Format interne v1. Le contexte signé et les données associées utilisent
//! les mêmes structures ordonnées, sans flottants ni dictionnaires arbitraires.
use super::*;
use aes_gcm::{aead::AeadInPlace, Aes256Gcm, KeyInit, Nonce};
use aws_lc_rs::{
    kem::{Ciphertext, DecapsulationKey, EncapsulationKey, SharedSecret, ML_KEM_768},
    rand::SystemRandom,
    signature::{
        EcdsaKeyPair, KeyPair, UnparsedPublicKey, ECDSA_P256_SHA256_FIXED,
        ECDSA_P256_SHA256_FIXED_SIGNING,
    },
};
use hkdf::Hkdf;
use rand::{rngs::OsRng, RngCore};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

const SUITE: &str = "clave/device/v1/p256-sha256/mlkem768/hkdf-sha256/aes256gcm";
const KEM_PRIVATE: usize = 2400;
// Ni Debug, ni Serialize, y compris si une autre dépendance active serde sur zeroize.
#[derive(Default)]
pub(super) struct Key(Zeroizing<[u8; 32]>);

impl AsRef<[u8]> for Key {
    fn as_ref(&self) -> &[u8] {
        self.0.as_ref()
    }
}

#[cfg(test)]
impl PartialEq for Key {
    fn eq(&self, other: &Self) -> bool {
        self.as_ref() == other.as_ref()
    }
}

fn encode(domain: &str, data: &impl Serialize) -> Result<Vec<u8>> {
    serde_json::to_vec(&(SUITE, domain, data)).map_err(|_| Error::Invalid)
}

pub(super) fn digest(domain: &str, data: &impl Serialize) -> Result<Hash> {
    Ok(Sha256::digest(encode(domain, data)?).into())
}

pub(super) fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    OsRng
        .try_fill_bytes(&mut bytes)
        .map_err(|_| Error::Invalid)?;
    Ok(bytes)
}

pub(super) fn new_key() -> Result<Key> {
    let mut key = Key::default();
    OsRng
        .try_fill_bytes(key.0.as_mut())
        .map_err(|_| Error::Invalid)?;
    Ok(key)
}

pub(super) struct Keys {
    signing: EcdsaKeyPair,
    receiving: DecapsulationKey,
}

impl Keys {
    pub(super) fn generate() -> Result<(Identity, Secret)> {
        let signing =
            EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).map_err(|_| Error::Invalid)?;
        let receiving = DecapsulationKey::generate(&ML_KEM_768).map_err(|_| Error::Invalid)?;
        let public = receiving
            .encapsulation_key()
            .and_then(|k| k.key_bytes())
            .map_err(|_| Error::Invalid)?;
        let identity = Identity {
            id: random()?,
            signing: signing.public_key().as_ref().to_vec(),
            receiving: public.as_ref().to_vec(),
        };
        let kem = receiving.key_bytes().map_err(|_| Error::Invalid)?;
        let pkcs8 = signing.to_pkcs8v1().map_err(|_| Error::Invalid)?;
        // Un seul enregistrement binaire, sans réallocation de mémoire sensible.
        let mut bytes = Secret::new(Vec::with_capacity(KEM_PRIVATE + pkcs8.as_ref().len()));
        bytes.extend_from_slice(kem.as_ref());
        bytes.extend_from_slice(pkcs8.as_ref());
        Ok((identity, bytes))
    }

    pub(super) fn restore(public: &Identity, bytes: &[u8]) -> Result<Self> {
        let (kem, pkcs8) = bytes
            .split_at_checked(KEM_PRIVATE)
            .ok_or(Error::LostIdentity)?;
        let signing = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8)
            .map_err(|_| Error::LostIdentity)?;
        if signing.public_key().as_ref() != public.signing {
            return Err(Error::LostIdentity);
        }
        let receiving = DecapsulationKey::new(&ML_KEM_768, kem).map_err(|_| Error::LostIdentity)?;
        // AWS-LC ne restitue pas la publique à partir de la privée importée.
        // Vérifier leur correspondance par une encapsulation fraîche.
        let (ct, expected) = public.kem()?.encapsulate().map_err(|_| Error::Invalid)?;
        let actual = receiving.decapsulate(ct).map_err(|_| Error::LostIdentity)?;
        if !bool::from(subtle::ConstantTimeEq::ct_eq(
            actual.as_ref(),
            expected.as_ref(),
        )) {
            return Err(Error::LostIdentity);
        }
        Ok(Self { signing, receiving })
    }

    pub(super) fn sign(&self, domain: &str, data: &impl Serialize) -> Result<Vec<u8>> {
        self.signing
            .sign(&SystemRandom::new(), &encode(domain, data)?)
            .map(|s| s.as_ref().to_vec())
            .map_err(|_| Error::Invalid)
    }
}

impl Identity {
    fn kem(&self) -> Result<EncapsulationKey> {
        EncapsulationKey::new(&ML_KEM_768, &self.receiving).map_err(|_| Error::Invalid)
    }

    pub(super) fn verify(&self, domain: &str, data: &impl Serialize, sig: &[u8]) -> Result<()> {
        if self.signing.len() != 65 || self.signing[0] != 4 || sig.len() != 64 {
            return Err(Error::Invalid);
        }
        self.kem()?;
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &self.signing)
            .verify(&encode(domain, data)?, sig)
            .map_err(|_| Error::Invalid)
    }
}

// L’authentification de l’émetteur est vérifiée par le protocole avant
// l’ouverture. Aucun objet sérialisable ne contient la clé déchiffrée.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Envelope {
    pub kem: Vec<u8>,
    nonce: [u8; 12],
    pub ciphertext: Vec<u8>,
}

fn cipher(secret: SharedSecret, aad: &[u8]) -> Result<Aes256Gcm> {
    let mut key = Key::default();
    Hkdf::<Sha256>::new(None, secret.as_ref())
        .expand(aad, key.0.as_mut())
        .map_err(|_| Error::Invalid)?;
    Ok(Aes256Gcm::new((&*key.0).into()))
}

impl Envelope {
    pub(super) fn seal(
        to: &Identity,
        domain: &str,
        context: &impl Serialize,
        key: &Key,
    ) -> Result<Self> {
        let (kem, secret) = to.kem()?.encapsulate().map_err(|_| Error::Invalid)?;
        let nonce = random()?;
        let aad = encode(domain, &(context, to, kem.as_ref(), nonce))?;
        let mut data = Secret::new(Vec::with_capacity(48));
        data.extend_from_slice(key.as_ref());
        cipher(secret, &aad)?
            .encrypt_in_place(Nonce::from_slice(&nonce), &aad, &mut *data)
            .map_err(|_| Error::Invalid)?;
        Ok(Self {
            kem: kem.as_ref().to_vec(),
            nonce,
            ciphertext: std::mem::take(&mut *data),
        })
    }

    pub(super) fn open(&self, to: &Device, domain: &str, context: &impl Serialize) -> Result<Key> {
        if self.kem.len() != 1088 || self.ciphertext.len() != 48 {
            return Err(Error::Invalid);
        }
        let aad = encode(domain, &(context, &to.public, &self.kem, self.nonce))?;
        let secret = to
            .keys
            .receiving
            .decapsulate(Ciphertext::from(self.kem.as_slice()))
            .map_err(|_| Error::Invalid)?;
        let mut data = Secret::new(self.ciphertext.clone());
        cipher(secret, &aad)?
            .decrypt_in_place(Nonce::from_slice(&self.nonce), &aad, &mut *data)
            .map_err(|_| Error::Invalid)?;
        let mut key = Key::default();
        key.0.copy_from_slice(&data);
        Ok(key)
    }
}
