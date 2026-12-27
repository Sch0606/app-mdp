#[path = "src/cloud/config.rs"]
mod cloud_config;

fn main() {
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
    tauri_build::build()
}
