use super::*;

fn both_orders(a: &Replica, b: &Replica) -> Snapshot {
    let (left, right) = (Snapshot::from_replica(a), Snapshot::from_replica(b));
    let mut x = left.clone();
    let mut y = right.clone();
    x.join(&right);
    y.join(&left);
    assert!(x == y);
    let mut all = fork(a, 99);
    for op in b.log.values().rev() {
        all.receive(op.clone()).unwrap();
    }
    assert!(all.pending.is_empty() && x == Snapshot::from_replica(&all));
    // Aucune des copies complètes, y compris la branche perdante, ne peut
    // réinstaller une ancienne valeur après réduction à un seul gagnant.
    for _ in 0..8 {
        for old in [&left, &right, &x] {
            y.join(old);
            assert!(y == x);
        }
    }
    x
}

#[test]
fn unchanged_full_snapshot_and_older_passwords_cannot_revert_an_edit() {
    let (mut a, mut b, id) = pair();
    let stale = Snapshot::from_replica(&b);
    let mut old = Vec::new();
    for value in ["premier", "deuxième", "troisième"] {
        let op = a.edit(&id, patch([(Password, text(value))])).unwrap();
        b.receive(op.clone()).unwrap();
        b.receive(op).unwrap();
        let state = both_orders(&a, &b);
        state.check(&id, Password, Some(text(value)));
        old.push(state);
    }
    let mut latest = old.pop().unwrap();
    let expected = latest.clone();
    for copy in old.iter().rev().chain([&stale]) {
        latest.join(copy);
        assert!(latest == expected);
    }
    let mut returning = stale;
    returning.join(&latest);
    assert!(returning == expected);
}

#[test]
fn native_properties_are_merged_from_actual_changes_only() {
    let base = fixture();
    let (id, fields) = project(&base, 1, &catalog()).unwrap();
    let mut a = Replica::new(1);
    a.create(&id, fields.clone()).unwrap();
    let mut b = fork(&a, 2);
    let mut left = base.clone();
    left.mdp.push('a');
    left.plateforme.push('a');
    left.favorite = true;
    left.tags.remove(0);
    left.notes.clear();
    let mut right = base.clone();
    right.email.push('b');
    right.totp_secret.push('b');
    right.last_accessed = 42;
    right.tags.push("gamma".into());
    let la = project(&left, 1, &catalog()).unwrap().1;
    let rb = project(&right, 2, &catalog()).unwrap().1;
    a.edit(&id, diff(&fields, &la)).unwrap();
    b.edit(&id, diff(&fields, &rb)).unwrap();
    let merged = both_orders(&a, &b);
    for &field in fields.keys().chain([&Tag(3), &Icon]) {
        let expected = if la.get(&field) != fields.get(&field) {
            &la
        } else {
            &rb
        };
        merged.check(&id, field, expected.get(&field).cloned());
    }
}

#[test]
fn concurrent_passwords_ignore_wall_time_and_unrelated_edits() {
    for (time_a, time_b) in [(1, u64::MAX), (u64::MAX, 1), (42, 42)] {
        let (mut a, mut b, id) = pair();
        a.edit(&id, patch([(Title, text("nouveau"))])).unwrap();
        let x = a
            .edit(
                &id,
                patch([
                    (Password, text("a")),
                    (Notes, text("notes A")),
                    (Updated, Value::Number(time_a)),
                ]),
            )
            .unwrap();
        let y = b
            .edit(
                &id,
                patch([
                    (Password, text("b")),
                    (Login, text("adresse B")),
                    (Updated, Value::Number(time_b)),
                ]),
            )
            .unwrap();
        assert!(!x.version.known(&y.seen) && !y.version.known(&x.seen));
        let state = both_orders(&a, &b);
        state.check(&id, Password, Some(text("b")));
        state.check(&id, Notes, Some(text("notes A")));
        state.check(&id, Login, Some(text("adresse B")));
        assert_eq!(state.winner(&id, Password).unwrap().rank, 2);
        exchange(&mut a, &mut b);
        assert_eq!(a.versions(&id, Password).len(), 2);
        let z = append(&mut a, &id, patch([(Password, text("après les deux"))]));
        assert!(x.version.known(&z.seen) && y.version.known(&z.seen));
        let next = both_orders(&a, &b);
        next.check(&id, Password, Some(text("après les deux")));
        assert_eq!(next.winner(&id, Password).unwrap().rank, 3);
    }
}

