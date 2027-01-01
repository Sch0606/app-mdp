//! Exécuter chaque essai dans son propre processus de test Windows, sans lancer Clave.
use super::*;
use tauri_plugin_clipboard_manager::ClipboardExt;

fn context() -> tauri::Context<tauri::Wry> {
    let mut context = tauri::generate_context!();
    let config = context.config_mut();
    config.app.windows.clear();
    config.identifier = "test.clave.validation".into();
    context
}

fn fixture(dir: &std::path::Path) -> AppState {
    let mut store = PasswordStore::new(dir.join("data"), dir.join("key"), dir.join("auth"));
    store
        .setup_master_password("test natif synthétique 42!".into())
        .unwrap();
    store
        .add_password(
            "Test".into(),
            PasswordEntry {
                plateforme: "Portail".into(),
                mdp: "valeur-fictive".into(),
                ..Default::default()
            },
        )
        .unwrap();
    AppState {
        store: Arc::new(Mutex::new(store)),
        unlock_guard: Default::default(),
        gate: Default::default(),
    }
}

pub(crate) fn local_context() -> tauri::Context<tauri::Wry> {
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let mut ctx = context();
    ctx.config_mut().build.dev_url =
        Some(format!("http://{}/", server.server_addr()).parse().unwrap());
    std::thread::spawn(move || {
        while let Ok(request) = server.recv() {
            let _ = request.respond(
                tiny_http::Response::from_string("<!doctype html><title>Test</title>").with_header(
                    "Content-Type: text/html"
                        .parse::<tiny_http::Header>()
                        .unwrap(),
                ),
            );
        }
    });
    ctx
}

