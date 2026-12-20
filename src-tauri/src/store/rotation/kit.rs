//! Le PDF de remplacement ne traverse pas l’IPC. Seul notre document exact
//! est accepté, sans interpréter de contenu PDF arbitraire.
use super::*;
use sha2::Digest;
use std::fmt::Write as _;

pub(super) fn identifier(code: &str) -> String {
    let normalized = PasswordStore::normalize_recovery_key(code);
    data_encoding::HEXUPPER.encode(&Sha256::digest(normalized.as_bytes())[..10])
}

const PREFIX_CODE: &str = "BT /F2 17 Tf 48 552 Td (";
const CODE_LEN: usize = 39;

fn pdf(code: &str) -> Zeroizing<String> {
    let mut page = Zeroizing::new(String::new());
    let id = identifier(code);
    // Source ASCII et codes octaux WinAnsi pour conserver les décalages en octets.
    write!(page, r#"0.05 0.26 0.21 rg 0 684 595 158 re f
1 1 1 rg
BT /F1 14 Tf 48 785 Td (CLAVE    /    DOCUMENT CONFIDENTIEL) Tj ET
BT /F1 25 Tf 48 737 Td (Kit de secours - activation requise) Tj ET
0.65 0.13 0.12 rg
BT /F1 14 Tf 48 647 Td (PROVISOIRE LORS DE SA CR\311ATION) Tj ET
0.1 0.14 0.13 rg
BT /F1 12 Tf 48 620 Td (Conservez votre ancien kit tant que Clave ne confirme pas ce num\351ro actif.) Tj ET
BT /F2 14 Tf 48 588 Td (Num\351ro du kit   {id}) Tj ET
{PREFIX_CODE}{code}) Tj ET
BT /F1 16 Tf 48 490 Td (V\351rifier et activer) Tj ET
BT /F1 12 Tf 48 461 Td (1. Laissez ce PDF dans les t\351l\351chargements jusqu'\340 l'activation.) Tj ET
BT /F1 12 Tf 48 438 Td (2. Dans Clave, choisissez V\351rifier le PDF et activer.) Tj ET
BT /F1 12 Tf 48 415 Td (3. Comparez le num\351ro ci-dessus au kit actif indiqu\351 dans Clave.) Tj ET
BT /F1 12 Tf 48 392 Td (Si les num\351ros diff\350rent, ce document ne doit pas servir de kit actif.) Tj ET
BT /F1 16 Tf 48 331 Td (Retrouver votre coffre) Tj ET
BT /F1 12 Tf 48 302 Td (Choisissez Mot de passe oubli\351 ? Saisissez la cl\351 et un nouveau mot de passe.) Tj ET
BT /F1 12 Tf 48 279 Td (Il faut aussi les donn\351es chiffr\351es intactes. Ce kit ne remplace pas une sauvegarde.) Tj ET
BT /F1 12 Tf 48 256 Td (Une sauvegarde export\351e exige son propre mot de passe.) Tj ET
BT /F1 16 Tf 48 184 Td (Gardez cette cl\351 secr\350te) Tj ET
BT /F1 12 Tf 48 155 Td (Imprimez-la et rangez-la en lieu s\373r. Quiconque la poss\350de peut ouvrir le coffre.) Tj ET
BT /F1 12 Tf 48 132 Td (La v\351rification ne garantit pas la conservation de ce fichier.) Tj ET
"#).unwrap();
    let mut out = Zeroizing::new(String::from("%PDF-1.4\n"));
    let mut offsets = Vec::new();
    for obj in [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>",
    ] {
        offsets.push(out.len());
        writeln!(out,"{} 0 obj\n{obj}\nendobj", offsets.len()).unwrap();
    }
    offsets.push(out.len());
    writeln!(
        out,
        "6 0 obj\n<< /Length {} >>\nstream\n{}endstream\nendobj",
        page.len(),
        page.as_str()
    )
    .unwrap();
    let xref = out.len();
    out.push_str("xref\n0 7\n0000000000 65535 f \n");
    for offset in offsets {
        writeln!(out, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        out,
        "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    out
}

fn read_pdf(path: &Path) -> Result<Zeroizing<String>, StoreError> {
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
    {
        return Err(StoreError::InvalidKitFile);
    }
    read_bounded(path, 16384)
        .map(Zeroizing::new)
        .map_err(|_| StoreError::InvalidKitFile)
}

impl PasswordStore {
    pub(crate) fn download_kit_pdf(
        &mut self,
        downloads: &Path,
        code: &str,
    ) -> Result<String, StoreError> {
        let path = downloads.join(format!("kit-de-secours-{}.pdf", identifier(code)));
        let result = self.save_kit_pdf(&path, code);
        if result.is_err() {
            self.cancel_kit();
        }
        result
    }

    pub(crate) fn save_kit_pdf(&mut self, path: &Path, code: &str) -> Result<String, StoreError> {
        let pending = self
            .pending_kit
            .as_mut()
            .filter(|p| !p.expired())
            .ok_or(StoreError::InvalidRotation)?;
        let id = identifier(code);
        if pending.rotation.header.kit_id.as_ref() != Some(&id)
            || !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
        {
            return Err(StoreError::InvalidKitFile);
        }
        let bytes = pdf(code);
        let parent = path.parent().ok_or(StoreError::InvalidKitFile)?;
        let mut file = tempfile::NamedTempFile::new_in(parent)?;
        file.write_all(bytes.as_bytes())?;
        file.as_file().sync_all()?;
        // Ne jamais écraser un fichier existant.
        let saved = file
            .persist_noclobber(path)
            .map_err(|_| StoreError::KitSave)?;
        saved.sync_all()?;
        drop(saved);
        #[cfg(unix)]
        fs::File::open(parent)?.sync_all()?;
        if read_pdf(path)?.as_bytes() != bytes.as_bytes() {
            return Err(StoreError::KitSave);
        }
        pending.saved = Some(path.to_owned());
        Ok(id)
    }

    pub(crate) fn verify_kit_pdf(&self, path: &Path) -> Result<String, StoreError> {
        self.require_unlocked()?;
        let pending = self
            .pending_kit
            .as_ref()
            .filter(|p| !p.expired())
            .ok_or(StoreError::InvalidRotation)?;
        if pending.saved.as_deref() != Some(path) {
            return Err(StoreError::InvalidKitFile);
        }
        let bytes = read_pdf(path)?;
        let code = bytes
            .split_once(PREFIX_CODE)
            .and_then(|(_, tail)| tail.get(..CODE_LEN))
            .filter(|s| {
                s.bytes().enumerate().all(|(i, b)| {
                    if i % 5 == 4 {
                        b == b'-'
                    } else {
                        b.is_ascii_uppercase() || (b'2'..=b'7').contains(&b)
                    }
                })
            })
            .ok_or(StoreError::InvalidKitFile)?;
        if pdf(code).as_bytes() != bytes.as_bytes() {
            return Err(StoreError::InvalidKitFile);
        }
        let verified = Self::recovery_dek(&pending.rotation.header.auth, code)?;
        if !bool::from(verified.ct_eq(&*pending.rotation.key)) {
            return Err(StoreError::InvalidRecoveryKey);
        }
        Ok(identifier(code))
    }

    pub(crate) fn activate_kit_pdf(&mut self, expected: &str) -> Result<(), StoreError> {
        // Le chemin reste dans Rust. Une ancienne fiche ne peut pas activer un autre kit.
        let path = self
            .pending_kit
            .as_ref()
            .and_then(|kit| kit.saved.as_deref())
            .ok_or(StoreError::InvalidRotation)?;
        if self.verify_kit_pdf(path)? != expected {
            return Err(StoreError::InvalidKitFile);
        }
        let pending = self
            .pending_kit
            .take()
            .filter(|p| !p.expired())
            .ok_or(StoreError::InvalidRotation)?;
        self.commit_rotation(pending.rotation)
    }

    #[cfg(test)]
    pub(crate) fn confirm_kit(&mut self, code: &str) -> Result<(), StoreError> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test.pdf");
        let id = self.save_kit_pdf(&path, code)?;
        self.activate_kit_pdf(&id)
    }
}
