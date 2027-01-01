//! Liaison entre l’inscription Auth et la première entrée du protocole v1.
//! Seul le transport extérieur à ce module connaît le jeton de session.
use super::protocol::Client;
use super::registry::*;
use super::*;
use data_encoding::HEXLOWER;

pub(super) const PROJECT: &str = "01a2b39c-5985-74e8-9d0f-1a50a5f3d79c";

pub(super) fn parse_id(text: &str) -> Result<Id> {
    if !super::super::transport::valid_id(text) {
        return Err(Error::Invalid);
    }
    let raw = HEXLOWER
        .decode(text.replace('-', "").as_bytes())
        .map_err(|_| Error::Invalid)?;
    raw.try_into().map_err(|_| Error::Invalid)
}

pub(super) fn uuid(id: Id) -> String {
    let h = HEXLOWER.encode(&id);
    format!(
        "{}-{}-{}-{}-{}",
        &h[..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..]
    )
}

fn commitment(device: &Device) -> Result<String> {
    Ok(HEXLOWER.encode(&digest("signup", &device.public)?))
}

// Une tentative locale ne doit pas déclencher de preuve à la connexion
// d’un autre compte. L’adresse ne figure ni dans le trousseau ni dans la preuve.
fn signup_slot(hash: &str, contact_or_account: &str) -> Result<String> {
    let key = digest(
        "signup-intent",
        &(PROJECT, hash, contact_or_account.trim().to_lowercase()),
    )?;
    Ok(format!("device.signup.v1.{}", HEXLOWER.encode(&key)))
}

// Une modification d’adresse peut précéder la première synchronisation.
// Lier le témoin public existant à l’UUID du compte confirmé, jamais à une
// adresse en attente. Un UUID valide ne peut pas être une adresse e-mail.
pub(in crate::cloud) fn bind_registration(
    dir: &Path,
    backend: &impl Backend,
    email: &str,
    account: &str,
) -> std::result::Result<(), ()> {
    parse_id(account).map_err(|_| ())?;
    if !dir.join("device-v1.json").try_exists().map_err(|_| ())? {
        return Ok(());
    }
    let (device, backend) = Device::open(dir, backend, || true, false).map_err(|_| ())?;
    let hash = commitment(&device).map_err(|_| ())?;
    let old = signup_slot(&hash, email).map_err(|_| ())?;
    if backend.read(&old)?.as_deref().map(Vec::as_slice) == Some(hash.as_bytes()) {
        let stable = signup_slot(&hash, account).map_err(|_| ())?;
        backend.write(&stable, hash.as_bytes())?;
        if backend.read(&stable)?.as_deref().map(Vec::as_slice) != Some(hash.as_bytes()) {
            return Err(());
        }
    }
    Ok(())
}

pub(in crate::cloud) fn registration(
    dir: &Path,
    backend: &impl Backend,
    email: &str,
) -> std::result::Result<String, ()> {
    let (device, backend) = Device::open(dir, backend, || true, false).map_err(|_| ())?;
    let hash = commitment(&device).map_err(|_| ())?;
    // Distinguer une tentative d’inscription locale d’une simple connexion.
    // Ce témoin public ne constitue jamais une autorisation.
    let slot = signup_slot(&hash, email).map_err(|_| ())?;
    backend.write(&slot, hash.as_bytes())?;
    if backend.read(&slot)?.as_deref().map(Vec::as_slice) != Some(hash.as_bytes()) {
        return Err(());
    }
    Ok(hash)
}

#[derive(Serialize)]
struct Begin<'a> {
    op: &'static str,
    commitment: &'a str,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Ticket {
    vault: String,
    nonce: String,
    at: u64,
}