fn permutations(ops: &mut [Operation], start: usize, visit: &mut impl FnMut(&[Operation])) {
    if start == ops.len() {
        visit(ops);
        return;
    }
    for i in start..ops.len() {
        ops.swap(i, start);
        permutations(ops, start + 1, visit);
        ops.swap(i, start);
    }
}

#[test]
fn every_delivery_order_with_duplicates_and_pending_replay_converges() {
    let (mut a, mut b, id) = pair();
    let mut c = fork(&a, 3);
    a.edit(&id, patch([(Password, text("a"))])).unwrap();
    b.edit(&id, patch([(Password, text("b"))])).unwrap();
    c.edit(&id, patch([(Password, text("c"))])).unwrap();
    exchange(&mut a, &mut b);
    // A a vu B, sans avoir vu C. Son rang supérieur l’emporte sur C.
    let later = append(&mut a, &id, patch([(Password, text("suite"))]));
    let expected = both_orders(&a, &c);
    expected.check(&id, Password, Some(text("suite")));
    exchange(&mut a, &mut c);
    let mut ops: Vec<_> = a.log.into_values().collect();
    let mut count = 0;
    permutations(&mut ops, 0, &mut |order| {
        let mut r = Replica::new(4);
        for (index, op) in order.iter().enumerate() {
            r.receive(op.clone()).unwrap();
            r.receive(op.clone()).unwrap();
            if index == 1 {
                // Fermeture simulée. Seul le journal fictif reste en mémoire.
                let pending = r.pending.clone();
                let before = Snapshot::from_replica(&r);
                r = fork(&r, 4);
                assert_eq!(r.pending, pending);
                assert!(Snapshot::from_replica(&r) == before);
            }
            if later.version.known(&r.clock) {
                Snapshot::from_replica(&r).check(&id, Password, Some(text("suite")));
            }
        }
        assert!(r.pending.is_empty() && Snapshot::from_replica(&r) == expected);
        count += 1;
    });
    assert_eq!(count, 120);
}

#[test]
fn a_newer_writer_with_a_smaller_counter_beats_the_observed_value() {
    let (mut a, mut b, id) = pair();
    for value in ["a", "b", "c"] {
        let op = a.edit(&id, patch([(Password, text(value))])).unwrap();
        b.receive(op).unwrap();
    }
    let later = b.edit(&id, patch([(Password, text("suite"))])).unwrap();
    assert_eq!(later.version, Version(2, 1));
    assert!(Version(1, 4).known(&later.seen));
    both_orders(&a, &b).check(&id, Password, Some(text("suite")));
    let mut invalid = later;
    invalid.writes.insert(Password, Some(text("réutilisé")));
    assert_eq!(b.receive(invalid), Err(Error::ReusedVersion));
}

#[test]
fn independent_deletions_win_over_offline_edits_even_after_restore() {
    let (mut a, _, first) = pair();
    let (second, fields) = project(&fixture(), 1, &catalog()).unwrap();
    a.create(&second, fields).unwrap();
    let mut b = fork(&a, 2);
    let mut offline = fork(&a, 3);
    let stale = Snapshot::from_replica(&offline);
    let mut content = project(&fixture(), 1, &catalog()).unwrap().1;
    content.remove(&Notes);
    content.insert(Password, text("restauré"));
    assert!(restore(&mut a, &first, &content).is_err());
    let deletion = a.delete(&first).unwrap();
    b.delete(&second).unwrap();
    b.edit(&first, patch([(Password, text("concurrent"))]))
        .unwrap();
    let deleted = both_orders(&a, &b);
    for id in [&first, &second] {
        deleted.check(id, Present, None);
        assert!(deleted
            .fields
            .keys()
            .all(|(o, f, _)| o != id || *f == Present));
    }
    let mut returning = stale.clone();
    returning.join(&deleted);
    assert!(returning == deleted);
    exchange(&mut a, &mut b);
    let restored = restore(&mut a, &first, &content).unwrap();
    assert!(deletion.version.known(&restored.seen));
    // Cette branche ignore encore la suppression et la restauration.
    for n in 1..=4 {
        offline
            .edit(&first, patch([(Password, text(&n.to_string()))]))
            .unwrap();
    }
    let mut current = both_orders(&a, &offline);
    current.join(&deleted);
    current.join(&stale);
    current.check(&first, Present, Some(Value::Birth(restored.version)));
    current.check(&first, Password, Some(text("restauré")));
    current.check(&first, Notes, None);
    current.check(&second, Present, None);
    exchange(&mut a, &mut offline);
    assert!(current == Snapshot::from_replica(&fork(&offline, 3)));
}

