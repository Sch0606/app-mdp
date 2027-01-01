use super::protocol::Client;
use super::registry::*;
use super::*;
use crate::store::PasswordStore;
use std::collections::BTreeMap;
use std::fs;
use std::sync::Mutex;
use tempfile::{tempdir, TempDir};

mod bootstrap_flow;
mod remote_registry;
mod sync_flow;

#[derive(Default)]
pub(in crate::cloud) struct Memory(Mutex<BTreeMap<String, Secret>>);

impl Backend for Memory {
    fn read(&self, slot: &str) -> std::result::Result<Option<Secret>, ()> {
        Ok(self.0.lock().unwrap().get(slot).cloned())
    }
    fn write(&self, slot: &str, data: &[u8]) -> std::result::Result<(), ()> {
        self.0
            .lock()
            .unwrap()
            .insert(slot.into(), Secret::new(data.to_vec()));
        Ok(())
    }
    fn delete(&self, slot: &str) -> std::result::Result<(), ()> {
        self.0.lock().unwrap().remove(slot);
        Ok(())
    }
}

struct Machine {
    dir: TempDir,
    storage: Memory,
    device: Device,
}

impl Machine {
    fn new() -> Self {
        let dir = tempdir().unwrap();
        let storage = Memory::default();
        let device = Device::load(dir.path(), &storage, || true).unwrap();
        Self {
            dir,
            storage,
            device,
        }
    }

    fn restart(&mut self) -> Result<()> {
        self.device = Device::load(self.dir.path(), &self.storage, || true)?;
        Ok(())
    }

    fn client<'a>(&'a self, registry: &'a dyn Registry) -> Client<'a> {
        Client {
            device: &self.device,
            pins: &self.storage,
            scope: SCOPE,
            registry,
        }
    }

    fn id(&self) -> Id {
        self.device.public.id
    }

    fn vault(&self) -> PasswordStore {
        let p = self.dir.path();
        PasswordStore::new(p.join("data"), p.join("legacy"), p.join("auth"))
    }
}

const SCOPE: Scope = Scope {
    project: [1; 16],
    account: [2; 16],
    vault: [3; 16],
};
const T: u64 = 10_000;

pub(in crate::cloud) fn cached_registry() -> CachedRegistry {
    let a = Machine::new();
    let reg = LocalRegistry(a.dir.path().join("journal"));
    a.client(&reg).create("Premier", T).unwrap();
    let mut send = |_| panic!("Aucun envoi attendu");
    let g = gateway::Gateway {
        scope: SCOPE,
        device: &a.device,
        pins: &a.storage,
        session: "test",
        send: std::cell::RefCell::new(&mut send),
        journal: std::cell::RefCell::new(a.client(&reg).observe(T).unwrap().0),
        challenge: None,
    };
    CachedRegistry::take(&g)
}

fn enroll(a: &Machine, b: &Machine, registry: &dyn Registry, role: Role) {
    let admin = a.client(registry);
    let next = b.client(registry);
    next.trust(admin.observe(T).unwrap().1.head, T).unwrap();
    let request = next.request("Portable", role, T).unwrap();
    next.register(request, T).unwrap();
    assert!(next.current_key(T).is_err());
    let (challenge, check) = admin.challenge(b.id(), T).unwrap();
    let (proof, fingerprint) = next.answer(&challenge, T).unwrap();
    assert!(next.current_key(T).is_err());
    admin.approve(check, proof, fingerprint, role, T).unwrap();
    assert!(admin.current_key(T).unwrap() == next.current_key(T).unwrap());
}

