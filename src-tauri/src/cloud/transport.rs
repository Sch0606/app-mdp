//! Seule destination autorisée. Ni URL, ni jeton, ni en-tête fourni par la WebView.
use super::config::is_publishable;
use crate::safe_fetch;
use reqwest::header::HeaderValue;
use serde::{Deserialize, Serialize};
use url::Url;
use zeroize::Zeroizing;

pub(super) const AUTH: &str = "https://bpedafhgfqaqunldmoxi.supabase.co/auth/v1";
// La passerelle effectue plusieurs allers-retours SQL par requête.
const DATABASE_REGION: &str = "eu-west-1";
const MAX_RESPONSE: usize = 64 * 1024;

pub(super) struct Supabase {
    pub(super) key: String,
    pub dir: Option<std::path::PathBuf>,
    attempt: Option<(String, Option<std::time::Instant>)>,
    http: Option<safe_fetch::AuthClient>,
    automatic_region_until: Option<std::time::Instant>,
    pending_recovery: Option<reqwest::blocking::RequestBuilder>,
}

impl Supabase {
    pub fn configured(runtime: Option<std::ffi::OsString>, compiled: &str) -> Option<Self> {
        // Une surcharge explicite invalide désactive Auth, même dans une version distribuée.
        let key = runtime
            .unwrap_or_else(|| compiled.into())
            .into_string()
            .ok()?;
        Self::new(key)
    }

    fn new(key: String) -> Option<Self> {
        is_publishable(&key).then_some(Self {
            key,
            dir: None,
            attempt: None,
            http: None,
            automatic_region_until: None,
            pending_recovery: None,
        })
    }

