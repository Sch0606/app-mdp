use super::*;
use base64::engine::general_purpose::STANDARD;

enum Purpose<'a> {
    Enroll,
    Remove(&'a str),
    Disable,
    Password,
}

#[derive(Deserialize)]
struct Enrollment {
    id: String,
    r#type: String,
    totp: Totp,
}

// Le champ secret séparé de Supabase est volontairement ignoré.
#[derive(Deserialize)]
struct Totp {
    qr_code: String,
    uri: String,
}

impl Drop for Totp {
    fn drop(&mut self) {
        self.qr_code.zeroize();
        self.uri.zeroize();
    }
}

impl Auth {
    pub(super) fn active(&self) -> Result<&Session, Error> {
        self.session
            .as_ref()
            .filter(|s| !s.pending)
            .ok_or(Error::Revoked)
    }

    // Reconnexion dédiée. Ni une session mémorisée, ni un OTP de récupération
    // ne suffisent à autoriser une modification du mot de passe ou des facteurs.
    fn reauthenticate(
        &self,
        client: &mut impl Transport,
        proof: &Proof,
        purpose: Purpose<'_>,
    ) -> Result<Session, Error> {
        let current = &self.active()?.tokens.user;
        let email = current.email.as_deref().ok_or(Error::InvalidResponse)?;
        validate_cloud_password(&proof.password, false)?;
        let bytes = post(
            client,
            Endpoint::SignIn,
            Body::Credentials {
                email,
                password: &proof.password,
            },
        )?;
        let session = Session::with_factors(client, &bytes)?;
        let result = (|| {
            let user = &session.tokens.user;
            if user.id != current.id || user.email != current.email {
                return Err(Error::InvalidResponse);
            }
            match purpose {
                Purpose::Remove(id)
                    if !user.has(id)
                        || user.devices().len() < 2
                        || proof.factor.as_deref() == Some(id) =>
                {
                    return Err(Error::LastFactor)
                }
                // Un autre ordinateur a pu terminer l’association entre-temps.
                Purpose::Enroll if user.protected() => return Err(Error::TooManyFactors),
                Purpose::Disable if user.devices().len() != 1 => return Err(Error::FactorsChanged),
                _ => {}
            }
            if user.protected() || current.protected() {
                let id = proof
                    .factor
                    .as_deref()
                    .filter(|id| user.has(id))
                    .ok_or(Error::NoFactor)?;
                let code = proof.code.as_ref().ok_or(Error::InvalidCodeFormat)?;
                return session.challenge(client, id, code).map(Some);
            }
            Ok(None)
        })();
        match result {
            Ok(Some(verified)) => Ok(verified),
            Ok(None) => Ok(session),
            Err(error) => {
                let _ = session.logout(client);
                Err(error)
            }
        }
    }