#[test]
fn three_v6_profiles_restart_revoke_and_rotate() {
    let dir = tempdir().unwrap();
    let registry = LocalRegistry(dir.path().join("journal"));
    let (mut a, mut b, mut c) = (Machine::new(), Machine::new(), Machine::new());
    let ids = [a.id(), b.id(), c.id()];
    assert!(ids[0] != ids[1] && ids[1] != ids[2] && ids[0] != ids[2]);
    for machine in [&a, &b, &c] {
        let mut vault = machine.vault();
        vault
            .setup_master_password("Mot de test local ! 527".into())
            .unwrap();
        assert!(vault.load().is_ok());
        vault.lock();
        assert!(Device::load(machine.dir.path(), &machine.storage, || vault
            .require_unlocked()
            .is_ok())
        .is_err());
    }
    a.client(&registry).create("Premier", T).unwrap();
    assert!(b.client(&registry).create("Doublon", T).is_err());
    enroll(&a, &b, &registry, Role::Member);
    enroll(&a, &c, &registry, Role::Admin);
    b.client(&registry).rename("Poste renommé", T).unwrap();
    let renamed = a.client(&registry).observe(T).unwrap().1;
    assert!(renamed.active(&b.id()).unwrap().identity == b.device.public);
    assert_eq!(renamed.active(&b.id()).unwrap().name, "Poste renommé");
    let old = b.client(&registry).current_key(T).unwrap();
    assert!(b.client(&registry).revoke(a.id(), T).is_err());
    assert!(a.client(&registry).revoke(a.id(), T).is_err());
    let before = fs::read(&registry.0).unwrap();
    // A reste hors ligne pendant que C renouvelle toutes les enveloppes.
    c.client(&registry).revoke(b.id(), T + 1).unwrap();
    let after = fs::read(&registry.0).unwrap();
    let registry = LocalRegistry(dir.path().join("journal"));
    for machine in [&mut a, &mut b, &mut c] {
        let mut vault = machine.vault();
        vault.unlock("Mot de test local ! 527".into()).unwrap();
        machine.restart().unwrap();
        assert!(vault.load().is_ok());
    }
    assert_eq!(ids, [a.id(), b.id(), c.id()]);
    let admin = a.client(&registry);
    let removed = b.client(&registry);
    let other = c.client(&registry);
    let now = T + 2;
    let (journal, state) = admin.observe(now).unwrap();
    assert_eq!(state.epoch, 2);
    assert_eq!(state.members[&b.id()].registered, T);
    assert_eq!(state.members[&b.id()].authorized, Some(T));
    assert_eq!(state.members[&b.id()].revoked, Some(T + 1));
    assert_eq!(state.members[&b.id()].first_epoch, Some(1));
    assert!(state.status(&b.id(), now) == Status::Revoked);
    assert_eq!(journal.envelopes.len(), 2);
    assert!(journal.envelopes.iter().all(|(id, _)| *id != b.id()));
    assert!(removed.current_key(now).is_err());
    assert!(removed.request("Nouvel essai", Role::Admin, now).is_err());
    assert!(removed.challenge(a.id(), now).is_err());
    assert!(removed.rename("Interdit", now).is_err());
    assert!(removed.revoke(a.id(), now).is_err());
    let new = admin.current_key(now).unwrap();
    assert!(new != old && new == other.current_key(now).unwrap());
    // Même un ancien journal entièrement signé ne peut plus être utilisé.
    fs::write(&registry.0, before).unwrap();
    assert!(admin.current_key(now).is_err() && removed.current_key(now).is_err());
    fs::write(&registry.0, after).unwrap();
    assert!(admin.current_key(now).unwrap() == new);
}

