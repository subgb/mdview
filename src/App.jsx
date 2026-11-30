import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { ask, open } from '@tauri-apps/plugin-dialog';
import TabBar from './TabBar.jsx';
import Reader, { EmptyReader } from './Reader.jsx';
import { EditorStatus } from './Editor.jsx';
import { findPreviewTarget } from './Markdown.jsx';
import useDrafts from './useDrafts.js';
import { documentTitle, extensions, isMarkdown } from './files.js';
import { renderHtml } from './export.js';

const appWindow = getCurrentWebviewWindow();
const externalTargets = new Set(['file-location', 'sublime-text', 'vs-code']);
const dividerWidth = 8;

function selectionContainsPoint(selection, x, y) {
  if (!selection || selection.isCollapsed) return false;
  for (let index = 0; index < selection.rangeCount; index += 1) {
    for (const bounds of selection.getRangeAt(index).getClientRects()) {
      if (x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom) return true;
    }
  }
  return false;
}

export default function App() {
  const [session, setSession] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [maximized, setMaximized] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState(null);
  const [anchor, setAnchor] = useState(null);
  const [loaded, setLoaded] = useState(null);
  const [previewTarget, setPreviewTarget] = useState(null);
  const [editorShare, setEditorShare] = useState(50);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const latest = useRef(null);
  const readSequence = useRef(0);
  const positions = useRef(new Map());
  const picking = useRef(false);
  const saving = useRef(false);
  const menuContext = useRef(null);
  const enteringEditMode = useRef(false);
  const report = useCallback(message => setNotice({ message }), []);
  const copyText = useCallback((text, description) => {
    navigator.clipboard.writeText(text).catch(error => report('Could not copy ' + description + '. ' + error));
  }, [report]);
  const consumeAnchor = useCallback(done => setAnchor(current => current === done ? null : current), []);
  const refreshDocument = useCallback(path => {
    if (path && path === latest.current?.active) {
      setRefresh(value => value + 1);
    }
  }, []);

  const acceptSaved = useCallback((path, text) => {
    if (latest.current?.active === path) {
      readSequence.current += 1;
      setLoaded({ path, doc: { status: 'ready', text } });
    }
  }, []);
  const { editor, activeDraft, findDraft, begin, detach, change, observe, flush, flushAll, discard } = useDrafts(acceptSaved, report);
  const activePath = session?.active;

  useEffect(() => {
    const measure = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  useEffect(() => {
    if (!activePath) return;
    let mounted = true;
    let retry;
    async function read() {
      const sequence = ++readSequence.current;
      const draft = findDraft(activePath);
      const version = draft?.version;
      let doc;
      try {
        doc = await invoke('read_document', { path: activePath });
      } catch (error) {
        doc = { status: 'error', message: String(error) };
      }
      if (!mounted || sequence !== readSequence.current || latest.current?.active !== activePath) return;
      setLoaded({ path: activePath, doc });
      observe(draft, version, doc);
      // An editor can hold an exclusive Windows file handle beyond the last watch event.
      if (doc.retryable && latest.current.watchedPaths?.includes(activePath)) {
        retry = setTimeout(() => {
          if (latest.current?.watchedPaths?.includes(activePath)) read();
        }, 2000);
      }
    }
    read();
    return () => { mounted = false; clearTimeout(retry); };
  }, [activePath, refresh, findDraft, observe]);

  const accept = useCallback(snapshot => {
    const previous = latest.current;
    if (previous && snapshot.revision <= previous.revision) return;
    if (!previous) {
      positions.current = new Map(Object.entries(snapshot.scrollPositions ?? {}));
    }
    latest.current = snapshot;
    if (previous && previous.active !== snapshot.active) {
      readSequence.current += 1;
      setLoaded(null);
      setPreviewTarget(null);
      detach();
    } else if (previous && previous.openSequence !== snapshot.openSequence) {
      detach();
      refreshDocument(snapshot.active);
    }
    for (const path of positions.current.keys()) {
      if (!snapshot.paths.includes(path) && !snapshot.recentlyClosed?.some(tab => tab.path === path)) {
        positions.current.delete(path);
      }
    }
    setSession(snapshot);
    if (snapshot.storageError) report('Could not save your tabs. ' + snapshot.storageError);
  }, [detach, refreshDocument, report]);

  const edit = useCallback(async action => {
    try {
      const state = latest.current;
      const leaving = action.kind === 'open' || action.kind === 'close'
        || (action.kind === 'select' && state?.active !== action.path)
        || (action.kind === 'reopenClosed' && state?.recentlyClosed?.length);
      const leavingPath = action.kind === 'close' ? action.path : state?.active;
      if (leaving && !await flush(leavingPath)) return null;
      const updated = await invoke('edit_session', { action });
      accept(updated);
      return updated;
    } catch (error) {
      report(String(error));
      return null;
    }
  }, [accept, flush, report]);

  const toggleEdit = useCallback(async path => {
    if (latest.current?.active !== path || enteringEditMode.current) return;
    const entry = activeDraft.current;
    if (entry?.path === path) {
      if (await flush(path) && activeDraft.current === entry) detach();
      return;
    }
    const parked = findDraft(path);
    if (parked) {
      begin(path, parked.expected);
      return;
    }
    const opened = latest.current.openSequence;
    enteringEditMode.current = true;
    try {
      const doc = await invoke('read_document', { path });
      if (latest.current?.active !== path || latest.current.openSequence !== opened) return;
      readSequence.current += 1;
      setLoaded({ path, doc });
      if (doc.status === 'ready') begin(path, doc.text);
      else if (doc.status === 'error') report(doc.message);
    } catch (error) {
      report(String(error));
    } finally {
      enteringEditMode.current = false;
    }
  }, [activeDraft, begin, detach, findDraft, flush, report]);

  const refreshFromDisk = useCallback(async path => {
    if (!path || latest.current?.active !== path) return;
    const entry = findDraft(path);
    try {
      if (entry && !await flush(path)) {
        const reload = await ask('Reload this file from disk and discard the unsaved edits?', {
          title: 'Reload Markdown File', kind: 'warning',
        });
        if (!reload || latest.current?.active !== path) return;
        await discard(entry);
      }
      refreshDocument(path);
    } catch (error) {
      report(String(error));
    }
  }, [discard, findDraft, flush, refreshDocument, report]);

  const openFiles = useCallback(paths => {
    const documents = paths.filter(isMarkdown);
    if (documents.length) return edit({ kind: 'open', paths: documents });
    report('Choose a Markdown file.');
  }, [edit, report]);

  const openPicker = useCallback(async () => {
    if (picking.current) return;
    picking.current = true;
    try {
      const files = await open({ title: 'Open Markdown Files', multiple: true, filters: [{ name: 'Markdown', extensions }] });
      if (files) await openFiles(Array.isArray(files) ? files : [files]);
    } catch (error) {
      report(String(error));
    } finally {
      picking.current = false;
    }
  }, [openFiles, report]);

  const saveAs = useCallback(async (format, source) => {
    if (!source || saving.current) return;
    saving.current = true;
    try {
      if (format === 'markdown' && !await flush(source)) return;
      const output = { format };
      if (format === 'html') {
        const reader = document.getElementById('reader');
        const article = reader?.querySelector('article.markdown-body');
        if (!article || reader.dataset.source !== source) {
          report('There is no rendered document to export.');
          return;
        }
        output.html = renderHtml(article, source);
      }
      await invoke('save_document', { source, export: output });
    } catch (error) {
      report('Could not save the file. ' + String(error));
    } finally {
      saving.current = false;
    }
  }, [flush, report]);

  const openRelative = useCallback(async (source, relative, fragment) => {
    const result = await edit({ kind: 'open', source, paths: [relative] });
    if (result?.active && fragment !== null) setAnchor({ path: result.active, fragment });
  }, [edit]);

  const openExternal = useCallback(async (source, target) => {
    if (target !== 'file-location' && !await flush(source)) return;
    invoke('open_external_document', { source, target }).catch(error => report(String(error)));
  }, [flush, report]);

  const windowAction = useCallback(async action => {
    try {
      await appWindow[action]();
      if (action === 'toggleMaximize') setMaximized(await appWindow.isMaximized());
    } catch (error) { report(String(error)); }
  }, [report]);

  useEffect(() => {
    let mounted = true;
    let closing = false;
    const unlisten = [];
    const keep = promise => promise.then(
      stop => { if (mounted) unlisten.push(stop); else stop(); },
      error => { if (mounted) report(String(error)); },
    );
    async function connect() {
      await Promise.all([
        keep(listen('tabs-changed', ({ payload }) => { if (mounted) accept(payload); })),
        keep(listen('document-menu', ({ payload }) => {
          if (!mounted) return;
          if (payload === 'dark-code-mode') {
            edit({ kind: 'toggleDarkCodeMode' });
            return;
          }
          if (payload === 'reopen-closed-file') {
            edit({ kind: 'reopenClosed' });
            return;
          }
          const { source, target } = menuContext.current ?? {};
          if (!source) return;
          if (payload === 'copy-preview-address' && target) {
            copyText(target.address, 'the address');
          } else if (payload === 'copy-file-path') {
            copyText(source, 'the file path');
          } else if (payload === 'watch-for-changes') {
            edit({ kind: 'toggleWatch', path: source });
          } else if (payload === 'refresh-document') {
            refreshFromDisk(source);
          } else if (payload === 'edit-mode') {
            toggleEdit(source);
          } else if (payload === 'standard-line-breaks') {
            edit({ kind: 'toggleStandardLineBreaks', path: source });
          } else if (externalTargets.has(payload)) {
            openExternal(source, payload);
          } else if (payload === 'save-markdown' || payload === 'save-html') {
            saveAs(payload === 'save-html' ? 'html' : 'markdown', source);
          }
        })),
        keep(listen('files-changed', async ({ payload }) => {
          const current = latest.current;
          const path = current?.active;
          if (!mounted || !current?.watchedPaths?.includes(path) || !payload.includes(path)) return;
          // Read after an in-flight save so the watch event can also pick up a subsequent external edit.
          await findDraft(path)?.pending;
          if (mounted && latest.current?.watchedPaths?.includes(path)) refreshDocument(path);
        })),
        keep(appWindow.onDragDropEvent(({ payload }) => {
          if (!mounted) return;
          setDragging(payload.type === 'enter' || payload.type === 'over');
          if (payload.type === 'drop') openFiles(payload.paths);
        })),
        keep(appWindow.onResized(() => {
          appWindow.isMaximized().then(value => { if (mounted) setMaximized(value); }).catch(() => {});
        })),
        keep(appWindow.onCloseRequested(async event => {
          if (closing) {
            event.preventDefault();
            return;
          }
          closing = true;
          if (!await flushAll()) {
            event.preventDefault();
            closing = false;
            return;
          }
          const reader = document.getElementById('reader');
          if (reader?.querySelector('article.markdown-body')) {
            positions.current.set(reader.dataset.source, reader.scrollTop);
          }
          await edit({ kind: 'saveScrollPositions', positions: Object.fromEntries(positions.current) });
        })),
      ]);
      const snapshot = await invoke('get_session');
      if (mounted) { accept(snapshot); setMaximized(await appWindow.isMaximized()); }
    }
    connect().catch(error => { if (mounted) report(String(error)); });
    return () => { mounted = false; unlisten.forEach(stop => stop()); };
  }, [accept, copyText, edit, findDraft, flushAll, openExternal, openFiles, refreshDocument, refreshFromDisk, report, saveAs, toggleEdit]);

  useEffect(() => {
    function showMenu(event) {
      event.preventDefault();
      if (event.target instanceof Element && event.target.closest('.tab-bar')) return;
      const path = latest.current?.active ?? null;
      const selection = window.getSelection();
      const target = selectionContainsPoint(selection, event.clientX, event.clientY) ? null : findPreviewTarget(event.target);
      menuContext.current = { source: path, target };
      const reader = document.getElementById('reader');
      invoke('show_context_menu', {
        source: path,
        x: event.clientX, y: event.clientY,
        hasSelection: Boolean(selection && !selection.isCollapsed),
        copyTarget: target?.kind ?? null,
        hasContent: reader?.dataset.source === path && !!reader?.querySelector('article.markdown-body'),
        editing: activeDraft.current?.path === path,
        hasDraft: !!findDraft(path),
      }).catch(error => report(String(error)));
    }
    window.addEventListener('contextmenu', showMenu);
    return () => window.removeEventListener('contextmenu', showMenu);
  }, [activeDraft, findDraft, report]);

  useEffect(() => {
    const title = session?.active ? documentTitle(session.active) + ' — MDView' : 'MDView';
    document.title = title;
    appWindow.setTitle(title).catch(error => report(String(error)));
  }, [session?.active, report]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6500);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    function shortcut(event) {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.isComposing) return;
      const state = latest.current;
      const key = event.key.toLowerCase();
      if (key === 'f5' && !event.shiftKey) {
        event.preventDefault();
        if (!event.repeat && state?.active) {
          if (event.ctrlKey) edit({ kind: 'toggleWatch', path: state.active });
          else refreshFromDisk(state.active);
        }
        return;
      }
      if (!event.ctrlKey) return;
      if (key === 'e' && !event.shiftKey) {
        event.preventDefault();
        if (!event.repeat && state?.active) toggleEdit(state.active);
      } else if (key === 'g' && !event.shiftKey) {
        event.preventDefault();
        if (!event.repeat && state?.active) openExternal(state.active, 'sublime-text');
      } else if (key === 'a' && !event.shiftKey) {
        if (event.target instanceof Element && event.target.closest('.markdown-source')) return;
        const article = document.querySelector('#reader > article.markdown-body');
        const selection = window.getSelection();
        if (article && selection) {
          event.preventDefault();
          const range = document.createRange();
          range.selectNodeContents(article);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      } else if (key === 'o') {
        event.preventDefault();
        openPicker();
      } else if (key === 'w' && state?.active) {
        event.preventDefault();
        edit({ kind: 'close', path: state.active });
      } else if (key === 't' && event.shiftKey) {
        event.preventDefault();
        if (!event.repeat) edit({ kind: 'reopenClosed' });
      } else if (['tab', 'pagedown', 'pageup'].includes(key) && state?.paths.length) {
        event.preventDefault();
        const direction = key === 'pageup' || (key === 'tab' && event.shiftKey) ? -1 : 1;
        const index = (state.paths.indexOf(state.active) + direction + state.paths.length) % state.paths.length;
        edit({ kind: 'select', path: state.paths[index] });
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [edit, openExternal, openPicker, refreshFromDisk, toggleEdit]);

  const activeEditor = editor?.path === activePath ? editor : null;
  const standardLineBreaks = session?.standardLineBreakPaths?.includes(session.active) ?? false;
  const statusText = previewTarget ? `[${previewTarget.kind}] ${previewTarget.address}` : activePath;
  const minimumShare = Math.min(40, 20000 / Math.max(1, viewportWidth - dividerWidth));
  const maximumShare = 100 - minimumShare;
  const limitShare = share => Math.min(maximumShare, Math.max(minimumShare, share));
  const share = limitShare(editorShare);
  const split = activeEditor ? {
    share,
    minimumShare,
    maximumShare,
    style: { '--editor-width': `${share}fr`, '--preview-width': `${100 - share}fr`, '--divider-width': `${dividerWidth}px` },
    resize: next => setEditorShare(limitShare(next)),
  } : null;

  return (
    <>
      <TabBar session={session} open={openPicker} select={path => edit({ kind: 'select', path })}
        move={(path, target, after) => edit({ kind: 'moveTab', path, target, after })}
        close={path => edit({ kind: 'close', path })} windowAction={windowAction} maximized={maximized} />
      {session?.active
        ? <Reader key={session.active} path={session.active} tabIndex={session.paths.indexOf(session.active)}
            doc={loaded?.path === activePath ? loaded.doc : null}
            editor={activeEditor} split={split} onEdit={change} retrySave={flush}
            watching={session.watchedPaths?.includes(session.active) ?? false}
            standardLineBreaks={standardLineBreaks} darkCodeMode={session.darkCodeMode}
            positions={positions.current} anchor={anchor} consumeAnchor={consumeAnchor}
            openRelative={openRelative} report={report} onPreviewTarget={setPreviewTarget} />
        : session ? <EmptyReader open={openPicker} /> : <main className="message-page" />}
      <footer className={split ? 'status-bar split-status' : 'status-bar'} style={split?.style} aria-label="Document status">
        {activeEditor && <EditorStatus draft={activeEditor} />}
        <div className="status-section">
          <span className="status-path" title={statusText || undefined}>{statusText}</span>
          {standardLineBreaks && <span className="status-mode" title="Standard Markdown Line Breaks">Standard Markdown Line Breaks</span>}
        </div>
      </footer>
      {dragging && <div className="drop-hint">Drop to open Markdown files</div>}
      {notice && <div className="notice" role="alert">{notice.message}
        <button type="button" aria-label="Dismiss notification" onClick={() => setNotice(null)}><span className="glyph cross" /></button>
      </div>}
    </>
  );
}
