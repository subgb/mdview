use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Write},
    path::{Component, Path, PathBuf},
};

pub const EXTENSIONS: &[&str] = &["md", "markdown", "mdown", "mkd", "mkdn", "mdwn", "mdtxt", "mdtext"];
const CLOSED_TAB_LIMIT: usize = 5;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct ClosedTab {
    path: PathBuf,
    index: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Session {
    pub paths: Vec<PathBuf>,
    pub active: Option<PathBuf>,
    #[serde(rename = "watchedPaths", skip_serializing_if = "Vec::is_empty")]
    pub watched_paths: Vec<PathBuf>,
    #[serde(rename = "standardLineBreakPaths", skip_serializing_if = "Vec::is_empty")]
    pub standard_line_break_paths: Vec<PathBuf>,
    #[serde(rename = "scrollPositions", skip_serializing_if = "BTreeMap::is_empty")]
    pub scroll_positions: BTreeMap<PathBuf, f64>,
    #[serde(rename = "darkCodeMode")]
    pub dark_code_mode: bool,
    #[serde(rename = "recentlyClosed", skip_serializing_if = "Vec::is_empty")]
    recently_closed: Vec<ClosedTab>,
}

pub fn same_path(a: &Path, b: &Path) -> bool {
    a == b || (cfg!(windows) && a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase())
}

fn document_path(base: &Path, input: &Path) -> Option<PathBuf> {
    let extension = input.extension()?.to_str()?;
    if !EXTENSIONS.iter().any(|ext| extension.eq_ignore_ascii_case(ext)) {
        return None;
    }
    let mut normalized = PathBuf::new();
    for component in base.join(input).components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => { normalized.pop(); }
            other => normalized.push(other.as_os_str()),
        }
    }
    normalized.is_absolute().then_some(normalized)
}

impl Session {
    pub fn load(file: &Path) -> Self {
        let stored: Self = fs::read(file).ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let mut session = Self::default();
        session.open(Path::new(""), stored.paths.iter().filter(|p| p.is_absolute()));
        session.active = stored.active.as_deref().and_then(|p| session.find(p).cloned())
            .or_else(|| session.paths.first().cloned());
        session.watched_paths = session.open_subset(stored.watched_paths);
        session.standard_line_break_paths = session.open_subset(stored.standard_line_break_paths);
        session.dark_code_mode = stored.dark_code_mode;
        for tab in stored.recently_closed {
            if let Some(path) = document_path(Path::new(""), &tab.path) {
                if session.find(&path).is_none() {
                    session.remember_closed(path, tab.index);
                }
            }
        }
        session.set_scroll_positions(stored.scroll_positions);
        session
    }

    fn open_subset(&self, stored_paths: Vec<PathBuf>) -> Vec<PathBuf> {
        let mut paths = Vec::new();
        for path in stored_paths {
            if let Some(open) = self.find(&path) {
                if !paths.contains(open) {
                    paths.push(open.clone());
                }
            }
        }
        paths
    }

    pub fn save(&self, file: &Path) -> io::Result<()> {
        let directory = file.parent().ok_or(io::ErrorKind::InvalidInput)?;
        fs::create_dir_all(directory)?;
        let mut temp = tempfile::NamedTempFile::new_in(directory)?;
        serde_json::to_writer(&mut temp, self)?;
        temp.flush()?;
        temp.as_file().sync_all()?;
        temp.persist(file)?;
        Ok(())
    }

    pub fn find(&self, path: &Path) -> Option<&PathBuf> {
        self.paths.iter().find(|p| same_path(p, path))
    }

    pub fn open(&mut self, base: &Path, paths: impl IntoIterator<Item = impl AsRef<Path>>) {
        for input in paths {
            if let Some(path) = document_path(base, input.as_ref()) {
                if let Some(open) = self.find(&path) {
                    self.active = Some(open.clone());
                } else {
                    self.recently_closed.retain(|tab| !same_path(&tab.path, &path));
                    self.active = Some(path.clone());
                    self.paths.push(path);
                }
            }
        }
    }

    pub fn select(&mut self, path: &Path) {
        if let Some(open) = self.find(path) {
            self.active = Some(open.clone());
        }
    }

    pub fn move_tab(&mut self, path: &Path, target: &Path, after: bool) {
        let Some(from) = self.paths.iter().position(|open| same_path(open, path)) else { return; };
        let Some(target) = self.paths.iter().position(|open| same_path(open, target)) else { return; };
        let insert = target + usize::from(after);
        let to = insert - usize::from(from < insert);
        if from != to {
            let path = self.paths.remove(from);
            self.paths.insert(to, path);
        }
    }

    pub fn close(&mut self, path: &Path) {
        if let Some(index) = self.paths.iter().position(|p| same_path(p, path)) {
            let removed = self.paths.remove(index);
            self.watched_paths.retain(|watched| watched != &removed);
            self.standard_line_break_paths.retain(|path| path != &removed);
            if self.active.as_ref() == Some(&removed) {
                self.active = self.paths.get(index).or_else(|| self.paths.last()).cloned();
            }
            self.remember_closed(removed, index);
        }
    }

