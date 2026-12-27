use super::{Backend, Native, Secret};
use std::ptr;
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_NOT_FOUND},
    Security::Credentials::*,
};

fn target(slot: &str) -> Vec<u16> {
    format!("Clave/Cloud/{slot}\0").encode_utf16().collect()
}

impl Backend for Native {
    fn read(&self, slot: &str) -> Result<Option<Secret>, ()> {
        let mut raw = ptr::null_mut();
        let name = target(slot);
        // SAFETY : cible terminée par NUL, sortie allouée par CredReadW uniquement en cas de succès.
        unsafe {
            if CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut raw) == 0 {
                return if GetLastError() == ERROR_NOT_FOUND {
                    Ok(None)
                } else {
                    Err(())
                };
            }
            let item = raw.as_ref().ok_or(())?;
            let result = if item.CredentialBlob.is_null()
                || !(1..=CRED_MAX_CREDENTIAL_BLOB_SIZE).contains(&item.CredentialBlobSize)
                || item.Persist != CRED_PERSIST_LOCAL_MACHINE
            {
                Err(())
            } else {
                let bytes = std::slice::from_raw_parts_mut(
                    item.CredentialBlob,
                    item.CredentialBlobSize as usize,
                );
                let copy = Secret::new(bytes.to_vec());
                zeroize::Zeroize::zeroize(bytes);
                Ok(Some(copy))
            };
            CredFree(raw.cast());
            result
        }
    }

    fn write(&self, slot: &str, data: &[u8]) -> Result<(), ()> {
        if data.is_empty() || data.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
            return Err(());
        }
        let mut name = target(slot);
        let item = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: name.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            CredentialBlobSize: data.len() as u32,
            CredentialBlob: data.as_ptr().cast_mut(),
            ..Default::default()
        };
        // SAFETY : le nom et les données restent vivants pendant cet appel en lecture seule.
        (unsafe { CredWriteW(&item, 0) } != 0)
            .then_some(())
            .ok_or(())
    }

    fn delete(&self, slot: &str) -> Result<(), ()> {
        let name = target(slot);
        // SAFETY : suppression limitée à cette cible générique terminée par NUL.
        unsafe {
            if CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) != 0
                || GetLastError() == ERROR_NOT_FOUND
            {
                Ok(())
            } else {
                Err(())
            }
        }
    }
}
