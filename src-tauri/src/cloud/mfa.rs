//! Les preuves viennent exclusivement d’Auth. Aucun défi ni jeton ne passe par la WebView.
mod address_change;
mod devices;
mod recovery;

use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use transport::valid_id;

pub(crate) enum Security {
    Recover(String),
    Email(Zeroizing<String>),
    Totp(String, Zeroizing<String>),
    Password(Zeroizing<String>),
    ChangePassword {
        proof: Proof,
        next: Zeroizing<String>,
    },
    ChangeAddress(String),
    ConfirmAddress(Zeroizing<String>),
    Disable(Proof),
    List,
    Enroll {
        name: String,
        proof: Proof,
    },
    Uri,
    Activate(Zeroizing<String>),
    Remove {
        id: String,
        proof: Proof,
    },
    Cancel,
}

pub(crate) struct Proof {
    pub password: Zeroizing<String>,
    pub factor: Option<String>,
    pub code: Option<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PairingCode {
    pub(super) demande: String,
    pub(super) facteur: String,
    pub(super) code: String,
}

impl Drop for PairingCode {
    fn drop(&mut self) {
        self.code.zeroize();
    }
}

// Preuve locale à usage unique, impossible à construire depuis la WebView.
pub(crate) struct PairingApproval([u8; 32]);

impl PairingApproval {
    pub(super) fn into_fingerprint(self) -> [u8; 32] {
        self.0
    }
}

// Seules les commandes explicites d’association renvoient le QR ou l’URI.
// Ne pas les inclure dans les affichages Debug, même en cas d’échec d’un test.
#[derive(Serialize, PartialEq, Eq)]
#[serde(transparent)]
pub(crate) struct DisplaySecret(String);

impl std::fmt::Debug for DisplaySecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("[confidentiel]")
    }
}

impl Drop for DisplaySecret {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

#[derive(Deserialize)]
pub(super) struct Factor {
    id: String,
    factor_type: String,
    friendly_name: Option<String>,
    status: FactorStatus,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum FactorStatus {
    Verified,
    Unverified,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Device {
    id: String,
    name: String,
}

impl Identity {
    pub(super) fn factors(&self) -> &[Factor] {
        self.factors.as_deref().unwrap_or_default()
    }

    pub(super) fn protected(&self) -> bool {
        self.factors()
            .iter()
            .any(|f| f.status == FactorStatus::Verified)
    }

    pub(super) fn devices(&self) -> Vec<Device> {
        self.factors()
            .iter()
            .filter(|f| {
                f.status == FactorStatus::Verified && f.factor_type == "totp" && valid_id(&f.id)
            })
            .map(|f| Device {
                id: f.id.clone(),
                name: f
                    .friendly_name
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.chars().take(40).collect())
                    .unwrap_or_else(|| format!("Application {}", &f.id[..8])),
            })
            .collect()
    }

    fn has(&self, id: &str) -> bool {
        self.devices().iter().any(|device| device.id == id)
    }
}

#[derive(Deserialize)]
struct Claims {
    aal: String,
    session_id: String,
    sub: String,
    exp: u64,
    iss: String,
    role: Option<String>,
    aud: Option<serde_json::Value>,
    is_anonymous: Option<bool>,
    amr: Option<Vec<Method>>,
}

#[derive(Deserialize)]
struct Method {
    method: String,
}

fn unix_time() -> Result<u64, Error> {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .map_err(|_| Error::InvalidResponse)
}

pub(super) fn check_code(code: &str) -> Result<(), Error> {
    if code.len() == 6 && code.bytes().all(|n| n.is_ascii_digit()) {
        Ok(())
    } else {
        Err(Error::InvalidCodeFormat)
    }
}

impl Session {
    // Auth peut omettre la collection dans la réponse d’échange. Dans ce cas
    // consulter le profil auprès d’Auth avant de décider si la MFA est requise.
    pub(super) fn with_factors(client: &mut impl Transport, bytes: &[u8]) -> Result<Self, Error> {
        let mut session = Self::parse(bytes)?;
        if session.tokens.user.factors.is_none() {
            session.tokens.user = session.user(client).inspect_err(|_| {
                let _ = session.logout(client);
            })?;
        }
        Ok(session)
    }