#[test]
fn restore_must_cover_all_concurrent_removals() {
    let (mut a, mut b, id) = pair();
    let content = project(&fixture(), 1, &catalog()).unwrap().1;
    let x = a.delete(&id).unwrap();
    let y = b.delete(&id).unwrap();
    restore(&mut a, &id, &content).unwrap();
    restore(&mut b, &id, &content).unwrap();
    let removed = both_orders(&a, &b);
    removed.check(&id, Present, None);
    exchange(&mut a, &mut b);
    let op = restore(&mut a, &id, &content).unwrap();
    assert!(x.version.known(&op.seen) && y.version.known(&op.seen));
    let state = both_orders(&a, &b);
    state.check(&id, Present, Some(Value::Birth(op.version)));
    state.check(&id, Password, content.get(&Password).cloned());
}

#[test]
fn property_removal_survives_a_longer_branch_and_allows_explicit_reentry() {
    let (mut a, mut b, id) = pair();
    a.edit(&id, Patch::from([(Notes, None), (Tag(1), None)]))
        .unwrap();
    for v in ["un", "deux", "trois"] {
        b.edit(&id, patch([(Notes, text(v))])).unwrap();
    }
    b.edit(&id, patch([(Login, text("indépendant"))])).unwrap();
    let removed = both_orders(&a, &b);
    removed.check(&id, Notes, None);
    removed.check(&id, Tag(1), None);
    removed.check(&id, Login, Some(text("indépendant")));
    exchange(&mut a, &mut b);
    append(
        &mut a,
        &id,
        patch([(Notes, text("ressaisie")), (Tag(1), Value::Flag(true))]),
    );
    let state = both_orders(&a, &b);
    state.check(&id, Notes, Some(text("ressaisie")));
    state.check(&id, Tag(1), Some(Value::Flag(true)));
    assert_eq!(state.winner(&id, Notes).unwrap().rank, 5);
}

#[test]
fn independent_leaves_merge_and_deleted_parents_hide_every_child() {
    let (mut a, _, id) = pair();
    a.add_custom(&id, 1, "premier", "x").unwrap();
    a.add_custom(&id, 2, "second", "y").unwrap();
    let mut b = fork(&a, 2);
    a.edit(&id, patch([(Key(1), text("renommé"))])).unwrap();
    a.edit(&id, Patch::from([(Custom(2), None)])).unwrap();
    b.edit(
        &id,
        patch([
            (Content(1), text("modifié")),
            (Private(1), Value::Flag(true)),
            (Content(2), text("concurrent")),
        ]),
    )
    .unwrap();
    let merged = both_orders(&a, &b);
    merged.check(&id, Key(1), Some(text("renommé")));
    merged.check(&id, Content(1), Some(text("modifié")));
    merged.check(&id, Private(1), Some(Value::Flag(true)));
    for field in [Custom(2), Key(2), Content(2), Private(2)] {
        merged.check(&id, field, None);
    }
}

#[test]
fn a_concurrent_icon_cannot_rebind_the_previous_site() {
    let (mut a, mut b, id) = pair();
    a.edit(&id, patch([(Site, text("https://nouveau.invalid"))]))
        .unwrap();
    b.edit(
        &id,
        patch([(Icon, text("ancienne")), (Favorite, Value::Flag(true))]),
    )
    .unwrap();
    let merged = both_orders(&a, &b);
    merged.check(&id, Site, Some(text("https://nouveau.invalid")));
    merged.check(&id, Icon, None);
    merged.check(&id, Favorite, Some(Value::Flag(true)));
}

