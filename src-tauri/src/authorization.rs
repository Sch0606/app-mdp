//! La décision reste dans le futur Rust de l’appel initial. Aucune commande ne délivre de jeton.
use super::{main_only, native_prompt, selected, share, AppState, PasswordStore, Target};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant, SystemTime};
use tauri::WebviewWindow;

const INVALID: &str = "Autorisation expirée ou révoquée. Recommencez l’opération.";
const BUSY: &str = "Une confirmation est déjà en cours. Réessayez ensuite.";
const TIMEOUT: Duration = Duration::from_secs(30);
const AFTER_REFUSAL: Duration = Duration::from_secs(5);

#[derive(Clone, PartialEq, Eq)]
pub(super) enum Action {
    Password,
    Notes,
    Seed,
    Code,
    PreviewCode,
    CopyPassword(u64),
    CopyCode(u64),
    Share(String, share::ShareOptions),
    Export,
    Recovery,
    ConfirmRecovery(String),
    Restore(String),
    Master,
    Pair,
    Rotate,
    Biometry(bool),
    Desktop(bool),
    Extension(bool),
    Screen(bool),
    System(bool, bool),
}

fn choice(on: bool) -> &'static str {
    if on {
        "activer"
    } else {
        "désactiver"
    }
}
fn yes(on: bool) -> &'static str {
    if on {
        "oui"
    } else {
        "non"
    }
}

// Les libellés de coffre sont des données non fiables, jamais des instructions.
fn label(value: &str) -> String {
    let mut chars = value.chars().map(|c| match c {
        '\u{061c}'
        | '\u{200b}'..='\u{200f}'
        | '\u{2028}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}'
        | '«'
        | '»' => '�',
        c if c.is_control() => '�',
        c => c,
    });
    let mut out: String = chars.by_ref().take(64).collect();
    if chars.next().is_some() {
        out.push('…');
    }
    out
}

impl Action {
    fn description(&self) -> String {
        match self {
            Self::Password => "Afficher le mot de passe dans Clave.".into(),
            Self::Notes => "Afficher les notes privées dans Clave.".into(),
            Self::Seed => "Afficher la clé permanente de double vérification, qui permet de générer les futurs codes.".into(),
            Self::Code | Self::PreviewCode => "Afficher un code temporaire de double vérification.".into(),
            Self::CopyPassword(ms) | Self::CopyCode(ms) => {
                let field = if matches!(self, Self::CopyPassword(_)) {"le mot de passe"} else {"le code temporaire"};
                let expiry = match ms {0=>"sans minuterie".into(),60000=>"après 60 s".into(),120000=>"après 120 s".into(),_=>String::from("après 30 s")};
                format!("Copier {field} dans le presse-papiers ({expiry}).")
            }
            Self::Share(server,options) => format!(
                "Créer un lien de partage du mot de passe pour {} secondes.\nServeur « {} »\nIdentifiant — {}. Adresse — {}. Notes — {}.",
                options.ttl_seconds,server,yes(options.include_username),yes(options.include_url),yes(options.include_notes)),
            Self::Export => "Exporter tous les accès et leurs secrets dans une sauvegarde chiffrée remise à l’interface. Confirmez uniquement si vous venez de choisir le mot de passe de sauvegarde.".into(),
            Self::Recovery => "Préparer un nouveau kit de secours. La clé actuelle reste active jusqu’à confirmation.".into(),
            Self::ConfirmRecovery(id) => format!("Le PDF du kit {id} a été relu et vérifié. Activer ce kit et révoquer l’ancien ? Le coffre sera verrouillé, le déverrouillage rapide et l’association de l’extension retirés. Conservez les deux kits jusqu’à confirmation."),
            Self::Restore(message) => message.clone(),
            Self::Master => "Modifier le mot de passe maître, révoquer le déverrouillage rapide et verrouiller le coffre.".into(),
            Self::Pair => "Copier le code de liaison qui autorise l’appairage de l’extension.".into(),
            Self::Rotate => "Renouveler le code de liaison et déconnecter les extensions associées.".into(),
            Self::Biometry(on) => format!("Confirmer le choix suivant — {} le déverrouillage rapide. La clé sera renouvelée, le coffre verrouillé et l’extension déconnectée.",choice(*on)),
            Self::Extension(on) => format!("Confirmer le choix suivant — {} le remplissage par l’extension.",choice(*on)),
            Self::Desktop(on) => format!("Confirmer le choix suivant — {} le remplissage des applications.",choice(*on)),
            Self::Screen(on) => format!("Confirmer le choix suivant — {} la protection contre les captures d’écran.",choice(*on)),
            Self::System(session,sleep) => format!("Modifier le verrouillage automatique.\nAu verrouillage de session — {}.\nÀ la mise en veille — {}.",yes(*session),yes(*sleep)),
        }
    }
}

