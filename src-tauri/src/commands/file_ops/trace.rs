//! Freeze MaaTrace files before ZIP sizing and writing. Directory handles anchor
//! traversal even when another process renames entries under a shared trace root.
use super::{encode_archive_path, has_extension, ExportEntry};
use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, OpenOptions};
use std::collections::BTreeMap;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

#[derive(PartialEq, Eq)]
struct Stamp {
    device: u64,
    inode: u64,
    size: u64,
    modified: std::time::SystemTime,
}

fn changed() -> io::Error {
    io::Error::other("MaaTrace 会话在导出期间发生变化，请在任务停止后重试")
}

fn scan(
    root: &Dir,
    mut visit: impl FnMut(&Path, File, u64) -> io::Result<()>,
) -> io::Result<BTreeMap<PathBuf, Stamp>> {
    let mut files = BTreeMap::new();
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }

    let mut add = |dir: &Dir, name: &Path, relative: PathBuf| -> io::Result<()> {
        let file = dir.open_with(name, &options)?;
        let meta = file.metadata()?;
        if !meta.is_file() {
            return Err(changed());
        }
        let stamp = Stamp {
            device: meta.dev(),
            inode: meta.ino(),
            size: meta.len(),
            modified: meta.modified()?.into_std(),
        };
        visit(&relative, file, stamp.size)?;
        files.insert(relative, stamp);
        Ok(())
    };

    for session in root.entries()? {
        let session = session?;
        let session_name = PathBuf::from(session.file_name());
        if !session_name.to_string_lossy().starts_with("session-") || !session.file_type()?.is_dir()
        {
            continue;
        }
        let dir = root.open_dir_nofollow(&session_name)?;
        for entry in dir.entries()? {
            let entry = entry?;
            let name = entry.file_name();
            let path = Path::new(&name);
            let extensions: &[&str] = match name.to_str() {
                Some("manifest.json" | "events.jsonl") => {
                    if entry.file_type()?.is_file() {
                        add(&dir, path, session_name.join(path))?;
                    }
                    continue;
                }
                Some("configs") => &["json"],
                Some("artifacts") => &["png", "bin"],
                _ => continue,
            };
            if entry.file_type()?.is_dir() {
                let subdir = dir.open_dir_nofollow(path)?;
                for item in subdir.entries()? {
                    let item = item?;
                    let filename = item.file_name();
                    let filename = Path::new(&filename);
                    if has_extension(filename, extensions) && item.file_type()?.is_file() {
                        add(&subdir, filename, session_name.join(path).join(filename))?;
                    }
                }
            }
        }
    }
    Ok(files)
}

pub(super) fn stage(root: &Path, staging: &Path) -> io::Result<Vec<ExportEntry>> {
    let absolute = std::path::absolute(root)?;
    let root = match std::fs::symlink_metadata(&absolute) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err),
        Ok(meta) if meta.is_symlink() => return Ok(Vec::new()),
        Ok(_) => match (absolute.parent(), absolute.file_name()) {
            (Some(parent), Some(name)) => {
                Dir::open_ambient_dir(parent, cap_std::ambient_authority())?
                    .open_dir_nofollow(name)?
            }
            _ => Dir::open_ambient_dir(absolute, cap_std::ambient_authority())?,
        },
    };
    let mut entries = Vec::new();
    let before = scan(&root, |relative, file, size| {
        let archive_path = encode_archive_path(relative).ok_or_else(changed)?;
        let staged = staging
            .join(format!("trace-{}", entries.len()))
            .with_extension(relative.extension().unwrap_or_default());
        let mut target = std::fs::File::create_new(&staged)?;
        if io::copy(&mut file.take(size), &mut target)? != size {
            return Err(changed());
        }
        entries.push(ExportEntry {
            source_path: staged,
            archive_name: format!("maa-traces/{archive_path}"),
        });
        Ok(())
    })?;
    if before != scan(&root, |_, _, _| Ok(()))? {
        return Err(changed());
    }
    entries.sort_by(|a, b| a.archive_name.cmp(&b.archive_name));
    Ok(entries)
}