// Le relais d’association ne décide pas de la racine du coffre. La passerelle
// ne délivre ce ticket que pour l’identité enregistrée à la création du compte.
pub(super) fn check_origin(g: &gateway::Gateway<'_>, journal: &Journal) -> Result<()> {
    let first = journal.entries.first().ok_or(Error::Invalid)?;
    let Action::Create(origin) = &first.change.action else {
        return Err(Error::Denied);
    };
    let request = Begin {
        op: "bootstrapChallenge",
        commitment: &HEXLOWER.encode(&digest("signup", &origin.identity)?),
    };
    let raw = serde_json::to_vec(&request).map_err(|_| Error::Invalid)?;
    let response = (g.send.borrow_mut())(raw)?;
    let ticket: Ticket = serde_json::from_slice(&response).map_err(|_| Error::Invalid)?;
    parse_id(&ticket.nonce)?;
    if parse_id(&ticket.vault)? != g.scope.vault {
        return Err(Error::Denied);
    }
    Ok(())
}

// Enregistré avant le premier envoi. Seule la tête épinglée séparément
// après l’accusé fait foi pour la confirmation de cette proposition.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Proposal {
    vault: Id,
    head: Head,
    at: u64,
}

pub(super) fn original_vault(
    account: Id,
    device: &Device,
    backend: &dyn Backend,
) -> Result<Option<Id>> {
    let key = digest("proposal", &(parse_id(PROJECT)?, account, &device.public))?;
    let slot = format!("device.proposal.v1.{}", HEXLOWER.encode(&key));
    backend
        .read(&slot)
        .map_err(|_| Error::Keychain)?
        .map(|raw| {
            serde_json::from_slice::<Proposal>(&raw)
                .map(|p| p.vault)
                .map_err(|_| Error::Storage)
        })
        .transpose()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::cloud) enum Bootstrap {
    Skipped,
    Confirmed,
    AlreadyConfirmed,
}

fn registry(dir: &Path, scope: Scope, device: &Device) -> Result<LocalRegistry> {
    let key = digest("root", &(scope, &device.public))?;
    Ok(LocalRegistry(dir.join(format!(
        "device-root-{}.json",
        HEXLOWER.encode(&key)
    ))))
}

#[derive(Serialize)]
struct Root<'a> {
    entry: &'a Entry,
    distribution: &'a Batch,
}

#[derive(Serialize)]
struct Proof<'a> {
    op: &'static str,
    vault: String,
    actor: String,
    nonce: String,
    head: Head,
    data: Root<'a>,
    signature: Vec<u8>,
}

fn prepare_proof(
    client: &Client<'_>,
    session: &str,
    ticket: Ticket,
    previous: Option<Head>,
) -> Result<(Head, Vec<u8>)> {
    parse_id(&ticket.nonce)?;
    let scope = client.scope;
    // Persister le lot auto-chiffré AVANT envoi. Un accusé perdu ne doit
    // jamais conduire à signer une seconde racine avec une autre clé.
    if previous.is_none() && client.registry.read()?.is_none() {
        let (entry, batch) = client.draft_root("Premier ordinateur", ticket.at)?;
        client
            .registry
            .append(scope, entry, Some(batch), ticket.at)?;
    }
    let journal = client.registry.read()?.ok_or(Error::Storage)?;
    let state = journal.verify(scope, previous.unwrap_or_default(), ticket.at)?;
    if state.head.number != 1 {
        return Err(Error::Stale);
    }
    // Vérifier également l’ouverture de l’enveloppe avant toute attribution.
    drop(client.open_current(&journal, &state)?);
    let mut proof = Proof {
        op: "bootstrap",
        vault: ticket.vault,
        actor: uuid(client.device.public.id),
        nonce: ticket.nonce,
        head: Head::default(),
        data: Root {
            entry: &journal.entries[0],
            distribution: &journal.envelopes,
        },
        signature: Vec::new(),
    };
    proof.signature = client.device.keys.sign(
        "transport",
        &(
            "POST",
            "/clave-gateway",
            scope,
            session,
            &proof.actor,
            &proof.nonce,
            proof.head,
            proof.op,
            &proof.data,
        ),
    )?;
    Ok((
        state.head,
        serde_json::to_vec(&proof).map_err(|_| Error::Invalid)?,
    ))
}

