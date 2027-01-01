//! Changement sécurisé d’adresse. Les destinataires des deux codes restent
//! liés au compte dans la file Auth, même si le portail change de contenu.
use super::*;

impl Auth {
    pub(super) fn change_address(
        &mut self,
        client: &mut impl Transport,
        email: &str,
    ) -> Result<Status, Error> {
        let session = self.active()?;
        let current = session
            .tokens
            .user
            .email
            .as_deref()
            .ok_or(Error::InvalidResponse)?;
        let next = address(email)
            .map_err(|_| Error::InvalidEmail)?
            .to_lowercase();
        let (local, domain) = next.split_once('@').ok_or(Error::InvalidEmail)?;
        if local.is_empty()
            || domain.contains('@')
            || !domain.contains('.')
            || domain.split('.').any(str::is_empty)
            || current.to_lowercase() == next
        {
            return Err(Error::InvalidEmail);
        }
        let user = session.user(client)?;
        if user.email.as_deref() != Some(current) {
            return Err(Error::AddressChanged);
        }
        if user.protected() && !session.is_aal2() {
            return Err(Error::InsufficientAssurance);
        }
        client.bind_registration(current, &user.id)?;
        let data = session.send(
            client,
            Endpoint::UpdateEmail,
            Some(Body::ChangeEmail { email: &next }),
        )?;
        let pending: Identity =
            serde_json::from_slice(&data).map_err(|_| Error::InvalidResponse)?;
        if pending.is_anonymous
            || pending.id != user.id
            || pending.email != user.email
            || pending.new_email.as_deref() != Some(next.as_str())
        {
            return Err(Error::AddressChanged);
        }
        self.flow = Some(Flow::new(
            Step::Address {
                account: user.id,
                current: current.to_owned(),
                next,
                current_confirmed: false,
            },
            3600,
        ));
        Ok(Status::CodeAdresseActuelle)
    }

    pub(super) fn confirm_address(
        &mut self,
        client: &mut impl Transport,
        code: &str,
    ) -> Result<Status, Error> {
        check_code(code)?;
        let session = self.active()?;
        let flow = self.flow.as_ref().ok_or(Error::StepExpired)?;
        let Step::Address {
            account,
            current,
            next,
            current_confirmed,
        } = &flow.step
        else {
            return Err(Error::StepExpired);
        };
        // Une autre demande, notamment depuis un autre PC, invalide ce parcours.
        let pending = session.user(client)?;
        if pending.id != *account
            || pending.email.as_ref() != Some(current)
            || pending.new_email.as_ref() != Some(next)
            || flow.expired()
        {
            self.flow = None;
            return Err(Error::AddressChanged);
        }
        let data = post(
            client,
            Endpoint::Verify,
            Body::Verify {
                email: if *current_confirmed { next } else { current },
                token: code,
                r#type: "email_change",
            },
        )?;

        // Lors de la première confirmation Auth n’émet pas de session.
        #[derive(Deserialize)]
        struct PartialConfirmation {
            code: String,
            msg: String,
        }
        if serde_json::from_slice::<PartialConfirmation>(&data)
            .is_ok_and(|v| v.code == "200" && !v.msg.is_empty())
        {
            if *current_confirmed {
                self.flow = None;
                return Err(Error::AddressChanged);
            }
            if let Some(Flow {
                step: Step::Address {
                    current_confirmed, ..
                },
                ..
            }) = &mut self.flow
            {
                *current_confirmed = true;
            }
            return Ok(Status::CodeNouvelleAdresse);
        }

        // Le second code a pu être confirmé ailleurs. Ne jamais substituer la
        // session e-mail à la session de connexion, éventuellement de niveau AAL2.
        let confirmation = Session::parse(&data)?;
        let confirmed = confirmation.tokens.user.id == *account
            && confirmation.tokens.user.email.as_ref() == Some(next);
        let email = next.clone();
        self.flow = None;
        let _ = confirmation.logout(client);
        if !confirmed {
            return Err(Error::AddressChanged);
        }
        let user = &mut self.session.as_mut().ok_or(Error::Revoked)?.tokens.user;
        user.email = Some(email.clone());
        user.new_email = None;
        Ok(Status::AdresseModifiee { email })
    }
}
