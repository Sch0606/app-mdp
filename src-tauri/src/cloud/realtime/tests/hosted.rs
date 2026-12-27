//! Abonnement privé du profil destinataire. Aucun signal fabriqué ni rattrapage.
use super::*;
use std::sync::mpsc::{channel, Receiver};
use std::thread::{self, JoinHandle};
use std::time::Instant;

pub(in crate::cloud) struct Live<'a> {
    pub sender: &'a Session,
    control: Control,
    events: Receiver<(&'static str, Instant)>,
    thread: Option<JoinHandle<()>>,
}

impl<'a> Live<'a> {
    pub fn open(key: String, sender: &'a Session, receiver: &Session) -> Self {
        let control = Control(watch::channel(State::default()).0);
        control.open(1);
        control.authenticate(Some(receiver));
        control.observe(1, &report("termine", Some(1)));
        let driver = control.clone();
        let (tx, events) = channel();
        let thread = thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(supervise(
                    &driver,
                    || socket::connect(&key),
                    |_, _| std::future::ready(false),
                    |status| {
                        let _ = tx.send((status, Instant::now()));
                    },
                    backoff,
                ));
        });
        let live = Self {
            sender,
            control,
            events,
            thread: Some(thread),
        };
        for expected in ["connexion", "connecte", "abonne"] {
            live.expect(expected);
        }
        live.control.0.send_modify(|s| {
            s.queue.take();
        });
        live
    }

    fn expect(&self, status: &str) -> Instant {
        let (actual, time) = self.events.recv_timeout(Duration::from_secs(20)).unwrap();
        assert_eq!(actual, status);
        time
    }

    pub fn receive(&self, revision: u64, sync: impl Fn() -> u64) -> Instant {
        let time = self.expect("distant");
        let c = &self.control;
        // Une seule révision attendue, suivie d’une attente du prochain signal.
        let done = std::cell::Cell::new(false);
        let pending = c
            .dispatch(
                |_, op| {
                    assert!(
                        matches!(op, Operation::Automatique { cible: Some(n), .. } if n == revision)
                    );
                    let r = report("termine", Some(sync()));
                    c.observe(1, &r);
                    std::future::ready(Ok(Status::Coffre(r)))
                },
                |r| {
                    assert_eq!(r.revision, Some(revision));
                    assert!(!done.replace(true));
                },
            )
            .now_or_never();
        assert!(pending.is_none() && done.get());
        time
    }
}

impl Drop for Live<'_> {
    fn drop(&mut self) {
        self.control.shutdown();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
