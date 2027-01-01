use super::*;
use Field::*;

mod automatic;
mod persistence;

// Toutes les assertions sur des contenus sont booléennes. En cas d’échec
// le banc affiche le chemin technique ou un numéro de version, jamais la valeur.
fn fixture() -> PasswordEntry {
    PasswordEntry {
        lineage: super::super::PasswordStore::new_lineage(),
        plateforme: "portail".into(),
        email: "u@example.invalid".into(),
        mdp: "sentinelle-a".into(),
        site: "https://a.invalid".into(),
        notes: "sentinelle-b".into(),
        totp_secret: "sentinelle-c".into(),
        icon_url: String::new(),
        favorite: false,
        created_at: 5,
        updated_at: 6,
        last_accessed: 0,
        tags: vec!["alpha".into(), "beta".into()],
    }
}

fn catalog() -> BTreeMap<String, u64> {
    BTreeMap::from([("alpha".into(), 1), ("beta".into(), 2), ("gamma".into(), 3)])
}

fn fork(source: &Replica, actor: Actor) -> Replica {
    Replica::replay(actor, source.log.values().rev().cloned()).unwrap()
}

fn pair() -> (Replica, Replica, Object) {
    let (object, fields) = project(&fixture(), 1, &catalog()).unwrap();
    let mut a = Replica::new(1);
    a.create(&object, fields).unwrap();
    let b = fork(&a, 2);
    (a, b, object)
}

fn patch<const N: usize>(values: [(Field, Value); N]) -> Patch {
    values
        .into_iter()
        .map(|(field, value)| (field, Some(value)))
        .collect()
}

fn exchange(a: &mut Replica, b: &mut Replica) {
    let left = a.log.clone();
    for op in b.log.values().rev() {
        a.receive(op.clone()).unwrap();
    }
    for op in left.into_values() {
        b.receive(op).unwrap();
    }
    assert!(a.pending.is_empty() && b.pending.is_empty());
    assert!(a.heads == b.heads && a.clock == b.clock && a.log == b.log);
}

fn check(replica: &Replica, object: &Object, field: Field, expected: Option<Value>) {
    assert!(
        replica.read(object, field) == Ok(expected.as_ref()),
        "champ {field:?}"
    );
}

#[test]
fn every_native_field_is_independent_and_tags_have_no_position() {
    let entry = fixture();
    let (id, fields) = project(&entry, 1, &catalog()).unwrap();
    let mut changed = entry.clone();
    changed.tags.reverse();
    let (_, after) = project(&changed, 1, &catalog()).unwrap();
    assert!(diff(&fields, &after).is_empty());
    changed.plateforme.push('x');
    changed.email.push('x');
    changed.mdp.push('x');
    changed.site.push('x');
    changed.notes.clear();
    changed.totp_secret.clear();
    changed.icon_url.push('x');
    changed.favorite = true;
    changed.created_at += 1;
    changed.updated_at += 1;
    changed.last_accessed += 1;
    changed.tags = vec!["beta".into(), "gamma".into()];
    let (next_id, after) = project(&changed, 2, &catalog()).unwrap();
    assert!(id == next_id);
    let delta = diff(&fields, &after);
    assert_eq!(
        delta.keys().copied().collect::<BTreeSet<_>>(),
        BTreeSet::from([
            Title,
            Login,
            Password,
            Site,
            Notes,
            Totp,
            Icon,
            Favorite,
            Category,
            Created,
            Updated,
            Accessed,
            Tag(1),
            Tag(3),
        ])
    );
    let mut a = Replica::new(1);
    let initial = a.create(&id, fields).unwrap();
    let op = a.edit(&id, delta).unwrap();
    for &field in &op.changed {
        let expected = if matches!(field, Tag(3)) {
            Heads::new()
        } else {
            Heads::from([initial.version])
        };
        // Le groupe site/icône porte une garde pour l’absence initiale d’icône.
        assert_eq!(a.previous(op.version, field), expected);
        assert!(a.read(&id, field) == Ok(after.get(&field)));
    }
    assert!(a.create(&id, after).is_err());
    changed.lineage.clear();
    assert!(project(&changed, 2, &catalog()).is_err());
}

