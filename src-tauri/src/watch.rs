use crate::session::same_path;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    sync::mpsc::{self, Receiver, RecvTimeoutError, Sender},
    thread,
    time::{Duration, Instant, SystemTime},
};

const POLL: Duration = Duration::from_secs(2);
const DEBOUNCE: Duration = Duration::from_millis(100);

enum Message {
    Files(Vec<PathBuf>),
    Check(Vec<PathBuf>),
    Native(notify::Result<Event>),
    Stop,
}

pub struct FileMonitor(Sender<Message>);

pub enum FileUpdate {
    Checked(Vec<FileStatus>),
    Changed(Vec<FileStatus>),
}

pub struct FileStatus {
    pub path: PathBuf,
    pub missing: bool,
}

impl FileMonitor {
    pub fn new(update: impl Fn(FileUpdate) + Send + 'static) -> Self {
        let (tx, rx) = mpsc::channel();
        let events = tx.clone();
        thread::spawn(move || {
            let native = notify::recommended_watcher(move |event| {
                let _ = events.send(Message::Native(event));
            }).ok();
            run(rx, native, update);
        });
        Self(tx)
    }

    pub fn set_files(&self, paths: Vec<PathBuf>) {
        let _ = self.0.send(Message::Files(paths));
    }

    pub fn check_files(&self, paths: Vec<PathBuf>) {
        if !paths.is_empty() {
            let _ = self.0.send(Message::Check(paths));
        }
    }
}

impl Drop for FileMonitor {
    fn drop(&mut self) { let _ = self.0.send(Message::Stop); }
}

#[derive(PartialEq)]
struct Stamp(u64, Option<SystemTime>);
type FileStamp = Result<Stamp, io::ErrorKind>;

fn stamp(path: &Path) -> FileStamp {
    fs::metadata(path).map(|m| Stamp(m.len(), m.modified().ok())).map_err(|e| e.kind())
}

fn sync_directories(watcher: &mut Option<RecommendedWatcher>, watched: &mut HashSet<PathBuf>, files: &HashMap<PathBuf, FileStamp>) {
    let Some(watcher) = watcher.as_mut() else { return };
    let wanted: HashSet<_> = files.keys().filter_map(|p| p.parent().map(Path::to_owned)).collect();
    watched.retain(|dir| {
        if wanted.contains(dir) && dir.is_dir() { return true; }
        let _ = watcher.unwatch(dir);
        false
    });
    for dir in wanted {
        if !watched.contains(&dir) && watcher.watch(&dir, RecursiveMode::NonRecursive).is_ok() {
            watched.insert(dir);
        }
    }
}

fn run(rx: Receiver<Message>, mut watcher: Option<RecommendedWatcher>, update: impl Fn(FileUpdate)) {
    let mut files = HashMap::<PathBuf, FileStamp>::new();
    let mut directories = HashSet::new();
    let mut dirty = HashSet::new();
    let mut flush_at = None;
    let mut poll_at = Instant::now() + POLL;
    loop {
        let message = if files.is_empty() {
            rx.recv().map_err(|_| RecvTimeoutError::Disconnected)
        } else {
            let deadline = flush_at.unwrap_or(poll_at).min(poll_at);
            rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
        };
        match message {
            Ok(Message::Files(paths)) => {
                let wanted: HashSet<_> = paths.into_iter().collect();
                files.retain(|path, _| wanted.contains(path));
                dirty.retain(|path| wanted.contains(path));
                for path in wanted {
                    if !files.contains_key(&path) {
                        files.insert(path.clone(), stamp(&path));
                        dirty.insert(path);
                    }
                }
                sync_directories(&mut watcher, &mut directories, &files);
            }
            Ok(Message::Check(paths)) => {
                let statuses = paths.into_iter().filter(|path| !files.contains_key(path))
                    .map(|path| FileStatus {
                        missing: matches!(stamp(&path), Err(io::ErrorKind::NotFound)),
                        path,
                    }).collect();
                update(FileUpdate::Checked(statuses));
            }
            Ok(Message::Native(Ok(event))) if !event.need_rescan() => {
                if !matches!(event.kind, EventKind::Access(_)) {
                    for path in files.keys() {
                        if event.paths.iter().any(|p| same_path(p, path) || path.starts_with(p)) {
                            dirty.insert(path.clone());
                        }
                    }
                }
            }
            Ok(Message::Native(_)) => dirty.extend(files.keys().cloned()),
            Ok(Message::Stop) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }

        let now = Instant::now();
        if now >= poll_at {
            // Missing parent directories and some network drives cannot be watched.
            sync_directories(&mut watcher, &mut directories, &files);
            for (path, previous) in &mut files {
                let current = stamp(path);
                if *previous != current {
                    *previous = current;
                    dirty.insert(path.clone());
                }
            }
            poll_at = now + POLL;
        }
        if !dirty.is_empty() {
            let deadline = *flush_at.get_or_insert(now + DEBOUNCE);
            if now >= deadline {
                let statuses = dirty.drain().filter_map(|path| {
                    let previous = files.get_mut(&path)?;
                    *previous = stamp(&path);
                    Some(FileStatus {
                        missing: matches!(previous, Err(io::ErrorKind::NotFound)),
                        path,
                    })
                }).collect();
                update(FileUpdate::Changed(statuses));
                flush_at = None;
            }
        } else {
            flush_at = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_atomic_saves_deletion_and_recreated_parent() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("notes");
        let path = directory.join("live.md");
        let (tx, rx) = mpsc::channel();
        let monitor = FileMonitor::new(move |update| { let _ = tx.send(update); });
        let wait = |missing| {
            let deadline = Instant::now() + POLL * 3;
            loop {
                let remaining = deadline.saturating_duration_since(Instant::now());
                let FileUpdate::Changed(statuses) = rx.recv_timeout(remaining).expect("file change notification")
                    else { panic!("expected a change notification") };
                if statuses.iter().any(|status| status.path == path && status.missing == missing) {
                    break;
                }
            }
        };
        monitor.set_files(vec![path.clone()]);
        wait(true);
        fs::create_dir(&directory).unwrap();
        fs::write(&path, "one").unwrap();
        wait(false);
        let replacement = directory.join("temporary");
        fs::write(&replacement, "two").unwrap();
        fs::rename(replacement, &path).unwrap();
        wait(false);
        fs::remove_dir_all(&directory).unwrap();
        wait(true);
        fs::create_dir(&directory).unwrap();
        fs::write(&path, "three").unwrap();
        wait(false);
    }
}
