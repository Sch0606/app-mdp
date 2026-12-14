//! Règles des champs macOS, indépendantes d’AppKit pour les tests.

use super::{classify_field, FieldKind};

/// Conserver le nom du paquet principal, même pour un processus auxiliaire.
pub(super) fn program_name(path: &str) -> &str {
    path.split('/')
        .find_map(|part| part.strip_suffix(".app"))
        .unwrap_or_else(|| path.rsplit('/').next().unwrap_or_default())
}

pub(super) fn native_kind(
    role: &str,
    subrole: &str,
    label: &str,
    clicked: bool,
) -> Option<FieldKind> {
    if !matches!(role, "AXTextField" | "AXSecureTextField") || subrole == "AXSearchField" {
        return None;
    }
    let protected = role == "AXSecureTextField" || subrole == "AXSecureTextField";
    classify_field(label, protected).or_else(|| {
        (clicked && !protected && label.trim().is_empty()).then_some(FieldKind::Unverified)
    })
}

/// Un contrôle identifié mais écarté (recherche, bouton, code…) ne doit
/// jamais être traité comme une surface dessinée par l’application.
pub(super) fn container(role: &str) -> bool {
    matches!(
        role,
        "AXWindow"
            | "AXGroup"
            | "AXWebArea"
            | "AXScrollArea"
            | "AXLayoutArea"
            | "AXUnknown"
            | "AXApplication"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop_autofill::{display_name, is_ignored_program};

    #[test]
    fn macos_bundle_names_cover_nested_helpers_and_browsers() {
        let epic = program_name("/Applications/Epic Games Launcher.app/Contents/Frameworks/EpicWebHelper.app/Contents/MacOS/EpicWebHelper");
        assert_eq!(display_name(epic, ""), "Epic Games");
        assert!(is_ignored_program(program_name(
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        )));
        assert_eq!(program_name("/usr/local/bin/Client"), "Client");
    }

    #[test]
    fn macos_rechecks_the_type_even_if_the_element_is_reused() {
        assert_eq!(
            native_kind("AXTextField", "", "Adresse e-mail", false),
            Some(FieldKind::Username)
        );
        assert_eq!(
            native_kind("AXTextField", "AXSecureTextField", "", false),
            Some(FieldKind::Password)
        );
        assert_eq!(
            native_kind("AXSecureTextField", "", "Password", false),
            Some(FieldKind::Password)
        );
        assert_eq!(native_kind("AXTextField", "", "", false), None);
        assert_eq!(
            native_kind("AXTextField", "", "", true),
            Some(FieldKind::Unverified)
        );
    }

    #[test]
    fn macos_excluded_fields_do_not_become_manual_targets() {
        for (role, subrole, label) in [
            ("AXTextField", "AXSearchField", "Email"),
            ("AXTextField", "AXSecureTextField", "Code de vérification"),
            ("AXTextField", "", "Password"),
            ("AXTextArea", "", "Email"),
            ("AXButton", "", "Connexion"),
        ] {
            assert!(native_kind(role, subrole, label, true).is_none());
            assert!(!container(role));
        }
        assert!(container("AXWebArea"));
        assert!(container("AXWindow"));
    }
}
