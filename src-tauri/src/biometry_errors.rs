pub fn local_auth_error_message(code: isize) -> String {
    match code {
        -1 => "Authentification non reconnue. Réessayez ou utilisez votre mot de passe maître.",
        -2 => "Authentification annulée. Utilisez votre mot de passe maître.",
        -3 => "Utilisez votre mot de passe maître pour déverrouiller Clave.",
        -4 | -9 => "L’authentification a été interrompue. Réessayez ou utilisez votre mot de passe maître.",
        -5 => "Définissez un mot de passe de session macOS pour utiliser le déverrouillage rapide.",
        -6 => "Touch ID n’est pas disponible sur ce Mac. Utilisez votre mot de passe maître.",
        -7 => "Aucune empreinte Touch ID n’est configurée. Utilisez votre mot de passe maître.",
        -8 => "Touch ID est verrouillé. Déverrouillez votre Mac, puis réessayez ou utilisez votre mot de passe maître.",
        _ => {
            return format!(
                "L’authentification a échoué (code {code}). Utilisez votre mot de passe maître."
            )
        }
    }
    .to_string()
}

pub fn keychain_error_message(status: i32) -> String {
    match status {
        -128 => "Authentification annulée. Utilisez votre mot de passe maître.",
        -25293 => "macOS n’a pas autorisé l’accès. Utilisez votre mot de passe maître.",
        -25300 => "Le déverrouillage rapide n’est pas activé pour Clave. Utilisez votre mot de passe maître.",
        -25308 | -25315 => {
            "L’authentification macOS est requise. Réessayez depuis la fenêtre Clave."
        }
        _ => {
            return format!(
                "Le secret de déverrouillage rapide n’est pas accessible (code {status}). Utilisez votre mot de passe maître."
            )
        }
    }
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::{keychain_error_message, local_auth_error_message};

    #[test]
    fn local_auth_cancellation_returns_to_the_master_password() {
        assert_eq!(
            local_auth_error_message(-2),
            "Authentification annulée. Utilisez votre mot de passe maître."
        );
        assert_eq!(
            local_auth_error_message(-3),
            "Utilisez votre mot de passe maître pour déverrouiller Clave."
        );
    }

    #[test]
    fn local_auth_unavailability_explains_the_available_fallback() {
        assert_eq!(
            local_auth_error_message(-6),
            "Touch ID n’est pas disponible sur ce Mac. Utilisez votre mot de passe maître."
        );
        assert_eq!(
            local_auth_error_message(-7),
            "Aucune empreinte Touch ID n’est configurée. Utilisez votre mot de passe maître."
        );
        assert_eq!(
            local_auth_error_message(-8),
            "Touch ID est verrouillé. Déverrouillez votre Mac, puis réessayez ou utilisez votre mot de passe maître."
        );
    }

    #[test]
    fn missing_keychain_secret_disables_biometric_unlock() {
        assert_eq!(
            keychain_error_message(-25300),
            "Le déverrouillage rapide n’est pas activé pour Clave. Utilisez votre mot de passe maître."
        );
    }
}