#[test]
fn different_entries_and_independent_deletions() {
    let (mut a, _, first) = pair();
    let (second, fields) = project(&fixture(), 1, &catalog()).unwrap();
    let (third, other) = project(&fixture(), 2, &catalog()).unwrap();
    a.create(&second, fields).unwrap();
    a.create(&third, other).unwrap();
    let mut b = fork(&a, 2);
    a.edit(&first, patch([(Title, text("a"))])).unwrap();
    b.edit(&second, patch([(Title, text("b"))])).unwrap();
    exchange(&mut a, &mut b);
    check(&a, &first, Title, Some(text("a")));
    check(&a, &second, Title, Some(text("b")));
    a.delete(&first).unwrap();
    b.delete(&second).unwrap();
    exchange(&mut a, &mut b);
    check(&b, &first, Title, None);
    check(&a, &second, Title, None);
    check(&b, &third, Title, Some(text(&fixture().plateforme)));
    assert!(a.edit(&first, patch([(Title, text("c"))])).is_err());
}

#[test]
fn password_and_login_merge_without_touching_other_fields() {
    let original = fixture();
    let (id, base) = project(&original, 1, &catalog()).unwrap();
    let mut a = Replica::new(1);
    a.create(&id, base.clone()).unwrap();
    let mut b = fork(&a, 2);
    let mut left = original.clone();
    left.mdp.push('a');
    let mut right = original.clone();
    right.email.push('b');
    let op = a
        .edit(&id, diff(&base, &project(&left, 1, &catalog()).unwrap().1))
        .unwrap();
    assert_eq!(op.changed, BTreeSet::from([Password]));
    assert_eq!(op.writes.len(), 2);
    b.edit(&id, diff(&base, &project(&right, 1, &catalog()).unwrap().1))
        .unwrap();
    exchange(&mut a, &mut b);
    for (field, value) in base {
        let expected = match field {
            Password => text(&left.mdp),
            Login => text(&right.email),
            _ => value,
        };
        check(&a, &id, field, Some(expected));
    }
}

#[test]
fn four_changes_and_clock_skew_do_not_create_a_record_conflict() {
    let (mut a, mut b, id) = pair();
    a.edit(
        &id,
        patch([
            (Title, text("a")),
            (Login, text("b")),
            (Updated, Value::Number(12)),
        ]),
    )
    .unwrap();
    b.edit(
        &id,
        patch([
            (Notes, text("c")),
            (Site, text("d")),
            (Updated, Value::Number(3)),
        ]),
    )
    .unwrap();
    exchange(&mut a, &mut b);
    for (field, value) in [(Title, "a"), (Login, "b"), (Notes, "c"), (Site, "d")] {
        check(&a, &id, field, Some(text(value)));
    }
    check(&a, &id, Updated, Some(Value::Number(12)));
    check(&a, &id, Totp, Some(text(&fixture().totp_secret)));
}

#[test]
fn only_password_conflicts_and_resolutions_are_causal() {
    let (mut a, mut b, id) = pair();
    let base = a.versions(&id, Password);
    let left = a
        .edit(&id, patch([(Password, text("a")), (Notes, text("b"))]))
        .unwrap();
    let right = b
        .edit(&id, patch([(Password, text("c")), (Login, text("d"))]))
        .unwrap();
    exchange(&mut a, &mut b);
    let heads = a.versions(&id, Password);
    assert_eq!(heads, Heads::from([left.version, right.version]));
    assert!(a.read(&id, Password) == Err(Error::Conflict));
    check(&a, &id, Login, Some(text("d")));
    check(&a, &id, Notes, Some(text("b")));
    assert!(a.edit(&id, patch([(Password, text("e"))])).is_err());
    assert!(a.delete(&id).is_err());
    a.edit(&id, patch([(Favorite, Value::Flag(true))])).unwrap();
    let mut reopened = fork(&a, 1);
    assert_eq!(reopened.versions(&id, Password), heads);
    for op in [&left, &right] {
        assert_eq!(reopened.previous(op.version, Password), base);
        assert!(reopened.log[&op.version].writes[&Password] == op.writes[&Password]);
    }
    let choice = reopened
        .resolve(&id, Password, &heads, right.version)
        .unwrap();
    assert_eq!(reopened.previous(choice.version, Password), heads);
    b.resolve(&id, Password, &heads, left.version).unwrap();
    exchange(&mut reopened, &mut b);
    assert!(b.read(&id, Password) == Err(Error::Conflict));
    assert!(matches!(
        b.resolve(&id, Password, &heads, left.version),
        Err(Error::Stale)
    ));
    b.resolve(&id, Password, &b.versions(&id, Password), choice.version)
        .unwrap();
    exchange(&mut reopened, &mut b);
    check(&b, &id, Password, Some(text("c")));
    check(&b, &id, Favorite, Some(Value::Flag(true)));
    assert!(b.log[&left.version].writes[&Password] == Some(text("a")));
}

