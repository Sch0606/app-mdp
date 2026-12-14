//! Un défi déjà authentifié par HMAC donne deux clés éphémères distinctes.
//! Les succès transportent uniquement Base64(IV || chiffré || étiquette).
use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use hkdf::Hkdf;
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use tiny_http::Request;
use zeroize::Zeroizing;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    sealed: String,
}

pub(super) struct Channel<'a> {
    request: Aes256Gcm,
    response: Aes256Gcm,
    route: &'a str,
}

impl<'a> Channel<'a> {
    pub(super) fn new(token: &str, challenge: &str, route: &'a str) -> Option<Self> {
        let hkdf = Hkdf::<Sha256>::new(Some(challenge.as_bytes()), token.as_bytes());
        let cipher = |info: &[u8]| {
            let mut key = Zeroizing::new([0u8; 32]);
            hkdf.expand(info, &mut *key).ok()?;
            Aes256Gcm::new_from_slice(&*key).ok()
        };
        Some(Self {
            request: cipher(b"clave-autofill-v2|request")?,
            response: cipher(b"clave-autofill-v2|response")?,
            route,
        })
    }

    pub(super) fn open(&self, body: &str) -> Option<Zeroizing<String>> {
        let envelope: Envelope = serde_json::from_str(body).ok()?;
        let bytes = STANDARD.decode(envelope.sealed).ok()?;
        if bytes.len() < 12 + 16 || bytes.len() > super::MAX_BODY_BYTES + 12 + 16 {
            return None;
        }
        let (iv, msg) = bytes.split_at(12);
        let plaintext = Zeroizing::new(
            self.request
                .decrypt(
                    Nonce::from_slice(iv),
                    Payload {
                        msg,
                        aad: self.route.as_bytes(),
                    },
                )
                .ok()?,
        );
        Some(Zeroizing::new(
            std::str::from_utf8(&plaintext).ok()?.to_owned(),
        ))
    }

    fn seal<T: Serialize>(&self, value: &T, iv: [u8; 12]) -> Option<Envelope> {
        let plaintext = Zeroizing::new(serde_json::to_vec(value).ok()?);
        let ciphertext = self
            .response
            .encrypt(
                Nonce::from_slice(&iv),
                Payload {
                    msg: &plaintext,
                    aad: self.route.as_bytes(),
                },
            )
            .ok()?;
        let mut bytes = iv.to_vec();
        bytes.extend(ciphertext);
        Some(Envelope {
            sealed: STANDARD.encode(bytes),
        })
    }

    pub(super) fn reply<T: Serialize>(self, request: Request, value: &T, origin: &str) {
        let mut iv = [0u8; 12];
        OsRng.fill_bytes(&mut iv);
        match self.seal(value, iv) {
            Some(body) => super::respond_json(request, 200, &body, origin),
            None => super::respond_error(request, 500, "crypto", "Réponse indisponible.", origin),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_node_crypto_and_separates_directions_routes_and_challenges() {
        let token = "T".repeat(48);
        let nonce = "N".repeat(48);
        let channel = Channel::new(&token, &nonce, "/v2/status").unwrap();
        let request =
            r#"{"sealed":"CQkJCQkJCQkJCQkJFTdm2OQGF0K7SIcxCH+vhMoLlh8QIdMQbbfIYSWU1sZUiQ=="}"#;
        let value = serde_json::json!({"exemple":"clé"});
        assert_eq!(*channel.open(request).unwrap(), value.to_string());
        let response = channel.seal(&value, [9; 12]).unwrap();
        assert_eq!(
            response.sealed,
            "CQkJCQkJCQkJCQkJpcB3cMQ0h7QXlTJq5BjjXf+1rGGbRVWKjrPpvCbNlgBWrQ=="
        );
        assert!(channel
            .open(&serde_json::to_string(&response).unwrap())
            .is_none());
        assert!(channel.open(&request.replace("FTdm", "ATdm")).is_none());
        assert!(channel.open(&value.to_string()).is_none());
        assert!(Channel::new(&token, &nonce, "/v2/credential")
            .unwrap()
            .open(request)
            .is_none());
        assert!(Channel::new(&token, &"M".repeat(48), "/v2/status")
            .unwrap()
            .open(request)
            .is_none());
    }
}