// Une erreur de transport transitoire autorise une nouvelle tentative avec
// un défi frais. Un refus définitif attend une nouvelle connexion Auth.
pub(in crate::cloud) fn bootstrap(
    dir: &Path,
    backend: &impl Backend,
    email: &str,
    account: &str,
    session: &str,
    mut send: impl FnMut(Vec<u8>) -> std::result::Result<Secret, bool>,
) -> std::result::Result<Bootstrap, bool> {
    let account_id = parse_id(account).map_err(|_| false)?;
    parse_id(session).map_err(|_| false)?;
    if !dir.join("device-v1.json").try_exists().map_err(|_| false)? {
        return Ok(Bootstrap::Skipped);
    }
    let (device, backend) = Device::open(dir, backend, || true, false).map_err(|_| false)?;
    let hash = commitment(&device).map_err(|_| false)?;
    let registered = |name: &str| -> std::result::Result<bool, bool> {
        let slot = signup_slot(&hash, name).map_err(|_| false)?;
        Ok(backend
            .read(&slot)
            .map_err(|_| false)?
            .as_deref()
            .map(Vec::as_slice)
            == Some(hash.as_bytes()))
    };
    if !registered(email)? && !registered(account)? {
        return Ok(Bootstrap::Skipped);
    }
    let account = account_id;
    let project = parse_id(PROJECT).map_err(|_| false)?;
    let key = digest("proposal", &(project, account, &device.public)).map_err(|_| false)?;
    let slot = format!("device.proposal.v1.{}", HEXLOWER.encode(&key));
    let previous = backend
        .read(&slot)
        .map_err(|_| false)?
        .map(|bytes| serde_json::from_slice::<Proposal>(&bytes))
        .transpose()
        .map_err(|_| false)?;
    if let Some(saved) = &previous {
        let scope = Scope {
            project,
            account,
            vault: saved.vault,
        };
        let registry = registry(dir, scope, &device).map_err(|_| false)?;
        let client = Client {
            device: &device,
            scope,
            pins: backend,
            registry: &registry,
        };
        let journal = registry.read().map_err(|_| false)?.ok_or(false)?;
        // Vérifier la proposition à l’heure du premier défi. Le nouveau
        // ticket impose ensuite l’heure du serveur avant toute nouvelle preuve.
        let state = journal
            .verify(scope, saved.head, saved.at)
            .map_err(|_| false)?;
        if saved.head.number != 1 || state.head != saved.head {
            return Err(false);
        }
        if let Some(pin) = client.pin().map_err(|_| false)? {
            // Après Request ou Grant, le témoin courant peut avoir avancé.
            // Le chargement du registre vérifie la chaîne avant toute lecture.
            return (pin == saved.head || pin.number > saved.head.number)
                .then_some(Bootstrap::AlreadyConfirmed)
                .ok_or(false);
        }
    }
    let request = Begin {
        op: "bootstrapChallenge",
        commitment: &hash,
    };
    let bytes = send(serde_json::to_vec(&request).map_err(|_| false)?)?;
    let ticket: Ticket = serde_json::from_slice(&bytes).map_err(|_| false)?;
    let scope = Scope {
        project,
        account,
        vault: parse_id(&ticket.vault).map_err(|_| false)?,
    };
    if previous.as_ref().is_some_and(|p| p.vault != scope.vault) {
        return Err(false);
    }
    let registry = registry(dir, scope, &device).map_err(|_| false)?;
    let client = Client {
        device: &device,
        scope,
        pins: backend,
        registry: &registry,
    };
    if client.pin().map_err(|_| false)?.is_some() {
        // Une tête inconnue de la proposition ne prouve aucun succès.
        return Err(false);
    }
    let at = ticket.at;
    let (expected, proof) =
        prepare_proof(&client, session, ticket, previous.as_ref().map(|p| p.head))
            .map_err(|_| false)?;
    if previous.is_none() {
        let bytes = serde_json::to_vec(&Proposal {
            vault: scope.vault,
            head: expected,
            at,
        })
        .map_err(|_| false)?;
        backend.write(&slot, &bytes).map_err(|_| false)?;
        if backend.read(&slot).map_err(|_| false)?.as_deref() != Some(&bytes) {
            return Err(false);
        }
    }
    let response = send(proof)?;
    let accepted: Head = serde_json::from_slice(&response).map_err(|_| false)?;
    if accepted != expected {
        return Err(false);
    }
    client.remember(accepted).map_err(|_| false)?;
    Ok(Bootstrap::Confirmed)
}
