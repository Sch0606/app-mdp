//! Deux processus Tauri de validation, WebView2 et trousseau Windows réels.
//! Les seules réponses Auth possibles sont les réponses fictives du scénario.
use super::portal::Demand;
use super::*;
use std::os::windows::process::CommandExt;
use std::path::Path;

const STAGE: &str = "CLAVE_TEST_OTP_PROCESS";

// Une cible distincte des entrées Clave, même en cas de réutilisation d’un marqueur.
struct TestKeychain;

impl storage::Backend for TestKeychain {
    fn read(&self, slot: &str) -> Result<Option<storage::Secret>, ()> {
        Native.read(&format!("test-otp.{slot}"))
    }

    fn write(&self, slot: &str, data: &[u8]) -> Result<(), ()> {
        Native.write(&format!("test-otp.{slot}"), data)
    }

    fn delete(&self, slot: &str) -> Result<(), ()> {
        Native.delete(&format!("test-otp.{slot}"))
    }
}

#[test]
#[ignore = "Windows uniquement, profil temporaire et identifiant synthétique"]
fn restart_after_confirmation() {
    if let Ok(stage) = std::env::var(STAGE) {
        let dir = std::env::current_dir().unwrap();
        assert!(dir
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("clave-otp-"));
        run_webview(&dir, &stage);
        return;
    }
    let dir = tempfile::Builder::new()
        .prefix("clave-otp-")
        .tempdir()
        .unwrap();
    let launch = |stage: &str| {
        std::process::Command::new(std::env::current_exe().unwrap())
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .current_dir(dir.path())
            .env(STAGE, stage)
            .args([
                "--exact",
                "cloud::tests::windows_otp::restart_after_confirmation",
                "--ignored",
                "--test-threads=1",
            ])
            .status()
            .is_ok_and(|s| s.success())
    };
    let enrolled = launch("inscription");
    let mut store = Storage::new(dir.path().into(), TestKeychain);
    let saved = store
        .load()
        .is_ok_and(|r| r.is_some_and(|r| r.refresh == "refresh-1"));
    let resumed = enrolled && saved && launch("reprise");
    let cleaned = !dir.path().join("cloud-session-v1").exists()
        && !dir.path().join("cloud-session-v1.pending").exists();
    // Même si un processus échoue, ne pas laisser l’identifiant d’essai dans Windows.
    store
        .clear()
        .expect("Nettoyage du trousseau de test refusé");
    assert!(enrolled && saved, "Inscription ou mémorisation refusée");
    assert!(resumed && cleaned, "Reprise ou déconnexion incomplète");
}

fn run_webview(dir: &Path, stage: &str) {
    let mut client = Fake::default();
    let checks = match stage {
        "inscription" => {
            client.responses.extend([
                Ok(json!({"id":"test"})),
                Ok(json!({})),
                Err(Error::InvalidCode),
                Err(Error::Limited),
                Ok(tokens(1)),
            ]);
            r#"
                await expectStatus('statut_cloud', {}, 'deconnecte')
                await expectStatus('creer_compte_cloud', credentials, 'confirmation')
                await denied('12345', 'Saisissez exactement')
                await expectStatus('renvoyer_code_cloud', {email}, 'confirmation')
                await denied('123456', 'Code incorrect')
                await denied('000042', 'Trop de tentatives')
                await expectStatus('statut_cloud', {}, 'deconnecte')
                await expectStatus('confirmer_email_cloud', {email,code:'000042'}, 'connecte_persistant')
            "#
        }
        "reprise" => {
            client.responses.extend([
                Ok(tokens(2)),
                Ok(Value::Null),
                Err(Error::InvalidCode),
                Ok(tokens(3)),
                Ok(Value::Null),
            ]);
            r#"
                await expectStatus('statut_cloud', {}, 'connecte_persistant')
                await expectStatus('deconnecter_cloud', {}, 'deconnecte')
                await denied('000042', 'Code incorrect')
                await expectStatus('connecter_cloud', credentials, 'connecte_persistant')
                await expectStatus('deconnecter_cloud', {}, 'deconnecte')
                await expectStatus('statut_cloud', {}, 'deconnecte')
            "#
        }
        _ => panic!("Étape de test inconnue"),
    };
    let server = tiny_http::Server::http(("127.0.0.1", 0)).unwrap();
    let port = server.server_addr().to_ip().unwrap().port();
    let mut portal = portal::Connection::new(port, false);
    let url = format!("http://127.0.0.1:{port}/test#{}", portal.key.as_str());
    let script = r#"
        window.addEventListener('DOMContentLoaded', async () => {
            let ticket = location.hash.slice(1)
            async function post(path, body) {
                const response = await fetch('/api/' + path, { method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-Clave-Portail': ticket },
                    body: JSON.stringify(body) })
                const data = await response.json()
                if (data.error) throw data.error
                return data
            }
            const email = 'test@example.invalid'
            const credentials = {email, motDePasseCloud:'compte-fictif'}
            let step = 0
            async function expectStatus(command, args, expected) {
                step++
                const requete = {command, ...args}
                const protectedCommand = ['creer_compte_cloud', 'renvoyer_code_cloud', 'connecter_cloud'].includes(command)
                const body = turnstile && protectedCommand ? {requete, captchaToken:'preuve-fictive'} : requete
                if (await post('compte', body) !== expected) throw Error()
            }
            async function denied(code, message) {
                step++
                try { await post('compte', {command:'confirmer_email_cloud',email,code}) }
                catch (error) { if (typeof error === 'string' && error.startsWith(message)) return }
                throw Error()
            }
            let turnstile = false
            try {
                const session = await post('ouvrir', {})
                turnstile = session.turnstile
                ticket = session.ticket || session
                CHECKS
                await post('retour', {})
                document.title = 'otp-ok'
            } catch { document.title = 'otp-erreur-' + step }
        }, {once:true})
    "#
    .replace("CHECKS", checks);
    let profile = dir.join(format!("webview-{stage}"));
    let cloud = Cloud::start(client, Some(Storage::new(dir.into(), TestKeychain)));
    std::thread::spawn(move || {
        while let Ok(Some(req)) = server.recv_timeout(Duration::from_secs(30)) {
            if req.url() == "/test" {
                req.respond(
                    tiny_http::Response::from_string("<!doctype html>").with_header(
                        tiny_http::Header::from_bytes("Content-Type", "text/html").unwrap(),
                    ),
                )
                .unwrap();
            } else if portal.handle(req, |demand, captcha| match demand {
                Demand::Account(action) => async_runtime::block_on(cloud.submit_with_captcha(action, captcha)),
                Demand::Computers(_) | Demand::Register(..) => {
                    Err("Coffre fermé dans ce banc.".into())
                }
            }) {
                break;
            }
        }
    });
    let (tx, rx) = mpsc::channel();
    let app = tauri::Builder::default()
        .any_thread()
        .setup(move |app| {
            tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::External(url.parse().unwrap()),
            )
            .visible(false)
            .data_directory(profile)
            .initialization_script(script)
            .on_document_title_changed(move |_, title| {
                if title.starts_with("otp-") {
                    let _ = tx.send(title);
                }
            })
            .build()?;
            Ok(())
        })
        .build(crate::native_validation::local_context())
        .unwrap();
    let handle = app.handle().clone();
    let result = std::thread::spawn(move || {
        let result = rx.recv_timeout(Duration::from_secs(30));
        handle.exit(0);
        result
    });
    app.run_return(|_, _| {});
    assert_eq!(result.join().unwrap().unwrap(), "otp-ok", "Étape {stage}");
}
