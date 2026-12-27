use super::*;
use crate::cloud::devices::remote::Proposal;

fn last(journal: &Journal) -> Proposal {
    let entry = journal.entries.last().unwrap().clone();
    Proposal {
        distribution: entry.batch.map(|_| journal.envelopes.clone()),
        entry,
        challenge: None,
    }
}

#[test]
fn verify_public_transitions_and_reject_substitutions() {
    let export = std::env::var_os("CLAVE_TEST_PUBLIC_VECTOR");
    let now = if export.is_some() {
        std::time::UNIX_EPOCH.elapsed().unwrap().as_secs()
    } else {
        T
    };
    let dir = tempdir().unwrap();
    let registry = LocalRegistry(dir.path().join("journal"));
    let (a, b) = (Machine::new(), Machine::new());
    let admin = a.client(&registry);
    let next = b.client(&registry);
    let root = admin.create("A", now).unwrap();
    let initial = admin.observe(now).unwrap().0;
    let history = Journal {
        entries: initial.entries.clone(),
        envelopes: Vec::new(),
    };
    assert!(history.verify(SCOPE, root, now).is_err());
    assert!(history.verify_history(SCOPE, root, now).is_ok());
    next.trust(root, now).unwrap();
    let request = next.request("B", Role::Admin, now).unwrap();
    let head = next.register(request, now).unwrap();
    let pending = admin.observe(now).unwrap().0;
    let proposal = last(&pending);
    let valid = proposal
        .clone()
        .verify(SCOPE, b.id(), &history, now)
        .unwrap();
    assert!(valid.next == head && valid.scope == SCOPE);
    assert!(valid.proposal.distribution.is_none());
    assert!(proposal
        .clone()
        .verify(SCOPE, a.id(), &initial, now)
        .is_err());
    assert!(proposal
        .clone()
        .verify(SCOPE, b.id(), &pending, now)
        .is_err());
    assert!(proposal
        .clone()
        .verify(
            Scope {
                vault: [4; 16],
                ..SCOPE
            },
            b.id(),
            &initial,
            now
        )
        .is_err());
    assert!(proposal
        .clone()
        .verify(SCOPE, b.id(), &initial, now + LIFETIME)
        .is_err());
    for attack in 0..3 {
        let mut bad = proposal.clone();
        let Action::Request { profile, .. } = &mut bad.entry.change.action else {
            unreachable!()
        };
        match attack {
            0 => profile.identity.receiving[10] ^= 1,
            1 => profile.role = Role::Member,
            _ => bad.entry.signature[0] ^= 1,
        }
        assert!(bad.verify(SCOPE, b.id(), &initial, now).is_err());
    }
    let (challenge, check) = admin.challenge(b.id(), now).unwrap();
    let (proof, compared) = next.answer(&challenge, now).unwrap();
    let grant = admin
        .approve(check, proof, compared, Role::Admin, now)
        .unwrap();
    let active = admin.observe(now).unwrap().0;
    let mut approval = last(&active);
    assert!(approval
        .clone()
        .verify(SCOPE, a.id(), &pending, now)
        .is_err());
    approval.challenge = Some(challenge.clone());
    assert!(
        approval
            .clone()
            .verify(SCOPE, a.id(), &pending, now)
            .unwrap()
            .next
            == grant
    );
    for attack in 0..5 {
        let mut bad = approval.clone();
        let challenge = bad.challenge.as_mut().unwrap();
        let Action::Grant(proof) = &mut bad.entry.change.action else {
            unreachable!()
        };
        match attack {
            0 => challenge.signature[0] ^= 1,
            1 => challenge.envelope.ciphertext[0] ^= 1,
            2 => proof.response[0] ^= 1,
            3 => bad.distribution.as_mut().unwrap()[0].1.ciphertext[0] ^= 1,
            _ => bad.distribution = None,
        }
        assert!(bad.verify(SCOPE, a.id(), &pending, now).is_err());
    }
    let rotated = next.revoke(a.id(), now).unwrap();
    let final_log = next.observe(now).unwrap().0;
    let revocation = last(&final_log);
    assert!(
        revocation
            .clone()
            .verify(SCOPE, b.id(), &active, now)
            .unwrap()
            .next
            == rotated
    );
    assert!(revocation.verify(SCOPE, b.id(), &final_log, now).is_err());
    assert!(approval.verify(SCOPE, a.id(), &final_log, now).is_err());

    // Vecteur public facultatif pour le banc SQL. Aucune donnée de coffre,
    // clé privée ou réponse en clair au défi. Refuser tout écrasement.
    if let Some(path) = export {
        if let Some(target) = std::env::var_os("CLAVE_TEST_CHALLENGE") {
            // Signatures de transport strictement synthétiques. Le banc SQL
            // fixe ses défis après émission, sans exporter les clés privées.
            #[derive(Serialize)]
            struct Data<'a> {
                entry: &'a Entry,
                distribution: Option<&'a Batch>,
                challenge: Option<&'a protocol::Challenge>,
            }
            let mut signatures = Vec::new();
            for (index, (machine, journal)) in [(&b, &pending), (&a, &active), (&b, &final_log)]
                .into_iter()
                .enumerate()
            {
                let entry = journal.entries.last().unwrap();
                let data = Data {
                    entry,
                    distribution: entry.batch.map(|_| &journal.envelopes),
                    challenge: (index == 1).then_some(&challenge),
                };
                let hex = data_encoding::HEXLOWER.encode(&machine.id());
                let actor = format!(
                    "{}-{}-{}-{}-{}",
                    &hex[..8],
                    &hex[8..12],
                    &hex[12..16],
                    &hex[16..20],
                    &hex[20..]
                );
                let nonce = format!("00000000-0000-4000-8000-00000000000{index}");
                let signed = (
                    "POST",
                    "/clave-gateway",
                    SCOPE,
                    "00000000-0000-4000-8000-000000000009",
                    actor,
                    nonce,
                    entry.change.parent,
                    "append",
                    data,
                );
                signatures.push(machine.device.keys.sign("transport", &signed).unwrap());
            }
            serde_json::to_writer(
                std::fs::File::create_new(target).unwrap(),
                &(challenge, signatures),
            )
            .unwrap();
        }
        let file = std::fs::File::create_new(path).unwrap();
        serde_json::to_writer(file, &(SCOPE, initial, pending, active, final_log)).unwrap();
    }
}