    pub(super) fn enroll(
        &mut self,
        client: &mut impl Transport,
        name: &str,
        proof: Proof,
    ) -> Result<Status, Error> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
            return Err(Error::FactorName);
        }
        if !self.active()?.tokens.user.devices().is_empty() {
            return Err(Error::TooManyFactors);
        }
        let session = self.reauthenticate(client, &proof, Purpose::Enroll)?;
        let result = (|| {
            let user = &session.tokens.user;
            let bytes = session.send(
                client,
                Endpoint::Enroll,
                Some(Body::Enroll {
                    factor_type: "totp",
                    friendly_name: name,
                    issuer: "Clave Cloud",
                }),
            )?;
            let data: Enrollment =
                serde_json::from_slice(&bytes).map_err(|_| Error::InvalidResponse)?;
            if data.r#type != "totp"
                || !valid_id(&data.id)
                || user.has(&data.id)
                || !data.totp.uri.starts_with("otpauth://totp/")
                || !data.totp.qr_code.contains("<svg")
            {
                return Err(Error::InvalidResponse);
            }
            Ok(data)
        })();
        let mut data = result.inspect_err(|_| {
            let _ = session.logout(client);
        })?;
        // Rendu exclusivement comme image, jamais comme contenu HTML actif.
        let qr = DisplaySecret(STANDARD.encode(&data.totp.qr_code));
        let uri = Zeroizing::new(std::mem::take(&mut data.totp.uri));
        self.flow = Some(Flow::new(
            Step::Enrollment {
                session,
                id: data.id,
                uri,
            },
            600,
        ));
        Ok(Status::Association(qr))
    }

    fn install_verified(&mut self, client: &mut impl Transport, next: Session) -> Status {
        // Une vérification MFA peut avoir révoqué l’ancienne session AAL1.
        let saved = self.persistence == Persistence::Saved;
        if saved {
            self.forget();
        }
        if let Some(old) = self.session.replace(next) {
            let _ = old.logout(client);
        }
        if saved && self.persistence != Persistence::Cleanup {
            self.remember();
        }
        self.status()
    }

    pub(super) fn activate(
        &mut self,
        client: &mut impl Transport,
        code: &str,
    ) -> Result<Status, Error> {
        let current = self.active()?;
        let flow = self.flow.as_ref().ok_or(Error::StepExpired)?;
        let Step::Enrollment { session, id, .. } = &flow.step else {
            return Err(Error::StepExpired);
        };
        if session.tokens.user.id != current.tokens.user.id {
            return Err(Error::InvalidResponse);
        }
        // Le QR peut rester affiché dix minutes. Relire le profil avant la validation.
        check_code(code)?;
        if !session.user(client)?.devices().is_empty() {
            return Err(Error::TooManyFactors);
        }
        let verified = session.challenge(client, id, code)?;
        self.flow = None;
        Ok(self.install_verified(client, verified))
    }

    pub(super) fn change_password(
        &mut self,
        client: &mut impl Transport,
        proof: Proof,
        next: &str,
    ) -> Result<Status, Error> {
        validate_cloud_password(next, true)?;
        if proof.password.as_str() == next {
            return Err(Error::SamePassword);
        }
        let mut verified = self.reauthenticate(client, &proof, Purpose::Password)?;
        let result = verified.send(
            client,
            Endpoint::UpdatePassword,
            Some(Body::ChangePassword {
                current_password: &proof.password,
                password: next,
            }),
        );
        match result {
            Ok(bytes)
                if serde_json::from_slice::<Identity>(&bytes).is_ok_and(|user| {
                    !user.is_anonymous
                        && user.id == verified.tokens.user.id
                        && user.email == verified.tokens.user.email
                }) =>
            {
                // Auth conserve la session qui a effectué le changement.
                verified.tokens.weak_password = None;
                Ok(self.install_verified(client, verified))
            }
            Ok(_) | Err(Error::Unavailable | Error::InvalidResponse) => {
                let _ = verified.logout(client);
                Ok(Status::ModificationIncertaine)
            }
            Err(error) => {
                let _ = verified.logout(client);
                Err(error)
            }
        }
    }

    pub(super) fn disable(
        &mut self,
        client: &mut impl Transport,
        proof: Proof,
    ) -> Result<Status, Error> {
        let user = &self.active()?.tokens.user;
        let id = proof.factor.as_deref().ok_or(Error::NoFactor)?;
        if user.devices().len() != 1 || !user.has(id) {
            return Err(Error::FactorsChanged);
        }
        let verified = self.reauthenticate(client, &proof, Purpose::Disable)?;
        self.delete_factor(client, verified, id, true)
    }

    pub(super) fn remove(
        &mut self,
        client: &mut impl Transport,
        id: &str,
        proof: Proof,
    ) -> Result<Status, Error> {
        let user = &self.active()?.tokens.user;
        if !user.has(id) || user.devices().len() < 2 || proof.factor.as_deref() == Some(id) {
            return Err(Error::LastFactor);
        }
        let verified = self.reauthenticate(client, &proof, Purpose::Remove(id))?;
        self.delete_factor(client, verified, id, false)
    }

    fn delete_factor(
        &mut self,
        client: &mut impl Transport,
        mut verified: Session,
        id: &str,
        disable: bool,
    ) -> Result<Status, Error> {
        let result = (|| {
            // Relire la liste issue du défi avant toute suppression.
            let user = &verified.tokens.user;
            if !verified.is_aal2() || !user.has(id) {
                return Err(Error::InsufficientAssurance);
            }
            if disable
                && user
                    .factors()
                    .iter()
                    .filter(|f| f.status == FactorStatus::Verified)
                    .count()
                    != 1
            {
                return Err(Error::FactorsChanged);
            }
            if !disable && user.devices().len() < 2 {
                return Err(Error::LastFactor);
            }
            #[derive(Deserialize)]
            struct Removed {
                id: String,
            }
            let bytes = verified.send(client, Endpoint::Remove(id.into()), None)?;
            if !serde_json::from_slice::<Removed>(&bytes).is_ok_and(|v| v.id == id) {
                return Err(Error::InvalidResponse);
            }
            if let Some(factors) = &mut verified.tokens.user.factors {
                factors.retain(|f| f.id != id);
            }
            Ok(())
        })();
        result.inspect_err(|_| {
            let _ = verified.logout(client);
        })?;
        if disable {
            self.pairing = None;
            self.approval = None;
        }
        Ok(self.install_verified(client, verified))
    }
}