    pub fn toggle_watch(&mut self, path: &Path) {
        if let Some(open) = self.find(path).cloned() {
            Self::toggle_path(&mut self.watched_paths, open);
        }
    }

    pub fn toggle_standard_line_breaks(&mut self, path: &Path) {
        if let Some(open) = self.find(path).cloned() {
            Self::toggle_path(&mut self.standard_line_break_paths, open);
        }
    }

    pub fn set_scroll_positions(&mut self, positions: BTreeMap<PathBuf, f64>) {
        self.scroll_positions = positions.into_iter().filter_map(|(path, top)| {
            if !top.is_finite() || top <= 0.0 {
                return None;
            }
            let remembered = self.find(&path).or_else(|| {
                self.recently_closed.iter().find(|tab| same_path(&path, &tab.path))
                    .map(|tab| &tab.path)
            })?;
            Some((remembered.clone(), top))
        }).collect();
    }

    fn toggle_path(paths: &mut Vec<PathBuf>, path: PathBuf) {
        if let Some(index) = paths.iter().position(|existing| existing == &path) {
            paths.remove(index);
        } else {
            paths.push(path);
        }
    }

    fn remember_closed(&mut self, path: PathBuf, index: usize) {
        self.recently_closed.retain(|tab| !same_path(&tab.path, &path));
        self.recently_closed.push(ClosedTab { path, index });
        if self.recently_closed.len() > CLOSED_TAB_LIMIT {
            let forgotten = self.recently_closed.remove(0);
            self.scroll_positions.remove(&forgotten.path);
        }
    }

    pub fn can_reopen_closed(&self) -> bool {
        !self.recently_closed.is_empty()
    }

    pub fn reopen_closed(&mut self) {
        if let Some(tab) = self.recently_closed.pop() {
            let index = tab.index.min(self.paths.len());
            self.paths.insert(index, tab.path.clone());
            self.active = Some(tab.path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_order_and_selection_even_if_a_file_disappears() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("config/session.json");
        let first = root.path().join("说明.md");
        let second = root.path().join("notes.markdown");
        fs::write(&first, "hello").unwrap();
        let mut session = Session::default();
        session.open(root.path(), ["说明.md", "notes.markdown", "./说明.md", "image.png"]);
        assert_eq!(session.paths, [first.clone(), second.clone()]);
        assert_eq!(session.active.as_ref(), Some(&first));
        session.save(&file).unwrap();
        fs::remove_file(&first).unwrap();
        let mut restored = Session::load(&file);
        assert_eq!(restored, session);
        restored.close(&first);
        assert_eq!(restored.active.as_ref(), Some(&second));
        restored.close(&second);
        restored.save(&file).unwrap();
        assert!(restored.paths.is_empty());
        assert_eq!(restored.active, None);
        assert_eq!(Session::load(&file), restored);
    }

    #[test]
    fn saves_tab_moves_without_changing_the_active_document_or_its_options() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("session.json");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| root.path().join(name));
        let mut session = Session::default();
        session.open(root.path(), [&a, &b, &c]);
        session.select(&b);
        session.toggle_watch(&b);
        session.toggle_standard_line_breaks(&a);
        session.set_scroll_positions(BTreeMap::from([(b.clone(), 82.0)]));

        session.move_tab(&a, &c, true);
        assert_eq!(session.paths, [b.clone(), c.clone(), a.clone()]);
        session.move_tab(&c, &b, false);
        assert_eq!(session.paths, [c, b.clone(), a.clone()]);
        assert_eq!(session.active.as_ref(), Some(&b));
        assert_eq!(session.watched_paths, [b.clone()]);
        assert_eq!(session.standard_line_break_paths, [a.clone()]);
        assert_eq!(session.scroll_positions[&b], 82.0);

        let before = session.clone();
        session.move_tab(&b, &a, false);
        session.move_tab(&a, &a, true);
        session.move_tab(&a, &root.path().join("closed.md"), false);
        assert_eq!(session, before);
        session.save(&file).unwrap();
        assert_eq!(Session::load(&file), session);
    }

