use super::*;

impl Auth {
    pub(super) fn recover(
        &mut self,
        client: &mut impl Transport,
        email: &str,
    ) -> Result<Status, Error> {
        if self
            .flow
            .as_ref()
            .is_some_and(|f| !matches!(f.step, Step::Email(_)))
        {
            return Err(Error::StepExpired);
        }
        let email = address(email)?.to_lowercase();
        if self.resend.contains_key(&email) {
            return Err(Error::Limited);
        }
        // Un refus lié au destinataire, un quota et un envoi accepté ont la
        // même réponse. Seules les erreurs locales peuvent être annoncées ici.
        match post(client, Endpoint::Recover, Body::Recovery { email: &email }) {
            Err(Error::RecoveryDisabled) => return Err(Error::RecoveryDisabled),
            Err(Error::Offline) => return Err(Error::Unavailable),
            _ => (),
        }
        self.resend
            .insert(email.clone(), Instant::now() + Duration::from_secs(60));
        self.flow = Some(Flow::new(Step::Email(email), 3600));
        Ok(Status::CodeRecuperation)
    }

    pub(super) fn verify_email(
        &mut self,
        client: &mut impl Transport,
        code: &str,
    ) -> Result<Status, Error> {
        let flow = self.flow.as_ref().ok_or(Error::StepExpired)?;
        let Step::Email(email) = &flow.step else {
            return Err(Error::StepExpired);
        };
        check_code(code)?;
        let bytes = post(
            client,
            Endpoint::Verify,
            Body::Verify {
                email,
                token: code,
                r#type: "recovery",
            },
        )
        .map_err(|error| match error {
            Error::Unavailable | Error::Limited => error,
            _ => Error::InvalidCode,
        })?;
        let email = email.clone();
        let expired = flow.expired();
        self.flow = None; // Le code est consommé, même si la suite échoue.
        let mut session = Session::with_factors(client, &bytes)?;
        session.tokens.refresh_token.zeroize();
        let same = session
            .tokens
            .user
            .email
            .as_ref()
            .is_some_and(|s| s.to_lowercase() == email);
        if expired || !same || session.claims().is_err() {
            let _ = session.logout(client);
            return Err(Error::StepExpired);
        }
        // Ne proposer que des facteurs déjà vérifiés à l’échange de l’OTP.
        let devices = session.tokens.user.devices();
        if devices.is_empty() {
            let _ = session.logout(client);
            return Ok(Status::SansFacteur);
        }
        self.flow = Some(Flow::new(Step::Recovery(session), 600));
        Ok(Status::TotpRecuperation(devices))
    }

    pub(super) fn reset(
        &mut self,
        client: &mut impl Transport,
        password: &str,
    ) -> Result<Status, Error> {
        let flow = self.flow.as_ref().ok_or(Error::StepExpired)?;
        let Step::Password(session) = &flow.step else {
            return Err(Error::StepExpired);
        };
        validate_cloud_password(password, true)?;
        if !session.is_aal2() || session.tokens.user.devices().is_empty() {
            self.cancel_flow(client);
            return Err(Error::InsufficientAssurance);
        }
        let response = session.send(
            client,
            Endpoint::UpdatePassword,
            Some(Body::Password { password }),
        );
        match response {
            Err(error @ (Error::WeakPassword | Error::SamePassword | Error::Limited)) => Err(error),
            Err(Error::Unavailable | Error::InvalidResponse) => {
                // Ne pas répéter une requête qui a peut-être déjà abouti.
                let _ = session.send(client, Endpoint::SignOutAll, None);
                self.flow = None;
                Ok(Status::ModificationIncertaine)
            }
            Err(error) => {
                self.cancel_flow(client);
                Err(error)
            }
            Ok(bytes) => {
                let confirmed = serde_json::from_slice::<Identity>(&bytes)
                    .is_ok_and(|u| u.id == session.tokens.user.id && !u.is_anonymous);
                let revoked = session.send(client, Endpoint::SignOutAll, None).is_ok();
                if !revoked {
                    let _ = session.logout(client);
                }
                self.flow = None;
                self.expired = false;
                Ok(if !confirmed {
                    Status::ModificationIncertaine
                } else if revoked {
                    Status::MotDePasseModifie
                } else {
                    Status::RevocationIncertaine
                })
            }
        }
    }
}