#[test]
fn explicit_refusal_replay_expiration_and_new_name() {
    let dir = tempdir().unwrap();
    let registry = LocalRegistry(dir.path().join("journal"));
    let (a, b) = (Machine::new(), Machine::new());
    let admin = a.client(&registry);
    let next = b.client(&registry);
    let root = admin.create("Administrateur", T).unwrap();
    assert!(next.current_key(T).is_err());
    assert!(next.trust(Head::default(), T).is_err());
    next.trust(root, T).unwrap();
    assert!(admin.observe(T).unwrap().1.status(&b.id(), T) == Status::Unregistered);
    let request = next.request("Ordinateur", Role::Member, T).unwrap();
    assert!(registry
        .append(SCOPE, request.clone(), None, T + LIFETIME)
        .is_err());
    next.register(request.clone(), T).unwrap();
    assert!(next.observe(T).unwrap().1.status(&b.id(), T) == Status::Pending);
    let (challenge, check) = admin.challenge(b.id(), T).unwrap();
    let (proof, fingerprint) = next.answer(&challenge, T).unwrap();
    admin.refuse(b.id(), T + 1).unwrap();
    assert!(next.current_key(T + 1).is_err());
    assert!(registry.append(SCOPE, request, None, T + 1).is_err());
    let second = next.request("Nom modifié", Role::Member, T + 2).unwrap();
    next.register(second, T + 2).unwrap();
    assert!(admin
        .approve(check, proof, fingerprint, Role::Member, T + 2)
        .is_err());
    let (challenge, check) = admin.challenge(b.id(), T + 2).unwrap();
    let (proof, fingerprint) = next.answer(&challenge, T + 2).unwrap();
    let late = T + 2 + LIFETIME;
    assert!(admin
        .approve(check, proof, fingerprint, Role::Member, late)
        .is_err());
    assert!(next.answer(&challenge, late).is_err());
    let state = admin.observe(late).unwrap().1;
    assert!(state.members[&b.id()].profile.identity == b.device.public);
    assert_eq!(state.members[&b.id()].profile.name, "Nom modifié");
    assert!(state.status(&b.id(), late) == Status::Unregistered);
    next.register(
        next.request("Nouvelle demande", Role::Member, late)
            .unwrap(),
        late,
    )
    .unwrap();
}

#[test]
fn impersonation_bad_signatures_and_substituted_reception_key() {
    let dir = tempdir().unwrap();
    let registry = LocalRegistry(dir.path().join("journal"));
    let (a, b, c) = (Machine::new(), Machine::new(), Machine::new());
    let admin = a.client(&registry);
    let next = b.client(&registry);
    let root = admin.create("A", T).unwrap();
    next.trust(root, T).unwrap();
    let request = next.request("B", Role::Member, T).unwrap();
    for attack in 0..5 {
        let mut bad = request.clone();
        let Action::Request {
            ref mut profile, ..
        } = bad.change.action
        else {
            unreachable!()
        };
        match attack {
            0 => profile.role = Role::Admin,
            1 => profile.identity.signing = vec![0; 65],
            2 => profile.identity.receiving.truncate(4),
            3 => profile.identity.id = a.id(),
            _ => profile.name.push('X'),
        }
        assert!(registry.append(SCOPE, bad, None, T).is_err());
    }
    let mut bad = request.clone();
    bad.signature = c
        .device
        .keys
        .sign("entry", &(SCOPE, &bad.change, bad.batch))
        .unwrap();
    assert!(registry.append(SCOPE, bad, None, T).is_err());
    // Même avec sa vraie clé de signature, B ne peut se déclarer A.
    let mut fake = request.clone();
    fake.change.actor = a.id();
    let Action::Request {
        ref mut profile, ..
    } = fake.change.action
    else {
        unreachable!()
    };
    profile.identity.id = a.id();
    fake.signature = b
        .device
        .keys
        .sign("entry", &(SCOPE, &fake.change, fake.batch))
        .unwrap();
    assert!(registry.append(SCOPE, fake, None, T).is_err());
    next.register(request, T).unwrap();
    for attack in 0..4 {
        let (mut challenge, check) = admin.challenge(b.id(), T).unwrap();
        let (mut proof, mut fingerprint) = next.answer(&challenge, T).unwrap();
        match attack {
            0 => proof.response[0] ^= 1,
            1 => proof.signature[3] ^= 1,
            2 => fingerprint[2] ^= 1,
            _ => proof.candidate = c.id(),
        }
        assert!(admin
            .approve(check, proof, fingerprint, Role::Member, T)
            .is_err());
        challenge.envelope.kem[1] ^= 1;
        assert!(next.answer(&challenge, T).is_err());
        assert!(next.current_key(T).is_err());
    }
    let (challenge, check) = admin.challenge(b.id(), T).unwrap();
    let (proof, fingerprint) = next.answer(&challenge, T).unwrap();
    assert!(admin
        .approve(check, proof, fingerprint, Role::Admin, T)
        .is_err());
    // La signature valide de B ne suffit pas avec la clé de réception de C.
    let mut wrong = b.storage.read(&b.device.public.slot()).unwrap().unwrap();
    let foreign = c.storage.read(&c.device.public.slot()).unwrap().unwrap();
    wrong[..2400].copy_from_slice(&foreign[..2400]);
    assert!(Keys::restore(&b.device.public, &wrong).is_err());
    assert!(challenge
        .envelope
        .open(
            &c.device,
            "possession",
            &(SCOPE, challenge.head, a.id(), b.id())
        )
        .is_err());
}

