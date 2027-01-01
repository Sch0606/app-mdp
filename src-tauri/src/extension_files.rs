//! L’extension n’est pas publiée sur une boutique : ses fichiers sont embarqués dans
//! Clave, puis copiés dans un dossier que l’utilisateur choisit depuis son navigateur.
use std::{fs, io, path::Path};

pub(crate) const FOLDER: &str = "Clave - Extension navigateur";

macro_rules! files {
    ($($name:literal),+ $(,)?) => {
        &[$(($name, include_bytes!(concat!("../../browser-extension/", $name)) as &[u8])),+]
    };
}

const FILES: &[(&str, &[u8])] = files![
    "autofill-core.js",
    "channel.js",
    "content-script.js",
    "options.html",
    "options.js",
    "pairing.js",
    "service-worker.js",
    "icons/16x16.png",
    "icons/32x32.png",
    "icons/48x48.png",
    "icons/128x128.png",
    // En dernier : il annonce la version une fois les autres fichiers en place.
    "manifest.json",
];

fn real_dir(path: &Path) -> io::Result<()> {
    match fs::create_dir(path) {
        Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(error),
        _ => {}
    }
    // Ne jamais écrire à travers un lien posé à la place du dossier.
    if fs::symlink_metadata(path)?.is_dir() {
        Ok(())
    } else {
        Err(io::ErrorKind::AlreadyExists.into())
    }
}

/// Crée ou met à jour le dossier. Seuls les fichiers de l’extension sont remplacés.
pub(crate) fn write(folder: &Path) -> io::Result<()> {
    real_dir(folder)?;
    real_dir(&folder.join("icons"))?;
    for (name, bytes) in FILES {
        let target = folder.join(name);
        if fs::symlink_metadata(&target).is_ok_and(|meta| !meta.is_file()) {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        if fs::read(&target).is_ok_and(|current| current == *bytes) {
            continue;
        }
        fs::write(target, bytes)?;
    }
    Ok(())
}

/// Met à jour un dossier déjà créé. Rend `false` s’il n’existe plus.
pub(crate) fn refresh(folder: &Path) -> io::Result<bool> {
    if !fs::exists(folder.join("manifest.json"))? {
        return Ok(false);
    }
    write(folder)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sources(dir: &Path, prefix: &str, found: &mut Vec<String>) {
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let name = format!("{prefix}{}", entry.file_name().to_string_lossy());
            if entry.file_type().unwrap().is_dir() {
                sources(&entry.path(), &format!("{name}/"), found);
            } else if name != "README.md" {
                found.push(name);
            }
        }
    }

    #[test]
    fn every_extension_file_is_embedded() {
        let mut found = Vec::new();
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../browser-extension");
        sources(&source, "", &mut found);
        let mut embedded: Vec<_> = FILES.iter().map(|(name, _)| name.to_string()).collect();
        found.sort();
        embedded.sort();
        assert_eq!(embedded, found);
    }

    #[test]
    fn writing_twice_updates_only_extension_files() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join(FOLDER);
        write(&folder).unwrap();
        fs::write(folder.join("manifest.json"), "ancien").unwrap();
        fs::write(folder.join("personnel.txt"), "à garder").unwrap();
        write(&folder).unwrap();
        for (name, bytes) in FILES {
            assert_eq!(&fs::read(folder.join(name)).unwrap(), bytes);
        }
        assert_eq!(
            fs::read_to_string(folder.join("personnel.txt")).unwrap(),
            "à garder"
        );
    }

    #[test]
    fn an_update_refreshes_the_folder_but_never_recreates_it() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join(FOLDER);
        assert!(!refresh(&folder).unwrap());
        assert!(!folder.exists());
        write(&folder).unwrap();
        fs::write(folder.join("service-worker.js"), "ancien").unwrap();
        assert!(refresh(&folder).unwrap());
        let (_, bytes) = FILES
            .iter()
            .find(|(name, _)| *name == "service-worker.js")
            .unwrap();
        assert_eq!(&fs::read(folder.join("service-worker.js")).unwrap(), bytes);
    }

    #[test]
    fn a_file_in_place_of_the_folder_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join(FOLDER);
        fs::write(&folder, "à garder").unwrap();
        assert!(write(&folder).is_err());
        assert_eq!(fs::read_to_string(&folder).unwrap(), "à garder");
    }
}
