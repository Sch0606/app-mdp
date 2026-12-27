use super::*;

mod archive;

const MASTER: &str = "phrase de test v6";

fn store(dir: &tempfile::TempDir) -> PasswordStore {
    let path = dir.path();
    PasswordStore::new(path.join("data"), path.join("key"), path.join("auth"))
}

fn snapshot(s: &PasswordStore) -> String {
    read_bounded(&s.data_file, MAX_VAULT_BYTES).unwrap()
}

fn branch(s: &PasswordStore) -> (tempfile::TempDir, PasswordStore) {
    let dir = tempfile::tempdir().unwrap();
    let mut other = store(&dir);
    fs::copy(&s.data_file, &other.data_file).unwrap();
    other.unlock(MASTER.into()).unwrap();
    (dir, other)
}

fn fixture() -> (tempfile::TempDir, PasswordStore) {
    let dir = tempfile::tempdir().unwrap();
    let mut s = store(&dir);
    s.setup_master_password(MASTER.into()).unwrap();
    s.add_password(
        "C".into(),
        PasswordEntry {
            plateforme: "Portail".into(),
            email: "exemple@example.invalid".into(),
            mdp: "initial fictif".into(),
            notes: "texte fictif".into(),
            totp_secret: "JBSWY3DPEHPK3PXP".into(),
            tags: vec!["a".into()],
            site: "https://example.invalid".into(),
            icon_url: "icône".into(),
            ..Default::default()
        },
    )
    .unwrap();
    (dir, s)
}

fn entry(s: &PasswordStore) -> PasswordEntry {
    s.load().unwrap()["C"][0].clone()
}

fn edit(s: &PasswordStore, f: impl FnOnce(&mut PasswordEntry)) {
    let mut row = entry(s);
    f(&mut row);
    s.update_password("C".into(), 0, row).unwrap();
}

#[test]
fn independent_edits_and_causal_successor_survive_replay() {
    let (dir, a) = fixture();
    let (_d, b) = branch(&a);
    let initial = snapshot(&a);
    edit(&a, |e| {
        e.mdp = "nouveau fictif".into();
        e.notes.clear();
    });
    edit(&b, |e| {
        e.email = "autre".into();
        e.notes = "concurrent".into();
    });
    let (one, two) = (snapshot(&a), snapshot(&b));
    a.merge_snapshot(&two).unwrap();
    b.merge_snapshot(&one).unwrap();
    assert_eq!(entry(&a), entry(&b));
    assert!(
        entry(&a).notes.is_empty()
            && entry(&a).email == "autre"
            && entry(&b).mdp == "nouveau fictif"
    );
    edit(&b, |e| {
        e.mdp = "successeur".into();
        e.notes = "ressaisie".into();
    });
    drop(a);
    let mut a = store(&dir);
    a.unlock(MASTER.into()).unwrap();
    a.merge_snapshot(&snapshot(&b)).unwrap();
    let current = snapshot(&a);
    for old in [&initial, &two, &one, &two] {
        a.merge_snapshot(old).unwrap();
    }
    assert!(
        snapshot(&a) == current && entry(&a).mdp == "successeur" && entry(&a).notes == "ressaisie"
    );
}

#[test]
fn delete_restore_purge_and_double_delete() {
    let (_dir, a) = fixture();
    let (_d, b) = branch(&a);
    let (_e, c) = branch(&a);
    let initial = snapshot(&a);
    let id = entry(&a).lineage;
    a.delete_password("C".into(), 0).unwrap();
    b.delete_password("C".into(), 0).unwrap();
    edit(&c, |e| e.mdp = "autre".into());
    let deleted = snapshot(&a);
    a.merge_snapshot(&snapshot(&c)).unwrap();
    assert!(a.load().unwrap()["C"].is_empty() && a.trash().unwrap()[0].entry.lineage == id);
    a.restore_trash(0).unwrap();
    a.merge_snapshot(&snapshot(&b)).unwrap();
    assert_eq!(a.trash().unwrap().len(), 1);
    a.restore_trash(0).unwrap();
    a.merge_snapshot(&deleted).unwrap();
    assert!(entry(&a).lineage == id && entry(&a).mdp == "initial fictif");
    a.delete_password("C".into(), 0).unwrap();
    a.empty_trash().unwrap();
    for old in [initial, deleted, snapshot(&b), snapshot(&c)] {
        a.merge_snapshot(&old).unwrap();
    }
    let state = a.load_state().unwrap();
    assert!(state.categories["C"].is_empty() && state.history.is_empty() && state.trash.is_empty());
    assert!(state.causal.as_ref().unwrap().purged.contains_key(&id));
    let raw = Zeroizing::new(serde_json::to_string(&state).unwrap());
    assert!(!raw.contains("fictif") && !raw.contains("JBSW"));
}