#[test]
fn a_losing_value_stays_discarded_when_only_the_winner_is_superseded() {
    let (mut a, mut b, id) = pair();
    let mut c = fork(&a, 3);
    b.edit(&id, patch([(Password, text("écarté"))])).unwrap();
    let winner = c.edit(&id, patch([(Password, text("retenu"))])).unwrap();
    let mut compact = both_orders(&b, &c);
    compact.check(&id, Password, Some(text("retenu")));
    a.receive(winner).unwrap();
    // A a vu C mais ignore B. Comparer les seuls identifiants des têtes
    // restantes ferait revenir B, car 2 > 1, alors que C l’avait départagé.
    let next = a.edit(&id, patch([(Password, text("suite"))])).unwrap();
    assert!(!Version(2, 1).known(&next.seen));
    compact.join(&Snapshot::from_replica(&a));
    compact.check(&id, Password, Some(text("suite")));
    assert!(compact == both_orders(&a, &b));
}

#[test]
fn standalone_icon_does_not_return_after_adding_then_removing_a_site() {
    let mut entry = fixture();
    entry.site.clear();
    entry.icon_url = "icône initiale".into();
    let (id, fields) = project(&entry, 1, &catalog()).unwrap();
    let mut a = Replica::new(1);
    a.create(&id, fields).unwrap();
    let b = fork(&a, 2);
    Snapshot::from_replica(&b).check(&id, Icon, Some(text("icône initiale")));
    a.edit(
        &id,
        Patch::from([(Site, Some(text("https://a.invalid"))), (Icon, None)]),
    )
    .unwrap();
    a.edit(&id, Patch::from([(Site, None)])).unwrap();
    let merged = both_orders(&a, &b);
    merged.check(&id, Site, None);
    merged.check(&id, Icon, None);
}

#[test]
fn joining_three_compact_states_preserves_catalog_and_independent_changes() {
    let (mut a, _, id) = pair();
    let tag = Object::Tag(1);
    let category = Object::Category(2);
    a.create(&tag, Fields::from([(Name, text("initial"))]))
        .unwrap();
    a.create(&category, Fields::from([(Name, text("espace"))]))
        .unwrap();
    let mut b = fork(&a, 2);
    let mut c = fork(&a, 3);
    a.edit(&tag, patch([(Name, text("modifié"))])).unwrap();
    a.edit(
        &id,
        patch([(Password, text("a")), (Category, Value::Number(2))]),
    )
    .unwrap();
    b.edit(&tag, patch([(Color, Value::Color(TagColor::Blue))]))
        .unwrap();
    b.edit(&id, patch([(Password, text("b")), (Totp, text("code"))]))
        .unwrap();
    c.edit(&category, patch([(Name, text("renommé"))])).unwrap();
    c.edit(&id, Patch::from([(Password, None), (Tag(2), None)]))
        .unwrap();
    let states = [&a, &b, &c].map(Snapshot::from_replica);
    exchange(&mut a, &mut b);
    exchange(&mut a, &mut c);
    let expected = Snapshot::from_replica(&a);
    expected.check(&id, Category, Some(Value::Number(2)));
    expected.check(&id, Password, None);
    expected.check(&id, Tag(1), Some(Value::Flag(true)));
    expected.check(&id, Tag(2), None);
    expected.check(&id, Totp, Some(text("code")));
    expected.check(&tag, Name, Some(text("modifié")));
    expected.check(&tag, Color, Some(Value::Color(TagColor::Blue)));
    expected.check(&category, Name, Some(text("renommé")));
    for [i, j, k] in [[0, 1, 2], [1, 2, 0], [2, 0, 1]] {
        let mut pair = states[i].clone();
        pair.join(&states[j]);
        let mut other = states[k].clone();
        other.join(&pair);
        pair.join(&states[k]);
        assert!(other == expected && pair == expected);
    }
}
