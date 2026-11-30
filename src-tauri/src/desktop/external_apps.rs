use super::Workspace;
use mdview::document;
use serde::Deserialize;
use std::{
    env, fs,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::Command,
    ptr::null_mut,
};
use tauri::State;
use windows_sys::Win32::{
    Foundation::ERROR_SUCCESS,
    System::{
        Registry::{
            RegGetValueW, HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
            RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6432KEY, RRF_SUBKEY_WOW6464KEY,
        },
        Threading::CREATE_NO_WINDOW,
    },
};

const REGISTRY_VIEWS: [u32; 2] = [RRF_SUBKEY_WOW6464KEY, RRF_SUBKEY_WOW6432KEY];

#[derive(Clone)]
pub(super) struct Editors {
    pub(super) sublime_text: Option<PathBuf>,
    pub(super) vs_code: Option<PathBuf>,
}

impl Editors {
    pub(super) fn detect() -> Self {
        let path = env::var_os("PATH").unwrap_or_default();
        let path_dirs: Vec<_> = env::split_paths(&path).filter(|dir| dir.is_absolute()).collect();
        let mut program_dirs: Vec<_> = ["ProgramFiles", "ProgramFiles(x86)"]
            .into_iter().filter_map(env::var_os).map(PathBuf::from).collect();
        if let Some(local) = env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            program_dirs.insert(0, local.join("Programs"));
            program_dirs.push(local);
        }

        let sublime_text = registered_executable("sublime_text.exe")
            .or_else(sublime_install_location)
            .or_else(|| in_program_dirs(&program_dirs, &["Sublime Text", "Sublime Text 3"], "sublime_text.exe"))
            .or_else(|| path_dirs.iter().map(|dir| dir.join("sublime_text.exe")).find(|file| file.is_file()))
            .or_else(|| path_dirs.iter().map(|dir| dir.join("subl.exe")).find(|file| file.is_file()));

        let vs_code = registered_executable("Code.exe")
            .or_else(|| in_program_dirs(&program_dirs, &["Microsoft VS Code"], "Code.exe"))
            .or_else(|| {
                // VS Code's installer adds bin (which contains code.cmd) to PATH.
                // Use the executable directly so the document path stays a single argument.
                path_dirs.iter().find_map(|dir| {
                    let executable = dir.join("Code.exe");
                    if executable.is_file() {
                        return Some(executable);
                    }
                    if dir.file_name()?.to_str()?.eq_ignore_ascii_case("bin") {
                        let executable = dir.parent()?.join("Code.exe");
                        return executable.is_file().then_some(executable);
                    }
                    None
                })
            });
        Self { sublime_text, vs_code }
    }
}

fn in_program_dirs(directories: &[PathBuf], names: &[&str], executable: &str) -> Option<PathBuf> {
    directories.iter().filter(|dir| dir.is_absolute())
        .flat_map(|dir| names.iter().map(move |name| dir.join(name).join(executable)))
        .find(|file| file.is_file())
}

fn registered_executable(executable: &str) -> Option<PathBuf> {
    let app_path = format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{executable}");
    let open_command = format!(r"Applications\{executable}\shell\open\command");
    for (root, key) in [(HKEY_CURRENT_USER, app_path.as_str()), (HKEY_LOCAL_MACHINE, &app_path), (HKEY_CLASSES_ROOT, &open_command)] {
        for view in REGISTRY_VIEWS {
            if let Some(path) = registry_string(root, key, "", view).and_then(|value| executable_from_command(&value, executable)) {
                return Some(path);
            }
        }
    }
    None
}

fn sublime_install_location() -> Option<PathBuf> {
    let key = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Sublime Text_is1";
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        for view in REGISTRY_VIEWS {
            if let Some(directory) = registry_string(root, key, "InstallLocation", view) {
                let path = Path::new(&directory).join("sublime_text.exe");
                if path.is_absolute() && path.is_file() {
                    return Some(path);
                }
            }
        }
    }
    None
}

fn executable_from_command(value: &str, executable: &str) -> Option<PathBuf> {
    let value = value.trim();
    let validate = |candidate: &str| {
        let path = Path::new(candidate);
        (path.is_absolute() && path.file_name()?.to_str()?.eq_ignore_ascii_case(executable) && path.is_file())
            .then(|| path.to_path_buf())
    };
    if let Some(quoted) = value.strip_prefix('"') {
        return validate(quoted.split_once('"')?.0);
    }
    // Some installers register unquoted paths with spaces before the arguments.
    value.to_ascii_lowercase().match_indices(&executable.to_ascii_lowercase())
        .find_map(|(start, name)| {
            let end = start + name.len();
            (end == value.len() || value[end..].starts_with(char::is_whitespace))
                .then(|| validate(&value[..end])).flatten()
        })
}

fn registry_string(root: HKEY, subkey: &str, name: &str, view: u32) -> Option<String> {
    let subkey: Vec<_> = subkey.encode_utf16().chain(Some(0)).collect();
    let name: Vec<_> = name.encode_utf16().chain(Some(0)).collect();
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | view;
    let mut size = 0;
    // RegGetValueW returns byte counts and expands REG_EXPAND_SZ values.
    unsafe {
        if RegGetValueW(root, subkey.as_ptr(), name.as_ptr(), flags, null_mut(), null_mut(), &mut size) != ERROR_SUCCESS {
            return None;
        }
        let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
        if RegGetValueW(root, subkey.as_ptr(), name.as_ptr(), flags, null_mut(), buffer.as_mut_ptr().cast(), &mut size) != ERROR_SUCCESS {
            return None;
        }
        let end = buffer.iter().position(|&unit| unit == 0).unwrap_or(buffer.len());
        String::from_utf16(&buffer[..end]).ok()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum ExternalTarget {
    FileLocation,
    SublimeText,
    VsCode,
}

#[tauri::command]
pub(super) async fn open_external_document(
    workspace: State<'_, Workspace>, editors: State<'_, Editors>, source: PathBuf, target: ExternalTarget,
) -> Result<(), String> {
    let path = workspace.opened(&source)?;
    let editors = editors.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let metadata = fs::metadata(&path).map_err(|err| format!("Could not open the file. {}", document::io_message(&err)))?;
        if !metadata.is_file() {
            return Err("The path does not point to a file.".into());
        }
        let (executable, name) = match target {
            ExternalTarget::FileLocation => {
                return tauri_plugin_opener::reveal_item_in_dir(&path)
                    .map_err(|err| format!("Could not open the file location. {err}"));
            }
            ExternalTarget::SublimeText => (editors.sublime_text, "Sublime Text"),
            ExternalTarget::VsCode => (editors.vs_code, "VS Code"),
        };
        let executable = executable.ok_or_else(|| format!("{name} was not found when MDView started."))?;
        let mut command = Command::new(&executable);
        command.arg(&path).env_remove("ELECTRON_RUN_AS_NODE").creation_flags(CREATE_NO_WINDOW);
        if let Some(directory) = executable.parent() {
            command.current_dir(directory);
        }
        command.spawn().map(|_| ())
            .map_err(|err| format!("Could not open {name}. {}", document::io_message(&err)))
    }).await.map_err(|err| err.to_string())?
}