#[derive(Default)]
struct Usage {
    epoch: u64,
    copied: Option<String>,
    copies: u8,
    last_copy: Option<Instant>,
    preview: Option<String>,
    previews: u8,
    reads: u32,
    first_read: Option<String>,
    last_read: Option<Instant>,
}

impl Usage {
    fn check_preview(&self, reference: &str) -> Result<(), String> {
        if self.previews >= 6 || self.preview.as_deref().is_some_and(|id| id != reference) {
            return Err("Affichage sur demande uniquement.".into());
        }
        Ok(())
    }

    fn decide(
        &mut self,
        action: &Action,
        reference: &str,
        now: Instant,
    ) -> Result<Option<&'static str>, String> {
        if *action == Action::PreviewCode {
            self.check_preview(reference)?;
            self.preview.get_or_insert_with(|| reference.to_owned());
            self.previews += 1;
            return Ok(None);
        }
        if matches!(action, Action::CopyPassword(_) | Action::CopyCode(_)) {
            let fast = self
                .last_copy
                .replace(now)
                .is_some_and(|t| now.duration_since(t) < Duration::from_secs(2));
            let changed = self.copied.get_or_insert_with(|| reference.to_owned()) != reference;
            self.copies = self.copies.saturating_add(1);
            if matches!(action, Action::CopyPassword(0) | Action::CopyCode(0)) {
                return Ok(Some("Copie sans effacement automatique programmé."));
            }
            if changed {
                return Ok(Some("Copie pour un autre accès."));
            }
            if fast || self.copies > 3 {
                return Ok(Some("Copies rapprochées ou répétées."));
            }
            return Ok(None);
        }
        if !reference.is_empty() {
            self.reads = self.reads.saturating_add(1);
            let fast = self
                .last_read
                .replace(now)
                .is_some_and(|t| now.duration_since(t) < Duration::from_secs(2));
            if self.first_read.get_or_insert_with(|| reference.to_owned()) != reference {
                return Ok(Some("Demande pour un autre accès."));
            }
            if fast || self.reads > 3 {
                return Ok(Some("Demandes rapprochées ou répétées."));
            }
        }
        Ok(Some("Autorisation valable une seule fois."))
    }
}

#[derive(Default)]
struct Policy {
    usage: Usage,
    pending: bool,
    retry: Option<Instant>,
}

#[derive(Default)]
pub(super) struct Gate {
    policy: Mutex<Policy>,
    generation: AtomicU64,
    #[cfg(test)]
    pub(super) test_confirm: Option<fn(&Action) -> Result<bool, String>>,
}

#[derive(Clone, Copy)]
pub(super) struct Stamp {
    pub(super) epoch: u64,
    generation: u64,
    start: Instant,
    wall: SystemTime,
}
impl Stamp {
    // Réévaluer juste avant de transmettre une opération à un service système.
    pub(super) fn recheck(&self, state: &AppState) -> Result<(), String> {
        let store = state.active_session(self.epoch)?;
        self.check(state, &store)
    }

    pub(super) fn check(&self, state: &AppState, store: &PasswordStore) -> Result<(), String> {
        if self.epoch != store.lock_epoch()
            || self.generation != state.gate.generation.load(Ordering::SeqCst)
            || self.start.elapsed() >= TIMEOUT
            || self.wall.elapsed().map_or(true, |d| d >= TIMEOUT)
        {
            return Err(INVALID.into());
        }
        store.require_unlocked().map_err(|e| e.to_string())
    }
}

pub(super) struct Permit {
    gate: Arc<Gate>,
    stamp: Stamp,
    binding: Option<(Action, Option<Target>)>,
    prompted: bool,
    accepted: bool,
}

