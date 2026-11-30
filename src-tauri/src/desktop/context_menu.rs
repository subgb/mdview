use super::{external_apps::Editors, Workspace};
use std::path::PathBuf;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    LogicalPosition, State, Window,
};

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum CopyTarget {
    Link,
    Img,
}

#[tauri::command]
pub(super) async fn show_context_menu(
    window: Window, workspace: State<'_, Workspace>, editors: State<'_, Editors>,
    source: Option<PathBuf>, x: f64, y: f64,
    has_selection: bool, copy_target: Option<CopyTarget>, has_content: bool, editing: bool, has_draft: bool,
) -> tauri::Result<()> {
    let (has_path, has_file, watching, standard_breaks, dark_code, can_reopen) = {
        let view = workspace.lock();
        let open = source.as_deref().and_then(|path| view.session.find(path));
        (
            open.is_some(),
            open.is_some_and(|path| !view.missing_paths.contains(path)),
            open.is_some_and(|path| view.session.watched_paths.contains(path)),
            open.is_some_and(|path| view.session.standard_line_break_paths.contains(path)),
            view.session.dark_code_mode,
            view.session.can_reopen_closed(),
        )
    };
    let menu = Menu::new(&window)?;
    let refresh = MenuItem::with_id(&window, "refresh-document", "Refresh", has_path, Some("F5"))?;
    let watch = CheckMenuItem::with_id(
        &window, "watch-for-changes", "Watch for Changes", has_path, watching, Some("Ctrl+F5"),
    )?;
    let line_breaks = CheckMenuItem::with_id(
        &window, "standard-line-breaks", "Standard Line Breaks", has_path, standard_breaks, None::<&str>,
    )?;
    let dark_code_mode = CheckMenuItem::with_id(
        &window, "dark-code-mode", "Dark Code Mode", true, dark_code, None::<&str>,
    )?;
    menu.append_items(&[
        &refresh, &watch, &PredefinedMenuItem::separator(&window)?,
        &line_breaks, &dark_code_mode, &PredefinedMenuItem::separator(&window)?,
    ])?;
    if let Some(target) = copy_target {
        let label = match target {
            CopyTarget::Link => "Copy Link",
            CopyTarget::Img => "Copy Image Src",
        };
        menu.append(&MenuItem::with_id(&window, "copy-preview-address", label, true, None::<&str>)?)?;
    } else if has_selection {
        menu.append(&PredefinedMenuItem::copy(&window, Some("Copy"))?)?;
    } else {
        menu.append(&MenuItem::new(&window, "Copy", false, None::<&str>)?)?;
    }
    let item = |id, title, enabled| MenuItem::with_id(&window, id, title, enabled, None::<&str>);
    let reopen = MenuItem::with_id(
        &window, "reopen-closed-file", "Reopen Closed File", can_reopen, Some("Ctrl+Shift+T"),
    )?;
    let edit_mode = CheckMenuItem::with_id(
        &window, "edit-mode", "Edit Mode", has_path && (editing || has_draft || (has_file && has_content)),
        editing, Some("Ctrl+E"),
    )?;
    let sublime = MenuItem::with_id(
        &window, "sublime-text", "Open in Sublime Text",
        has_file && editors.sublime_text.is_some(), Some("Ctrl+G"),
    )?;
    menu.append_items(&[
        &item("copy-file-path", "Copy File Path", has_path)?,
        &item("file-location", "Open File Location", has_file)?,
        &reopen,
        &PredefinedMenuItem::separator(&window)?,
        &edit_mode,
        &sublime,
        &item("vs-code", "Open in VS Code", has_file && editors.vs_code.is_some())?,
        &PredefinedMenuItem::separator(&window)?,
        &item("save-markdown", "Save As Markdown…", has_file)?,
        &item("save-html", "Save As HTML…", has_path && has_content)?,
    ])?;
    window.popup_menu_at(&menu, LogicalPosition::new(x, y))
}
