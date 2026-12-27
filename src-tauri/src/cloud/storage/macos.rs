use super::{Backend, DeviceWriteError, Secret};
use objc2_core_foundation::{CFBoolean, CFData, CFDictionary, CFRetained, CFString, CFType};
use objc2_security::{
    errSecItemNotFound, errSecMissingEntitlement, errSecSuccess, kSecAttrAccessible,
    kSecAttrAccessibleWhenUnlockedThisDeviceOnly, kSecAttrAccount, kSecAttrService,
    kSecAttrSynchronizable, kSecClass, kSecClassGenericPassword, kSecReturnData,
    kSecUseDataProtectionKeychain, kSecValueData, SecItemAdd, SecItemCopyMatching, SecItemDelete,
    SecItemUpdate,
};
use std::ptr::{self, NonNull};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(in crate::cloud) enum Keychain {
    DataProtection,
    Login,
}

fn dictionary(pairs: &[(&CFType, &CFType)]) -> CFRetained<CFDictionary> {
    let (keys, values): (Vec<_>, Vec<_>) = pairs.iter().copied().unzip();
    // SAFETY : le dictionnaire conserve uniquement des objets Core Foundation.
    unsafe { CFRetained::cast_unchecked(CFDictionary::from_slices(&keys, &values)) }
}

fn query(chain: Keychain, slot: &str, extra: &[(&CFType, &CFType)]) -> CFRetained<CFDictionary> {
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
                CFBoolean::new(chain == Keychain::DataProtection).as_ref(),
            ),
        ]
    };
    // Le trousseau de session ne prend pas en charge les attributs iCloud.
    if chain == Keychain::DataProtection {
        pairs.push((
            unsafe { kSecAttrSynchronizable }.as_ref(),
            CFBoolean::new(false).as_ref(),
        ));
    }
    pairs.extend_from_slice(extra);
    dictionary(&pairs)
}

impl Keychain {
    fn store(&self, slot: &str, data: &[u8], create_only: bool) -> i32 {
        let value = CFData::from_bytes(data);
        // SAFETY : les dictionnaires conservent les attributs pendant les appels.
        unsafe {
            let mut attrs: Vec<(&CFType, &CFType)> = vec![(kSecValueData.as_ref(), value.as_ref())];
            if *self == Self::DataProtection {
                attrs.push((
                    kSecAttrAccessible.as_ref(),
                    kSecAttrAccessibleWhenUnlockedThisDeviceOnly.as_ref(),
                ));
            }
            if !create_only {
                let status = SecItemUpdate(&query(*self, slot, &[]), &dictionary(&attrs));
                if status != errSecItemNotFound {
                    return status;
                }
            }
            SecItemAdd(&query(*self, slot, &attrs), ptr::null_mut())
        }
    }
}

impl Backend for Keychain {
    fn login_keychain(&self) -> Option<&dyn Backend> {
        Some(&Self::Login)
    }

    fn add_device(&self, slot: &str, data: &[u8]) -> Result<(), DeviceWriteError> {
        // L’ajout exclusif ne remplace jamais une identité. Seule l’absence
        // du droit de signature permet de proposer le trousseau de session.
        let status = self.store(slot, data, true);
        if status == errSecSuccess {
            Ok(())
        } else if status == errSecMissingEntitlement && *self == Self::DataProtection {
            Err(DeviceWriteError::MissingEntitlement)
        } else {
            Err(DeviceWriteError::Unavailable)
        }
    }

    fn read(&self, slot: &str) -> Result<Option<Secret>, ()> {
        let query = query(
            *self,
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
        (self.store(slot, data, false) == errSecSuccess)
            .then_some(())
            .ok_or(())
    }

    fn delete(&self, slot: &str) -> Result<(), ()> {
        // SAFETY : recherche limitée au service et au compte d’installation.
        let status = unsafe { SecItemDelete(&query(*self, slot, &[])) };
        (status == errSecSuccess || status == errSecItemNotFound)
            .then_some(())
            .ok_or(())
    }
}