#[test]
fn multiple_conflicts_with_a_third_branch_and_identical_values() {
    let (mut a, mut b, id) = pair();
    let mut c = fork(&a, 3);
    for (replica, value) in [(&mut a, "1"), (&mut b, "2"), (&mut c, "3")] {
        replica
            .edit(
                &id,
                patch([
                    (Password, text(value)),
                    (Totp, text(value)),
                    (Title, text("commun")),
                ]),
            )
            .unwrap();
    }
    exchange(&mut a, &mut b);
    let stale = a.versions(&id, Totp);
    exchange(&mut a, &mut c);
    assert!(matches!(
        a.resolve(&id, Totp, &stale, Version(2, 1)),
        Err(Error::Stale)
    ));
    assert_eq!(a.versions(&id, Password).len(), 3);
    a.resolve(&id, Password, &a.versions(&id, Password), Version(3, 1))
        .unwrap();
    exchange(&mut a, &mut b);
    check(&a, &id, Password, Some(text("3")));
    check(&b, &id, Title, Some(text("commun")));
    assert!(b.read(&id, Totp) == Err(Error::Conflict));
    assert_eq!(b.versions(&id, Totp).len(), 3);
}

#[test]
fn property_removal_is_distinct_from_absence_and_can_be_selected() {
    let (mut a, mut b, id) = pair();
    let deletion = a.edit(&id, Patch::from([(Notes, None)])).unwrap();
    let edit = b
        .edit(&id, patch([(Notes, text("b")), (Login, text("c"))]))
        .unwrap();
    exchange(&mut a, &mut b);
    assert!(a.read(&id, Notes) == Err(Error::Conflict));
    assert!(a.log[&deletion.version].writes[&Notes].is_none());
    assert!(a.log[&edit.version].writes[&Notes] == Some(text("b")));
    a.resolve(&id, Notes, &a.versions(&id, Notes), deletion.version)
        .unwrap();
    exchange(&mut a, &mut b);
    check(&b, &id, Notes, None);
    check(&b, &id, Login, Some(text("c")));
    b.edit(&id, patch([(Notes, text("nouvelle"))])).unwrap();
    exchange(&mut a, &mut b);
    check(&a, &id, Notes, Some(text("nouvelle")));
}

#[test]
fn deleted_entry_remains_recoverable_with_all_edits() {
    let (mut a, mut b, id) = pair();
    let edit = a
        .edit(&id, patch([(Notes, text("a")), (Password, text("b"))]))
        .unwrap();
    let removed = b.delete(&id).unwrap();
    exchange(&mut a, &mut b);
    let heads = b.versions(&id, Present);
    assert!(b.read(&id, Present) == Err(Error::Conflict));
    assert!(b.log[&removed.version].writes[&Present].is_none());
    assert!(b.edit(&id, patch([(Title, text("autre"))])).is_err());
    b.resolve(&id, Present, &heads, edit.version).unwrap();
    exchange(&mut a, &mut b);
    check(&a, &id, Notes, Some(text("a")));
    check(&a, &id, Password, Some(text("b")));
    a.receive(removed).unwrap();
    check(&a, &id, Login, Some(text(&fixture().email)));
}

#[test]
fn replay_gaps_and_causally_later_changes() {
    let (mut a, mut b, id) = pair();
    let x = a.edit(&id, patch([(Password, text("x"))])).unwrap();
    b.receive(x.clone()).unwrap();
    let y = b.edit(&id, patch([(Password, text("y"))])).unwrap();
    let z = b.edit(&id, patch([(Password, text("z"))])).unwrap();
    let mut c = Replica::replay(3, [z.clone(), y.clone(), z.clone()]).unwrap();
    assert_eq!(c.pending.len(), 2);
    c = fork(&c, 3);
    c.receive(x.clone()).unwrap();
    assert_eq!(c.pending.len(), 3);
    c.receive(a.log[&Version(1, 1)].clone()).unwrap();
    assert!(c.pending.is_empty());
    for op in [x, z.clone(), y.clone()] {
        c.receive(op).unwrap();
    }
    assert_eq!(c.log.len(), 4);
    assert_eq!(c.previous(z.version, Password), Heads::from([y.version]));
    let mut forged = z;
    forged.writes.insert(Password, Some(text("autre")));
    assert_eq!(c.receive(forged), Err(Error::ReusedVersion));
    exchange(&mut a, &mut c);
    check(&a, &id, Password, Some(text("z")));
    assert_eq!(a.versions(&id, Password).len(), 1);
}

