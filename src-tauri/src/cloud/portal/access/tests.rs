use super::*;
use crate::cloud::Proof;
use std::cell::{Cell, RefCell};
use zeroize::Zeroizing;

const EMAIL: &str = "compte@example.invalid";
const PASSWORD: &str = "mot-de-passe-de-test";
const NEXT: &str = "autre@example.invalid";

#[derive(Default)]
struct Fake {
    events: RefCell<Vec<&'static str>>,
    locked: Cell<bool>,
    preview: bool,
    other: bool,
    write_error: bool,
    refused: bool,
    uncertain: bool,
}

impl Account for Fake {
    fn submit(&self, action: Action) -> Reply {
        let mut events = self.events.borrow_mut();
        match action {
            Action::SignOut => Ok(Status::Deconnecte),
            Action::SignUp(_, _) => Ok(Status::Confirmation),
            Action::Verify(_, code) if code.as_str() != "000042" => Err("Code refusé".into()),
            Action::Verify(..) if self.preview => Ok(Status::Connecte),
            Action::Verify(..) => Ok(Status::ConnectePersistant),
            Action::DesktopProfile => Ok(Status::ProfilLocal {
                email: if self.other {
                    "autre@example.invalid"
                } else {
                    EMAIL
                }
                .into(),
                reference: String::new(),
            }),
            Action::Security(Security::ConfirmAddress(code)) => {
                if code.as_str() == "111111" {
                    Ok(Status::CodeNouvelleAdresse)
                } else if code.as_str() == "000042" {
                    Ok(Status::AdresseModifiee { email: NEXT.into() })
                } else {
                    Err("Code refusé".into())
                }
            }
            Action::Security(Security::Disable(_) | Security::ChangePassword { .. }) => {
                if self.refused {
                    Err("Refus".into())
                } else if self.uncertain {
                    Ok(Status::ModificationIncertaine)
                } else {
                    Ok(Status::ConnectePersistant)
                }
            }
            Action::Security(Security::Recover(_)) => Ok(Status::CodeRecuperation),
            Action::Security(Security::Password(_)) => {
                if self.uncertain {
                    Ok(Status::ModificationIncertaine)
                } else if self.refused {
                    Ok(Status::RevocationIncertaine)
                } else {
                    Ok(Status::MotDePasseModifie)
                }
            }
            Action::Security(Security::Cancel) => {
                events.push("annuler");
                Ok(Status::Deconnecte)
            }
            _ => panic!("Commande inattendue"),
        }
    }

    fn unlocked(&self) -> bool {
        !self.locked.get()
    }

    fn save(&self, email: &str, change: &ClaveChange) -> Result<bool, String> {
        assert!(self.unlocked() && email == EMAIL);
        let event = match change {
            ClaveChange::Create(value) if value.as_str() == PASSWORD => "inscription",
            ClaveChange::Password(value) if value.as_str() == PASSWORD => "mot de passe",
            ClaveChange::Email(value) if value == NEXT => "adresse",
            ClaveChange::DisableTotp => "désactivation",
            _ => panic!("Modification inattendue"),
        };
        self.events.borrow_mut().push(event);
        if self.write_error {
            Err("Échec".into())
        } else {
            Ok(true)
        }
    }
}

fn signup() -> Demand {
    Demand::Register(EMAIL.into(), Zeroizing::new(PASSWORD.into()))
}

fn verify(code: &str) -> Demand {
    Demand::Account(Action::Verify(EMAIL.into(), Zeroizing::new(code.into())))
}

#[test]
fn preview_keeps_only_the_confirmed_access_until_unlock() {
    let local = Fake {
        preview: true,
        locked: Cell::new(true),
        ..Default::default()
    };
    let mut transfer = Transfer::default();
    transfer.handle(&local, signup()).unwrap();
    assert_eq!(
        transfer.handle(&local, verify("000042")),
        Ok(Status::Inscription {
            session: Box::new(Status::Connecte),
            acces: "en_attente",
        })
    );
    transfer.handle(&local, security(Security::Cancel)).unwrap();
    assert!(transfer.finish(&local));
    local.locked.set(false);
    assert!(!transfer.finish(&local));
    assert!(!transfer.finish(&local));
    assert_eq!(local.events.borrow().as_slice(), ["annuler", "inscription"]);
}

#[test]
fn signup_requires_confirmation_then_same_account_and_open_vault() {
    let local = Fake::default();
    let mut transfer = Transfer::default();
    transfer.handle(&local, signup()).unwrap();
    assert!(transfer.handle(&local, verify("111111")).is_err());
    assert!(local.events.borrow().is_empty());
    local.locked.set(true);
    assert!(matches!(
        transfer.handle(&local, verify("000042")),
        Ok(Status::Inscription {
            acces: "en_attente",
            ..
        })
    ));
    assert!(local.events.borrow().is_empty());
    local.locked.set(false);
    assert!(!transfer.finish(&local));
    assert!(transfer.signup.is_none());
    assert_eq!(local.events.borrow().as_slice(), ["inscription"]);

    let other = Fake {
        other: true,
        ..Default::default()
    };
    transfer.handle(&other, signup()).unwrap();
    assert!(matches!(
        transfer.handle(&other, verify("000042")),
        Ok(Status::Inscription {
            acces: "indisponible",
            ..
        })
    ));
    assert!(other.events.borrow().is_empty());
}

