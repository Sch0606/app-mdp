import json
import tomllib
import unittest
from pathlib import Path


class TauriReactAppTest(unittest.TestCase):
    def test_react_motion_frontend_is_wired(self):
        html = Path("src/index.html").read_text(encoding="utf-8")
        main = Path("src/main.jsx").read_text(encoding="utf-8")
        package = json.loads(Path("package.json").read_text(encoding="utf-8"))

        self.assertIn('id="root"', html)
        self.assertIn('/main.jsx', html)
        self.assertIn("createRoot", main)
        self.assertIn("motion", package["dependencies"])
        self.assertIn("react", package["dependencies"])
        self.assertFalse(Path("src/script.js").exists())

    def test_tauri_and_vite_use_the_same_development_origin(self):
        tauri = json.loads(Path("src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
        vite = Path("vite.config.js").read_text(encoding="utf-8")

        self.assertEqual(tauri["build"]["devUrl"], "http://127.0.0.1:1420")
        self.assertEqual(tauri["build"]["frontendDist"], "../dist")
        self.assertIn("host: '127.0.0.1'", vite)
        self.assertIn("port: 1420", vite)

    def test_windows_release_does_not_open_a_console_window(self):
        main_rs = Path("src-tauri/src/main.rs").read_text(encoding="utf-8")
        self.assertIn('windows_subsystem = "windows"', main_rs)

    def test_release_versions_and_fallback_downloads_match(self):
        config = json.loads(Path("src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
        version = config["version"]
        package = json.loads(Path("package.json").read_text(encoding="utf-8"))
        cargo = tomllib.loads(Path("src-tauri/Cargo.toml").read_text(encoding="utf-8"))
        lock = tomllib.loads(Path("src-tauri/Cargo.lock").read_text(encoding="utf-8"))
        self.assertEqual(package["version"], version)
        self.assertEqual(cargo["package"]["version"], version)
        self.assertEqual([p["version"] for p in lock["package"] if p["name"] == "clave"], [version])

        releases = "https://github.com/Sch0606/app-mdp/releases"
        self.assertTrue(config["bundle"]["createUpdaterArtifacts"])
        self.assertEqual(config["plugins"]["updater"]["endpoints"], [f"{releases}/latest/download/latest.json"])
        site = Path("website/index.html").read_text(encoding="utf-8")
        for suffix in ("x64-setup.exe", "universal.dmg"):
            self.assertIn(f'href="{releases}/download/v{version}/Clave_{version}_{suffix}"', site)
        self.assertIn(f'href="{releases}/tag/v{version}"', site)
        self.assertIn(f"<span data-version>Version {version}</span>", site)

    def test_security_and_accessibility_foundations_are_preserved(self):
        style = Path("src/style.css").read_text(encoding="utf-8")
        config = Path("src-tauri/tauri.conf.json").read_text(encoding="utf-8")
        store = Path("src-tauri/src/store.rs").read_text(encoding="utf-8")

        self.assertIn("prefers-reduced-motion", style)
        self.assertNotIn('"csp": null', config)
        self.assertIn("PBKDF2-HMAC-SHA256", store)
        self.assertIn("Argon2id-v19-m65536-p4", store)
        self.assertIn("wrapped_key", store)

    def test_browser_refresh_broadcast_has_no_account_payload(self):
        source = Path("src-tauri/src/autofill.rs").read_text(encoding="utf-8")
        self.assertIn('app.emit("vault-changed", ())', source)
        self.assertEqual(source.count('"vault-changed"'), 1)

    def test_ipc_scopes_are_separate_and_cover_all_commands(self):
        manifest = json.loads(Path("src-tauri/permissions/clave.json").read_text(encoding="utf-8"))
        scopes = {item["identifier"]: set(item["commands"]["allow"]) for item in manifest["permission"]}
        popup = scopes["suggestions-bureau"]
        main = scopes["coffre-principal"]
        self.assertNotIn("generer", main)
        self.assertEqual(popup, {"suggestion_application", "remplir_application", "ignorer_application", "ouvrir_clave_depuis_application"})
        self.assertTrue(main.isdisjoint(popup))
        sensitive = {"copier_code_liaison", "consulter_mot_de_passe", "consulter_notes", "consulter_cle_totp",
                     "generer_totp", "generer_codes_totp", "copier_totp", "copier_mot_de_passe", "copier_texte",
                     "analyser_coffre", "charger", "partager_acces", "modifier"}
        self.assertTrue(sensitive <= main)
        for path in Path("src-tauri/capabilities").glob("*.json"):
            acl = json.loads(path.read_text(encoding="utf-8"))
            if "coffre-principal" in acl["permissions"]:
                self.assertEqual(acl["windows"], ["main"])
                self.assertNotIn("remote", acl)
            self.assertFalse(any(str(p).startswith("clipboard-manager:") for p in acl["permissions"]))
        source = Path("src-tauri/src/lib.rs").read_text(encoding="utf-8")
        handlers = source.split("tauri::generate_handler![", 1)[1].split("]", 1)[0]
        self.assertEqual({name.strip() for name in handlers.split(",") if name.strip()}, main | popup)
        capability = json.loads(Path("src-tauri/capabilities/desktop-autofill.json").read_text(encoding="utf-8"))
        self.assertEqual(capability["windows"], ["desktop-autofill"])
        self.assertEqual(set(capability["permissions"]), {"suggestions-bureau", "core:event:allow-listen", "core:event:allow-unlisten"})

    def test_only_required_plugin_and_extension_permissions_are_granted(self):
        main = json.loads(Path("src-tauri/capabilities/default.json").read_text(encoding="utf-8"))
        permissions = main["permissions"]
        self.assertEqual({p for p in permissions if isinstance(p, str)}, {
            "coffre-principal", "core:app:allow-version", "core:event:allow-listen",
            "core:event:allow-unlisten", "core:resources:allow-close", "process:allow-restart",
            "updater:allow-check", "updater:allow-download-and-install",
        })
        self.assertEqual([p for p in permissions if isinstance(p, dict)], [{
            "identifier": "opener:allow-open-url", "allow": [{"url": "https://*"}, {"url": "http://*"}],
        }])
        extension = json.loads(Path("browser-extension/manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(extension["permissions"], ["storage"])
        self.assertEqual(extension["host_permissions"], ["http://127.0.0.1:32191/*"])
        self.assertEqual(extension["content_scripts"][0]["matches"], ["https://*/*"])

    def test_no_spurious_native_popups(self):
        source = Path("src-tauri/src")
        for path in source.rglob("*.rs"):
            code = path.read_text(encoding="utf-8")
            for popup in ["MessageBoxW(", "NSAlert::", "MessageDialog::", "native_prompt::"]:
                self.assertNotIn(popup, code, str(path))
        main = (source / "lib.rs").read_text(encoding="utf-8")
        self.assertEqual(main.count("rfd::FileDialog::new()"), 1)
        self.assertIn("dialog.pick_file()", main.split("async fn previsualiser_import(", 1)[1].split("#[tauri::command]", 1)[0])

    def test_clave_brand_comes_from_website(self):
        svg = Path("website/assets/clave.svg").read_text(encoding="utf-8")
        self.assertEqual(Path("src/public/clave.svg").read_text(encoding="utf-8"), svg)
        self.assertEqual(Path("src-tauri/icons/icon.png").read_bytes(), Path("website/assets/icon.png").read_bytes())
        mark = next(line.strip() for line in svg.splitlines() if "<path " in line)
        for path in ["browser-extension/content-script.js", "share-server/public/viewer.html"]:
            self.assertIn(mark, Path(path).read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