#[test]
fn authenticated_envelope_binds_scope_recipient_generation_and_purpose() {
    let dir = tempdir().unwrap();
    let registry = LocalRegistry(dir.path().join("journal"));
    let (a, b) = (Machine::new(), Machine::new());
    let admin = a.client(&registry);
    admin.create("A", T).unwrap();
    enroll(&a, &b, &registry, Role::Member);
    let (journal, state) = admin.observe(T).unwrap();
    let change = &journal.entries[state.last_distribution].change;
    let envelope = &journal
        .envelopes
        .iter()
        .find(|(id, _)| *id == a.id())
        .unwrap()
        .1;
    let original = envelope.open(&a.device, "epoch", &(SCOPE, change)).unwrap();
    assert!(original == b.client(&registry).current_key(T).unwrap());
    for scope in [
        Scope {
            project: [8; 16],
            ..SCOPE
        },
        Scope {
            account: [8; 16],
            ..SCOPE
        },
        Scope {
            vault: [8; 16],
            ..SCOPE
        },
    ] {
        assert!(journal.verify(scope, state.head, T).is_err());
        assert!(envelope.open(&a.device, "epoch", &(scope, change)).is_err());
    }
    let mut other = change.clone();
    other.epoch += 1;
    assert!(envelope.open(&a.device, "epoch", &(SCOPE, &other)).is_err());
    assert!(envelope.open(&b.device, "epoch", &(SCOPE, change)).is_err());
    assert!(envelope
        .open(&a.device, "possession", &(SCOPE, change))
        .is_err());
    let mut changed = envelope.clone();
    changed.ciphertext[0] ^= 1;
    assert!(changed.open(&a.device, "epoch", &(SCOPE, change)).is_err());
    for attack in 0..5 {
        let mut bad = journal.clone();
        match attack {
            0 => bad.envelopes[0].1.ciphertext[1] ^= 1,
            1 => bad.entries[0].signature[0] ^= 1,
            2 => bad.entries[1].change.at += 1,
            3 => {
                bad.envelopes.remove(0);
            }
            _ => bad.envelopes.swap(0, 1),
        }
        fs::write(&registry.0, serde_json::to_vec(&bad).unwrap()).unwrap();
        assert!(admin.current_key(T).is_err());
    }
    fs::write(&registry.0, b"{").unwrap();
    assert!(admin.current_key(T).is_err());
    assert!(b.client(&registry).create("B", T).is_err());
}