#[test]
fn at_equal_rank_author_wins_and_wall_time_is_ignored() {
    let (_dir, a) = fixture();
    let (_d, b) = branch(&a);
    let change = |s: &PasswordStore, value: &str, date| {
        let mut state = s.load_state().unwrap();
        let e = &mut state.categories.get_mut("C").unwrap()[0];
        e.mdp = value.into();
        e.updated_at = date;
        s.save_state(&state).unwrap();
    };
    let author = |s: &PasswordStore| {
        s.load_state()
            .unwrap()
            .causal
            .as_ref()
            .unwrap()
            .author
            .clone()
    };
    let (low, high) = if author(&a) < author(&b) {
        (&a, &b)
    } else {
        (&b, &a)
    };
    change(low, "horloge en avance", u64::MAX);
    change(high, "gagnant", 1);
    let old = snapshot(low);
    low.merge_snapshot(&snapshot(high)).unwrap();
    assert!(entry(low).mdp == "gagnant");
    edit(low, |e| e.mdp = "successeur".into());
    high.merge_snapshot(&snapshot(low)).unwrap();
    high.merge_snapshot(&old).unwrap();
    assert!(entry(high).mdp == "successeur");
    let mut before = high.load_state().unwrap();
    let ledger = before.causal.as_mut().unwrap();
    ledger.clock.insert(ledger.author.clone(), u64::MAX);
    assert!(ledger.issue().is_err());
}

#[test]
fn history_and_trash_restore_keep_identity_and_archive_the_replaced_version() {
    let (dir, s) = fixture();
    let id = entry(&s).lineage;
    edit(&s, |e| e.mdp = "seconde".into());
    let older = snapshot(&s);
    s.restore_history(1).unwrap();
    let restored = s.load_state().unwrap();
    assert!(restored
        .history
        .iter()
        .any(|r| r.entry.mdp == "seconde" && r.entry.lineage == id));
    s.delete_password("C".into(), 0).unwrap();
    drop(s);
    let mut s = store(&dir);
    s.unlock(MASTER.into()).unwrap();
    assert!(s.trash().unwrap()[0].entry.lineage == id);
    s.restore_history(2).unwrap();
    assert!(s.trash().unwrap().is_empty() && entry(&s).mdp == "seconde");
    s.restore_history(1).unwrap();
    s.merge_snapshot(&older).unwrap();
    s.lock();
    s.unlock(MASTER.into()).unwrap();
    assert!(
        entry(&s).lineage == id
            && entry(&s).mdp == "initial fictif"
            && s.load().unwrap()["C"].len() == 1
    );
    assert!(s.load_state().unwrap().causal != restored.causal);
}

#[test]
fn merging_then_deleting_an_assigned_tag_does_not_republish_the_successor() {
    let (_dir, source) = fixture();
    edit(&source, |e| e.tags.push("cible".into()));
    let mut previous = source.load_state().unwrap();
    Ledger::fork(&mut previous).unwrap();
    for (name, replacement) in [("a", Some("cible".into())), ("cible", None)] {
        source.change_tag(name, replacement, None).unwrap();
        let next = source.load_state().unwrap();
        let received = Ledger::merge(&previous, &next).unwrap();
        assert!(Ledger::same_state(&received, &next).unwrap());
        assert!(Ledger::merge(&next, &received).unwrap() == next);
        previous = received;
    }
    assert!(previous.categories["C"][0].tags.is_empty());
}

