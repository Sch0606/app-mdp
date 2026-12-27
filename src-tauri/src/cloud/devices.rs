//! Les clés ne quittent pas ce module. Le transport reçoit des preuves publiques.
mod bootstrap;
pub(super) use bootstrap::{bootstrap, registration, Bootstrap};
mod crypto;
pub(super) mod desktop;
mod gateway;
mod identity;
#[cfg_attr(not(test), allow(dead_code))]
mod protocol;
#[cfg_attr(not(test), allow(dead_code))]
mod registry;
#[cfg_attr(not(test), allow(dead_code))]
mod remote;
mod sync;
pub(super) use sync::CachedRegistry;
#[cfg(test)]
pub(super) mod tests;

use super::storage::{Backend, Native, Secret};
use crypto::{digest, random, Envelope, Key, Keys};
use identity::{Device, Identity};
use serde::{Deserialize, Serialize};
use std::path::Path;

type Id = [u8; 16];
type Hash = [u8; 32];
type Result<T> = std::result::Result<T, Error>;

// Aucun détail issu du trousseau ni des paquets reçus dans les erreurs.
#[derive(Debug, PartialEq, Eq)]
enum Error {
    Storage,
    Keychain,
    LoginKeychainRequired,
    LostIdentity,
    Invalid,
    Denied,
    Stale,
    Expired,
    Conflict,
    Network,
    Session,
    Revoked,
    Corrupt,
    Format,
    Size,
    Pending,
    Signature,
    Uncertain,
    Cancelled,
}

pub(crate) fn prepare(dir: &Path, unlocked: impl Fn() -> bool) {
    // Ne jamais conserver les privées dans l’état partagé de l’application.
    if Device::load(dir, &Native, unlocked).is_err() {
        eprintln!("Identité d’appareil indisponible. Le coffre local reste accessible.");
    }
}

pub(super) fn sync_status(dir: &Path, backend: &dyn Backend, account: &str) -> super::Status {
    let read = || -> Result<super::Status> {
        if let Some((device, backend)) = Identity::read(dir, backend)? {
            if let Some(queue) = sync::Queue::read(&device, backend)? {
                return queue.status(account);
            }
        }
        Ok(super::Status::Pret)
    };
    read().unwrap_or(super::Status::Indisponible)
}
