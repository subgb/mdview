# MDView

MDView is a Markdown viewer for Windows with tabs, GitHub-flavored Markdown rendering, and a side-by-side editor.

## Run on Windows x64

- Windows 10 or Windows 11 on an x64 PC.
- Microsoft Edge WebView2 Evergreen Runtime. [Download WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/#download-section)

Launch `mdview.exe`. Use `Ctrl+O` to open a Markdown file or drag one into the window.

## Build from source

Build on Windows x64 with WebView2 and the following tools installed.

- Node.js 22.12 or later with npm.
- Stable Rust for the `x86_64-pc-windows-msvc` target.
- Microsoft C++ Build Tools with the **Desktop development with C++** workload, including MSVC and the Windows SDK. [Tauri Windows setup guide](https://v2.tauri.app/start/prerequisites/#windows)

Run these commands in PowerShell from the repository root.

```powershell
npm ci
npm run tauri build -- --target x86_64-pc-windows-msvc --no-bundle
```

The build produces `src-tauri/target/x86_64-pc-windows-msvc/release/mdview.exe`.
