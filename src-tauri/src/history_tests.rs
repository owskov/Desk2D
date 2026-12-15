use super::*;
use crate::{commit_save_sink, open_save_sink, save_target::Target, write_save_sink};
use std::hash::Hasher;

fn sandbox(case: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "desk2d-versions-{}-{}-{case}",
        std::process::id(),
        now()
    ));
    fs::create_dir(&dir).unwrap();
    dir
}

fn save(t: Target, dir: &Path, bytes: &[u8]) -> Result<Target, String> {
    let mut sink = open_save_sink(&t.path)?;
    sink.guard = Some(t.clone());
    sink.recovery = Some((dir.to_owned(), 1 << 30));
    write_save_sink(&mut sink, bytes)?;
    let next = Target::written(t.path, sink.hash.finish());
    commit_save_sink(sink)?;
    next.verify()?;
    Ok(next)
}

#[test]
fn fifty_replacements_are_reversible_and_never_overwrite_another_application() {
    let folder = sandbox("repeat");
    let file = folder.join("part.dxf");
    let dir = folder.join("versions");
    fs::write(&file, b"00").unwrap();
    let mut t = Target::capture(file.clone()).unwrap();
    for i in 1..=50 {
        t = save(t, &dir, format!("{i:02}").as_bytes()).unwrap();
    }
    let entries = list(&dir).unwrap();
    assert_eq!(entries.len(), 50);
    let mut data: Vec<_> = entries
        .iter()
        .map(|e| fs::read_to_string(&e.path).unwrap())
        .collect();
    data.sort();
    assert_eq!(data, (0..50).map(|i| format!("{i:02}")).collect::<Vec<_>>());
    assert_eq!(fs::read(&file).unwrap(), b"50");
    fs::write(&file, b"XY").unwrap();
    assert!(save(t, &dir, b"51").is_err());
    assert_eq!(fs::read(&file).unwrap(), b"XY");
    assert_eq!(list(&dir).unwrap().len(), 50);
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 2);
    prune(&dir, &entries[0].id, 4).unwrap();
    assert_eq!(list(&dir).unwrap().len(), 2);
    fs::remove_dir_all(folder).unwrap();
}

#[test]
fn damaged_stage_or_unavailable_recovery_store_cannot_replace_the_source() {
    let folder = sandbox("error");
    let file = folder.join("source.dwg");
    fs::write(&file, b"original").unwrap();
    let target = Target::capture(file.clone()).unwrap();
    assert!(save(target.clone(), &file, b"new").is_err());
    assert!(protect(&folder.join("history"), &target, 3).is_err());
    let mut sink = open_save_sink(&file).unwrap();
    sink.guard = Some(target);
    write_save_sink(&mut sink, b"expected").unwrap();
    sink.file.set_len(1).unwrap();
    assert!(commit_save_sink(sink).is_err());
    assert_eq!(fs::read(file).unwrap(), b"original");
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
    fs::remove_dir_all(folder).unwrap();
}

#[test]
fn only_actual_bytes_of_the_opened_revision_enable_direct_save() {
    use sha2::{Digest, Sha256};
    let folder = sandbox("source");
    let file = folder.join("drawing.f2d");
    let bytes = vec![77; (4 << 20) + 17];
    fs::write(&file, &bytes).unwrap();
    let digests: Vec<String> = bytes
        .chunks(4 << 20)
        .map(|c| {
            Sha256::digest(c)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect()
        })
        .collect();
    Target::from_open(file.clone(), &digests)
        .unwrap()
        .verify()
        .unwrap();
    fs::write(&file, vec![78; bytes.len()]).unwrap();
    assert!(Target::from_open(file, &digests).is_err());
    fs::remove_dir_all(folder).unwrap();
}