impl Drop for Permit {
    fn drop(&mut self) {
        if self.prompted {
            if let Ok(mut p) = self.gate.policy.lock() {
                p.pending = false;
                if !self.accepted {
                    p.retry = Some(Instant::now() + AFTER_REFUSAL);
                }
            }
        }
    }
}

impl Permit {
    // Une tentative de consommation, même invalide, détruit l’autorisation.
    pub(super) fn consume(
        &mut self,
        state: &AppState,
        store: &PasswordStore,
        action: &Action,
        target: Option<&Target>,
    ) -> Result<Stamp, String> {
        let (bound, subject) = self.binding.take().ok_or(INVALID)?;
        if !self.accepted
            || !Arc::ptr_eq(&state.gate, &self.gate)
            || bound != *action
            || subject.as_ref() != target
        {
            return Err(INVALID.into());
        }
        self.stamp.check(state, store)?;
        Ok(self.stamp)
    }

    pub(super) fn start(&mut self, state: &AppState, action: &Action) -> Result<Stamp, String> {
        let store = state.active_session(self.stamp.epoch)?;
        self.consume(state, &store, action, None)
    }
}

impl Gate {
    pub(super) fn closed(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
    }
}

impl AppState {
    pub(super) fn stamp(&self) -> Result<Stamp, String> {
        Ok(Stamp {
            epoch: self.epoch()?,
            generation: self.gate.generation.load(Ordering::SeqCst),
            start: Instant::now(),
            wall: SystemTime::now(),
        })
    }

    fn decide(
        &self,
        stamp: Stamp,
        action: Action,
        target: Option<Target>,
        confirm: impl FnOnce(&str) -> Result<bool, String>,
    ) -> Result<Permit, String> {
        let mut permit = Permit {
            gate: self.gate.clone(),
            stamp,
            binding: None,
            prompted: false,
            accepted: false,
        };
        let (reason, identity) = {
            let store = self.active_session(stamp.epoch)?;
            stamp.check(self, &store)?;
            let mut policy = self.gate.policy.lock().map_err(|_| INVALID)?;
            if policy.pending {
                return Err(BUSY.into());
            }
            if policy.retry.is_some_and(|until| Instant::now() < until) {
                return Err("Confirmation refusée récemment. Patientez cinq secondes.".into());
            }
            if policy.usage.epoch != stamp.epoch {
                policy.usage = Usage {
                    epoch: stamp.epoch,
                    ..Default::default()
                };
            }
            let identity = if let Some(t) = &target {
                // Refus anticipé sans recharger le coffre pour chaque ligne de la liste.
                if action == Action::PreviewCode {
                    policy.usage.check_preview(&t.reference)?;
                }
                selected(&store, t, |e| {
                    Ok(format!(
                        "\n\nAccès n° {} dans « {} »\nNom « {} »\nIdentifiant « {} »",
                        t.index + 1,
                        label(&t.categorie),
                        label(&e.plateforme),
                        label(&e.email)
                    ))
                })?
            } else {
                String::new()
            };
            stamp.check(self, &store)?;
            let reason = policy.usage.decide(
                &action,
                target.as_ref().map_or("", |t| &t.reference),
                Instant::now(),
            )?;
            if reason.is_some() {
                policy.pending = true;
                permit.prompted = true;
            }
            (reason, identity)
        };
        // Aucun verrou du magasin, de l’interface ou de la politique pendant le dialogue.
        if let Some(reason) = reason {
            let text = format!(
                "{reason}\n\n{}{identity}\n\nAnnulez si vous n’avez pas demandé cette action. Délai maximal de 30 secondes.",
                action.description()
            );
            if !confirm(&text)? {
                return Err("Autorisation annulée.".into());
            }
        }
        let store = self.active_session(stamp.epoch)?;
        stamp.check(self, &store)?;
        permit.accepted = true;
        permit.binding = Some((action, target));
        Ok(permit)
    }