#[test]
fn withdrawal_cancels_pending_grant_and_stale_writes() {
    let dir = tempdir().unwrap();
    let registry = LocalRegistry(dir.path().join("journal"));
    let (a, b, c) = (Machine::new(), Machine::new(), Machine::new());
    let admin = a.client(&registry);
    admin.create("A", T).unwrap();
    enroll(&a, &b, &registry, Role::Admin);
    let candidate = c.client(&registry);
    candidate
        .trust(admin.observe(T).unwrap().1.head, T)
        .unwrap();
    let request = candidate.request("C", Role::Member, T).unwrap();
    candidate.register(request.clone(), T).unwrap();
    let (challenge, check) = b.client(&registry).challenge(c.id(), T).unwrap();
    let (receipt, fingerprint) = candidate.answer(&challenge, T).unwrap();
    admin.revoke(b.id(), T).unwrap();
    assert!(b
        .client(&registry)
        .approve(check, receipt, fingerprint, Role::Member, T)
        .is_err());
    assert!(candidate.current_key(T).is_err());
    assert!(candidate.answer(&challenge, T).is_err());
    assert!(admin.challenge(c.id(), T).is_err());
    assert!(registry.append(SCOPE, request, None, T).is_err());
    let state = admin.observe(T).unwrap().1;
    assert!(state.status(&c.id(), T) == Status::Unregistered);
    assert!(state.status(&b.id(), T) == Status::Revoked);
    assert_eq!(state.epoch, 2);
}

#[test]
fn lost_private_keys_never_restore_access_from_registry_or_cloud_identity() {
    let dir = tempdir().unwrap();
    let registry = LocalRegistry(dir.path().join("journal"));
    let (mut a, mut b) = (Machine::new(), Machine::new());
    let admin = a.client(&registry);
    admin.create("A", T).unwrap();
    enroll(&a, &b, &registry, Role::Admin);
    let head = admin.observe(T).unwrap().1.head;
    for machine in [&mut a, &mut b] {
        let slot = machine.device.public.slot();
        machine.storage.delete(&slot).unwrap();
        assert!(matches!(machine.restart(), Err(Error::LostIdentity)));
        assert!(machine.storage.read(&slot).unwrap().is_none());
    }
    drop((a, b));
    let c = Machine::new();
    let other = c.client(&registry);
    assert!(other.create("C", T).is_err());
    other.trust(head, T).unwrap();
    other
        .register(other.request("C", Role::Admin, T).unwrap(), T)
        .unwrap();
    assert!(other.current_key(T).is_err());
    assert!(other.challenge(c.id(), T).is_err());
}

#[test]
fn native_store_absent_or_corrupted_does_not_replace_the_marker() {
    let mut a = Machine::new();
    let marker = a.dir.path().join("device-v1.json");
    let bytes = fs::read(&marker).unwrap();
    let slot = a.device.public.slot();
    let secret = a.storage.read(&slot).unwrap().unwrap();
    assert!(secret.len() <= 2560);
    assert!(!a
        .storage
        .0
        .lock()
        .unwrap()
        .keys()
        .any(|k| k.starts_with("v1.")));
    assert!(Device::load(a.dir.path(), &Memory::default(), || true).is_err());
    a.storage.write(&slot, b"incomplet").unwrap();
    assert!(a.restart().is_err());
    assert!(fs::read(&marker).unwrap() == bytes);
    a.storage.write(&slot, &secret).unwrap();
    a.restart().unwrap();
    fs::write(&marker, b"{}").unwrap();
    assert!(a.restart().is_err());
    assert_eq!(a.storage.0.lock().unwrap().len(), 1);
}

#[test]
fn no_plaintext_or_encoded_private_material_in_public_files() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let dir = tempdir().unwrap();
    let registry = LocalRegistry(dir.path().join("journal"));
    let (a, b) = (Machine::new(), Machine::new());
    a.client(&registry).create("A", T).unwrap();
    enroll(&a, &b, &registry, Role::Member);
    let epoch = a.client(&registry).current_key(T).unwrap();
    let mut public = fs::read(&registry.0).unwrap();
    for m in [&a, &b] {
        public.extend(fs::read(m.dir.path().join("device-v1.json")).unwrap());
    }
    for m in [&a, &b] {
        let secret = m.storage.read(&m.device.public.slot()).unwrap().unwrap();
        for token in [&secret[..32], &secret[2400..], epoch.as_ref()] {
            for pattern in [
                token.to_vec(),
                STANDARD.encode(token).into_bytes(),
                data_encoding::HEXLOWER.encode(token).into_bytes(),
                serde_json::to_vec(token).unwrap(),
            ] {
                assert!(!public.windows(pattern.len()).any(|s| s == pattern));
            }
        }
    }
}

