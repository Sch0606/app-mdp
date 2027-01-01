//! Libellé matériel uniquement. Aucun nom de machine, numéro de série ou identifiant.
use std::sync::OnceLock;

pub(super) fn local() -> Option<&'static str> {
    static MODEL: OnceLock<Option<String>> = OnceLock::new();
    MODEL.get_or_init(detect).as_deref()
}

fn clean(value: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty()
        || value.len() > 128
        || value.contains('·')
        || value.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        || matches!(
            value.to_ascii_lowercase().as_str(),
            "system product name"
                | "system manufacturer"
                | "base board product name"
                | "baseboard product name"
                | "base board manufacturer"
                | "baseboard manufacturer"
                | "default string"
                | "unknown"
                | "none"
                | "n/a"
                | "not specified"
                | "to be filled by o.e.m."
        )
    {
        return None;
    }
    Some(value.split_whitespace().collect::<Vec<_>>().join(" "))
}

fn label(vendor: Option<&str>, product: &str) -> Option<String> {
    // Garder de la place pour le plus long préfixe du registre signé.
    const BUDGET: usize = 80 - "Deuxième ordinateur · windows · ".len();
    let product = clean(product)?;
    if let Some(vendor) = vendor.and_then(clean) {
        let full = format!("{vendor} {product}");
        if full.len() <= BUDGET && !product.to_lowercase().starts_with(&vendor.to_lowercase()) {
            return Some(full);
        }
    }
    Some(product)
}

// Sur un PC assemblé, le BIOS peut ne décrire que la carte mère.
#[cfg(any(windows, target_os = "linux", test))]
fn motherboard(product: &str) -> Option<String> {
    clean(product).map(|name| format!("Carte mère {name}"))
}

#[cfg(windows)]
fn detect() -> Option<String> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};
    fn read(name: &str) -> Option<String> {
        let key = windows_sys::w!(r"HARDWARE\DESCRIPTION\System\BIOS");
        let field: Vec<_> = name.encode_utf16().chain([0]).collect();
        let mut data = [0u16; 256];
        let mut size = std::mem::size_of_val(&data) as u32;
        // Les deux chaînes sont terminées par zéro. La taille est exprimée en octets.
        let result = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                key,
                field.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                data.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if result != 0 {
            return None;
        }
        String::from_utf16(&data[..data.iter().position(|&c| c == 0)?]).ok()
    }
    read("SystemProductName")
        .and_then(|name| label(read("SystemManufacturer").as_deref(), &name))
        .or_else(|| motherboard(&read("BaseBoardProduct")?))
}

#[cfg(target_os = "linux")]
fn detect() -> Option<String> {
    use std::fs::read_to_string;
    let read = |field: &str| read_to_string(format!("/sys/class/dmi/id/{field}")).ok();
    read("product_name")
        .and_then(|name| label(read("sys_vendor").as_deref(), &name))
        .or_else(|| motherboard(&read("board_name")?))
}

#[cfg(target_os = "macos")]
fn detect() -> Option<String> {
    let output = std::process::Command::new("/usr/sbin/sysctl")
        .args(["-n", "hw.model"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    label(Some("Apple"), std::str::from_utf8(&output.stdout).ok()?)
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn detect() -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn motherboard_is_explicit_and_never_uses_a_generic_name() {
        assert_eq!(
            motherboard("  B650  PLUS\n").as_deref(),
            Some("Carte mère B650 PLUS")
        );
        assert_eq!(motherboard("Base Board Product Name"), None);
        assert_eq!(motherboard("To be filled by O.E.M."), None);
    }

    #[test]
    fn rejects_placeholders_and_normalizes_product_names() {
        assert_eq!(
            label(Some("Dell"), " XPS  13\n").as_deref(),
            Some("Dell XPS 13")
        );
        assert_eq!(
            label(Some("HP"), "HP EliteBook").as_deref(),
            Some("HP EliteBook")
        );
        for value in [
            "",
            "System Product Name",
            "Default string",
            "PC\n2",
            "PC · 2",
            "PC\u{202e}",
        ] {
            assert!(label(Some("Marque"), value).is_none());
        }
    }
}