#[test]
fn catalog_and_origin_guards_survive_the_merge() {
    let (_dir, a) = fixture();
    let (_d, b) = branch(&a);
    a.rename_category("C".into(), "D".into()).unwrap();
    a.change_tag("a", Some("nouveau".into()), Some(TagColor::Green))
        .unwrap();
    a.set_favorite("D".into(), 0, true).unwrap();
    let mut row = a.load().unwrap()["D"][0].clone();
    row.site = "https://autre.invalid".into();
    row.icon_url.clear();
    a.update_password("D".into(), 0, row).unwrap();
    edit(&b, |e| {
        e.mdp = "nouveau secret".into();
        e.tags.push("b".into());
        e.icon_url = "ancienne".into();
    });
    let remote = snapshot(&b);
    b.merge_snapshot(&snapshot(&a)).unwrap();
    a.merge_snapshot(&remote).unwrap();
    assert!(a.load().unwrap() == b.load().unwrap());
    let row = &a.load().unwrap()["D"][0];
    assert!(row.tags.contains(&"nouveau".into()) && row.tags.contains(&"b".into()));
    assert!(
        row.favorite
            && row.icon_url.is_empty()
            && row.site == "https://autre.invalid"
            && row.mdp == "nouveau secret"
    );
    assert!(a.load_for_autofill().unwrap()["D"][0].mdp.is_empty());
    assert_eq!(
        a.load_state().unwrap().tag_colors["nouveau"],
        TagColor::Green
    );
}