#[test]
fn concurrent_start_and_registration_have_one_winner() {
    let dir = tempdir().unwrap();
    let storage = Memory::default();
    std::thread::scope(|scope| {
        let open = || Device::load(dir.path(), &storage, || true).unwrap().public;
        let worker = scope.spawn(open);
        assert!(open() == worker.join().unwrap());
    });
    assert_eq!(storage.0.lock().unwrap().len(), 1);
    let registry = LocalRegistry(dir.path().join("journal"));
    let (a, b, c) = (Machine::new(), Machine::new(), Machine::new());
    let head = a.client(&registry).create("Premier", T).unwrap();
    let request = |m: &Machine| {
        let candidate = m.client(&registry);
        candidate.trust(head, T).unwrap();
        candidate.request("Autre", Role::Member, T).unwrap()
    };
    let (first, second) = (request(&b), request(&c));
    std::thread::scope(|scope| {
        let worker = scope.spawn(|| registry.append(SCOPE, first, None, T));
        let local = registry.append(SCOPE, second, None, T);
        assert_ne!(local.is_ok(), worker.join().unwrap().is_ok());
    });
    let (_, state) = a.client(&registry).observe(T).unwrap();
    assert_eq!(state.head.number, 2);
    assert_eq!(state.recipients().count(), 1);
}

#[test]
fn interrupted_rotation_before_or_after_publication_never_splits_the_batch() {
    struct Interrupt<'a>(&'a LocalRegistry, bool);
    impl Registry for Interrupt<'_> {
        fn read(&self) -> Result<Option<Journal>> {
            self.0.read()
        }
        fn append(
            &self,
            scope: Scope,
            entry: Entry,
            batch: Option<Batch>,
            now: u64,
        ) -> Result<Head> {
            if self.1 {
                self.0.append(scope, entry, batch, now)?;
            }
            Err(Error::Storage)
        }
    }
    let dir = tempdir().unwrap();
    let registry = LocalRegistry(dir.path().join("journal"));
    let (a, b) = (Machine::new(), Machine::new());
    a.client(&registry).create("A", T).unwrap();
    enroll(&a, &b, &registry, Role::Member);
    let old = a.client(&registry).current_key(T).unwrap();
    for committed in [false, true] {
        let interrupted = Interrupt(&registry, committed);
        assert!(a.client(&interrupted).revoke(b.id(), T).is_err());
        let (log, state) = a.client(&registry).observe(T).unwrap();
        assert_eq!(state.epoch, if committed { 2 } else { 1 });
        assert_eq!(log.envelopes.len(), if committed { 1 } else { 2 });
        assert_eq!(b.client(&registry).current_key(T).is_err(), committed);
        assert_eq!(
            a.client(&registry).current_key(T).unwrap() != old,
            committed
        );
    }
}

#[test]
fn failed_readback_does_not_publish_or_use_a_file_fallback() {
    struct Unavailable;
    impl Backend for Unavailable {
        fn read(&self, _: &str) -> std::result::Result<Option<Secret>, ()> {
            Ok(None)
        }
        fn write(&self, _: &str, _: &[u8]) -> std::result::Result<(), ()> {
            Ok(())
        }
        fn delete(&self, _: &str) -> std::result::Result<(), ()> {
            Ok(())
        }
    }
    let dir = tempdir().unwrap();
    assert!(Device::load(dir.path(), &Unavailable, || true).is_err());
    let files = fs::read_dir(dir.path())
        .unwrap()
        .collect::<std::io::Result<Vec<_>>>()
        .unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].file_name(), "device-v1.lock");
    assert_eq!(files[0].metadata().unwrap().len(), 0);
}

