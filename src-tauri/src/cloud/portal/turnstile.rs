//! Le domaine localhost ne sert que la vérification. Il n’a ni ticket du
//! portail ni accès aux champs du compte. Supabase vérifie la preuve.
use super::{header, secret, Header, Method, Request, Response, Server};
use crate::cloud::transport::Error;
use std::time::{Duration, Instant};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

const SITE: &str = env!("CLAVE_COMPILED_TURNSTILE_SITE_KEY");

pub(in crate::cloud) fn enabled() -> bool {
    !SITE.is_empty()
}

pub(super) fn valid(token: &str) -> bool {
    (1..=2048).contains(&token.len()) && token.bytes().all(|c| c.is_ascii_graphic())
}

pub(super) fn serve(request: Request, parent: Option<&str>) {
    let (mime, data) = match request.url() {
        "/turnstile" => (
            "text/html; charset=utf-8",
            include_str!("turnstile.html")
                .replace("SITE_KEY", SITE)
                .replace("PARENT_ORIGIN", parent.unwrap_or("")),
        ),
        "/turnstile.js" => (
            "text/javascript; charset=utf-8",
            include_str!("turnstile.js").to_owned(),
        ),
        _ => {
            let _ = request.respond(Response::empty(404));
            return;
        }
    };
    let csp = format!(
        "default-src 'none'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; style-src 'unsafe-inline'; frame-ancestors {}; base-uri 'none'; form-action 'none'",
        parent.unwrap_or("'none'")
    );
    let mut response = Response::from_string(data);
    for (name, value) in [
        ("Content-Type", mime),
        ("Cache-Control", "no-store"),
        ("Referrer-Policy", "no-referrer"),
        ("X-Content-Type-Options", "nosniff"),
        ("Content-Security-Policy", &csp),
    ] {
        response.add_header(Header::from_bytes(name, value).expect("en-tête fixe"));
    }
    let _ = request.respond(response);
}

// L’envoi du code de synchronisation et la suppression du compte peuvent
// partir du bureau sans portail actif. Utiliser alors le navigateur système.
pub(crate) fn desktop() -> Result<Zeroizing<String>, String> {
    let failed = || Error::Captcha.message();
    let server = Server::http(("127.0.0.1", 0)).map_err(|_| failed())?;
    let port = server.server_addr().to_ip().ok_or_else(failed)?.port();
    let host = format!("localhost:{port}");
    let origin = format!("http://{host}");
    let nonce = secret();
    let url = Zeroizing::new(format!("{origin}/turnstile#{}", nonce.as_str()));
    tauri_plugin_opener::open_url(url.as_str(), None::<&str>).map_err(|_| failed())?;
    let start = Instant::now();
    let limit = Duration::from_secs(180);
    while start.elapsed() < limit {
        let Some(mut req) = server.recv_timeout(Duration::from_secs(1)).map_err(|_| failed())? else {
            continue;
        };
        if header(&req, "Host") != Some(host.as_str()) {
            let _ = req.respond(Response::empty(403));
            continue;
        }
        if req.method() == &Method::Get {
            serve(req, None);
            continue;
        }
        if req.method() != &Method::Post || req.url() != "/preuve"
            || header(&req, "Origin") != Some(origin.as_str())
            || !header(&req, "X-Clave-Defi").is_some_and(|s| bool::from(nonce.as_bytes().ct_eq(s.as_bytes())))
            || !matches!(req.body_length(), Some(0..=2048))
        {
            let _ = req.respond(Response::empty(403));
            continue;
        }
        let mut token = Zeroizing::new(String::new());
        if req.as_reader().read_to_string(&mut token).is_err() || !valid(&token) || start.elapsed() >= limit {
            let _ = req.respond(Response::empty(400));
            return Err(failed());
        }
        let _ = req.respond(Response::empty(204));
        return Ok(token);
    }
    Err(failed())
}
