use super::{Backend, Native, Secret};
use objc2_core_foundation::{CFBoolean, CFData, CFDictionary, CFRetained, CFString, CFType};
use objc2_security::{
    errSecItemNotFound, errSecSuccess, kSecAttrAccessible,
    kSecAttrAccessibleWhenUnlockedThisDeviceOnly, kSecAttrAccount, kSecAttrService,
    kSecAttrSynchronizable, kSecClass, kSecClassGenericPassword, kSecReturnData,
    kSecUseDataProtectionKeychain, kSecValueData, SecItemAdd, SecItemCopyMatching, SecItemDelete,
    SecItemUpdate,
};
use std::ptr::{self, NonNull};

fn dictionary(pairs: &[(&CFType, &CFType)]) -> CFRetained<CFDictionary> {
    let (keys, values): (Vec<_>, Vec<_>) = pairs.iter().copied().unzip();
    // SAFETY : le dictionnaire conserve uniquement des objets Core Foundation.
    unsafe { CFRetained::cast_unchecked(CFDictionary::from_slices(&keys, &values)) }
}

fn query(slot: &str, extra: &[(&CFType, &CFType)]) -> CFRetained<CFDictionary> {
    let service = CFString::from_str("com.clave.desktop.cloud");
    let account = CFString::from_str(slot);
    // SAFETY : constantes exportées par Security.framework.
    let mut pairs: Vec<(&CFType, &CFType)> = unsafe {
        vec![
            (kSecClass.as_ref(), kSecClassGenericPassword.as_ref()),
            (kSecAttrService.as_ref(), service.as_ref()),
            (kSecAttrAccount.as_ref(), account.as_ref()),
            (
                kSecUseDataProtectionKeychain.as_ref(),
                CFBoolean::new(true).as_ref(),
            ),
            (
                kSecAttrSynchronizable.as_ref(),
                CFBoolean::new(false).as_ref(),
            ),
        ]
    };
    pairs.extend_from_slice(extra);
    dictionary(&pairs)
}

impl Backend for Native {
    fn read(&self, slot: &str) -> Result<Option<Secret>, ()> {
        let query = query(
            slot,
            &[(
                unsafe { kSecReturnData }.as_ref(),
                CFBoolean::new(true).as_ref(),
            )],
        );
        let mut raw = ptr::null();
        // SAFETY : le résultat de CopyMatching est retenu et son type est vérifié avant lecture.
        let status = unsafe { SecItemCopyMatching(&query, &mut raw) };
        let result =
            NonNull::new(raw.cast_mut()).map(|p| unsafe { CFRetained::<CFType>::from_raw(p) });
        if status == errSecItemNotFound {
            return Ok(None);
        }
        if status != errSecSuccess {
            return Err(());
        }
        let data = result.ok_or(())?.downcast::<CFData>().map_err(|_| ())?;
        Ok(Some(Secret::new(data.to_vec())))
    }

    fn write(&self, slot: &str, data: &[u8]) -> Result<(), ()> {
        let value = CFData::from_bytes(data);
        // SAFETY : attributs retenus pendant les appels. Aucun repli sur le trousseau de connexion.
        unsafe {
            let attrs: &[(&CFType, &CFType)] = &[
                (
                    kSecAttrAccessible.as_ref(),
                    kSecAttrAccessibleWhenUnlockedThisDeviceOnly.as_ref(),
                ),
                (kSecValueData.as_ref(), value.as_ref()),
            ];
            let mut status = SecItemUpdate(&query(slot, &[]), &dictionary(attrs));
            if status == errSecItemNotFound {
                status = SecItemAdd(&query(slot, attrs), ptr::null_mut());
            }
            (status == errSecSuccess).then_some(()).ok_or(())
        }
    }

    fn delete(&self, slot: &str) -> Result<(), ()> {
        // SAFETY : recherche limitée au service et au compte d’installation.
        let status = unsafe { SecItemDelete(&query(slot, &[])) };
        (status == errSecSuccess || status == errSecItemNotFound)
            .then_some(())
            .ok_or(())
    }
}
