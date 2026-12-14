//! Connexions HTTPS protégées contre l’ordinateur quantique.
//!
//! Le coffre est chiffré en AES-256-GCM, que l’ordinateur quantique n’affaiblit
//! pas assez pour le menacer. Le maillon exposé est l’échange de clés des
//! connexions HTTPS du backend (partage chiffré, vérification des fuites,
//! icônes, annuaire 2FA, mises à jour) : un échange X25519 enregistré
//! aujourd’hui pourrait être déchiffré plus tard.
//!
//! Ce module installe pour tout le processus le fournisseur aws-lc-rs de
//! rustls avec, en premier choix, l’échange hybride X25519MLKEM768
//! (X25519 + ML-KEM-768, FIPS 203). Les clés sont éphémères et générées à
//! chaque connexion : rien à saisir, rien à conserver. Un serveur qui ne
//! connaît pas encore ML-KEM se rabat sur X25519, comme avant.

use std::sync::Once;

use rustls::{
    crypto::{aws_lc_rs, CryptoProvider},
    NamedGroup,
};

/// Fournisseur cryptographique de Clave : aws-lc-rs, X25519MLKEM768 en tête.
pub fn provider() -> CryptoProvider {
    let mut provider = aws_lc_rs::default_provider();
    // Ordre fixé ici plutôt que par les options de compilation de rustls.
    provider
        .kx_groups
        .retain(|group| group.name() != NamedGroup::X25519MLKEM768);
    provider
        .kx_groups
        .insert(0, aws_lc_rs::kx_group::X25519MLKEM768);
    provider
}

/// Installe le fournisseur pour tout le processus. Sans effet après le
/// premier appel.
pub fn install() {
    static INSTALL: Once = Once::new();
    INSTALL.call_once(|| {
        if CryptoProvider::install_default(provider()).is_err() {
            eprintln!("Chiffrement post-quantique non installé : un autre fournisseur TLS est déjà actif.");
        }
    });
}

/// Client HTTP bloquant du backend, avec l’échange de clés post-quantique.
pub fn client_builder() -> reqwest::blocking::ClientBuilder {
    install();
    reqwest::blocking::Client::builder().redirect(reqwest::redirect::Policy::none())
}

#[cfg(test)]
mod tests {
    use std::{
        io::{Read, Write},
        net::{SocketAddr, TcpListener},
        sync::Arc,
        thread,
        time::Duration,
    };

    use rustls::{
        pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer},
        ServerConfig, ServerConnection, StreamOwned,
    };

    use super::*;

    fn group_names(provider: &CryptoProvider) -> Vec<NamedGroup> {
        provider
            .kx_groups
            .iter()
            .map(|group| group.name())
            .collect()
    }

    #[test]
    fn hybrid_ml_kem_is_preferred_with_a_classic_fallback() {
        let groups = group_names(&provider());
        assert_eq!(groups.first(), Some(&NamedGroup::X25519MLKEM768));
        assert!(groups.contains(&NamedGroup::X25519));
    }

    #[test]
    fn the_process_wide_provider_is_post_quantum() {
        install();
        let active = CryptoProvider::get_default().expect("fournisseur installé");
        assert_eq!(
            group_names(&active).first(),
            Some(&NamedGroup::X25519MLKEM768)
        );
    }

    /// Serveur HTTPS local d’une seule requête. Rend le port, son certificat et
    /// le groupe d’échange de clés négocié avec le client.
    fn serve_once(
        server_provider: CryptoProvider,
    ) -> (
        u16,
        CertificateDer<'static>,
        thread::JoinHandle<Option<NamedGroup>>,
    ) {
        let rcgen::CertifiedKey { cert, signing_key } =
            rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
        let certificate = cert.der().clone();
        let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(signing_key.serialize_der()));
        let config = ServerConfig::builder_with_provider(Arc::new(server_provider))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![certificate.clone()], key)
            .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (socket, _) = listener.accept().ok()?;
            socket
                .set_read_timeout(Some(Duration::from_secs(10)))
                .ok()?;
            let connection = ServerConnection::new(Arc::new(config)).ok()?;
            let mut tls = StreamOwned::new(connection, socket);
            let mut request = Vec::new();
            let mut buffer = [0u8; 1024];
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                let read = tls.read(&mut buffer).ok()?;
                if read == 0 {
                    return None;
                }
                request.extend_from_slice(&buffer[..read]);
            }
            tls.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .ok()?;
            tls.flush().ok()?;
            let group = tls
                .conn
                .negotiated_key_exchange_group()
                .map(|group| group.name());
            tls.conn.send_close_notify();
            let _ = tls.flush();
            group
        });
        (port, certificate, server)
    }

    fn negotiated_group(server_provider: CryptoProvider) -> Option<NamedGroup> {
        let (port, certificate, server) = serve_once(server_provider);
        let body = client_builder()
            .add_root_certificate(reqwest::Certificate::from_der(&certificate).unwrap())
            .resolve("localhost", SocketAddr::from(([127, 0, 0, 1], port)))
            .no_proxy()
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap()
            .get(format!("https://localhost:{port}/"))
            .send()
            .unwrap()
            .text()
            .unwrap();
        assert_eq!(body, "ok");
        server.join().unwrap()
    }

    #[test]
    fn backend_requests_negotiate_ml_kem_with_a_compatible_server() {
        assert_eq!(
            negotiated_group(aws_lc_rs::default_provider()),
            Some(NamedGroup::X25519MLKEM768)
        );
    }

    #[test]
    fn backend_requests_still_work_with_a_server_without_ml_kem() {
        let mut classic = aws_lc_rs::default_provider();
        classic
            .kx_groups
            .retain(|group| group.name() == NamedGroup::X25519);
        assert_eq!(negotiated_group(classic), Some(NamedGroup::X25519));
    }
}
