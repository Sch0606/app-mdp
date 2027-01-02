use super::*;
use std::io::{Read, Write};
use std::net::TcpStream;

fn request(
    link: &mut Connection,
    server: &Server,
    path: &str,
    origin: &str,
    key: &str,
    body: &str,
) -> String {
    let mut socket = TcpStream::connect(server.server_addr().to_ip().unwrap()).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let host = &link.host;
    write!(socket, "POST /api/{path} HTTP/1.1\r\nHost: {host}\r\nOrigin: {origin}\r\nContent-Type: application/json\r\nX-Clave-Portail: {key}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
    let req = server
        .recv_timeout(Duration::from_secs(3))
        .unwrap()
        .unwrap();
    link.handle(req, |demand, captcha| {
        assert!(captcha.is_none());
        assert!(matches!(
            demand,
            Demand::Account(Action::Status | Action::Security(Security::Cancel))
        ));
        Ok(Status::Deconnecte)
    });
    let mut response = String::new();
    socket.read_to_string(&mut response).unwrap();
    response
}

#[test]
fn turnstile_requires_one_bounded_proof_only_for_sensitive_commands() {
    for request in [
        r#"{"command":"connecter_cloud","email":"a@example.invalid","motDePasseCloud":"fictif"}"#,
        r#"{"command":"creer_compte_cloud","email":"a@example.invalid","motDePasseCloud":"fictif","enregistrer":true}"#,
        r#"{"command":"demander_recuperation_cloud","email":"a@example.invalid"}"#,
        r#"{"command":"renvoyer_code_cloud","email":"a@example.invalid"}"#,
        r#"{"command":"associer_appareil_cloud","motDePasseCloud":"fictif"}"#,
    ] {
        assert!(parse_request(request.as_bytes(), true).is_none());
        assert!(parse_request(request.as_bytes(), false).is_some());
        for token in ["", "avec espace", &"x".repeat(2049), "preuve-fictive"] {
            let body = format!(r#"{{"requete":{request},"captchaToken":"{token}"}}"#);
            assert_eq!(parse_request(body.as_bytes(), true).is_some(), token == "preuve-fictive");
        }
    }
    assert!(parse_request(br#"{"command":"statut_cloud"}"#, true).is_some());
    assert!(parse_request(br#"{"requete":{"command":"statut_cloud"},"captchaToken":"preuve"}"#, true).is_none());
    assert!(parse_request(br#"{"requete":{"command":"unlock"},"captchaToken":"preuve"}"#, true).is_none());
}

#[test]
fn turnstile_origin_has_no_access_to_the_portal_or_its_session() {
    let server = Server::http(("127.0.0.1", 0)).unwrap();
    let addr = server.server_addr().to_ip().unwrap();
    for public in [false, true] {
        let mut link = Connection::new(addr.port(), public);
        let origin = link.origin.clone();
        let ticket = link.key.clone();
        let get = |link: &mut Connection, path: &str| {
            let mut socket = TcpStream::connect(addr).unwrap();
            let timeout = Duration::from_secs(3);
            socket.set_read_timeout(Some(timeout)).unwrap();
            let host = format!("localhost:{}", addr.port());
            write!(
                socket,
                "GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            let req = server.recv_timeout(timeout).unwrap().unwrap();
            link.handle(req, |_, _| panic!("Commande sur le domaine du widget"));
            let mut response = String::new();
            socket.read_to_string(&mut response).unwrap();
            response
        };
        assert!(get(&mut link, "/turnstile").contains("403 Forbidden"));
        let start = request(&mut link, &server, "ouvrir", &origin, &ticket, "{}");
        assert_eq!(start.contains(r#""turnstile":true"#), turnstile::enabled());
        let denied = if turnstile::enabled() { "404 Not Found" } else { "403 Forbidden" };
        for path in ["/", "/portail.js", "/api/compte"] {
            assert!(get(&mut link, path).contains(denied));
        }
        let session = link.key.clone();
        let widget_origin = format!("http://localhost:{}", addr.port());
        let body = r#"{"command":"statut_cloud"}"#;
        assert!(request(&mut link, &server, "compte", &widget_origin, &session, body)
            .contains("403 Forbidden"));
        let widget = get(&mut link, "/turnstile");
        if turnstile::enabled() {
            assert!(widget.contains("200 OK"));
            assert!(widget.contains(&format!("frame-ancestors {origin};")));
            assert!(!widget.contains(ticket.as_str()) && !widget.contains(link.key.as_str()));
            assert!(get(&mut link, "/turnstile.js").contains("200 OK"));
        } else {
            assert!(widget.contains("403 Forbidden"));
        }
    }
}

#[test]
fn preview_does_not_invalidate_the_desktop_portal() {
    let portal = Portal::default();
    portal.counter(false).fetch_add(1, Ordering::SeqCst);
    portal.counter(true).fetch_add(1, Ordering::SeqCst);
    portal.counter(true).fetch_add(1, Ordering::SeqCst);
    assert_eq!(portal.counter(false).load(Ordering::SeqCst), 1);
    assert_eq!(portal.counter(true).load(Ordering::SeqCst), 2);
}

#[test]
fn sign_in_uses_the_bundled_portal_even_in_public_builds() {
    for locked in [true, false] {
        for status in [
            Status::Deconnecte,
            Status::DeconnecteLocalement,
            Status::DeconnecteNettoyageEnAttente,
            Status::Expire,
            Status::NonConfigure,
        ] {
            assert_eq!(use_public_portal(status, locked, true), Ok(false));
        }
    }
    assert_eq!(use_public_portal(Status::Connecte, false, true), Ok(true));
    assert_eq!(use_public_portal(Status::Connecte, false, false), Ok(false));
}

#[test]
fn locked_vault_cannot_open_an_existing_account() {
    for status in [
        Status::Connecte,
        Status::ConnectePersistant,
        Status::ConnecteARenforcer,
        Status::ConnecteTemporaire,
        Status::ConnecteNettoyageEnAttente,
        Status::EnAttente,
        Status::RepriseBloquee,
        Status::EffacementIncomplet,
    ] {
        assert!(use_public_portal(status, true, true).is_err());
    }
}

#[test]
fn ticket_single_use_origin_and_expiry() {
    for public in [true, false] {
        let server = Server::http(("127.0.0.1", 0)).unwrap();
        let mut link = Connection::new(server.server_addr().to_ip().unwrap().port(), public);
        let origin = link.origin.clone();
        let ticket = link.key.clone();
        let status = r#"{"command":"statut_cloud"}"#;
        assert!(
            request(&mut link, &server, "compte", &origin, &ticket, status)
                .contains("403 Forbidden")
        );
        for site in ["null", "https://example.invalid", "http://localhost:9999"] {
            let denied = request(&mut link, &server, "ouvrir", site, &ticket, "{}");
            assert!(denied.contains("403 Forbidden"));
            assert!(!denied.contains("Access-Control-Allow-Origin"));
        }
        let denied = request(&mut link, &server, "ouvrir", &origin, "incorrect", "{}");
        assert!(denied.contains("403 Forbidden"));
        assert!(denied.contains(&format!("Access-Control-Allow-Origin: {origin}")));
        let start = request(&mut link, &server, "ouvrir", &origin, &ticket, "{}");
        assert!(start.contains("200 OK") && start.contains("no-store"));
        let session = link.key.clone();
        assert_ne!(ticket, session);
        assert!(start.contains(&format!("\"{}\"", session.as_str())));
        assert!(
            request(&mut link, &server, "ouvrir", &origin, &ticket, "{}").contains("403 Forbidden")
        );
        assert!(
            request(&mut link, &server, "compte", &origin, &ticket, status)
                .contains("403 Forbidden")
        );
        assert!(
            request(&mut link, &server, "compte", &origin, &session, status)
                .ends_with("\"deconnecte\"")
        );
        link.wall = SystemTime::now() - TIMEOUT;
        assert!(
            request(&mut link, &server, "compte", &origin, &session, status)
                .contains("403 Forbidden")
        );
    }
}

#[test]
fn only_account_operations_are_accepted() {
    for data in [
        r#"{"command":"unlock","password":"fictif"}"#,
        r#"{"command":"charger"}"#,
        r#"{"command":"statut_cloud","password":"fictif"}"#,
        r#"{"command":"gerer_ordinateurs_cloud","operation":"connecter"}"#,
        r#"{"command":"lister_ordinateurs_cloud","operation":"suspendre"}"#,
        r#"{"command":"confirmer_adresse_cloud","code":"123456","email":"a@example.invalid"}"#,
        r#"{"command":"afficher_uri_cloud","secret":"fictif"}"#,
        r#"{"command":"ajouter_clave_cloud","motDePasseCloud":"fictif"}"#,
        r#"{"command":"associer_appareil_cloud","motDePasseCloud":"fictif","nom":"Clave"}"#,
        r#"{"command":"desactiver_validation_cloud","motDePasseCloud":"fictif"}"#,
        r#"{"command":"connecter_cloud","email":"a@example.invalid","motDePasseCloud":"fictif","url":"https://example.invalid"}"#,
    ] {
        assert!(serde_json::from_str::<Command>(data).is_err());
    }
    let login =
        r#"{"command":"connecter_cloud","email":"a@example.invalid","motDePasseCloud":"fictif"}"#;
    let enroll = r#"{"command":"associer_appareil_cloud","motDePasseCloud":"fictif"}"#;
    assert!(matches!(
        serde_json::from_str::<Command>(enroll).unwrap().demand(),
        Demand::Account(Action::Security(Security::Enroll { name, .. })) if name == "Application d’authentification"
    ));
    let signup = r#"{"command":"creer_compte_cloud","email":"a@example.invalid","motDePasseCloud":"fictif"}"#;
    assert!(matches!(
        serde_json::from_str::<Command>(signup).unwrap().demand(),
        Demand::Account(Action::SignUp(..))
    ));
    let save = r#"{"command":"creer_compte_cloud","email":"a@example.invalid","motDePasseCloud":"fictif","enregistrer":true}"#;
    assert!(matches!(
        serde_json::from_str::<Command>(save).unwrap().demand(),
        Demand::Register(..)
    ));
    let password = r#"{"command":"modifier_mot_de_passe_cloud","motDePasseCloud":"actuel","nouveauMotDePasse":"nouveau"}"#;
    assert!(matches!(
        serde_json::from_str::<Command>(password).unwrap().demand(),
        Demand::Account(Action::Security(Security::ChangePassword { .. }))
    ));
    assert!(matches!(
        serde_json::from_str::<Command>(login).unwrap().demand(),
        Demand::Account(Action::SignIn(..))
    ));
    assert!(matches!(
        serde_json::from_str::<Command>(r#"{"command":"afficher_uri_cloud"}"#)
            .unwrap()
            .demand(),
        Demand::Account(Action::Security(Security::Uri))
    ));
    assert!(matches!(
        serde_json::from_str::<Command>(r#"{"command":"lister_ordinateurs_cloud"}"#)
            .unwrap()
            .demand(),
        Demand::Computers(None)
    ));
    assert!(matches!(
        serde_json::from_str::<Command>(r#"{"command":"modifier_ordinateur_cloud","cible":"opaque","decision":"promouvoir"}"#).unwrap().demand(),
        Demand::Computers(Some(_))
    ));
    assert!(serde_json::from_str::<Command>(r#"{"command":"modifier_ordinateur_cloud","cible":"opaque","decision":"publier_coffre"}"#).is_err());
}

#[cfg(portail_embarque)]
#[test]
fn bundled_website_has_the_six_digit_challenge_and_manual_setup() {
    let script = std::str::from_utf8(asset("/portail.js").unwrap().1).unwrap();
    let styles = std::str::from_utf8(asset("/portail.css").unwrap().1).unwrap();
    assert!(!script.contains("ajouter_clave_cloud"));
    assert!(script.contains("associer_appareil_cloud"));
    for class in [
        "cloud-code-cells",
        "cloud-challenge",
        "cloud-setup-key",
        "portal-save-access",
    ] {
        assert!(
            script.contains(class),
            "Script du portail obsolète : {class}"
        );
        assert!(
            styles.contains(class),
            "Styles du portail obsolètes : {class}"
        );
    }
}

#[cfg(portail_embarque)]
#[test]
fn bundled_website_has_no_desktop_bridge() {
    let html = std::str::from_utf8(asset("/").unwrap().1).unwrap();
    for path in ["/portail.js", "/portail.css", "/clave.svg"] {
        assert!(html.contains(path));
        assert!(asset(path).is_some());
    }
    let script = std::str::from_utf8(asset("/portail.js").unwrap().1).unwrap();
    assert!(!script.contains("__TAURI__"));
    assert!(asset("/index.html").is_none());
    assert!(asset("/../index.html").is_none());
}