    pub(super) async fn authorize(
        &self,
        window: &WebviewWindow,
        action: Action,
        target: Option<&Target>,
    ) -> Result<Permit, String> {
        main_only(window.label())?;
        let stamp = self.stamp()?;
        let target = target.cloned();
        let state = self.clone();
        let window = window.clone();
        tauri::async_runtime::spawn_blocking(move || {
            #[cfg(test)]
            if let Some(responder) = state.gate.test_confirm {
                return state.decide(stamp, action.clone(), target, |_| responder(&action));
            }
            if !window.is_visible().unwrap_or(false) {
                return Err(INVALID.into());
            }
            state.decide(stamp, action, target, |message| {
                if !window.is_visible().unwrap_or(false) {
                    return Err(INVALID.into());
                }
                native_prompt::confirm(&window, message)
            })
        })
        .await
        .map_err(|_| "La confirmation a été interrompue.".to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{PasswordEntry, SessionReply};
    use std::sync::Barrier;

    fn fixture() -> (tempfile::TempDir, AppState, Target, Target) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        let mut store = PasswordStore::new(p.join("vault"), p.join("key"), p.join("auth"));
        store
            .setup_master_password("test de session 42!".into())
            .unwrap();
        for name in ["premier\n\u{202e}contenu", "second"] {
            store
                .add_password(
                    "Pro".into(),
                    PasswordEntry {
                        plateforme: name.into(),
                        mdp: "secret-fictif".into(),
                        ..Default::default()
                    },
                )
                .unwrap();
        }
        let rows = crate::vault_view::Scoped(store.load().unwrap());
        let target = |index: usize| Target {
            categorie: "Pro".into(),
            index,
            reference: crate::vault_view::reference(
                &store.view_key[..],
                "Pro",
                index,
                &rows["Pro"][index],
            ),
        };
        let (a, b) = (target(0), target(1));
        (
            dir,
            AppState {
                store: Arc::new(Mutex::new(store)),
                gate: Default::default(),
                unlock_guard: Default::default(),
            },
            a,
            b,
        )
    }

    #[test]
    fn rotation_revokes_a_grant_and_reference_even_after_reopening() {
        let (_dir, state, target, _) = fixture();
        let mut grant = state.decide(state.stamp().unwrap(), Action::Password, Some(target.clone()), |_| Ok(true)).unwrap();
        let mut store = state.store.lock().unwrap();
        let code = store.create_recovery_key("test de session 42!".into()).unwrap();
        store.confirm_kit(&code).unwrap();
        store.unlock("test de session 42!".into()).unwrap();
        assert!(grant.consume(&state, &store, &Action::Password, Some(&target)).is_err());
        assert!(selected(&store, &target, |_| Ok(())).is_err());
    }

    #[test]
    fn one_shot_action_entry_and_purpose_are_not_transferable() {
        let (_dir, state, a, b) = fixture();
        let issue = || {
            state
                .decide(
                    state.stamp().unwrap(),
                    Action::Password,
                    Some(a.clone()),
                    |text| {
                        assert!(!text.contains("secret-fictif"));
                        assert!(!text.contains('\u{202e}'));
                        assert!(!text.contains("premier\n"));
                        Ok(true)
                    },
                )
                .unwrap()
        };
        {
            let mut permit = issue();
            let store = state.store.lock().unwrap();
            assert!(permit
                .consume(&state, &store, &Action::Password, Some(&a))
                .is_ok());
            assert!(permit
                .consume(&state, &store, &Action::Password, Some(&a))
                .is_err());
        }
        for (op, entry) in [
            (Action::Notes, Some(&a)),
            (Action::Password, Some(&b)),
            (Action::Export, None),
        ] {
            let mut permit = issue();
            let store = state.store.lock().unwrap();
            assert!(permit.consume(&state, &store, &op, entry).is_err());
            assert!(permit
                .consume(&state, &store, &Action::Password, Some(&a))
                .is_err());
        }
    }

    #[test]
    fn closing_locking_expiring_and_delayed_serialization_all_revoke() {
        let (_dir, state, _, _) = fixture();
        let issue = || {
            state
                .decide(state.stamp().unwrap(), Action::Export, None, |_| Ok(true))
                .unwrap()
        };
        {
            let mut grant = issue();
            grant.stamp.start -= TIMEOUT;
            assert!(grant.start(&state, &Action::Export).is_err());
        }
        {
            let mut grant = issue();
            let mut stamp = grant.start(&state, &Action::Export).unwrap();
            assert!(stamp.recheck(&state).is_ok());
            stamp.wall -= TIMEOUT;
            assert!(stamp.recheck(&state).is_err());
            let response = SessionReply {
                state: state.clone(),
                stamp,
                value: "synthetic",
            };
            assert!(serde_json::to_string(&response).is_err());
        }
        assert!(state
            .decide(state.stamp().unwrap(), Action::Export, None, |_| {
                state.gate.closed();
                Ok(true)
            })
            .is_err());
        state.gate.policy.lock().unwrap().retry = None;
        let mut grant = issue();
        let mut store = state.store.lock().unwrap();
        store.lock();
        store.unlock("test de session 42!".into()).unwrap();
        drop(store);
        assert!(grant.start(&state, &Action::Export).is_err());
    }

    #[test]
    fn denied_export_settings_and_reveals_never_return_grants() {
        let (_dir, state, a, _) = fixture();
        for op in [
            Action::Password,
            Action::Notes,
            Action::Code,
            Action::Seed,
            Action::Export,
            Action::Recovery,
            Action::ConfirmRecovery("test".into()),
            Action::Restore("test".into()),
            Action::Master,
            Action::Pair,
            Action::Rotate,
            Action::System(false, false),
            Action::Screen(false),
            Action::Desktop(true),
            Action::Extension(true),
            Action::Biometry(false),
            Action::Share(
                "https://example.org/".into(),
                share::ShareOptions {
                    ttl_seconds: 300,
                    include_username: true,
                    include_url: true,
                    include_notes: true,
                },
            ),
        ] {
            let target = matches!(
                op,
                Action::Password | Action::Notes | Action::Code | Action::Seed | Action::Share(..)
            )
            .then(|| a.clone());
            let mut asked = false;
            assert!(state
                .decide(state.stamp().unwrap(), op, target, |_| {
                    asked = true;
                    Ok(false)
                })
                .is_err());
            assert!(asked);
            assert!(state
                .decide(state.stamp().unwrap(), Action::Export, None, |_| panic!(
                    "délai de refus"
                ))
                .is_err());
            state.gate.policy.lock().unwrap().retry = None;
        }
        assert!(state
            .decide(state.stamp().unwrap(), Action::Export, None, |_| Err(
                "dialogue indisponible".into()
            ))
            .is_err());
    }

    #[test]
    fn simultaneous_confirmations_are_refused_and_store_can_lock_during_prompt() {
        let (_dir, state, _, _) = fixture();
        let barrier = Barrier::new(2);
        std::thread::scope(|s| {
            let handle = s.spawn(|| {
                state.decide(state.stamp().unwrap(), Action::Export, None, |_| {
                    barrier.wait();
                    barrier.wait();
                    Ok(true)
                })
            });
            barrier.wait();
            let second = state.decide(state.stamp().unwrap(), Action::Recovery, None, |_| Ok(true));
            state.store.lock().unwrap().lock();
            barrier.wait();
            assert_eq!(second.err().as_deref(), Some(BUSY));
            assert!(handle.join().unwrap().is_err());
        });
    }

    #[test]
    fn slow_rotation_bursts_and_background_refresh_have_finite_budgets() {
        let mut usage = Usage::default();
        let start = Instant::now();
        for op in [Action::CopyPassword(0), Action::CopyCode(0)] {
            assert!(Usage::default().decide(&op, "A", start).unwrap().is_some());
        }
        let copy = Action::CopyPassword(30000);
        assert!(usage.decide(&copy, "A", start).unwrap().is_none());
        assert!(usage
            .decide(&Action::CopyCode(30000), "A", start)
            .unwrap()
            .is_some());
        assert!(usage
            .decide(&copy, "B", start + Duration::from_secs(3600))
            .unwrap()
            .is_some());
        assert!(usage
            .decide(&copy, "A", start + Duration::from_secs(7200))
            .unwrap()
            .is_some());
        for _ in 0..6 {
            assert!(usage
                .decide(&Action::PreviewCode, "A", start)
                .unwrap()
                .is_none());
        }
        assert!(usage.decide(&Action::PreviewCode, "A", start).is_err());
        assert!(usage.decide(&Action::PreviewCode, "B", start).is_err());
        let mut usage = Usage::default();
        assert!(usage
            .decide(&Action::PreviewCode, "A", start)
            .unwrap()
            .is_none());
        assert!(usage.decide(&Action::PreviewCode, "B", start).is_err());
        assert!(usage.decide(&Action::Code, "B", start).unwrap().is_some());
    }
}