#[test]
fn nested_custom_fields_merge_and_survive_a_parent_removal() {
    let (mut a, mut b, id) = pair();
    a.add_custom(&id, 10, "premier", "x").unwrap();
    b.add_custom(&id, 20, "second", "y").unwrap();
    exchange(&mut a, &mut b);
    check(&a, &id, Content(10), Some(text("x")));
    check(&b, &id, Content(20), Some(text("y")));
    a.edit(&id, patch([(Key(10), text("renommé"))])).unwrap();
    b.edit(
        &id,
        patch([(Private(10), Value::Flag(true)), (Content(10), text("z"))]),
    )
    .unwrap();
    exchange(&mut a, &mut b);
    check(&a, &id, Key(10), Some(text("renommé")));
    check(&a, &id, Content(10), Some(text("z")));
    check(&b, &id, Private(10), Some(Value::Flag(true)));
    a.edit(&id, Patch::from([(Custom(10), None)])).unwrap();
    let edit = b.edit(&id, patch([(Content(10), text("suite"))])).unwrap();
    exchange(&mut a, &mut b);
    assert!(a.read(&id, Custom(10)) == Err(Error::Conflict));
    check(&b, &id, Content(20), Some(text("y")));
    a.resolve(&id, Custom(10), &a.versions(&id, Custom(10)), edit.version)
        .unwrap();
    exchange(&mut a, &mut b);
    check(&a, &id, Content(10), Some(text("suite")));
    b.edit(&id, Patch::from([(Custom(20), None)])).unwrap();
    exchange(&mut a, &mut b);
    check(&a, &id, Content(20), None);
    assert!(a.add_custom(&id, 20, "second", "y").is_err());
}

#[test]
fn simultaneous_custom_keys_and_identifiers_require_a_decision() {
    let (mut a, mut b, id) = pair();
    a.add_custom(&id, 1, "clé", "x").unwrap();
    b.add_custom(&id, 2, " CLÉ ", "y").unwrap();
    exchange(&mut a, &mut b);
    assert_eq!(a.check_collection(&id), Err(Error::DuplicateKey));
    check(&a, &id, Content(1), Some(text("x")));
    check(&a, &id, Content(2), Some(text("y")));
    a.edit(&id, patch([(Key(2), text("distinct"))])).unwrap();
    exchange(&mut a, &mut b);
    b.check_collection(&id).unwrap();
    let one = a.add_custom(&id, 3, "nom", "a").unwrap();
    let two = b.add_custom(&id, 3, "autre", "b").unwrap();
    exchange(&mut a, &mut b);
    assert!(a.read(&id, Custom(3)) == Err(Error::Conflict));
    a.resolve(&id, Custom(3), &a.versions(&id, Custom(3)), one.version)
        .unwrap();
    exchange(&mut a, &mut b);
    check(&b, &id, Key(3), Some(text("nom")));
    check(&b, &id, Content(3), Some(text("a")));
    assert!(a.log[&two.version].writes[&Content(3)] == Some(text("b")));
}

#[test]
fn site_and_icon_do_not_form_a_hybrid() {
    let (mut a, mut b, id) = pair();
    let left = a.edit(&id, patch([(Site, text("nouveau"))])).unwrap();
    assert_eq!(left.changed, BTreeSet::from([Site]));
    b.edit(
        &id,
        patch([(Icon, text("ancienne")), (Title, text("autre"))]),
    )
    .unwrap();
    exchange(&mut a, &mut b);
    assert!(a.read(&id, Site) == Err(Error::Conflict));
    assert!(b.read(&id, Icon) == Err(Error::Conflict));
    b.resolve(&id, Icon, &b.versions(&id, Icon), left.version)
        .unwrap();
    exchange(&mut a, &mut b);
    check(&a, &id, Site, Some(text("nouveau")));
    check(&a, &id, Icon, None);
    check(&a, &id, Title, Some(text("autre")));
}

