//! Même parcours local et hébergé. Une révision et un signal SQL par écriture.
use super::*;
use crate::cloud::realtime::tests::{publish_sql, receive_sql};
use crate::store::{PasswordStore, TagColor, TrashTarget};
use std::time::Instant;

fn transfer(
    g: &Gateway<'_>,
    local: &AppState,
    epoch: u64,
    cache: &Cell<Option<CachedRegistry>>,
    receiving: bool,
) -> u64 {
    let queue = Queue::load(g).unwrap().unwrap();
    let now = UNIX_EPOCH.elapsed().unwrap().as_secs();
    let (state, first) = sync::prepare(g, local, epoch, Some(&queue), cache.take(), now).unwrap();
    let changed = Cell::new(false);
    let (_, revision) = sync::run(g, &state, local, epoch, queue, first, |event| {
        assert_eq!(event, "actualise");
        changed.set(true);
    })
    .unwrap();
    cache.set(Some(CachedRegistry::take(g)));
    assert_eq!(changed.get(), receiving);
    revision
}

fn check(source: &mut PasswordStore, destination: &mut PasswordStore) {
    let a = source.finish_open(None).unwrap();
    let b = destination.finish_open(None).unwrap();
    assert!(a.categories == b.categories, "Accès différents");
    assert!(
        a.tags == b.tags && a.tag_colors == b.tag_colors,
        "Étiquettes différentes"
    );
    assert!(
        source.trash_contents().unwrap() == destination.trash_contents().unwrap(),
        "Corbeilles différentes"
    );
    assert!(
        source.history().unwrap() == destination.history().unwrap(),
        "Historiques différents"
    );
}

