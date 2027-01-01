//! Les modèles utilisent le champ de nom existant du registre signé (80 octets).
//! Aucun identifiant, aucune clé ni empreinte ne quitte le processus natif.
use super::{pairing, *};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Decision {
    Promouvoir,
    Retrograder,
    Revoquer,
}

#[derive(Deserialize)]
struct Activity {
    activity: Vec<(Id, u64)>,
}

// La référence n’est valable que pour cette version du registre et ce poste.
// Une modification concurrente impose une nouvelle confirmation dans le portail.
fn reference(g: &Gateway<'_>, state: &State, target: Id) -> Result<String> {
    Ok(HEXLOWER.encode(&digest(
        "portal-target",
        &(g.scope, state.head, g.device.public.id, target),
    )?))
}

pub(super) fn visible(
    g: &Gateway<'_>,
    state: &State,
    reserved: Option<Id>,
    now: u64,
) -> Result<Vec<Computer>> {
    let current = g.device.public.id;
    let mut result = list(state, current, reserved, now);
    let activity: Activity = g.signed("activity", state.head, (), None)?;
    for pc in &mut result {
        pc.derniere = activity
            .activity
            .iter()
            .find(|(id, _)| *id == pc.id)
            .map(|(_, time)| *time)
            .filter(|time| *time > 0);
        if !pc.courant && state.admin(&current).is_ok() {
            pc.cible = Some(reference(g, state, pc.id)?);
        }
    }
    Ok(result)
}

pub(super) fn apply(
    g: &Gateway<'_>,
    state: &State,
    relay: &mut pairing::Relay<'_>,
    reserved: Option<Id>,
    now: u64,
    target: &str,
    action: Decision,
) -> Result<()> {
    let current = g.device.public.id;
    state.admin(&current)?;
    for &id in state.members.keys() {
        if id == current
            || reserved == Some(id)
            || state.status(&id, now) != Status::Authorized
            || reference(g, state, id)? != target
        {
            continue;
        }
        let client = g.client();
        match action {
            Decision::Promouvoir => client.change_role(id, Role::Admin, now)?,
            Decision::Retrograder => client.change_role(id, Role::Member, now)?,
            Decision::Revoquer => {
                if let Some(slot) = reserved {
                    pairing::withdraw_before_revocation(g, state, relay, slot, id, now)?;
                }
                client.revoke(id, now)?
            }
        };
        return Ok(());
    }
    Err(Error::Stale)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Computer {
    #[serde(skip)]
    id: Id,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::cloud) cible: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    derniere: Option<u64>,
    nom: String,
    modele: Option<String>,
    // Absent quand le registre ne connaît que le système du poste d’origine.
    systeme: Option<String>,
    principal: bool,
    courant: bool,
    depuis: u64,
}

fn default_name(name: &str) -> bool {
    matches!(
        name,
        "Premier ordinateur" | "Deuxième ordinateur" | pairing::RESERVED
    )
}

// Une seule publication par place. Ne jamais remplacer un nom personnalisé.
pub(super) fn model_label(state: &State, current: Id) -> Option<String> {
    let name = &state.active(&current).ok()?.name;
    profile_label(name, std::env::consts::OS, model::local()?)
}

fn profile_label(name: &str, system: &str, model: &str) -> Option<String> {
    if !default_name(name) {
        return None;
    }
    let label = format!("{name} · {system} · {model}");
    (label.len() <= 80).then_some(label)
}

fn details(name: &str) -> Option<(&str, &str, &str)> {
    let mut fields = name.splitn(3, " · ");
    let (label, system, model) = (fields.next()?, fields.next()?, fields.next()?);
    (default_name(label)
        && matches!(system, "windows" | "macos" | "linux")
        && !model.trim().is_empty())
    .then_some((label, system, model))
}

pub(in crate::cloud::devices) fn list(
    state: &State,
    current: Id,
    reserved: Option<Id>,
    now: u64,
) -> Vec<Computer> {
    let mut computers: Vec<_> = state
        .members
        .iter()
        .filter(|(id, _)| state.status(id, now) == Status::Authorized)
        // La place préparée pour un futur ordinateur n’appartient à personne.
        .filter(|(id, _)| **id == current || Some(**id) != reserved)
        .map(|(id, member)| {
            let profile = &member.profile;
            let courant = *id == current;
            let (name, system, model) = match details(&profile.name) {
                Some((name, system, model)) => (name, Some(system), Some(model)),
                None => (
                    profile.name.as_str(),
                    (profile.name != pairing::RESERVED).then_some(profile.platform.as_str()),
                    None,
                ),
            };
            Computer {
                id: *id,
                cible: None,
                derniere: None,
                nom: name.into(),
                modele: if courant {
                    model::local().or(model)
                } else {
                    model
                }
                .map(str::to_owned),
                // Une place préparée porte le système du poste qui l’a créée.
                systeme: if courant {
                    Some(std::env::consts::OS.into())
                } else {
                    system.map(str::to_owned)
                },
                principal: profile.role == Role::Admin,
                courant,
                depuis: member.authorized.unwrap_or_default(),
            }
        })
        .collect();
    computers.sort_by_key(|c| (!c.courant, !c.principal, c.depuis));
    computers
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_generic_name_is_completed_once_within_the_registry_limit() {
        let model = "Carte mère B650 PLUS";
        let label = profile_label(pairing::RESERVED, "windows", model).unwrap();
        assert_eq!(details(&label), Some((pairing::RESERVED, "windows", model)));
        assert!(profile_label(&label, "windows", model).is_none());
        assert!(profile_label("Mon bureau", "windows", model).is_none());
        assert!(profile_label("Deuxième ordinateur", "windows", &"é".repeat(24)).is_none());
    }
}
