//! Miniature du compte, indépendante de la synchronisation du coffre.
use super::{Action, Auth, Endpoint, Error, Status, Transport};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

pub(super) struct Cache {
    reference: String,
    photo: Option<String>,
    checked: Instant,
}

// Le navigateur ne doit jamais charger une URL distante ou un SVG fourni par un compte.
fn valid(data: &str) -> bool {
    if data.is_empty() {
        return true;
    }
    if data.len() > 400_000 {
        return false;
    }
    if let Some(payload) = data.strip_prefix("data:image/webp;base64,") {
        return STANDARD
            .decode(payload)
            .is_ok_and(|bytes| bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"));
    }
    data.strip_prefix("data:image/png;base64,")
        .and_then(|payload| STANDARD.decode(payload).ok())
        .is_some_and(|bytes| bytes.starts_with(b"\x89PNG\r\n\x1a\n"))
}

fn request(
    client: &mut impl Transport,
    token: &str,
    action: &str,
    photo: Option<&str>,
) -> Result<Option<String>, Error> {
    let body = json!({ "p_action": action, "p_photo": photo });
    let bytes = client.request(
        Endpoint::ProfilePhoto,
        serde_json::to_vec(&body).map_err(|_| Error::InvalidResponse)?,
        Some(token),
    )?;
    let result: Value = serde_json::from_slice(&bytes).map_err(|_| Error::InvalidResponse)?;
    match result.get("photo") {
        Some(Value::Null) if action == "lire" => Ok(None),
        Some(Value::String(data)) if valid(data) => Ok(Some(data.clone())),
        _ => Err(Error::InvalidResponse),
    }
}

impl Auth {
    pub(super) fn profile(
        &mut self,
        client: &mut impl Transport,
        action: Action,
    ) -> Result<Status, Error> {
        let Some(session) = self.session.as_ref().filter(|s| !s.pending) else {
            return Ok(self.status());
        };
        let user = &session.tokens.user;
        let token = &session.tokens.access_token;
        let email = user.email.clone().unwrap_or_default();
        // Conserver la clé des anciennes miniatures, y compris après un changement d’adresse.
        let digest = Sha256::new()
            .chain_update(b"clave/photo/v1/")
            .chain_update(user.id.as_bytes())
            .finalize();
        let reference = data_encoding::HEXLOWER.encode(&digest);
        let cached = self
            .photo
            .as_ref()
            .filter(|entry| entry.reference == reference);
        let photo = match action {
            Action::DesktopProfile => return Ok(Status::ProfilLocal { email, reference }),
            Action::Photo {
                reference: id,
                photo,
                restaurer,
            } => {
                if id != reference || !valid(&photo) {
                    return Err(Error::InvalidResponse);
                }
                if restaurer {
                    // Un ancien PC ne doit ni écraser un changement distant, ni
                    // rétablir une photo retirée. L'import vérifie aussi le conflit en SQL.
                    match request(client, token, "lire", None)? {
                        Some(data) => Some(data),
                        None if photo.is_empty() => Some(String::new()),
                        None => request(client, token, "importer", Some(&photo))?,
                    }
                } else {
                    request(client, token, "enregistrer", Some(&photo))?
                }
            }
            Action::Profile => {
                // Le portail peut se connecter avant l’ouverture d’un coffre sur un PC neuf.
                if let Some(entry) =
                    cached.filter(|entry| entry.checked.elapsed() < Duration::from_secs(5))
                {
                    return Ok(Status::Profil {
                        email,
                        photo: entry.photo.clone(),
                    });
                }
                match request(client, token, "lire", None) {
                    Ok(Some(data)) => Some(data),
                    Ok(None) => cached
                        .and_then(|entry| entry.photo.clone())
                        .filter(String::is_empty),
                    Err(_) => {
                        return Ok(Status::Profil {
                            email,
                            photo: cached.and_then(|entry| entry.photo.clone()),
                        })
                    }
                }
            }
            _ => unreachable!("commande de profil attendue"),
        };
        self.photo = Some(Cache {
            reference,
            photo: photo.clone(),
            checked: Instant::now(),
        });
        Ok(Status::Profil { email, photo })
    }
}