#[test]
fn catalog_rename_color_movement_and_links_are_independent() {
    let (mut a, _, id) = pair();
    let tag = Object::Tag(1);
    let category = Object::Category(2);
    a.create(&tag, Fields::from([(Name, text("alpha"))]))
        .unwrap();
    a.create(&category, Fields::from([(Name, text("espace"))]))
        .unwrap();
    let mut b = fork(&a, 2);
    a.edit(&tag, patch([(Name, text("renommée"))])).unwrap();
    a.edit(&category, patch([(Name, text("nouveau"))])).unwrap();
    a.edit(&id, Patch::from([(Tag(2), None)])).unwrap();
    b.edit(&tag, patch([(Color, Value::Color(TagColor::Blue))]))
        .unwrap();
    b.edit(
        &id,
        patch([(Category, Value::Number(2)), (Tag(3), Value::Flag(true))]),
    )
    .unwrap();
    exchange(&mut a, &mut b);
    check(&a, &id, Tag(1), Some(Value::Flag(true)));
    check(&a, &id, Tag(2), None);
    check(&a, &id, Tag(3), Some(Value::Flag(true)));
    check(&b, &id, Category, Some(Value::Number(2)));
    check(&b, &category, Name, Some(text("nouveau")));
    check(&a, &tag, Color, Some(Value::Color(TagColor::Blue)));
    check(&a, &tag, Name, Some(text("renommée")));
    a.edit(&tag, patch([(Name, text("a"))])).unwrap();
    b.edit(&tag, patch([(Name, text("b"))])).unwrap();
    exchange(&mut a, &mut b);
    assert!(a.read(&tag, Name) == Err(Error::Conflict));
    check(&a, &tag, Color, Some(Value::Color(TagColor::Blue)));
    check(&a, &id, Tag(1), Some(Value::Flag(true)));
}

#[test]
fn merging_more_than_twelve_links_never_discards_one() {
    let (mut a, mut b, id) = pair();
    for i in 3..=13 {
        let replica = if i % 2 == 0 { &mut a } else { &mut b };
        replica
            .edit(&id, patch([(Tag(i), Value::Flag(true))]))
            .unwrap();
    }
    exchange(&mut a, &mut b);
    assert_eq!(a.check_collection(&id), Err(Error::TooManyTags));
    for i in 1..=13 {
        check(&a, &id, Tag(i), Some(Value::Flag(true)));
    }
    b.edit(&id, Patch::from([(Tag(9), None)])).unwrap();
    exchange(&mut a, &mut b);
    a.check_collection(&id).unwrap();
}

#[test]
fn two_local_vaults_reopen_and_merge_their_actual_deltas() {
    use super::super::PasswordStore;
    let dir_a = tempfile::tempdir().unwrap();
    let dir_b = tempfile::tempdir().unwrap();
    let store = |d: &tempfile::TempDir| {
        let p = d.path();
        PasswordStore::new(p.join("data"), p.join("key"), p.join("auth"))
    };
    let mut left = store(&dir_a);
    let mut right = store(&dir_b);
    left.setup_master_password("maître fictif a".into())
        .unwrap();
    let kit = right
        .setup_master_password("maître fictif b".into())
        .unwrap();
    left.add_password("C".into(), fixture()).unwrap();
    let backup = left.export_backup("copie fictive externe".into()).unwrap();
    right.import_backup("copie fictive externe".into(), backup).unwrap();
    right
        .change_master_password("maître fictif b".into(), "maître fictif c".into(), &kit)
        .unwrap();
    right.unlock("maître fictif c".into()).unwrap();
    let load = |s: &PasswordStore| s.load().unwrap()["C"][0].clone();
    let base = load(&left);
    assert!(base == load(&right));
    let (id, fields) = project(&base, 1, &catalog()).unwrap();
    let mut a = Replica::new(1);
    a.create(&id, fields.clone()).unwrap();
    let mut b = fork(&a, 2);
    let mut x = base.clone();
    let mut y = base.clone();
    x.mdp.push('x');
    y.email.push('y');
    left.update_password("C".into(), 0, x.clone()).unwrap();
    right.update_password("C".into(), 0, y.clone()).unwrap();
    left.lock();
    right.lock();
    drop((left, right));
    for (replica, dir, master) in [
        (&mut a, &dir_a, "maître fictif a"),
        (&mut b, &dir_b, "maître fictif c"),
    ] {
        let mut reopened = store(dir);
        reopened.unlock(master.into()).unwrap();
        let (actual, after) = project(&load(&reopened), 1, &catalog()).unwrap();
        assert!(actual == id);
        replica.edit(&id, diff(&fields, &after)).unwrap();
    }
    exchange(&mut a, &mut b);
    check(&a, &id, Password, Some(text(&x.mdp)));
    check(&b, &id, Login, Some(text(&y.email)));
    check(&a, &id, Notes, Some(text(&base.notes)));
    check(&b, &id, Totp, Some(text(&base.totp_secret)));
}