    // Ces JWT proviennent directement du serveur HTTPS fixé dans transport.rs.
    // La lecture des claims vérifie la cohérence. C’est Supabase qui authentifie
    // le jeton sur GET /user et impose le niveau requis sur PUT /user.
    fn claims(&self) -> Result<Claims, Error> {
        let mut parts = self.tokens.access_token.split('.');
        let (Some(header), Some(payload), Some(signature), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(Error::InvalidResponse);
        };
        let bytes = Zeroizing::new(
            URL_SAFE_NO_PAD
                .decode(payload)
                .map_err(|_| Error::InvalidResponse)?,
        );
        let claims: Claims = serde_json::from_slice(&bytes).map_err(|_| Error::InvalidResponse)?;
        if header.is_empty()
            || signature.is_empty()
            || claims.iss != transport::AUTH
            || claims.sub != self.tokens.user.id
            || claims.session_id.is_empty()
            || claims.exp <= unix_time()?
        {
            return Err(Error::InsufficientAssurance);
        }
        Ok(claims)
    }

    pub(super) fn is_aal2(&self) -> bool {
        self.claims().is_ok_and(|c| c.aal == "aal2")
    }

    pub(super) fn verified_session(&self) -> Option<String> {
        self.sync_session(self.email_verified)
    }

    pub(super) fn sync_session(&self, email_verified: bool) -> Option<String> {
        let claims = self.claims().ok()?;
        // Aligner l’envoi de la preuve sur les exigences de la passerelle.
        // Celle-ci valide elle-même le JWT et la session en base.
        let methods = claims.amr.as_ref()?;
        let has = |name| methods.iter().any(|entry| entry.method == name);
        let email = email_verified && !self.tokens.user.protected() && claims.aal == "aal1";
        ((email || (claims.aal == "aal2" && has("totp") && !self.tokens.user.devices().is_empty()))
            && claims.role.as_deref() == Some("authenticated")
            && claims.aud.as_ref()?.as_str() == Some("authenticated")
            && claims.is_anonymous == Some(false)
            && has("password")
            && !has("recovery")
            && transport::valid_id(&claims.sub)
            && transport::valid_id(&claims.session_id))
        .then_some(claims.session_id)
    }

    fn send(
        &self,
        client: &mut impl Transport,
        endpoint: Endpoint,
        body: Option<Body<'_>>,
    ) -> Result<Zeroizing<Vec<u8>>, Error> {
        let bytes = match body {
            Some(data) => serde_json::to_vec(&data).map_err(|_| Error::InvalidResponse)?,
            None => b"{}".to_vec(),
        };
        client.request(endpoint, bytes, Some(&self.tokens.access_token))
    }

    pub(super) fn user(&self, client: &mut impl Transport) -> Result<Identity, Error> {
        let bytes = self.send(client, Endpoint::User, None)?;
        let user: Identity = serde_json::from_slice(&bytes).map_err(|_| Error::InvalidResponse)?;
        if user.id != self.tokens.user.id
            || user.is_anonymous
            || user.email_confirmed_at.as_deref().is_none_or(str::is_empty)
        {
            return Err(Error::InvalidResponse);
        }
        Ok(user)
    }