pub(super) fn run(
    sender: &Gateway<'_>,
    source: &AppState,
    receiver: &Gateway<'_>,
    destination: &AppState,
    live: Option<&crate::cloud::realtime::tests::hosted::Live<'_>>,
    exchange: impl Fn(Vec<u8>) -> Secret,
) {
    let from = source.epoch().unwrap();
    let to = destination.epoch().unwrap();
    // Les deux registres viennent d’être vérifiés pendant l’association.
    let outgoing = Cell::new(Some(CachedRegistry::take(sender)));
    let incoming = Cell::new(Some(CachedRegistry::take(receiver)));
    let mut revision = 1;
    let ui = std::env::var("CLAVE_TEST_SYNC_UI").as_deref() == Ok("1");
    let mut step = |label: &str, action: &dyn Fn(&PasswordStore)| {
        revision += 1;
        let start = Instant::now();
        publish_sql(
            revision,
            live.map(|channel| channel.sender),
            |control| {
                let mut store = source.active_session(from).unwrap();
                store.on_commit = Some(Box::new(move || control.changed()));
                action(&store);
                store.on_commit = None;
            },
            || transfer(sender, source, from, &outgoing, false),
        );
        let pull = || transfer(receiver, destination, to, &incoming, true);
        let sent = start.elapsed();
        let notified = if let Some(channel) = live {
            Some(channel.receive(revision, pull).duration_since(start))
        } else {
            let signal = exchange(b"signal".to_vec());
            receive_sql(&signal, revision, pull);
            None
        };
        let elapsed = start.elapsed();
        if let Some(time) = notified {
            println!("SIGNAL {label} {:.2}", time.as_secs_f64() * 1000.0);
            println!("ENVOI {label} {:.2}", sent.as_secs_f64() * 1000.0);
        }
        if ui && revision == 2 {
            let snapshot = {
                let mut store = destination.active_session(to).unwrap();
                let data = store.finish_open(None).unwrap();
                crate::vault_view::Snapshot::new(&store, data)
            };
            let packet = serde_json::json!({"affichage": snapshot});
            let reply = exchange(serde_json::to_vec(&packet).unwrap());
            let ms: f64 = serde_json::from_slice(&reply).unwrap();
            println!("MESURE clic_affichage {ms:.2}");
        }
        check(
            &mut source.active_session(from).unwrap(),
            &mut destination.active_session(to).unwrap(),
        );
        println!("MESURE {label} {:.2}", elapsed.as_secs_f64() * 1000.0);
    };

    let name = if ui {
        let reply = exchange(b"clic".to_vec());
        String::from_utf8_lossy(&reply).trim().to_owned()
    } else {
        "Mesure".to_owned()
    };
    assert_eq!(name, "Mesure");
    step("ajout", &|s| {
        s.add_password(
            "A".into(),
            PasswordEntry {
                plateforme: name.clone(),
                mdp: entry().mdp,
                ..Default::default()
            },
        )
        .unwrap();
    });
    let id = source.active_session(from).unwrap().load().unwrap()["A"]
        .iter()
        .find(|row| row.plateforme == name)
        .unwrap()
        .lineage
        .clone();
    let index = || {
        source.active_session(from).unwrap().load().unwrap()["A"]
            .iter()
            .position(|row| row.lineage == id)
            .unwrap()
    };
    let mut change = |label: &str, update: fn(&mut PasswordEntry)| {
        let i = index();
        let mut row = source.active_session(from).unwrap().load().unwrap()["A"][i].clone();
        update(&mut row);
        step(label, &|s| {
            s.update_password("A".into(), i, row.clone()).unwrap()
        });
    };
    change("nom", |e| e.plateforme = "Mesure modifiée".into());
    change("identifiant", |e| e.email = "mesure@example.invalid".into());
    change("mot_de_passe", |e| e.mdp.push('2'));
    change("site", |e| e.site = "https://example.invalid".into());
    change("icone", |e| {
        e.icon_url = "https://example.invalid/favicon.ico".into()
    });
    change("notes", |e| e.notes = entry().notes);
    change("totp", |e| e.totp_secret = entry().totp_secret);
    change("retrait_totp", |e| e.totp_secret.clear());
    let i = index();
    step("favori", &|s| {
        s.set_favorite("A".into(), i, true).unwrap();
    });
    step("retrait_favori", &|s| {
        s.set_favorite("A".into(), i, false).unwrap();
    });
    step("consultation", &|s| s.mark_accessed("A".into(), i).unwrap());
    step("creation_etiquette", &|s| {
        s.create_tag("test".into(), None).unwrap();
    });
    step("couleur", &|s| {
        s.change_tag("test", Some("test".into()), Some(TagColor::Green))
            .unwrap();
    });
    let mut row = source.active_session(from).unwrap().load().unwrap()["A"][i].clone();
    row.tags = vec!["test".into()];
    step("affectation", &|s| {
        s.update_password("A".into(), i, row.clone()).unwrap()
    });
    row.tags.clear();
    step("retrait_etiquette", &|s| {
        s.update_password("A".into(), i, row.clone()).unwrap()
    });
    row.tags = vec!["test".into(), "cible".into()];
    step("affectation_multiple", &|s| {
        s.update_password("A".into(), i, row.clone()).unwrap()
    });
    step("renommage_etiquette", &|s| {
        s.change_tag("test", Some("autre".into()), None).unwrap();
    });
    step("fusion_etiquettes", &|s| {
        s.change_tag("autre", Some("cible".into()), None).unwrap();
    });
    step("suppression_etiquette", &|s| {
        s.change_tag("cible", None, None).unwrap();
    });
    let version = source
        .active_session(from)
        .unwrap()
        .history()
        .unwrap()
        .iter()
        .position(|event| event.entry.lineage == id && event.action == "creation")
        .unwrap();
    step("restauration_historique", &|s| {
        s.restore_history(version).unwrap();
    });
    let i = index();
    step("suppression_acces", &|s| {
        s.delete_password("A".into(), i).unwrap()
    });
    step("restauration_acces", &|s| {
        s.restore_trash(0).unwrap();
    });
    let i = index();
    step("nouvelle_suppression", &|s| {
        s.delete_password("A".into(), i).unwrap()
    });
    step("purge_acces", &|s| s.delete_trash(0).unwrap());
    step("creation_categorie", &|s| {
        s.add_category("B".into()).unwrap()
    });
    step("import_lot", &|s| {
        s.add_passwords(vec![("B".into(), entry()), ("B".into(), entry())])
            .unwrap();
    });
    step("fusion_doublons", &|s| {
        s.merge_duplicates("B".into(), 0, "B".into(), 1).unwrap()
    });
    step("renommage_categorie", &|s| {
        s.rename_category("B".into(), "C".into()).unwrap()
    });
    step("suppression_categorie", &|s| {
        s.delete_category("C".into()).unwrap()
    });
    let group = || {
        source
            .active_session(from)
            .unwrap()
            .trash_contents()
            .unwrap()
            .1[0]
            .id
            .clone()
    };
    let g = group();
    step("restauration_categorie", &|s| {
        s.restore_trash(TrashTarget::Category(g.clone())).unwrap();
    });
    let backup = source
        .active_session(from)
        .unwrap()
        .export_backup("sauvegarde fictive 42".into())
        .unwrap();
    step("nouvelle_suppression_categorie", &|s| {
        s.delete_category("C".into()).unwrap()
    });
    let g = group();
    step("purge_categorie", &|s| {
        s.delete_trash(TrashTarget::Category(g.clone())).unwrap()
    });
    step("vidage_corbeille", &|s| s.empty_trash().unwrap());
    // Comme dans la commande Tauri, le fichier est vérifié avant la confirmation.
    let verified = source
        .active_session(from)
        .unwrap()
        .verify_backup("sauvegarde fictive 42".into(), backup)
        .unwrap();
    let verified = RefCell::new(Some(verified));
    step("restauration_sauvegarde", &|s| {
        s.merge_backup(verified.take().unwrap()).unwrap();
    });
}