#[test]
fn service_requires_a_common_identity_and_preserves_each_conflicting_value() {
    let base = fixture();
    let mut stored = base.clone();
    stored.mdp.push('1');
    stored.notes.clear();
    let mut draft = base.clone();
    draft.mdp.push('2');
    draft.tags.push("gamma".into());
    assert!(matches!(
        EntryMerge::prepare(&base, Change::Edit(&stored), Change::Edit(&fixture())),
        Err(Error::Invalid)
    ));
    for (choice, expected) in [(Version(1, 2), &stored.mdp), (Version(2, 1), &draft.mdp)] {
        let mut merge =
            EntryMerge::prepare(&base, Change::Edit(&stored), Change::Edit(&draft)).unwrap();
        assert!(matches!(merge.result(), Err(Error::Conflict)));
        let versions = merge.versions(Password);
        assert_eq!(versions.len(), 2);
        merge.resolve(Password, &versions, choice).unwrap();
        assert_eq!(
            merge.resolve(Password, &versions, choice),
            Err(Error::Stale)
        );
        let row = merge.result().unwrap().unwrap();
        assert!(row.mdp == *expected && row.notes.is_empty());
        assert!(row.tags == draft.tags && row.lineage == base.lineage);
    }
}

#[test]
fn service_distinguishes_deletion_from_edition_without_losing_links() {
    let base = fixture();
    let mut edited = base.clone();
    edited.tags.remove(0);
    let mut merge = EntryMerge::prepare(&base, Change::Delete, Change::Edit(&edited)).unwrap();
    assert!(matches!(merge.result(), Err(Error::Conflict)));
    merge
        .resolve(Present, &merge.versions(Present), Version(2, 1))
        .unwrap();
    assert!(merge.result().unwrap().unwrap() == edited);
    for peer in [Change::Delete, Change::Edit(&base)] {
        assert!(EntryMerge::prepare(&base, Change::Delete, peer)
            .unwrap()
            .result()
            .unwrap()
            .is_none());
    }
    let mut left = base.clone();
    left.tags = (0..12).map(|i| format!("lien-{i}")).collect();
    let mut right = base.clone();
    right.tags.push("autre".into());
    let merge = EntryMerge::prepare(&base, Change::Edit(&left), Change::Edit(&right)).unwrap();
    assert!(matches!(merge.result(), Err(Error::TooManyTags)));
}

#[test]
fn technical_diagnostics_exclude_values_and_user_keys() {
    let (mut a, mut b, id) = pair();
    let entry = fixture();
    let custom = a
        .add_custom(&id, 42, "sentinelle-d", "sentinelle-e")
        .unwrap();
    a.edit(&id, patch([(Notes, text("sentinelle-f"))])).unwrap();
    b.edit(&id, Patch::from([(Notes, None)])).unwrap();
    exchange(&mut a, &mut b);
    let error = a.read(&id, Notes).err().unwrap();
    let diagnostics = format!("{:?} {:?} {error:?}", custom.version, custom.changed);
    for secret in [
        entry.mdp,
        entry.notes,
        entry.totp_secret,
        entry.email,
        entry.site,
        entry.plateforme,
        "sentinelle-d".into(),
        "sentinelle-e".into(),
        "sentinelle-f".into(),
    ] {
        assert!(!diagnostics.contains(&secret));
    }
    let source = concat!(
        include_str!("../offline.rs"),
        include_str!("entry.rs"),
        include_str!("../edit.rs")
    );
    for forbidden in [
        "print!",
        "println!",
        "dbg!",
        "tracing::",
        "log::",
        "Serialize",
        "std::fs",
        "reqwest",
    ] {
        assert!(!source.contains(forbidden));
    }
}
