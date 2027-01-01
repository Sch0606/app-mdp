#[path = "src/cloud/config.rs"]
mod cloud_config;

fn main() {
    // Les tests Rust seuls (CI macOS/Linux) ne nécessitent ni Node ni le site.
    println!("cargo:rustc-check-cfg=cfg(portail_embarque)");
    println!("cargo:rerun-if-env-changed=CLAVE_PORTAIL_PUBLIC");
    let portal = "../dist/portail";
    println!("cargo:rerun-if-changed={portal}");
    if ["index.html", "portail.js", "portail.css"]
        .iter()
        .all(|file| std::path::Path::new(portal).join(file).is_file())
    {
        println!("cargo:rustc-cfg=portail_embarque");
    } else if std::env::var("PROFILE").as_deref() == Ok("release") {
        panic!("Compilez le portail avec pnpm portail:build avant la publication.");
    }
    println!("cargo:rerun-if-env-changed=CLAVE_SUPABASE_PUBLISHABLE_KEY");
    println!("cargo:rerun-if-env-changed=CLAVE_REQUIRE_CLOUD");
    let key = std::env::var("CLAVE_SUPABASE_PUBLISHABLE_KEY")
        .ok()
        .filter(|value| cloud_config::is_publishable(value))
        .unwrap_or_default();
    if key.is_empty() && std::env::var("CLAVE_REQUIRE_CLOUD").as_deref() == Ok("1") {
        panic!("Publication impossible sans clé publique Supabase valide.");
    }
    // Ne jamais transmettre au compilateur une valeur non validée ou un secret serveur.
    println!("cargo:rustc-env=CLAVE_COMPILED_PUBLISHABLE_KEY={key}");
    println!("cargo:rerun-if-env-changed=CLAVE_TURNSTILE_SITE_KEY");
    let site = std::env::var("CLAVE_TURNSTILE_SITE_KEY").unwrap_or_default();
    println!("cargo:rerun-if-env-changed=CLAVE_CLOUD_RECOVERY_OTP");
    // Une compilation manuelle avec Cloud doit fournir les mêmes preuves que la CI.
    let cloud_release = std::env::var("PROFILE").as_deref() == Ok("release") && !key.is_empty();
    if (cloud_release || std::env::var("CLAVE_REQUIRE_CLOUD").as_deref() == Ok("1"))
        && (site.is_empty() || std::env::var("CLAVE_CLOUD_RECOVERY_OTP").as_deref() != Ok("1"))
    {
        panic!("Publication impossible sans Turnstile et récupération Cloud par code activés.");
    }
    if !site.is_empty() {
        let public = site.len() == 24
            && site.starts_with("0x")
            && site.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'));
        if !public {
            panic!("Clé de site Turnstile invalide. N’utilisez que la clé publique du widget.");
        }
    }
    println!("cargo:rustc-env=CLAVE_COMPILED_TURNSTILE_SITE_KEY={site}");
    tauri_build::build()
}