#[test]
#[ignore = "Accès au trousseau natif, emplacement synthétique aléatoire uniquement"]
fn native_isolated_device_round_trip() {
    let dir = tempdir().unwrap();
    let (first, pins) = Device::open(dir.path(), &Native, || true, true).unwrap();
    let slot = first.public.slot();
    let result = Device::load(dir.path(), &Native, || true);
    pins.delete(&slot)
        .expect("Nettoyage de la cible d’essai refusé");
    assert!(pins.read(&slot).unwrap().is_none());
    assert!(result.unwrap().public == first.public);
    assert!(matches!(
        Device::load(dir.path(), &Native, || true),
        Err(Error::LostIdentity)
    ));
}

#[test]
fn second_admin_can_take_over_without_the_original_machine() {
    let (a, b, c) = (Machine::new(), Machine::new(), Machine::new());
    let registry = LocalRegistry(a.dir.path().join("journal"));
    let first = a.client(&registry);
    first.create("Premier", T).unwrap();
    enroll(&a, &b, &registry, Role::Member);
    let second = b.client(&registry);
    assert!(second.change_role(b.id(), Role::Admin, T).is_err());
    assert!(first.change_role(a.id(), Role::Member, T).is_err());
    first.change_role(b.id(), Role::Admin, T).unwrap();
    assert!(first.change_role(b.id(), Role::Admin, T).is_err());
    second.change_role(a.id(), Role::Member, T).unwrap();
    assert!(first.revoke(b.id(), T).is_err());
    second.revoke(a.id(), T).unwrap();
    assert!(first.current_key(T).is_err());
    enroll(&b, &c, &registry, Role::Member);
    assert!(c.client(&registry).current_key(T).is_ok());
}

#[test]
fn computers_hide_the_reserved_place_and_private_details() {
    let (a, b, c) = (Machine::new(), Machine::new(), Machine::new());
    let registry = LocalRegistry(a.dir.path().join("journal"));
    a.client(&registry).create("Premier", T).unwrap();
    enroll(&a, &b, &registry, Role::Member);
    enroll(&a, &c, &registry, Role::Member);
    let state = a.client(&registry).observe(T).unwrap().1;
    let list = |current: &Machine, reserved: Option<&Machine>| {
        serde_json::to_value(desktop::list_computers(
            &state,
            current.device.public.id,
            reserved.map(|m| m.device.public.id),
            T,
        ))
        .unwrap()
    };
    assert_eq!(list(&a, None).as_array().unwrap().len(), 3);
    // La place réservée disparaît, sauf pour l’ordinateur qui l’occupe.
    let visible = list(&a, Some(&c));
    assert_eq!(visible.as_array().unwrap().len(), 2);
    assert_eq!(visible[0]["nom"], "Premier");
    assert_eq!(visible[0]["principal"], true);
    assert_eq!(visible[0]["courant"], true);
    assert_eq!(visible[1]["courant"], false);
    assert_eq!(list(&c, Some(&c)).as_array().unwrap().len(), 3);
    assert_eq!(list(&c, Some(&c))[0]["courant"], true);
    let fields: Vec<_> = visible[0].as_object().unwrap().keys().cloned().collect();
    assert_eq!(
        fields,
        ["courant", "depuis", "modele", "nom", "principal", "systeme"]
    );
    assert!(visible[1]["modele"].is_null());

    b.client(&registry)
        .rename("Ordinateur associé · macos · Apple MacBookPro18,3", T)
        .unwrap();
    let updated = a.client(&registry).observe(T).unwrap().1;
    let remote =
        serde_json::to_value(desktop::list_computers(&updated, a.id(), Some(c.id()), T)).unwrap();
    assert_eq!(remote[1]["nom"], "Ordinateur associé");
    assert_eq!(remote[1]["modele"], "Apple MacBookPro18,3");
    assert_eq!(remote[1]["systeme"], "macos");
}
