use super::{Backend, Native, Secret};
use secret_service::{blocking::SecretService, EncryptionType};
use std::collections::HashMap;

enum Operation<'a> {
    Read,
    Write(&'a [u8]),
    Delete,
}

fn access(slot: &str, operation: Operation<'_>) -> Result<Option<Secret>, ()> {
    // Attributs publics sans identité Auth ni jeton. Aucun déverrouillage automatique.
    let service = SecretService::connect(EncryptionType::Dh).map_err(|_| ())?;
    let collection = service.get_default_collection().map_err(|_| ())?;
    collection.ensure_unlocked().map_err(|_| ())?;
    let content_type = if slot.starts_with("device.") {
        "application/octet-stream"
    } else {
        "application/json"
    };
    let attributes = HashMap::from([("application", "com.clave.desktop.cloud"), ("slot", slot)]);
    let items = collection
        .search_items(attributes.clone())
        .map_err(|_| ())?;
    match items.as_slice() {
        [] => {
            if let Operation::Write(data) = operation {
                collection
                    .create_item("Clave Cloud", attributes, data, false, content_type)
                    .map_err(|_| ())?;
            }
        }
        [item] => {
            item.ensure_unlocked().map_err(|_| ())?;
            match operation {
                Operation::Read => {
                    return item
                        .get_secret()
                        .map(|bytes| Some(Secret::new(bytes)))
                        .map_err(|_| ())
                }
                Operation::Write(data) => {
                    item.set_secret(data, content_type).map_err(|_| ())?
                }
                Operation::Delete => item.delete().map_err(|_| ())?,
            }
        }
        _ => return Err(()),
    }
    Ok(None)
}

impl Backend for Native {
    fn read(&self, slot: &str) -> Result<Option<Secret>, ()> {
        access(slot, Operation::Read)
    }

    fn write(&self, slot: &str, data: &[u8]) -> Result<(), ()> {
        access(slot, Operation::Write(data)).map(|_| ())
    }

    fn delete(&self, slot: &str) -> Result<(), ()> {
        access(slot, Operation::Delete).map(|_| ())
    }
}
