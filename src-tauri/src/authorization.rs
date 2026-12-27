//! Contrôles locaux liés à l’appel en cours. Aucun jeton n’est envoyé à l’interface.
use super::{main_only, selected, share, AppState, PasswordStore, SystemLockConfig, Target};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc,
};
use std::time::{Duration, Instant, SystemTime};
use tauri::WebviewWindow;

const INVALID: &str = "Autorisation expirée ou révoquée. Recommencez l’opération.";
const TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, PartialEq, Eq)]
pub(super) enum Action {
    Password,
    Notes,
    Seed,
    Code,
    PreviewCode,
    PreviewCodes(Vec<Target>),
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
    System {
        current: SystemLockConfig,
        next: SystemLockConfig,
    },
}

#[derive(Default)]
pub(super) struct Gate {
    generation: AtomicU64,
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
        if !Arc::ptr_eq(&state.gate, &self.gate) || bound != *action || subject.as_ref() != target {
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

    fn issue(
        &self,
        stamp: Stamp,
        action: Action,
        target: Option<Target>,
    ) -> Result<Permit, String> {
        let store = self.active_session(stamp.epoch)?;
        stamp.check(self, &store)?;
        let needs_entry = matches!(
            action,
            Action::Password
                | Action::Notes
                | Action::Seed
                | Action::Code
                | Action::PreviewCode
                | Action::CopyPassword(_)
                | Action::CopyCode(_)
                | Action::Share(..)
        );
        if needs_entry != target.is_some() {
            return Err(INVALID.into());
        }
        if let Some(t) = &target {
            selected(&store, t, |entry| {
                let absent = match action {
                    Action::Password | Action::CopyPassword(_) | Action::Share(..) => {
                        entry.mdp.is_empty()
                    }
                    Action::Notes => entry.notes.is_empty(),
                    Action::Seed | Action::Code | Action::PreviewCode | Action::CopyCode(_) => {
                        entry.totp_secret.is_empty()
                    }
                    _ => false,
                };
                if absent {
                    return Err("Cet accès ne contient pas la valeur demandée.".into());
                }
                Ok(())
            })?;
            stamp.check(self, &store)?;
        }
        Ok(Permit {
            gate: self.gate.clone(),
            stamp,
            binding: Some((action, target)),
        })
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
            if !window.is_visible().unwrap_or(false)
                || (matches!(action, Action::PreviewCode | Action::PreviewCodes(_))
                    && window.is_minimized().unwrap_or(true))
            {
                return Err(INVALID.into());
            }
            state.issue(stamp, action, target)
        })
        .await
        .map_err(|_| "La vérification de la session a été interrompue.".to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{PasswordEntry, SessionReply};
    use std::sync::Mutex;

    fn fixture() -> (tempfile::TempDir, AppState, Target, Target) {
        fixture_with_second_seed("")
    }

    fn fixture_with_second_seed(seed: &str) -> (tempfile::TempDir, AppState, Target, Target) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        let mut store = PasswordStore::new(p.join("vault"), p.join("key"), p.join("auth"));
        store
            .setup_master_password("test de session 42!".into())
            .unwrap();
        for (name, notes, seed) in [
            (
                "premier\n\u{202e}contenu",
                "note fictive",
                "JBSWY3DPEHPK3PXP",
            ),
            ("second", "", seed),
        ] {
            store
                .add_password(
                    "Pro".into(),
                    PasswordEntry {
                        plateforme: name.into(),
                        mdp: "secret-fictif".into(),
                        notes: notes.into(),
                        totp_secret: seed.into(),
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
        let mut grant = state
            .issue(
                state.stamp().unwrap(),
                Action::Password,
                Some(target.clone()),
            )
            .unwrap();
        let mut store = state.store.lock().unwrap();
        let code = store
            .create_recovery_key("test de session 42!".into())
            .unwrap();
        store.confirm_kit(&code).unwrap();
        store.unlock("test de session 42!".into()).unwrap();
        assert!(grant
            .consume(&state, &store, &Action::Password, Some(&target))
            .is_err());
        assert!(selected(&store, &target, |_| Ok(())).is_err());
    }

    #[test]
    fn one_shot_action_entry_and_purpose_are_not_transferable() {
        let (_dir, state, a, b) = fixture();
        let issue = || {
            state
                .issue(state.stamp().unwrap(), Action::Password, Some(a.clone()))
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
                .issue(state.stamp().unwrap(), Action::Export, None)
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
        let stamp = state.stamp().unwrap();
        let mut grant = issue();
        state.gate.closed();
        assert!(state.issue(stamp, Action::Export, None).is_err());
        assert!(grant.start(&state, &Action::Export).is_err());
        let mut grant = issue();
        let mut store = state.store.lock().unwrap();
        store.lock();
        store.unlock("test de session 42!".into()).unwrap();
        drop(store);
        assert!(grant.start(&state, &Action::Export).is_err());
    }

    #[test]
    fn actions_are_direct_but_bound_to_the_current_session() {
        let (_dir, state, a, _) = fixture();
        for op in [
            Action::Password,
            Action::Notes,
            Action::Code,
            Action::Seed,
            Action::CopyPassword(0),
            Action::CopyCode(0),
            Action::CopyPassword(30_000),
            Action::CopyCode(30_000),
            Action::Recovery,
            Action::Export,
            Action::ConfirmRecovery("test".into()),
            Action::Restore("test".into()),
            Action::Master,
            Action::Pair,
            Action::Rotate,
            Action::System {
                current: SystemLockConfig::default(),
                next: SystemLockConfig {
                    on_session_lock: false,
                    on_sleep: true,
                },
            },
            Action::Screen(false),
            Action::Desktop(true),
            Action::Extension(true),
            Action::Biometry(false),
            Action::Biometry(true),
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
                Action::Password
                    | Action::Notes
                    | Action::Code
                    | Action::Seed
                    | Action::Share(..)
                    | Action::CopyPassword(_)
                    | Action::CopyCode(_)
            )
            .then(|| a.clone());
            let mut permit = state
                .issue(state.stamp().unwrap(), op.clone(), target.clone())
                .unwrap();
            let store = state.store.lock().unwrap();
            permit
                .consume(&state, &store, &op, target.as_ref())
                .unwrap();
            assert!(permit
                .consume(&state, &store, &op, target.as_ref())
                .is_err());
        }
        state.store.lock().unwrap().lock();
        assert!(state
            .issue(state.stamp().unwrap(), Action::Screen(true), None)
            .is_err());
        assert!(state
            .issue(state.stamp().unwrap(), Action::Password, Some(a))
            .is_err());
    }

    #[test]
    fn absent_fields_and_inconsistent_targets_are_rejected() {
        let (_dir, state, first, second) = fixture();
        let stamp = state.stamp().unwrap();
        assert!(state.issue(stamp, Action::Password, None).is_err());
        assert!(state
            .issue(stamp, Action::Export, Some(first.clone()))
            .is_err());
        for action in [
            Action::Notes,
            Action::Code,
            Action::Seed,
            Action::PreviewCode,
            Action::CopyCode(0),
        ] {
            assert!(state.issue(stamp, action, Some(second.clone())).is_err());
        }
        assert!(state.issue(stamp, Action::PreviewCode, Some(first)).is_ok());
    }

    #[test]
    fn repeated_copies_are_direct_even_across_entries() {
        let (_dir, state, a, b) = fixture();
        for entry in [&a, &b, &a, &b, &b] {
            let op = Action::CopyPassword(0);
            let mut permit = state
                .issue(state.stamp().unwrap(), op.clone(), Some(entry.clone()))
                .unwrap();
            permit
                .consume(&state, &state.store.lock().unwrap(), &op, Some(entry))
                .unwrap();
        }
    }

    #[test]
    fn visible_codes_bind_each_position_and_reject_a_late_reply() {
        let (_dir, state, a, b) = fixture_with_second_seed("GEZDGNBVGY3TQOJQ");
        let mut stale = a.clone();
        stale.index = b.index;
        let targets = vec![a.clone(), stale, b.clone()];
        let issue = || {
            state
                .issue(
                    state.stamp().unwrap(),
                    Action::PreviewCodes(targets.clone()),
                    None,
                )
                .unwrap()
        };
        assert!(crate::visible_codes(&state, issue(), &[b.clone(), a.clone()]).is_err());
        let reply = crate::visible_codes(&state, issue(), &targets).unwrap();
        let codes = &reply.value;
        assert_eq!(codes.len(), 3);
        assert!(codes[1].is_none());
        let first = codes[0].as_ref().unwrap();
        let last = codes[2].as_ref().unwrap();
        assert_eq!(first.expires_at, last.expires_at);
        for (code, seed) in [(first, "JBSWY3DPEHPK3PXP"), (last, "GEZDGNBVGY3TQOJQ")] {
            assert!(code.code == crate::totp_at(seed, code.expires_at - 1).unwrap().code);
        }
        let pending = issue();
        state.store.lock().unwrap().lock();
        assert!(serde_json::to_string(&reply).is_err());
        assert!(crate::visible_codes(&state, pending, &targets).is_err());
    }

    #[test]
    fn automatic_codes_refresh_across_entries_until_lock() {
        let (_dir, state, a, b) = fixture_with_second_seed("GEZDGNBVGY3TQOJQ");
        let request = |entry: &Target| {
            state.issue(
                state.stamp().unwrap(),
                Action::PreviewCode,
                Some(entry.clone()),
            )
        };
        for _ in 0..8 {
            for entry in [&a, &b] {
                let mut permit = request(entry).unwrap();
                let store = state.store.lock().unwrap();
                permit
                    .consume(&state, &store, &Action::PreviewCode, Some(entry))
                    .unwrap();
            }
        }
        let mut pending = request(&a).unwrap();
        state.store.lock().unwrap().lock();
        assert!(request(&b).is_err());
        assert!(pending
            .consume(
                &state,
                &state.store.lock().unwrap(),
                &Action::PreviewCode,
                Some(&a)
            )
            .is_err());
    }
}
