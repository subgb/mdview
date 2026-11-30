mod context_menu;
mod external_apps;

use base64::{engine::general_purpose::STANDARD, Engine};
use mdview::{document::{self, Document}, export::Export, session::Session, watch::{FileMonitor, FileUpdate}};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    path::{Component, Path, PathBuf},
    sync::{Mutex, MutexGuard},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    #[serde(flatten)]
    session: Session,
    missing_paths: HashSet<PathBuf>,
    revision: u64,
    open_sequence: u64,
    storage_error: Option<String>,
}

impl Snapshot {
    fn record_missing(&mut self, path: PathBuf, missing: bool) -> bool {
        if missing { self.missing_paths.insert(path) } else { self.missing_paths.remove(&path) }
    }
}

struct Workspace {
    view: Mutex<Snapshot>,
    config_file: PathBuf,
    monitor: FileMonitor,
    writes: Mutex<()>,
}

impl Workspace {
    fn lock(&self) -> MutexGuard<'_, Snapshot> {
        self.view.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn update(&self, app: &AppHandle, change: impl FnOnce(&mut Session)) -> Snapshot {
        self.modify(app, false, change)
    }

    fn open_documents(&self, app: &AppHandle, base: &Path, paths: Vec<PathBuf>) -> Snapshot {
        self.modify(app, true, |session| session.open(base, paths))
    }

    fn modify(&self, app: &AppHandle, opening: bool, change: impl FnOnce(&mut Session)) -> Snapshot {
        let mut view = self.lock();
        let before = view.session.clone();
        change(&mut view.session);
        if opening {
            view.open_sequence += 1;
        }
        if view.session == before && view.storage_error.is_none() {
            if opening {
                return Self::publish(app, view);
            }
            return view.clone();
        }
        if view.session.paths != before.paths {
            let Snapshot { session, missing_paths, .. } = &mut *view;
            missing_paths.retain(|path| session.paths.contains(path));
            self.monitor.check_files(session.paths.iter().filter(|path| !before.paths.contains(path)).cloned().collect());
        }
        if view.session.watched_paths != before.watched_paths {
            self.monitor.set_files(view.session.watched_paths.clone());
        }
        view.storage_error = view.session.save(&self.config_file).err().map(|e| document::io_message(&e));
        Self::publish(app, view)
    }

    fn apply_file_update(&self, app: &AppHandle, update: FileUpdate) {
        let (watched, statuses) = match update {
            FileUpdate::Checked(statuses) => (false, statuses),
            FileUpdate::Changed(statuses) => (true, statuses),
        };
        let mut view = self.lock();
        let mut changed_paths = Vec::new();
        let mut updated = false;
        for status in statuses {
            // A tab may have closed or its watch option changed since this check.
            if !view.session.paths.contains(&status.path) || view.session.watched_paths.contains(&status.path) != watched {
                continue;
            }
            if watched {
                changed_paths.push(status.path.clone());
            } else if view.session.active.as_ref() == Some(&status.path) {
                // The active document's read result supplies its status on tab selection.
                continue;
            }
            updated |= view.record_missing(status.path, status.missing);
        }
        if updated {
            Self::publish(app, view);
        } else {
            drop(view);
        }
        if !changed_paths.is_empty() {
            let _ = app.emit("files-changed", changed_paths);
        }
    }

    fn publish(app: &AppHandle, mut view: MutexGuard<'_, Snapshot>) -> Snapshot {
        view.revision += 1;
        let snapshot = view.clone();
        drop(view);
        let _ = app.emit("tabs-changed", &snapshot);
        snapshot
    }

    fn opened(&self, path: &Path) -> Result<PathBuf, String> {
        self.lock().session.find(path).cloned().ok_or_else(|| "This tab has been closed.".into())
    }
}

#[derive(Default)]
struct LaunchQueue(Mutex<Vec<(PathBuf, Vec<PathBuf>)>>);