#[test]
fn concurrent_category_deletion_only_captures_observed_rows() {
    let (_dir, a) = fixture();
    let (_d, b) = branch(&a);
    a.delete_category("C".into()).unwrap();
    b.add_password(
        "C".into(),
        PasswordEntry {
            plateforme: "nouvelle".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let remote = snapshot(&b);
    b.merge_snapshot(&snapshot(&a)).unwrap();
    a.merge_snapshot(&remote).unwrap();
    let rows = a.load().unwrap();
    assert!(rows == b.load().unwrap() && !rows.contains_key("C"));
    assert_eq!(
        rows.values().flatten().next().unwrap().plateforme,
        "nouvelle"
    );
    let group = a.trash_contents().unwrap().1.pop().unwrap();
    a.restore_trash(TrashTarget::Category(group.id)).unwrap();
    b.merge_snapshot(&snapshot(&a)).unwrap();
    assert!(b.trash().unwrap().is_empty() && b.load().unwrap()["C"].len() == 1);
}

#[test]
fn permutations_of_five_complete_documents_converge_without_redating() {
    fn visit(index: usize, order: &mut [usize; 5], f: &mut impl FnMut(&[usize])) {
        if index == order.len() {
            f(order);
            return;
        }
        for i in index..order.len() {
            order.swap(i, index);
            visit(index + 1, order, f);
            order.swap(i, index);
        }
    }
    let (_d, s) = fixture();
    let base = s.load_state().unwrap();
    let mut changes = Vec::new();
    for i in 0..5 {
        let mut state = base.clone();
        Ledger::fork(&mut state).unwrap();
        let before = state.clone();
        let row = &mut state.categories.get_mut("C").unwrap()[0];
        match i {
            0 | 1 => row.mdp = format!("variante fictive {i}"),
            2 => row.email = "autre@example.invalid".into(),
            3 => row.notes.clear(),
            _ => row.notes = "concurrent".into(),
        }
        Ledger::record(&before, &mut state, None, &BTreeSet::new()).unwrap();
        changes.push(state);
    }
    let mut total = 0;
    let mut reference = None;
    visit(0, &mut [0, 1, 2, 3, 4], &mut |order| {
        let mut current = base.clone();
        for i in order {
            current = Ledger::merge(&current, &changes[*i]).unwrap();
            let raw = Zeroizing::new(serde_json::to_vec(&current).unwrap());
            current = serde_json::from_slice(&raw).unwrap();
            assert!(current == Ledger::merge(&current, &changes[*i]).unwrap());
        }
        assert!(current.categories["C"][0].notes.is_empty());
        assert!(current == *reference.get_or_insert_with(|| current.clone()));
        total += 1;
    });
    assert_eq!(total, 120);
}

#[test]
fn homonyms_and_large_link_unions_survive_replay_and_subsequent_edit() {
    let (_d, a) = fixture();
    let (_e, b) = branch(&a);
    for (s, prefix) in [(&a, "x"), (&b, "y")] {
        edit(s, |e| {
            e.tags = (0..10).map(|i| format!("{prefix}{i}")).collect();
            e.tags.push("homonyme".into());
        });
    }
    let (one, two) = (snapshot(&a), snapshot(&b));
    a.merge_snapshot(&two).unwrap();
    b.merge_snapshot(&one).unwrap();
    a.merge_snapshot(&one).unwrap();
    b.merge_snapshot(&two).unwrap();
    assert_eq!(entry(&a), entry(&b));
    assert_eq!(entry(&a).tags.len(), 22);
    edit(&a, |e| e.notes.push('a'));
    assert_eq!(entry(&a).tags.len(), 22);
    b.merge_snapshot(&snapshot(&a)).unwrap();
    assert_eq!(entry(&a), entry(&b));
}

#[test]
fn stale_writer_and_foreign_vault_cannot_overwrite_the_current_document() {
    let (_d, a) = fixture();
    let mut stale = a.load_state().unwrap();
    let (_e, foreign) = fixture();
    edit(&a, |e| e.mdp = "remplacement".into());
    let saved = snapshot(&a);
    stale.categories.get_mut("C").unwrap()[0].favorite = true;
    assert!(matches!(a.save_state(&stale), Err(StoreError::StaleEntry)));
    assert!(a.merge_snapshot(&snapshot(&foreign)).is_err());
    let old = stale.clone();
    Ledger::record(&old, &mut stale, None, &BTreeSet::new()).unwrap();
    assert!(Ledger::merge(&a.load_state().unwrap(), &stale).is_err());
    assert!(snapshot(&a) == saved);
}

#[test]
fn independent_migrations_keep_both_versions_even_after_a_purge() {
    let (_dir, first) = fixture();
    first
        .change_tag("a", Some("a".into()), Some(TagColor::Blue))
        .unwrap();
    let remote = first.load_state().unwrap();
    let id = remote.categories["C"][0].lineage.clone();
    let mut local = remote.clone();
    local.causal = None;
    local.tags.insert("a-2".into());
    local.tag_colors.insert("a".into(), TagColor::Green);
    local.categories.get_mut("C").unwrap()[0].mdp = "modification locale fictive".into();
    Ledger::initialize(&mut local).unwrap();
    let combined = Ledger::associate(&local, &remote).unwrap();
    let local_copy = &combined.categories["C (2)"][0];
    assert_ne!(local_copy.lineage, id);
    assert_eq!(local_copy.mdp, local.categories["C"][0].mdp);
    assert_eq!(local_copy.tags, ["a-3"]);
    assert_eq!(combined.tag_colors["a-3"], TagColor::Green);
    assert_eq!(combined.tag_colors["a"], TagColor::Blue);
    assert!(combined.tags.contains("a-2"));
    assert_eq!(combined.categories["C"], remote.categories["C"]);
    assert_eq!(combined.history.len(), 2);
    assert!(combined
        .history
        .iter()
        .any(|r| r.categorie == "C (2)" && r.entry.lineage == local_copy.lineage));
    assert!(Ledger::same_state(&Ledger::merge(&remote, &combined).unwrap(), &combined).unwrap());

    first.delete_password("C".into(), 0).unwrap();
    first.empty_trash().unwrap();
    let purged = first.load_state().unwrap();
    let combined = Ledger::associate(&local, &purged).unwrap();
    assert!(combined.categories["C"].is_empty());
    assert_eq!(combined.categories["C (2)"].len(), 1);
    assert_ne!(combined.categories["C (2)"][0].lineage, id);
    assert!(combined.causal.as_ref().unwrap().purged.contains_key(&id));
    assert!(Ledger::associate(&combined, &purged).is_err());
}

#[test]
fn expiration_keeps_history_and_blocks_offline_resurrection() {
    let (_d, a) = fixture();
    let (_e, b) = branch(&a);
    let id = entry(&a).lineage;
    a.delete_password("C".into(), 0).unwrap();
    let mut state = a.load_state().unwrap();
    state.trash[0].timestamp = PasswordStore::now() - PURGE_AFTER_SECONDS;
    a.save_state(&state).unwrap();
    assert!(a.trash().unwrap().is_empty());
    edit(&b, |e| e.mdp = "hors ligne".into());
    a.merge_snapshot(&snapshot(&b)).unwrap();
    assert!(a.load().unwrap()["C"].is_empty() && a.trash().unwrap().is_empty());
    a.restore_history(0).unwrap();
    assert_eq!(entry(&a).lineage, id);
}