    #[test]
    fn reopens_in_reverse_order_at_the_old_position_even_after_restart() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("session.json");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| root.path().join(name));
        let legacy = serde_json::json!({ "paths": [&a, &b, &c], "active": &c });
        fs::write(&file, legacy.to_string()).unwrap();
        let mut session = Session::load(&file);
        session.close(&b);
        session.close(&c);
        session.close(&a);
        session.save(&file).unwrap();

        let mut session = Session::load(&file);
        for path in [&a, &c, &b] {
            session.reopen_closed();
            assert_eq!(session.active.as_ref(), Some(path));
        }
        assert_eq!(session.paths, [a, b, c]);
        let before = session.clone();
        session.reopen_closed();
        assert_eq!(session, before);
    }

    #[test]
    fn manually_reopened_file_is_skipped_when_restoring_closed_tabs() {
        let root = tempfile::tempdir().unwrap();
        let [a, b] = ["a.md", "b.md"].map(|name| root.path().join(name));
        let mut session = Session::default();
        session.open(root.path(), [&a, &b]);
        session.close(&a);
        session.close(&b);
        session.open(root.path(), ["./b.md"]);
        session.reopen_closed();
        assert_eq!(session.active.as_ref(), Some(&a));
        assert_eq!(session.paths, [a, b]);
        assert!(session.recently_closed.is_empty());
    }

    #[test]
    fn keeps_all_open_tabs_and_caps_legacy_closed_history_at_five() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("session.json");
        let paths: Vec<_> = (1..=7).map(|n| root.path().join(format!("open-{n}.md"))).collect();
        let closed_paths: Vec<_> = (1..=7).map(|n| root.path().join(format!("closed-{n}.md"))).collect();
        let legacy = Session {
            active: paths.last().cloned(),
            recently_closed: closed_paths.iter().enumerate().map(|(index, path)| {
                ClosedTab { path: path.clone(), index }
            }).collect(),
            paths,
            ..Session::default()
        };
        legacy.save(&file).unwrap();

        let mut restored = Session::load(&file);
        assert_eq!(restored.paths, legacy.paths);
        assert_eq!(restored.active, legacy.active);
        for path in closed_paths[2..].iter().rev() {
            restored.reopen_closed();
            assert_eq!(restored.active.as_ref(), Some(path));
        }
        let before = restored.clone();
        restored.reopen_closed();
        assert_eq!(restored, before);
    }

    #[test]
    fn watch_choices_survive_restart_until_the_tab_is_closed() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("session.json");
        let [a, b] = ["a.md", "b.md"].map(|name| root.path().join(name));
        let legacy = serde_json::json!({ "paths": [&a, &b], "active": &b });
        fs::write(&file, legacy.to_string()).unwrap();
        let mut session = Session::load(&file);
        assert!(session.watched_paths.is_empty());

        session.toggle_watch(&a);
        session.save(&file).unwrap();
        let mut session = Session::load(&file);
        assert_eq!(session.watched_paths, [a.clone()]);
        session.toggle_watch(&a);
        assert!(session.watched_paths.is_empty());
        session.toggle_watch(&a);
        session.close(&a);
        assert!(session.watched_paths.is_empty());
        session.reopen_closed();
        assert_eq!(session.active.as_ref(), Some(&a));
        assert!(session.watched_paths.is_empty());
    }

    #[test]
    fn line_break_options_are_saved_for_open_tabs_and_reset_on_reopen() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("session.json");
        let [a, b] = ["a.md", "b.md"].map(|name| root.path().join(name));
        let legacy = serde_json::json!({ "paths": [&a, &b], "active": &b });
        fs::write(&file, legacy.to_string()).unwrap();
        let mut session = Session::load(&file);
        assert!(session.standard_line_break_paths.is_empty());

        session.toggle_standard_line_breaks(&a);
        session.save(&file).unwrap();
        let mut restored = Session::load(&file);
        assert_eq!(restored.standard_line_break_paths, [a.clone()]);
        assert_eq!(restored.active.as_ref(), Some(&b));

        restored.toggle_standard_line_breaks(&b);
        restored.close(&a);
        restored.reopen_closed();
        assert_eq!(restored.active.as_ref(), Some(&a));
        assert_eq!(restored.standard_line_break_paths, [b.clone()]);

        restored.close(&b);
        restored.open(root.path(), [&b]);
        assert!(restored.standard_line_break_paths.is_empty());
    }

    #[test]
    fn restores_scroll_positions_for_open_and_recently_closed_tabs() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("session.json");
        let [a, b, c] = ["a.md", "b.md", "c.md"].map(|name| root.path().join(name));
        let mut session = Session::default();
        session.open(root.path(), [&a, &b]);
        session.close(&b);
        session.set_scroll_positions(BTreeMap::from([
            (a.clone(), 612.5), (b.clone(), 204.0), (c, 900.0),
        ]));
        session.save(&file).unwrap();

        let mut restored = Session::load(&file);
        assert_eq!(restored.scroll_positions, BTreeMap::from([(a, 612.5), (b.clone(), 204.0)]));
        restored.reopen_closed();
        assert_eq!(restored.active.as_ref(), Some(&b));
        assert_eq!(restored.scroll_positions.get(&b), Some(&204.0));
    }

    #[test]
    fn restores_dark_code_mode_without_open_tabs_and_ignores_the_legacy_theme() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("session.json");
        assert!(!Session::load(&file).dark_code_mode);
        fs::write(&file, r#"{"darkMode":true}"#).unwrap();
        assert!(!Session::load(&file).dark_code_mode);
        for enabled in [true, false] {
            let session = Session { dark_code_mode: enabled, ..Session::default() };
            session.save(&file).unwrap();
            assert_eq!(Session::load(&file), session);
        }
    }
}