#[test]
fn signup_without_consent_or_after_expiry_or_cancellation_does_not_save() {
    let local = Fake::default();
    let mut transfer = Transfer::default();
    transfer
        .handle(
            &local,
            Demand::Account(Action::SignUp(EMAIL.into(), PASSWORD.to_string().into())),
        )
        .unwrap();
    transfer.handle(&local, verify("000042")).unwrap();
    transfer.handle(&local, signup()).unwrap();
    transfer.signup.as_mut().unwrap().wall = SystemTime::UNIX_EPOCH;
    transfer.handle(&local, verify("000042")).unwrap();
    transfer.handle(&local, signup()).unwrap();
    transfer
        .handle(&local, Demand::Account(Action::Security(Security::Cancel)))
        .unwrap();
    transfer.handle(&local, verify("000042")).unwrap();
    assert_eq!(local.events.borrow().as_slice(), ["annuler"]);
}

fn security(action: Security) -> Demand {
    Demand::Account(Action::Security(action))
}

fn proof() -> Proof {
    Proof {
        password: Zeroizing::new("mot de passe actuel".into()),
        factor: Some("test".into()),
        code: Some(Zeroizing::new("000042".into())),
    }
}

fn password() -> Demand {
    security(Security::ChangePassword {
        proof: proof(),
        next: Zeroizing::new(PASSWORD.into()),
    })
}

#[test]
fn only_confirmed_changes_update_the_original_address() {
    let local = Fake::default();
    let mut transfer = Transfer::default();
    let confirm = |code: &str| security(Security::ConfirmAddress(Zeroizing::new(code.into())));
    transfer.handle(&local, confirm("111111")).unwrap();
    assert!(transfer.handle(&local, confirm("222222")).is_err());
    assert!(local.events.borrow().is_empty());
    transfer.handle(&local, confirm("000042")).unwrap();
    transfer.handle(&local, password()).unwrap();
    transfer
        .handle(&local, security(Security::Disable(proof())))
        .unwrap();
    assert_eq!(
        local.events.borrow().as_slice(),
        ["adresse", "mot de passe", "désactivation"]
    );
}

#[test]
fn failed_changes_are_ignored_and_a_local_error_does_not_repeat_the_cloud_action() {
    let mut transfer = Transfer::default();
    let refused = Fake {
        refused: true,
        ..Default::default()
    };
    assert!(transfer.handle(&refused, password()).is_err());
    assert!(transfer
        .handle(&refused, security(Security::Disable(proof())))
        .is_err());
    assert!(refused.events.borrow().is_empty());
    let uncertain = Fake {
        uncertain: true,
        ..Default::default()
    };
    assert_eq!(
        transfer.handle(&uncertain, password()),
        Ok(Status::ModificationIncertaine)
    );
    assert!(uncertain.events.borrow().is_empty());
    let failed = Fake {
        write_error: true,
        ..Default::default()
    };
    assert_eq!(
        transfer.handle(&failed, password()),
        Ok(Status::ConnectePersistant)
    );
    assert_eq!(failed.events.borrow().as_slice(), ["mot de passe"]);
}

#[test]
fn password_recovery_uses_the_verified_address_and_waits_for_unlock() {
    for (uncertain, revoked) in [(true, true), (false, true), (false, false)] {
        let local = Fake {
            uncertain,
            refused: !revoked,
            ..Default::default()
        };
        local.locked.set(true);
        let mut transfer = Transfer::default();
        transfer
            .handle(&local, security(Security::Recover(EMAIL.to_uppercase())))
            .unwrap();
        transfer
            .handle(
                &local,
                security(Security::Password(Zeroizing::new(PASSWORD.into()))),
            )
            .unwrap();
        assert!(local.events.borrow().is_empty());
        assert_eq!(transfer.finish(&local), !uncertain);
        local.locked.set(false);
        assert!(!transfer.finish(&local));
        assert_eq!(local.events.borrow().len(), if uncertain { 0 } else { 1 });
    }
}

#[test]
fn deferred_update_is_discarded_on_expiry_or_signout() {
    let local = Fake::default();
    let mut transfer = Transfer::default();
    local.locked.set(true);
    transfer.handle(&local, password()).unwrap();
    transfer.deferred.front_mut().unwrap().wall = SystemTime::UNIX_EPOCH;
    assert!(!transfer.finish(&local));
    transfer.handle(&local, password()).unwrap();
    transfer
        .handle(&local, Demand::Account(Action::SignOut))
        .unwrap();
    local.locked.set(false);
    assert!(!transfer.finish(&local));
    assert!(local.events.borrow().is_empty());
}