    fn gateway_region(&self, endpoint: &Endpoint) -> Option<&'static str> {
        (*endpoint == Endpoint::Gateway
            && self
                .automatic_region_until
                .is_none_or(|t| std::time::Instant::now() >= t))
        .then_some(DATABASE_REGION)
    }

    fn region_unavailable(&mut self, endpoint: &Endpoint) {
        // Une région imposée ne bascule pas automatiquement. Laisser Supabase
        // router les prochains appels, sans rejouer une écriture incertaine.
        if self.gateway_region(endpoint).is_some() {
            self.automatic_region_until =
                Some(std::time::Instant::now() + std::time::Duration::from_secs(60));
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Error {
    Conflict,
    GatewayDenied,
    GatewayExpired,
    GatewayUncertain,
    Device,
    Unavailable,
    InvalidResponse,
    InvalidCredentials,
    NotConfirmed,
    WeakPassword,
    InvalidNewPassword,
    PasswordTooLong,
    Captcha,
    InvalidCodeFormat,
    InvalidCode,
    Limited,
    Revoked,
    Configuration,
    RecoveryDisabled,
    StepExpired,
    InvalidTotp,
    NoFactor,
    LastFactor,
    FactorName,
    TooManyFactors,
    SamePassword,
    InsufficientAssurance,
    Offline,
}

impl Error {
    pub fn message(self) -> String {
        match self {
            Self::Conflict => "La version distante a changé.",
            Self::GatewayDenied => "Autorisation de l’ordinateur refusée.",
            Self::GatewayExpired => "La demande a expiré.",
            Self::GatewayUncertain => "Publication à vérifier.",
            Self::Device => "Stockage sécurisé de l’appareil indisponible. Inscription suspendue.",
            Self::Unavailable | Self::Offline => {
                "Compte inaccessible. Vérifiez votre connexion ou réessayez plus tard."
            }
            Self::InvalidResponse => "Réponse inattendue de Clave Cloud.",
            Self::InvalidCredentials => "Adresse e-mail ou mot de passe Cloud incorrect.",
            Self::NotConfirmed => "Confirmez votre adresse e-mail.",
            Self::WeakPassword => "Choisissez un mot de passe Cloud plus robuste.",
            Self::InvalidNewPassword => {
                "Utilisez au moins 12 caractères sur une ligne, avec au moins un caractère autre qu’un espace."
            }
            Self::PasswordTooLong => {
                "Le mot de passe Cloud dépasse 72 octets. Certains caractères occupent plusieurs octets."
            }
            Self::Captcha => {
                "La vérification anti-robot a échoué. Vérifiez que Clave est à jour et réessayez."
            }
            Self::InvalidCodeFormat => "Saisissez exactement 6 chiffres.",
            Self::InvalidCode => {
                "Code incorrect, expiré ou déjà utilisé. Vérifiez le dernier e-mail reçu."
            }
            Self::Limited => "Trop de tentatives. Patientez avant de réessayer.",
            Self::Revoked => "Session Cloud expirée. Reconnectez-vous.",
            Self::RecoveryDisabled => "L’envoi du code de récupération n’est pas encore activé pour Clave Cloud.",
            Self::StepExpired => "Cette étape a expiré. Revenez en arrière et recommencez.",
            Self::InvalidTotp => "Code d’application incorrect ou expiré. Attendez le prochain code et réessayez.",
            Self::NoFactor => "Aucune application vérifiée disponible. La récupération par e-mail seul est impossible.",
            Self::LastFactor => "Confirmez le retrait avec un autre appareil vérifié. Ajoutez-en un si nécessaire.",
            Self::FactorName => "Choisissez un nom d’appareil distinct de 1 à 40 caractères.",
            Self::TooManyFactors => "La limite de dix appareils est atteinte.",
            Self::SamePassword => "Choisissez un mot de passe différent du précédent.",
            Self::InsufficientAssurance => "Double authentification non confirmée. Recommencez la vérification.",
            Self::Configuration => {
                "Vérifiez la configuration de Clave Cloud et la confirmation par e-mail."
            }
        }
        .into()
    }
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub(super) enum Endpoint {
    Gateway,
    Pairing,
    SignUp,
    SignIn,
    Verify,
    Resend,
    Refresh,
    SignOut,
    Recover,
    User,
    UpdatePassword,
    SignOutAll,
    Enroll,
    Challenge(String),
    VerifyFactor(String),
    Remove(String),
}

impl Endpoint {
    fn url(&self) -> Result<Url, Error> {
        if matches!(self, Self::Gateway | Self::Pairing) {
            Url::parse(AUTH).and_then(|base| base.join(&self.path()))
        } else {
            Url::parse(&format!("{AUTH}{}", self.path()))
        }
        .map_err(|_| Error::Configuration)
    }

    fn method(&self) -> reqwest::Method {
        match self {
            Self::User => reqwest::Method::GET,
            Self::UpdatePassword => reqwest::Method::PUT,
            Self::Remove(_) => reqwest::Method::DELETE,
            _ => reqwest::Method::POST,
        }
    }

    fn path(&self) -> String {
        match self {
            Self::Gateway => "/functions/v1/clave-gateway",
            Self::Pairing => "/rest/v1/rpc/clave_enrollment",
            Self::SignUp => "/signup",
            Self::SignIn => "/token?grant_type=password",
            Self::Verify => "/verify",
            Self::Resend => "/resend",
            Self::Refresh => "/token?grant_type=refresh_token",
            Self::SignOut => "/logout?scope=local",
            Self::Recover => "/recover",
            Self::User | Self::UpdatePassword => "/user",
            Self::SignOutAll => "/logout?scope=global",
            Self::Enroll => "/factors",
            Self::Challenge(id) => return format!("/factors/{id}/challenge"),
            Self::VerifyFactor(id) => return format!("/factors/{id}/verify"),
            Self::Remove(id) => return format!("/factors/{id}"),
        }
        .into()
    }

    fn failure(&self, status: u16, bytes: &[u8]) -> Error {
        #[derive(Deserialize)]
        struct Failure<'a> {
            error_code: &'a str,
        }
        let code = serde_json::from_slice::<Failure>(bytes)
            .map(|v| v.error_code)
            .unwrap_or("");
        match (status, code) {
            (409, _) if *self == Self::Gateway => Error::Conflict,
            (403, _) if *self == Self::Gateway => Error::GatewayDenied,
            (410, _) if *self == Self::Gateway => Error::GatewayExpired,
            (503, "uncertain_commit") if *self == Self::Gateway => Error::GatewayUncertain,
            (429, _) => Error::Limited,
            (500..=599 | 408, _) => Error::Unavailable,
            (400..=499, _) if *self == Self::Refresh => Error::Revoked,
            (_, "same_password") => Error::SamePassword,
            (_, "insufficient_aal") => Error::InsufficientAssurance,
            (
                _,
                "mfa_verification_failed" | "mfa_challenge_expired" | "mfa_challenge_not_found",
            ) => Error::InvalidTotp,
            (_, "mfa_factor_name_conflict") => Error::FactorName,
            (_, "too_many_enrolled_mfa_factors") => Error::TooManyFactors,
            (_, "mfa_factor_not_found") => Error::NoFactor,
            (401, _) => Error::Revoked,
            (_, "email_not_confirmed") => Error::NotConfirmed,
            (_, "captcha_failed") => Error::Captcha,
            (_, "weak_password") => Error::WeakPassword,
            (_, "otp_expired") => Error::InvalidCode,
            (_, "otp_disabled") => Error::Configuration,
            (_, "invalid_credentials") => Error::InvalidCredentials,
            (400 | 403 | 422, _) if *self == Self::Verify => Error::InvalidCode,
            (400, _) if *self == Self::SignIn => Error::InvalidCredentials,
            (400..=499, _) => Error::Configuration,
            _ => Error::InvalidResponse,
        }
    }
}

pub(super) trait Transport {
    fn registration(&self, email: &str) -> Result<Registration, Error>;
    fn bootstrap(&mut self, _tokens: &super::Tokens, _session: &str) {}

    fn dispatch_recovery(&mut self) {}

    fn request(
        &mut self,
        endpoint: Endpoint,
        body: Vec<u8>,
        bearer: Option<&str>,
    ) -> Result<Zeroizing<Vec<u8>>, Error>;
}

pub(super) fn send_bootstrap(
    client: &mut impl Transport,
    dir: &std::path::Path,
    backend: &impl super::storage::Backend,
    tokens: &super::Tokens,
    session: &str,
) -> Result<super::devices::Bootstrap, bool> {
    let email = tokens.user.email.as_deref().ok_or(false)?;
    super::devices::bootstrap(dir, backend, email, &tokens.user.id, session, |body| {
        client
            .request(Endpoint::Gateway, body, Some(&tokens.access_token))
            .map_err(|e| {
                matches!(
                    e,
                    Error::Unavailable | Error::Limited | Error::InvalidResponse
                )
            })
    })
}

impl Transport for Supabase {
    fn registration(&self, email: &str) -> Result<Registration, Error> {
        let dir = self.dir.as_deref().ok_or(Error::Device)?;
        let clave_device_v1 =
            super::devices::registration(dir, &super::Native, email).map_err(|_| Error::Device)?;
        Ok(Registration { clave_device_v1 })
    }

    fn bootstrap(&mut self, tokens: &super::Tokens, session: &str) {
        use std::time::{Duration, Instant};
        if self.attempt.as_ref().is_some_and(|(previous, retry)| {
            previous == session && retry.is_none_or(|at| Instant::now() < at)
        }) {
            return;
        }
        let Some(dir) = self.dir.clone() else { return };
        let result = send_bootstrap(self, &dir, &super::Native, tokens, session);
        // Diagnostic de recette uniquement. Aucun identifiant ni détail distant.
        #[cfg(debug_assertions)]
        match result {
            Ok(super::devices::Bootstrap::Confirmed) => {
                eprintln!("Clave Cloud — Première entrée administrateur confirmée et conservée.")
            }
            Ok(_) => (),
            Err(true) => {
                eprintln!("Clave Cloud — Amorçage interrompu. Nouvelle tentative dans une minute.")
            }
            Err(false) => eprintln!(
                "Clave Cloud — Amorçage non confirmé. Vérifiez le registre et le stockage local."
            ),
        }
        let retry = result
            .err()
            .filter(|transient| *transient)
            .map(|_| Instant::now() + Duration::from_secs(60));
        self.attempt = Some((session.to_owned(), retry));
    }

    fn dispatch_recovery(&mut self) {
        if let Some(request) = self.pending_recovery.take() {
            // Aucun résultat d’acheminement ni délai SMTP renvoyé à l’écran.
            // L’unique file termine cet envoi avant de traiter une vérification.
            let _ = request.send();
        }
    }

    fn request(
        &mut self,
        endpoint: Endpoint,
        body: Vec<u8>,
        bearer: Option<&str>,
    ) -> Result<Zeroizing<Vec<u8>>, Error> {
        let body = Zeroizing::new(body);
        // Tant que le projet envoie un lien et non un code, ne pas déclencher
        // de récupération réelle. L’activation est un choix de déploiement.
        if endpoint == Endpoint::Recover && option_env!("CLAVE_CLOUD_RECOVERY_OTP") != Some("1") {
            return Err(Error::RecoveryDisabled);
        }
        if let Endpoint::Challenge(id) | Endpoint::VerifyFactor(id) | Endpoint::Remove(id) =
            &endpoint
        {
            if !valid_id(id) {
                return Err(Error::InvalidResponse);
            }
        }
        if matches!(endpoint, Endpoint::Gateway | Endpoint::Pairing)
            && bearer.is_none_or(str::is_empty)
        {
            return Err(Error::InsufficientAssurance);
        }
        let url = endpoint.url()?;
        let client = safe_fetch::auth_client(&url, &mut self.http).map_err(|_| {
            if endpoint == Endpoint::Recover {
                Error::Offline
            } else {
                Error::Unavailable
            }
        })?;
        let size = body.len() as u64;
        let publication = endpoint == Endpoint::Gateway
            && (body.starts_with(br#"{"op":"publish","#)
                || (body.starts_with(br#"{"op":"append","#) && size > 512 * 1024));
        let mut request = client
            .request(endpoint.method(), url)
            .header("apikey", &self.key)
            .header(
                "Content-Type",
                if publication {
                    "application/vnd.clave.sync+json"
                } else {
                    "application/json"
                },
            );
        if let Some(region) = self.gateway_region(&endpoint) {
            request = request.header("x-region", region);
        }
        if endpoint.method() != reqwest::Method::GET && endpoint.method() != reqwest::Method::DELETE
        {
            request = request.body(reqwest::blocking::Body::sized(
                std::io::Cursor::new(body),
                size,
            ));
        }
        if let Some(token) = bearer {
            let value = Zeroizing::new(format!("Bearer {token}"));
            let mut auth = HeaderValue::from_str(&value).map_err(|_| Error::InvalidResponse)?;
            auth.set_sensitive(true);
            request = request.header("Authorization", auth);
        }
        if endpoint == Endpoint::Recover {
            self.pending_recovery = Some(request);
            return Ok(Zeroizing::new(Vec::new()));
        }
        let response = request.send().map_err(|error| {
            self.region_unavailable(&endpoint);
            // Après envoi, une réponse perdue peut cacher une rotation déjà effectuée.
            if endpoint == Endpoint::Refresh && !error.is_connect() {
                Error::InvalidResponse
            } else {
                Error::Unavailable
            }
        })?;
        let status = response.status();
        if status.is_server_error() {
            self.region_unavailable(&endpoint);
        }
        // Le QR SVG de Supabase peut dépasser la limite des réponses JSON ordinaires.
        let limit = if matches!(endpoint, Endpoint::Gateway | Endpoint::Pairing) {
            8 * 1024 * 1024
        } else if endpoint == Endpoint::Enroll {
            1024 * 1024
        } else {
            MAX_RESPONSE
        };
        let data = Zeroizing::new(
            safe_fetch::read_limited(response, limit).map_err(|_| Error::InvalidResponse)?,
        );
        if !status.is_success() {
            return Err(endpoint.failure(status.as_u16(), &data));
        }
        Ok(data)
    }
}

pub(super) fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

#[derive(Serialize)]
pub(super) struct Registration {
    pub clave_device_v1: String,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(super) enum Body<'a> {
    Signup {
        email: &'a str,
        password: &'a str,
        data: Registration,
    },
    Credentials {
        email: &'a str,
        password: &'a str,
    },
    Verify {
        email: &'a str,
        token: &'a str,
        r#type: &'static str,
    },
    Resend {
        email: &'a str,
        r#type: &'static str,
    },
    Refresh {
        refresh_token: &'a str,
    },
    Recovery {
        email: &'a str,
    },
    Password {
        password: &'a str,
    },
    Enroll {
        factor_type: &'static str,
        friendly_name: &'a str,
        issuer: &'static str,
    },
    Totp {
        challenge_id: &'a str,
        code: &'a str,
    },
}

pub(super) fn post(
    client: &mut impl Transport,
    endpoint: Endpoint,
    body: Body<'_>,
) -> Result<Zeroizing<Vec<u8>>, Error> {
    let bytes = serde_json::to_vec(&body).map_err(|_| Error::InvalidResponse)?;
    client.request(endpoint, bytes, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_gateway_prefers_the_database_region_and_falls_back_temporarily() {
        let mut client = Supabase::new("sb_publishable_0000000000000000".into()).unwrap();
        assert_eq!(client.gateway_region(&Endpoint::Gateway), Some("eu-west-1"));
        for endpoint in [Endpoint::Pairing, Endpoint::SignIn, Endpoint::User] {
            assert_eq!(client.gateway_region(&endpoint), None);
            client.region_unavailable(&endpoint);
        }
        assert_eq!(client.gateway_region(&Endpoint::Gateway), Some("eu-west-1"));
        client.region_unavailable(&Endpoint::Gateway);
        assert_eq!(client.gateway_region(&Endpoint::Gateway), None);
        client.automatic_region_until = Some(std::time::Instant::now());
        assert_eq!(client.gateway_region(&Endpoint::Gateway), Some("eu-west-1"));
    }

    #[test]
    fn gateway_requires_a_session_and_uses_the_project_origin() {
        let url = Endpoint::Gateway.url().unwrap();
        assert_eq!(
            url.as_str(),
            "https://bpedafhgfqaqunldmoxi.supabase.co/functions/v1/clave-gateway"
        );
        assert_eq!(Endpoint::Gateway.method(), reqwest::Method::POST);
        assert_eq!(
            Endpoint::Pairing.url().unwrap().as_str(),
            "https://bpedafhgfqaqunldmoxi.supabase.co/rest/v1/rpc/clave_enrollment"
        );
        assert_eq!(Endpoint::Pairing.method(), reqwest::Method::POST);
        assert_eq!(
            Endpoint::SignUp.url().unwrap().as_str(),
            format!("{AUTH}/signup")
        );
        let mut client = Supabase::new("sb_publishable_0000000000000000".into()).unwrap();
        for bearer in [None, Some("")] {
            assert!(matches!(
                client.request(Endpoint::Pairing, Vec::new(), bearer),
                Err(Error::InsufficientAssurance)
            ));
            assert!(matches!(
                client.request(Endpoint::Gateway, Vec::new(), bearer),
                Err(Error::InsufficientAssurance)
            ));
        }
        // Sonde facultative sans session ni corps. Aucun accès au profil local.
        if std::env::var("CLAVE_TEST_GATEWAY_HEAD").as_deref() == Ok("1") {
            let key = env!("CLAVE_COMPILED_PUBLISHABLE_KEY");
            assert!(is_publishable(key));
            let response = safe_fetch::auth_client(&url, &mut client.http)
                .unwrap()
                .head(url)
                .header("apikey", key)
                .send()
                .unwrap_or_else(|_| panic!("Sonde HTTPS indisponible"));
            assert_eq!(response.status().as_u16(), 204);
            assert!(response.headers().contains_key("x-deno-execution-id"));
        }
    }

    #[test]
    fn recovery_and_mfa_use_only_native_auth_routes() {
        let id = "87269a32-4bd0-474a-a8e3-dc5c6e7c9309";
        assert!(valid_id(id));
        for invalid in ["", "../user", "a/b", "0e269a32-4bd0-474a-a8e3-dc5c6e7c930?"] {
            assert!(!valid_id(invalid));
        }
        assert_eq!(Endpoint::UpdatePassword.method(), reqwest::Method::PUT);
        assert_eq!(Endpoint::User.method(), reqwest::Method::GET);
        assert_eq!(
            Endpoint::Remove(id.into()).method(),
            reqwest::Method::DELETE
        );
        assert_eq!(Endpoint::Recover.path(), "/recover");
        assert_eq!(Endpoint::UpdatePassword.path(), "/user");
        assert_eq!(Endpoint::Enroll.path(), "/factors");
        assert_eq!(
            Endpoint::Challenge(id.into()).path(),
            format!("/factors/{id}/challenge")
        );
        assert_eq!(
            Endpoint::VerifyFactor(id.into()).path(),
            format!("/factors/{id}/verify")
        );
        assert_eq!(Endpoint::SignOutAll.path(), "/logout?scope=global");
        assert_eq!(
            Endpoint::VerifyFactor(id.into())
                .failure(422, br#"{"error_code":"mfa_verification_failed"}"#),
            Error::InvalidTotp
        );
        assert_eq!(
            Endpoint::UpdatePassword.failure(401, br#"{"error_code":"insufficient_aal"}"#),
            Error::InsufficientAssurance
        );
    }

    #[test]
    fn desktop_uses_the_compiled_key_only_without_an_override() {
        let compiled = "sb_publishable_0000000000000000";
        let local = "sb_publishable_1111111111111111";
        assert!(Supabase::configured(None, compiled).is_some_and(|client| client.key == compiled));
        assert!(Supabase::configured(Some(local.into()), compiled)
            .is_some_and(|client| client.key == local));
        for invalid in [
            "",
            "sb_secret_0000000000000000",
            "eyJ.abc.def",
            "sb_publishable_0000000000000000\n",
        ] {
            assert!(Supabase::configured(Some(invalid.into()), compiled).is_none());
            assert!(Supabase::configured(None, invalid).is_none());
        }
    }

    #[test]
    fn public_configuration_and_session_scope_are_restricted() {
        for key in [
            "",
            "sb_secret_0000000000000000",
            "eyJ.abc.def",
            "sb_publishable_0000000000000000\r\n",
        ] {
            assert!(Supabase::new(key.into()).is_none());
        }
        assert!(Supabase::new("sb_publishable_0000000000000000".into()).is_some());
        assert_eq!(Endpoint::SignOut.path(), "/logout?scope=local");
        assert_eq!(Endpoint::SignIn.path(), "/token?grant_type=password");
        assert_eq!(Endpoint::Refresh.path(), "/token?grant_type=refresh_token");
    }

    #[test]
    fn verification_and_resend_failures_hide_server_details() {
        let expired = br#"{"error_code":"otp_expired","msg":"secret du serveur"}"#;
        let invalid = br#"{"error_code":"validation_failed","msg":"secret du serveur"}"#;
        let disabled = br#"{"error_code":"otp_disabled"}"#;
        for (status, data) in [(403, expired.as_slice()), (422, invalid.as_slice())] {
            let error = Endpoint::Verify.failure(status, data);
            assert_eq!(error, Error::InvalidCode);
            assert!(!error.message().contains("secret du serveur"));
        }
        assert_eq!(
            Endpoint::Verify.failure(403, disabled),
            Error::Configuration
        );
        for endpoint in [Endpoint::Verify, Endpoint::Resend, Endpoint::SignUp] {
            assert_eq!(endpoint.failure(429, expired), Error::Limited);
            for status in [408, 500, 503, 504] {
                assert_eq!(endpoint.failure(status, expired), Error::Unavailable);
            }
        }
    }

    #[test]
    fn captcha_and_password_errors_are_distinct_from_invalid_credentials() {
        for endpoint in [Endpoint::SignIn, Endpoint::SignUp, Endpoint::Resend] {
            let data = br#"{"error_code":"captcha_failed","msg":"confidentiel"}"#;
            assert_eq!(endpoint.failure(400, data), Error::Captcha);
            assert_eq!(endpoint.failure(429, data), Error::Limited);
            assert_eq!(endpoint.failure(503, data), Error::Unavailable);
            assert!(!Error::Captcha.message().contains("confidentiel"));
        }
        let data = br#"{"error_code":"weak_password"}"#;
        assert_eq!(Endpoint::SignUp.failure(422, data), Error::WeakPassword);
    }

    #[test]
    fn remote_messages_never_cross_ipc() {
        let data = br#"{"error_code":"email_not_confirmed","msg":"confidentiel"}"#;
        assert_eq!(Endpoint::SignIn.failure(400, data), Error::NotConfirmed);
        assert_eq!(Endpoint::Refresh.failure(400, data), Error::Revoked);
        assert_eq!(Endpoint::Refresh.failure(429, data), Error::Limited);
        assert_eq!(Endpoint::Refresh.failure(503, data), Error::Unavailable);
        assert!(!Endpoint::SignIn
            .failure(400, data)
            .message()
            .contains("confidentiel"));
    }
}