    // Un défi neuf pour une seule tentative. L’identifiant n’est ni conservé
    // ni fourni par l’appelant et la vérification n’est jamais rejouée.
    pub(super) fn challenge(
        &self,
        client: &mut impl Transport,
        id: &str,
        code: &str,
    ) -> Result<Session, Error> {
        #[derive(Deserialize)]
        struct Challenge {
            id: String,
            r#type: String,
            expires_at: u64,
        }

        check_code(code)?;
        if !valid_id(id) {
            return Err(Error::NoFactor);
        }
        let before = self.claims()?;
        let data = self.send(client, Endpoint::Challenge(id.into()), None)?;
        let challenge: Challenge =
            serde_json::from_slice(&data).map_err(|_| Error::InvalidResponse)?;
        if challenge.r#type != "totp"
            || !valid_id(&challenge.id)
            || challenge.expires_at <= unix_time()?
        {
            return Err(Error::InvalidTotp);
        }
        let data = self.send(
            client,
            Endpoint::VerifyFactor(id.into()),
            Some(Body::Totp {
                challenge_id: &challenge.id,
                code,
            }),
        )?;
        let mut next = Session::parse(&data)?;
        let verified = (|| {
            let after = next.claims()?;
            if after.aal != "aal2"
                || after.session_id != before.session_id
                || after.sub != before.sub
            {
                return Err(Error::InsufficientAssurance);
            }
            next.tokens.user = next.user(client)?;
            if !next.tokens.user.has(id) {
                return Err(Error::NoFactor);
            }
            Ok(())
        })();
        if let Err(error) = verified {
            let _ = next.logout(client);
            return Err(error);
        }
        Ok(next)
    }
}

enum Step {
    Email(String),
    Address {
        account: String,
        current: String,
        next: String,
        current_confirmed: bool,
    },
    Login(Session),
    Recovery(Session),
    Password(Session),
    Enrollment {
        session: Session,
        id: String,
        uri: Zeroizing<String>,
    },
}

pub(super) struct Flow {
    step: Step,
    until: Instant,
    wall: SystemTime,
}

impl Flow {
    #[cfg(test)]
    pub(super) fn expire_now(&mut self) {
        self.wall = SystemTime::now();
    }

    fn new(step: Step, seconds: u64) -> Self {
        let ttl = Duration::from_secs(seconds);
        Self {
            step,
            until: Instant::now() + ttl,
            wall: SystemTime::now() + ttl,
        }
    }

    fn expired(&self) -> bool {
        Instant::now() >= self.until || SystemTime::now() >= self.wall
    }

    fn cancel(self, client: &mut impl Transport) {
        let session = match self.step {
            Step::Email(_) | Step::Address { .. } => return,
            Step::Login(s) | Step::Recovery(s) | Step::Password(s) => s,
            Step::Enrollment { session, id, .. } => {
                // Une réponse perdue a pu cacher la validation du facteur.
                if session.user(client).is_ok_and(|u| {
                    u.factors().iter().any(|f| {
                        f.id == id
                            && f.factor_type == "totp"
                            && f.status == FactorStatus::Unverified
                    })
                }) {
                    let _ = session.send(client, Endpoint::Remove(id), None);
                }
                session
            }
        };
        let _ = session.logout(client);
    }
}

impl Auth {
    pub(super) fn authorize_pairing(
        &mut self,
        client: &mut impl Transport,
        lock: u64,
        input: PairingCode,
    ) -> Result<PairingApproval, Error> {
        let current = self.active()?;
        let sid = current
            .verified_session()
            .ok_or(Error::InsufficientAssurance)?;
        let now = unix_time()?;
        let target = self
            .pairing
            .as_ref()
            .and_then(|pair| pair.target(&input.demande, &sid, lock, now))
            .ok_or(Error::StepExpired)?;
        if current.email_verified && !current.tokens.user.protected() && input.facteur == "email" {
            return Ok(PairingApproval(target));
        }
        if !current.tokens.user.has(&input.facteur) {
            return Err(Error::NoFactor);
        }
        check_code(&input.code)?;
        // Comme lors d’un renouvellement, Auth peut remplacer le jeton de
        // reprise. Ne jamais laisser l’ancien actif pendant la vérification.
        let saved = self.persistence == Persistence::Saved;
        if saved
            && self
                .storage
                .as_ref()
                .is_none_or(|store| store.suspend().is_err())
        {
            return Err(Error::Device);
        }
        let next = match current.challenge(client, &input.facteur, &input.code) {
            Ok(next) => next,
            Err(error) => {
                if saved
                    && self
                        .storage
                        .as_ref()
                        .is_none_or(|store| store.resume().is_err())
                {
                    self.expire();
                }
                return Err(error);
            }
        };
        if next.verified_session().as_deref() != Some(&sid) {
            self.expire();
            return Err(Error::InsufficientAssurance);
        }
        self.session = Some(next);
        if saved {
            self.remember();
        }
        Ok(PairingApproval(target))
    }