#[test]
#[ignore = "Exécuter séparément sur Windows avec WebView2"]
fn windows_ipc() {
    let dir = tempfile::tempdir().unwrap();
    let ctx = local_context();
    let profile = dir.path().join("webview");
    let (tx, rx) = std::sync::mpsc::channel();
    let session = fixture(dir.path());
    let file = dir.path().join("import.csv");
    std::fs::write(
        &file,
        "name,username,password\nExemple,compte,synthetique-test",
    )
    .unwrap();
    let preview = prepare_import(&session, session.epoch().unwrap(), &file, false).unwrap();
    let lot = serde_json::to_string(&preview.lot).unwrap();
    let backup = session
        .store
        .lock()
        .unwrap()
        .export_backup("test sauvegarde 42!".into())
        .unwrap();
    let backup_file = dir.path().join("backup.json");
    std::fs::write(&backup_file, backup).unwrap();
    let backup_preview =
        prepare_import(&session, session.epoch().unwrap(), &backup_file, true).unwrap();
    let backup_lot = serde_json::to_string(&backup_preview.lot).unwrap();
    let locks = SystemLockRuntime::new(dir.path().join("locks.json"), session.store.clone());
    locks
        .set_config(
            SystemLockConfig::default(),
            SystemLockConfig {
                on_session_lock: false,
                on_sleep: false,
            },
        )
        .unwrap();
    let app = tauri::Builder::default().any_thread()
        .manage(session)
        .manage(cloud::Cloud::unconfigured())
        .manage(locks)
        .manage(desktop_autofill::DesktopAutofill::default())
        .invoke_handler(tauri::generate_handler![auth_status,statut_cloud,profil_local_cloud,ouvrir_portail_cloud,charger,consulter_mot_de_passe,exporter,lock,suggestion_application,importer_selection,previsualiser_import,importer,annuler_cle_recuperation,confirmer_cle_recuperation,changer_mot_de_passe_maitre,verifier_fuites,definir_verrouillage_systeme])
        .setup(move |app| {
            for (label, checks) in [
                ("desktop-autofill", r#"
                  await invoke('suggestion_application')
                  await denied('auth_status')
                  await denied('statut_cloud')
                  await denied('profil_local_cloud')
                  await denied('ouvrir_portail_cloud',{sombre:true})
                  await denied('charger')
                  await denied('verifier_fuites',{mode:'cache'})
                  await denied('definir_verrouillage_systeme',{onSessionLock:true,onSleep:true})
                  await denied('annuler_cle_recuperation')
                  await denied('confirmer_cle_recuperation',{id:'test'})
                  await denied('exporter',{password:'synthétique exemple 42!'})
                  await denied('changer_mot_de_passe_maitre',{ancienPassword:'test',nouveauPassword:'nouveautest'})
                  await denied('previsualiser_import',{sauvegarde:false})
                  await denied('importer_selection',{entries:[]})
                "#),
                ("main", r#"
                  if (!(await invoke('auth_status')).unlocked) throw Error()
                  if (await invoke('statut_cloud') !== 'non_configure') throw Error()
                  if (await invoke('profil_local_cloud') !== 'non_configure') throw Error()
                  await denied('connecter_cloud')
                  await denied('deconnecter_cloud')
                  const view = await invoke('charger')
                  stage = 'snapshot'
                  if (Object.keys(view).sort().join() !== 'categories,tagColors,tags'
                    || !Array.isArray(view.tags) || !view.tagColors || !Array.isArray(view.categories.Test)
                    || view.categories.Test.length !== 1 || typeof view.categories.Test[0].reference !== 'string'
                    || !view.categories.Test[0].has_password) throw Error()
                  if (JSON.stringify(view).includes('valeur-fictive')) throw Error()
                  const cached = await invoke('verifier_fuites',{mode:'cache'})
                  if (cached.missing !== 1 || cached.requests || cached.checked) throw Error()
                  const locks = await invoke('definir_verrouillage_systeme',{onSessionLock:true,onSleep:false})
                  if (!locks.onSessionLock || locks.onSleep) throw Error()
                  const reduced = await invoke('definir_verrouillage_systeme',{onSessionLock:false,onSleep:false})
                  if (reduced.onSessionLock || reduced.onSleep) throw Error()
                  stage = 'reference'
                  const cible = {categorie:'Test', index:0, reference:view.categories.Test[0].reference}
                  for (let n = 0; n < 5; n++) {
                    if (await invoke('consulter_mot_de_passe',{cible}) !== 'valeur-fictive') throw Error()
                  }
                  await denied('consulter_mot_de_passe',{cible:{...cible, reference:'périmée'}})
                  const selection = {entries:[{lot:LOT_TEST,index:0}]}
                  const imported = await invoke('importer_selection',selection)
                  if (JSON.stringify(imported).includes('synthetique-test') || imported['Import navigateur'].length !== 1 || imported.categories) throw Error()
                  await denied('importer_selection',selection)
                  const backup = {lot:BACKUP_ID,password:'test sauvegarde 42!'}
                  await denied('importer',{...backup,lot:'invalide'})
                  const restored = await invoke('importer',backup)
                  if (JSON.stringify(restored).includes('valeur-fictive') || !restored.durable || restored.categories.Test.length !== 1 || restored.categories['Import navigateur'].length !== 1 || !Array.isArray(restored.tags) || !restored.tagColors) throw Error()
                  await denied('importer',backup)
                  const exported = await invoke('exporter',{password:'synthétique exemple 42!'})
                  if (!exported || exported.includes('valeur-fictive')) throw Error()
                  await invoke('lock')
                  await denied('profil_local_cloud')
                  await denied('exporter',{password:'synthétique exemple 42!'})
                  await denied('verifier_fuites',{mode:'cache'})
                  await denied('definir_verrouillage_systeme',{onSessionLock:true,onSleep:true})
                  await denied('consulter_mot_de_passe',{cible})
                  if ((await invoke('auth_status')).unlocked) throw Error()
                "#),
            ] {
                let output = tx.clone();
                let script = r#"
                  window.addEventListener('DOMContentLoaded',async () => {
                    let stage = 'initialisation'
                    try {
                      const invoke = (command, args) => {
                        stage = command
                        return window.__TAURI__.core.invoke(command, args)
                      }
                      const denied = async (...args) => {
                        try { await invoke(...args) } catch { return }
                        throw Error()
                      }
                      CHECKS
                      document.title = 'validation-ok'
                    } catch (error) {
                      // Ne jamais afficher les arguments, les réponses ou une exception brute.
                      document.title = 'validation-error-' + stage + (error instanceof TypeError ? '-type' : '')
                    }
                  },{once:true})
                "#.replace("CHECKS", checks).replace("LOT_TEST", &lot).replace("BACKUP_ID", &backup_lot);
                tauri::WebviewWindowBuilder::new(app,label,tauri::WebviewUrl::App("index.html".into()))
                    // Exercer le contrôle de visibilité réel sans prendre le focus.
                    .visible(true).focused(false).skip_taskbar(true).position(-32000.0, -32000.0)
                    .data_directory(profile.clone()).initialization_script(script)
                    .on_document_title_changed(move |_,title| {
                        if title.starts_with("validation-") { let _ = output.send((label,title)); }
                    }).build()?;
            }
            Ok(())
        }).build(ctx).unwrap();
    let handle = app.handle().clone();
    let result = std::thread::spawn(move || {
        let mut passed = std::collections::HashSet::new();
        for _ in 0..2 {
            match rx.recv_timeout(Duration::from_secs(30)) {
                Ok((label, title)) if title == "validation-ok" => {
                    passed.insert(label);
                }
                Ok((label, title)) => {
                    eprintln!("Échec IPC dans {label} à l’étape {title}");
                    break;
                }
                Err(_) => {
                    eprintln!("Délai IPC dépassé. Fenêtres validées : {passed:?}");
                    break;
                }
            }
        }
        handle.exit(0);
        passed
    });
    app.run_return(|_, _| {});
    assert_eq!(result.join().unwrap().len(), 2);
}

#[test]
#[ignore = "Exécuter séparément sur Windows, station de test privée"]
fn windows_clipboard() {
    use std::ptr::null;
    use windows_sys::Win32::{
        System::{DataExchange::CountClipboardFormats, StationsAndDesktops::*},
        UI::WindowsAndMessaging::{CWF_CREATE_ONLY, WSF_VISIBLE},
    };
    // Le changement de station est global au processus. Seul un fils dédié
    // exécute ce bloc et Windows libère les handles à la fin de ce processus.
    const CHILD: &str = "CLAVE_PRIVATE_CLIPBOARD_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "native_validation::windows_clipboard",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }
    let name: Vec<u16> = format!("ClaveTest-{}\0", std::process::id())
        .encode_utf16()
        .collect();
    // SAFETY : noms UTF-16 terminés, aucune station existante ouverte,
    // échec bloquant avant le moindre appel au presse-papiers.
    unsafe {
        // Le nom implicite peut désigner la station existante de la session.
        // Refuser toute réutilisation, même si le poste interdit les noms explicites.
        let station = CreateWindowStationW(name.as_ptr(), CWF_CREATE_ONLY, 0x10000000, null());
        assert!(
            !station.is_null(),
            "Création exclusive de la station privée refusée. Aucun accès au presse-papiers. {}",
            std::io::Error::last_os_error()
        );
        let mut flags = USEROBJECTFLAGS::default();
        assert_ne!(
            GetUserObjectInformationW(
                station,
                UOI_FLAGS,
                (&raw mut flags).cast(),
                std::mem::size_of_val(&flags) as u32,
                std::ptr::null_mut(),
            ),
            0
        );
        assert_eq!(flags.dwFlags & WSF_VISIBLE as u32, 0);
        assert_ne!(SetProcessWindowStation(station), 0);
        let desktop = CreateDesktopW(name.as_ptr(), null(), null(), 0, 0x10000000, null());
        assert!(!desktop.is_null());
        assert_ne!(SetThreadDesktop(desktop), 0);
        assert_eq!(GetProcessWindowStation(), station);
        assert_eq!(CountClipboardFormats(), 0);
    }
    let dir = tempfile::tempdir().unwrap();
    let app = tauri::Builder::default()
        .any_thread()
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(secure_clipboard::ClipboardState::default())
        .manage(desktop_autofill::DesktopAutofill::default())
        .manage(fixture(dir.path()))
        .build(context())
        .unwrap();
    let h = app.handle();
    secure_clipboard::write(h, "première", 30000).unwrap();
    secure_clipboard::write(h, "seconde", 0).unwrap();
    assert_eq!(h.clipboard().read_text().unwrap(), "seconde");
    let marker =
        clipboard_win::register_format("ExcludeClipboardContentFromMonitorProcessing").unwrap();
    assert!(clipboard_win::raw::is_format_avail(marker.get()));
    let read_marker = || {
        let format = clipboard_win::register_format("Clave.Clipboard.Receipt").unwrap();
        let _open = clipboard_win::Clipboard::new_attempts(10).unwrap();
        let mut bytes = [0; 16];
        assert_eq!(
            clipboard_win::raw::get(format.get(), &mut bytes).unwrap(),
            16
        );
        bytes
    };
    let first = read_marker();
    secure_clipboard::write(h, "seconde", 30000).unwrap();
    assert_ne!(first, read_marker());
    secure_clipboard::clear(h, true);
    assert_eq!(unsafe { CountClipboardFormats() }, 0);
    secure_clipboard::write(h, "seconde", 0).unwrap();
    h.clipboard().write_text("seconde").unwrap();
    secure_clipboard::clear(h, true);
    assert_eq!(h.clipboard().read_text().unwrap(), "seconde");
    secure_clipboard::write(h, "seconde", 0).unwrap();
    h.clipboard().write_text("autre application").unwrap();
    secure_clipboard::clear(h, true);
    assert_eq!(h.clipboard().read_text().unwrap(), "autre application");
    secure_clipboard::write(h, "à effacer", 0).unwrap();
    lock(h.clone(), h.state()).unwrap();
    assert_eq!(unsafe { CountClipboardFormats() }, 0);
}

#[test]
#[ignore = "Interroger la disponibilité Windows Hello sans enrôler d’identité réelle"]
fn windows_hello_availability_and_absent_test_credential() {
    let app = tauri::Builder::default()
        .any_thread()
        .plugin(tauri_plugin_biometry::init())
        .build(context())
        .unwrap();
    let service = app.handle().biometry();
    let status = service.status().expect("État Windows Hello indisponible");
    println!("Windows Hello disponible : {}", status.is_available);
    let options = DataOptions {
        domain: format!("test.clave.{}", PasswordStore::generate_password()),
        name: "identite-synthetique".into(),
    };
    assert!(!service.has_data(options).unwrap());
}
