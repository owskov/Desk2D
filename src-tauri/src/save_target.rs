//! Native destinations are bound to an exact opened revision or a confirmed picker write.
use std::{
    collections::{hash_map::DefaultHasher, VecDeque},
    fs::{self, File},
    hash::Hasher,
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
};

const CHANGED: &str = "The file changed outside Desk2D. Use Save As to save a separate copy.";

#[derive(Clone, Debug)]
pub(crate) struct Target {
    pub path: PathBuf,
    fingerprint: Option<u64>,
}

fn fingerprint(path: &Path) -> Result<Option<u64>, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) if m.is_file() => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        _ => return Err(CHANGED.into()),
    };
    let mut file = File::open(path).map_err(|_| CHANGED)?;
    let mut hash = DefaultHasher::new();
    let mut buf = vec![0; 65536];
    let mut len = 0;
    loop {
        let n = file.read(&mut buf).map_err(|_| CHANGED)?;
        if n == 0 {
            break;
        }
        hash.write(&buf[..n]);
        len += n as u64;
        if len > meta.len() {
            return Err(CHANGED.into());
        }
    }
    if len != meta.len() {
        return Err(CHANGED.into());
    }
    Ok(Some(hash.finish()))
}

impl Target {
    pub fn from_open(path: PathBuf, hashes: &[String]) -> Result<Self, String> {
        use sha2::{Digest, Sha256};
        let meta = fs::symlink_metadata(&path).map_err(|_| CHANGED)?;
        if !meta.is_file()
            || meta.permissions().readonly()
            || meta.len() == 0
            || meta.len().div_ceil(4 << 20) != hashes.len() as u64
        {
            return Err(CHANGED.into());
        }
        let mut file = File::open(&path).map_err(|_| CHANGED)?;
        let mut hash = DefaultHasher::new();
        let mut buf = vec![0; 4 << 20];
        let mut left = meta.len();
        for digest in hashes {
            let part = &mut buf[..left.min(4 << 20) as usize];
            file.read_exact(part).map_err(|_| CHANGED)?;
            if Sha256::digest(&*part)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
                != *digest
            {
                return Err(CHANGED.into());
            }
            hash.write(part);
            left -= part.len() as u64;
        }
        Ok(Self::written(path, hash.finish()))
    }

    pub fn exists(&self) -> bool {
        self.fingerprint.is_some()
    }

    pub fn capture(path: PathBuf) -> Result<Self, String> {
        Ok(Self {
            fingerprint: fingerprint(&path)?,
            path,
        })
    }
    pub fn verify(&self) -> Result<(), String> {
        if fingerprint(&self.path)? != self.fingerprint {
            return Err(CHANGED.into());
        }
        Ok(())
    }
    pub fn written(path: PathBuf, hash: u64) -> Self {
        Self {
            path,
            fingerprint: Some(hash),
        }
    }
}

#[derive(Default)]
pub(crate) struct SavedDrawings(Mutex<VecDeque<(String, String, Target)>>);

impl SavedDrawings {
    pub fn remember(&self, window: &str, key: Option<String>, target: Target) {
        let Some(key) = key.filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        else {
            return;
        };
        let Ok(mut entries) = self.0.lock() else {
            return;
        };
        entries.retain(|(w, k, _)| w != window || *k != key);
        if entries.len() >= 512 {
            entries.pop_front();
        }
        entries.push_back((window.to_owned(), key, target));
    }

    pub fn resolve(&self, window: &str, key: &str, name: &str) -> Result<Target, String> {
        let entries = self.0.lock().map_err(|_| CHANGED)?;
        let (_, _, target) = entries
            .iter()
            .find(|(w, k, t)| {
                w == window && k == key && t.path.file_name().and_then(|n| n.to_str()) == Some(name)
            })
            .ok_or("Save destination unavailable. Use Save As to choose the file again.")?;
        Ok(target.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_picked_basenames_are_never_sanitized_for_repeat_writes() {
        let bindings = SavedDrawings::default();
        let key = "1234567890abcdef1234567890abcdef";
        for name in [".plate.f2d".to_string(), format!("{}.f2d", "x".repeat(181))] {
            let path = std::env::temp_dir().join(&name);
            bindings.remember(
                "main",
                Some(key.to_owned()),
                Target::written(path.clone(), 42),
            );
            assert_eq!(bindings.resolve("main", key, &name).unwrap().path, path);
            assert!(bindings
                .resolve("main", key, &crate::sanitize_export_filename(&name))
                .is_err());
        }
    }

    #[test]
    fn repeat_save_requires_the_selected_file_and_detects_same_length_changes() {
        let name = format!("desk2d-{}-repeat.f2d", std::process::id());
        let path = std::env::temp_dir().join(&name);
        let key = "1234567890abcdef1234567890abcdef";
        let targets = SavedDrawings::default();
        fs::write(&path, b"current").unwrap();
        targets.remember(
            "main",
            Some(key.to_owned()),
            Target::capture(path.clone()).unwrap(),
        );
        assert!(targets.resolve("other", key, &name).is_err());
        assert!(targets.resolve("main", key, "other.f2d").is_err());
        let dest = targets.resolve("main", key, &name).unwrap();
        dest.verify().unwrap();
        fs::write(&path, b"changed").unwrap();
        assert!(dest.verify().is_err());
        fs::remove_file(path).unwrap();
        assert!(dest.verify().is_err());
    }
}