    pub(super) fn cancel_flow(&mut self, client: &mut impl Transport) {
        if let Some(flow) = self.flow.take() {
            flow.cancel(client);
        }
    }

    pub(super) fn expire_flow(&mut self, client: &mut impl Transport) {
        self.resend.retain(|_, deadline| *deadline > Instant::now());
        if self.flow.as_ref().is_some_and(Flow::expired) {
            self.cancel_flow(client);
        }
    }

    pub(super) fn begin_login(
        &mut self,
        client: &mut impl Transport,
        session: Session,
    ) -> Result<Status, Error> {
        let devices = session.tokens.user.devices();
        if devices.is_empty() {
            let _ = session.logout(client);
            return Err(Error::NoFactor);
        }
        self.flow = Some(Flow::new(Step::Login(session), 600));
        Ok(Status::TotpConnexion(devices))
    }

    fn verify_totp(
        &mut self,
        client: &mut impl Transport,
        id: &str,
        code: &str,
    ) -> Result<Status, Error> {
        let flow = self.flow.as_ref().ok_or(Error::StepExpired)?;
        let (session, recovery) = match &flow.step {
            Step::Login(session) => (session, false),
            Step::Recovery(session) => (session, true),
            _ => return Err(Error::StepExpired),
        };
        if !session.tokens.user.has(id) {
            return Err(Error::NoFactor);
        }
        let mut next = session.challenge(client, id, code)?;
        if flow.expired() {
            self.flow = None;
            let _ = next.logout(client);
            return Err(Error::StepExpired);
        }
        if recovery {
            next.tokens.refresh_token.zeroize();
            self.flow = Some(Flow::new(Step::Password(next), 300));
            Ok(Status::NouveauMotDePasse)
        } else {
            self.flow = None;
            Ok(self.complete_login(next))
        }
    }

    pub(super) fn security(
        &mut self,
        client: &mut impl Transport,
        action: Security,
    ) -> Result<Status, Error> {
        match action {
            Security::Cancel => {
                self.cancel_flow(client);
                Ok(self.status())
            }
            Security::Recover(email) if self.session.is_none() => self.recover(client, &email),
            Security::Email(code) if self.session.is_none() => self.verify_email(client, &code),
            Security::Totp(id, code) if self.session.is_none() => {
                self.verify_totp(client, &id, &code)
            }
            Security::Password(password) if self.session.is_none() => self.reset(client, &password),
            Security::ChangePassword { proof, next } if self.flow.is_none() => {
                self.change_password(client, proof, &next)
            }
            Security::ChangeAddress(email) if self.flow.is_none() => {
                self.change_address(client, &email)
            }
            Security::ConfirmAddress(code) => self.confirm_address(client, &code),
            Security::Disable(proof) if self.flow.is_none() => self.disable(client, proof),
            Security::List if self.flow.is_none() => {
                let user = self.active()?.user(client)?;
                let devices = user.devices();
                self.session.as_mut().ok_or(Error::Revoked)?.tokens.user = user;
                Ok(Status::Appareils(devices))
            }
            Security::Enroll { name, proof } if self.flow.is_none() => {
                self.enroll(client, &name, proof)
            }
            Security::Uri => match &self.flow.as_ref().ok_or(Error::StepExpired)?.step {
                Step::Enrollment { uri, .. } => Ok(Status::Uri(DisplaySecret(uri.to_string()))),
                _ => Err(Error::StepExpired),
            },
            Security::Activate(code) => self.activate(client, &code),
            Security::Remove { id, proof } if self.flow.is_none() => {
                self.remove(client, &id, proof)
            }
            _ => Err(Error::StepExpired),
        }
    }
}
