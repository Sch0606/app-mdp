use super::*;
use base64::engine::general_purpose::STANDARD;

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
    // ne suffisent à autoriser une modification des facteurs.
    fn reauthenticate(
        &self,
        client: &mut impl Transport,
        proof: Proof,
        removing: Option<&str>,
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
            if let Some(id) = removing {
                if !user.has(id) || user.devices().len() < 2 || proof.factor.as_deref() == Some(id)
                {
                    return Err(Error::LastFactor);
                }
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
        let session = self.reauthenticate(client, proof, None)?;
        let result = (|| {
            let user = &session.tokens.user;
            if user
                .factors()
                .iter()
                .filter(|f| f.status == FactorStatus::Verified)
                .count()
                >= 10
            {
                return Err(Error::TooManyFactors);
            }
            if user.devices().iter().any(|d| d.name == name) {
                return Err(Error::FactorName);
            }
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
        let verified = session.challenge(client, id, code)?;
        self.flow = None;
        Ok(self.install_verified(client, verified))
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
        let mut verified = self.reauthenticate(client, proof, Some(id))?;
        let result = (|| {
            // Le GET /user qui suit le défi doit toujours montrer les deux appareils.
            if !verified.is_aal2()
                || !verified.tokens.user.has(id)
                || verified.tokens.user.devices().len() < 2
            {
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
        Ok(self.install_verified(client, verified))
    }
}