#[tauri::command]
fn get_session(workspace: State<'_, Workspace>) -> Snapshot {
    workspace.lock().clone()
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Action {
    Open { paths: Vec<PathBuf>, source: Option<PathBuf> },
    Select { path: PathBuf },
    MoveTab { path: PathBuf, target: PathBuf, after: bool },
    Close { path: PathBuf },
    ToggleWatch { path: PathBuf },
    ToggleStandardLineBreaks { path: PathBuf },
    SaveScrollPositions { positions: BTreeMap<PathBuf, f64> },
    ToggleDarkCodeMode,
    ReopenClosed,
}

#[tauri::command]
fn edit_session(app: AppHandle, workspace: State<'_, Workspace>, action: Action) -> Result<Snapshot, String> {
    let snapshot = match action {
        Action::Open { paths, source } => {
            let base = match source {
                Some(source) => workspace.opened(&source)?.parent()
                    .ok_or("The document has no parent directory.")?.to_path_buf(),
                None => env::current_dir().map_err(|e| document::io_message(&e))?,
            };
            workspace.open_documents(&app, &base, paths)
        }
        Action::Select { path } => workspace.update(&app, |tabs| tabs.select(&path)),
        Action::MoveTab { path, target, after } => workspace.update(&app, |tabs| tabs.move_tab(&path, &target, after)),
        Action::Close { path } => workspace.update(&app, |tabs| tabs.close(&path)),
        Action::ToggleWatch { path } => workspace.update(&app, |tabs| tabs.toggle_watch(&path)),
        Action::ToggleStandardLineBreaks { path } => workspace.update(&app, |tabs| tabs.toggle_standard_line_breaks(&path)),
        Action::SaveScrollPositions { positions } => workspace.update(&app, |tabs| tabs.set_scroll_positions(positions)),
        Action::ToggleDarkCodeMode => workspace.update(&app, |tabs| tabs.dark_code_mode = !tabs.dark_code_mode),
        Action::ReopenClosed => workspace.update(&app, Session::reopen_closed),
    };
    Ok(snapshot)
}

#[tauri::command]
async fn read_document(app: AppHandle, workspace: State<'_, Workspace>, path: PathBuf) -> Result<Document, String> {
    let path = workspace.opened(&path)?;
    let (result, path) = tauri::async_runtime::spawn_blocking(move || (document::read(&path), path))
        .await.map_err(|err| err.to_string())?;
    let missing = match result {
        Document::Missing => Some(true),
        Document::Ready { .. } | Document::Error { retryable: false, .. } => Some(false),
        Document::Error { .. } => None,
    };
    if let Some(missing) = missing {
        let mut view = workspace.lock();
        if view.session.paths.contains(&path) && !view.session.watched_paths.contains(&path)
            && view.record_missing(path, missing) {
            Workspace::publish(&app, view);
        }
    }
    Ok(result)
}

#[tauri::command]
async fn write_document(app: AppHandle, workspace: State<'_, Workspace>, path: PathBuf, expected: String, text: String) -> Result<String, String> {
    let path = workspace.opened(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let workspace = app.state::<Workspace>();
        let _write = workspace.writes.lock().unwrap_or_else(|error| error.into_inner());
        document::write_edit(&path, &expected, &text).map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                "The file is missing.".into()
            } else {
                error.to_string()
            }
        })
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_document(window: tauri::Window, workspace: State<'_, Workspace>, source: PathBuf, export: Export) -> Result<(), String> {
    let source = workspace.opened(&source)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = window.dialog().file().set_parent(&window).set_file_name(export.suggested_name(&source));
        if let Some(directory) = source.parent() {
            dialog = dialog.set_directory(directory);
        }
        dialog = match &export {
            Export::Markdown => dialog.set_title("Save As Markdown").add_filter("Markdown", &["md"]),
            Export::Html(_) => dialog.set_title("Save As HTML").add_filter("HTML", &["html", "htm"]),
        };
        if let Some(file) = dialog.blocking_save_file() {
            let destination = file.into_path().map_err(|e| e.to_string())?;
            export.write_to(&source, &destination).map_err(|e| document::io_message(&e))?;
        }
        Ok(())
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_image(workspace: State<'_, Workspace>, source: PathBuf, relative: PathBuf) -> Result<String, String> {
    let source = workspace.opened(&source)?;
    if relative.components().any(|c| matches!(c, Component::Prefix(_) | Component::RootDir)) {
        return Err("Use a relative path for local images.".into());
    }
    let path = source.parent().ok_or("The document has no parent directory.")?.join(relative);
    let mime = match path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" | "jfif" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        _ => return Err("Unsupported image format.".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = fs::read(path).map_err(|e| document::io_message(&e))?;
        Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
    }).await.map_err(|e| e.to_string())?
}

pub fn run() {
    // Prefer English resources for native file dialogs in this process.
    unsafe {
        use windows_sys::Win32::Globalization::{SetProcessPreferredUILanguages, MUI_LANGUAGE_NAME};
        SetProcessPreferredUILanguages(MUI_LANGUAGE_NAME, windows_sys::w!("en-US\0"), std::ptr::null_mut());
    }
    tauri::Builder::default()
        .manage(LaunchQueue::default())
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let paths = args.into_iter().skip(1).map(PathBuf::from).collect::<Vec<_>>();
            let queue = app.state::<LaunchQueue>();
            let mut pending = queue.0.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(workspace) = app.try_state::<Workspace>() {
                drop(pending);
                if !paths.is_empty() {
                    workspace.open_documents(app, Path::new(&cwd), paths);
                }
            } else {
                pending.push((cwd.into(), paths));
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if matches!(
                id,
                "watch-for-changes" | "refresh-document" | "edit-mode" | "standard-line-breaks" | "dark-code-mode" | "copy-file-path" | "copy-preview-address"
                    | "file-location" | "reopen-closed-file" | "sublime-text" | "vs-code"
                    | "save-markdown" | "save-html"
            ) {
                let _ = app.emit_to("main", "document-menu", id);
            }
        })
        .setup(|app| {
            app.manage(external_apps::Editors::detect());
            let config_file = app.path().app_config_dir()?.join("session.json");
            let session = Session::load(&config_file);
            let handle = app.handle().clone();
            let monitor = FileMonitor::new(move |update| {
                if let Some(workspace) = handle.try_state::<Workspace>() {
                    workspace.apply_file_update(&handle, update);
                }
            });
            let workspace = Workspace {
                view: Mutex::new(Snapshot {
                    session, missing_paths: HashSet::new(), revision: 0, open_sequence: 0, storage_error: None,
                }),
                config_file,
                monitor,
                writes: Mutex::new(()),
            };
            let queue = app.state::<LaunchQueue>();
            let mut pending = queue.0.lock().unwrap_or_else(|e| e.into_inner());
            let cwd = env::current_dir()?;
            app.manage(workspace);
            let workspace = app.state::<Workspace>();
            {
                let view = workspace.lock();
                workspace.monitor.set_files(view.session.watched_paths.clone());
                workspace.monitor.check_files(view.session.paths.clone());
            }
            workspace.update(app.handle(), |tabs| {
                tabs.open(&cwd, env::args_os().skip(1));
                for (dir, paths) in pending.drain(..) { tabs.open(&dir, paths); }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_session, edit_session, read_document, write_document, read_image, save_document, context_menu::show_context_menu,
            external_apps::open_external_document,
        ])
        .run(tauri::generate_context!())
        .expect("MDView could not start");
}
