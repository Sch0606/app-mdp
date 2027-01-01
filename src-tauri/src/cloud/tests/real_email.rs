//! Recette volontaire du portail compilé et d’Auth hébergé. Aucun coffre,
//! aucun trousseau natif, aucun jeton de session dans les sorties du test.
use super::*;
use crate::cloud::portal::{Connection, Demand};
use std::process::Command;
use tiny_http::Server;

struct Live {
    http: Supabase,
    dir: tempfile::TempDir,
    memory: devices::tests::Memory,
}

impl Transport for Live {
    fn replace_captcha(&mut self, proof: Option<Zeroizing<String>>) -> Option<Zeroizing<String>> {
        self.http.replace_captcha(proof)
    }

    fn registration(&self, email: &str) -> Result<transport::Registration, Error> {
        let clave_device_v1 = devices::registration(self.dir.path(), &self.memory, email)
            .map_err(|_| Error::Device)?;
        Ok(transport::Registration { clave_device_v1 })
    }

    fn bind_registration(&self, email: &str, account: &str) -> Result<(), Error> {
        devices::bind_registration(self.dir.path(), &self.memory, email, account)
            .map_err(|_| Error::Device)
    }

    fn request(
        &mut self,
        endpoint: Endpoint,
        body: Vec<u8>,
        bearer: Option<&str>,
    ) -> Result<Zeroizing<Vec<u8>>, Error> {
        if !matches!(
            endpoint,
            Endpoint::SignUp
                | Endpoint::SignIn
                | Endpoint::Verify
                | Endpoint::User
                | Endpoint::UpdateEmail
                | Endpoint::SignOut
        ) {
            return Err(Error::Configuration);
        }
        let response = self.http.request(endpoint.clone(), body, bearer);
        if let Err(error) = &response {
            eprintln!("Auth {endpoint:?} — {error:?}");
        }
        response
    }
}

#[test]
#[ignore = "Crée un vrai compte et envoie trois courriels aux adresses de recette"]
fn portal_change_address() {
    assert_eq!(std::env::var("CLAVE_RECETTE_EMAIL").as_deref(), Ok("oui"));
    let mut client = Live {
        http: Supabase::configured(
            std::env::var_os("CLAVE_SUPABASE_PUBLISHABLE_KEY"),
            env!("CLAVE_COMPILED_PUBLISHABLE_KEY"),
        )
        .expect("Clé publique Supabase manquante"),
        dir: tempfile::tempdir().unwrap(),
        memory: Default::default(),
    };
    let mut auth = Auth::default();
    let server = Server::http(("127.0.0.1", 0)).unwrap();
    let port = server.server_addr().to_ip().unwrap().port();
    let mut connection = Connection::new(port, false);
    let mut browser = Command::new("node")
        .arg("../tools/testEmailChange.mjs")
        .env("CLAVE_RECETTE_PORT", port.to_string())
        .env("CLAVE_RECETTE_TICKET", connection.key.as_str())
        .spawn()
        .expect("Lancement du navigateur");
    let start = Instant::now();
    let mut confirmed = None;
    let mut updated = false;
    let mut reconnected = false;
    let exit = loop {
        if let Some(exit) = browser.try_wait().unwrap() {
            break exit;
        }
        if start.elapsed() > Duration::from_secs(900) {
            let _ = browser.kill();
            break browser.wait().unwrap();
        }
        if let Some(req) = server.recv_timeout(Duration::from_millis(250)).unwrap() {
            connection.handle(req, |demand, captcha| {
                let Demand::Account(action) = demand else {
                    return Err("Coffre inaccessible pendant la recette.".into());
                };
                let login = matches!(action, Action::SignIn(..));
                client.http.replace_captcha(captcha);
                let result = auth.handle(&mut client, action).map_err(Error::message)?;
                if let Some(session) = &auth.session {
                    let id = &session.tokens.user.id;
                    if confirmed.is_none() {
                        confirmed = Some(id.clone());
                    }
                    if confirmed.as_ref() != Some(id) {
                        return Err("Identité du compte modifiée.".into());
                    }
                    if matches!(result, Status::AdresseModifiee { .. }) {
                        updated = true;
                    }
                    if updated && login {
                        reconnected = true;
                    }
                }
                Ok(result)
            });
        }
    };
    if auth.session.is_some() {
        let _ = auth.handle(&mut client, Action::SignOut);
    }
    assert!(exit.success() && updated && reconnected && auth.session.is_none());
}
