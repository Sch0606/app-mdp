//! Adaptation du moteur aux fiches d’un même espace. Les numéros des deux
//! branches et des liens ne valent que pour cette comparaison en mémoire.
use super::*;

pub(crate) enum Change<'a> {
    Edit(&'a PasswordEntry),
    Delete,
}

pub(crate) struct EntryMerge {
    replica: Replica,
    object: Object,
    tags: Vec<String>,
}

const CURRENT: Actor = 1;
const DRAFT: Actor = 2;

impl EntryMerge {
    pub(crate) fn prepare(
        base: &PasswordEntry,
        current: Change<'_>,
        draft: Change<'_>,
    ) -> Result<Self> {
        // L’ordre des liens de la fiche en place est conservé. Un même nom
        // désigne le même lien dans les trois projections de cette édition.
        let mut tags = Vec::new();
        let mut catalog = BTreeMap::new();
        for change in [&current, &draft, &Change::Edit(base)] {
            if let Change::Edit(row) = change {
                if row.lineage != base.lineage || row.tags.len() > MAX_TAGS {
                    return Err(Error::Invalid);
                }
                for tag in &row.tags {
                    if !catalog.contains_key(tag) {
                        catalog.insert(tag.clone(), tags.len() as u64);
                        tags.push(tag.clone());
                    }
                }
            }
        }
        let (object, initial) = project(base, 0, &catalog)?;
        let mut replica = Replica::new(CURRENT);
        let origin = replica.create(&object, initial.clone())?;
        let mut peer = Replica::replay(DRAFT, [origin])?;
        for (branch, change) in [(&mut replica, current), (&mut peer, draft)] {
            match change {
                Change::Delete => {
                    branch.delete(&object)?;
                }
                Change::Edit(row) => {
                    let patch = diff(&initial, &project(row, 0, &catalog)?.1);
                    if !patch.is_empty() {
                        branch.edit(&object, patch)?;
                    }
                }
            }
        }
        for op in peer.log.into_values() {
            replica.receive(op)?;
        }
        Ok(Self {
            replica,
            object,
            tags,
        })
    }

    // Les choix ne sont valides que dans cette instance. Aucune valeur n’est
    // copiée dans un diagnostic ou un objet destiné à la vue.
    pub(crate) fn versions(&self, field: Field) -> Heads {
        self.replica.versions(&self.object, field)
    }

    pub(crate) fn has_conflict(&self, field: Field) -> bool {
        matches!(self.replica.raw(&self.object, field), Err(Error::Conflict))
    }

    pub(crate) fn choose(&mut self, field: Field, draft: bool) -> Result<()> {
        let actor = if draft { DRAFT } else { CURRENT };
        let versions = self.versions(field);
        let choice = versions.iter().find(|v| v.0 == actor).ok_or(Error::Stale)?;
        self.resolve(field, &versions, *choice)
    }

    pub(crate) fn resolve(
        &mut self,
        field: Field,
        expected: &Heads,
        choice: Version,
    ) -> Result<()> {
        self.replica
            .resolve(&self.object, field, expected, choice)?;
        Ok(())
    }

    pub(crate) fn result(&self) -> Result<Option<PasswordEntry>> {
        use Field::*;
        let Object::Entry(id) = &self.object else {
            return Err(Error::Invalid);
        };
        let read = |field| self.replica.read(&self.object, field);
        if read(Present)?.is_none() {
            return Ok(None);
        }
        self.replica.check_collection(&self.object)?;
        // Valider l’ensemble avant de copier le moindre secret hors des
        // tampons effaçables du moteur.
        let string = |field| match read(field)? {
            Some(Value::Text(s)) => Ok(s.as_str()),
            None if matches!(field, Password | Site | Icon | Notes | Totp) => Ok(""),
            _ => Err(Error::Invalid),
        };
        let number = |field| match read(field)? {
            Some(Value::Number(n)) => Ok(*n),
            _ => Err(Error::Invalid),
        };
        let mut tags = Vec::new();
        for (i, label) in self.tags.iter().enumerate() {
            if read(Tag(i as u64))?.is_some() {
                tags.push(label.clone());
            }
        }
        let Some(Value::Flag(favorite)) = read(Favorite)? else {
            return Err(Error::Invalid);
        };
        let (mdp, notes, totp) = (string(Password)?, string(Notes)?, string(Totp)?);
        Ok(Some(PasswordEntry {
            lineage: id.clone(),
            plateforme: string(Title)?.into(),
            email: string(Login)?.into(),
            site: string(Site)?.into(),
            icon_url: string(Icon)?.into(),
            favorite: *favorite,
            created_at: number(Created)?,
            updated_at: number(Updated)?,
            last_accessed: number(Accessed)?,
            tags,
            mdp: mdp.into(),
            notes: notes.into(),
            totp_secret: totp.into(),
        }))
    }
}
