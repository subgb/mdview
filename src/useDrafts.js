import { useCallback, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

const autosaveDelay = 1000;
const normalize = text => text.replace(/\r\n?/g, '\n');

function loadDraft(entry, text) {
  clearTimeout(entry.timer);
  entry.expected = text;
  entry.text = entry.saved = normalize(text);
  entry.composing = false;
  entry.error = null;
  entry.version += 1;
  entry.reset += 1;
}

export default function useDrafts(onSaved, report) {
  const drafts = useRef(new Map());
  const activeDraft = useRef(null);
  const [editor, setEditor] = useState(null);

  const publish = useCallback(entry => {
    if (activeDraft.current === entry) {
      setEditor({
        path: entry.path,
        text: entry.text,
        reset: entry.reset,
        dirty: entry.text !== entry.saved,
        saving: !!entry.pending,
        error: entry.error,
      });
    }
  }, []);

  const save = useCallback(async function write(entry, immediate) {
    if (!entry || drafts.current.get(entry.path) !== entry) return true;
    if (entry.pending) {
      return (await entry.pending) && write(entry, immediate);
    }
    if (!immediate && entry.composing) return true;
    clearTimeout(entry.timer);
    const remaining = entry.saveAt - performance.now();
    if (!immediate && remaining > 0) {
      entry.timer = setTimeout(() => write(entry, false), Math.ceil(remaining));
      return true;
    }
    if (entry.text === entry.saved) return true;

    const text = entry.text;
    entry.error = null;
    entry.version += 1;
    entry.pending = invoke('write_document', { path: entry.path, expected: entry.expected, text }).then(raw => {
      entry.expected = raw;
      entry.saved = text;
      onSaved(entry.path, raw);
      return true;
    }, error => {
      entry.error = String(error);
      return false;
    }).finally(() => {
      entry.pending = null;
      entry.version += 1;
      publish(entry);
    });
    publish(entry);
    const saved = await entry.pending;
    return saved && immediate && entry.text !== entry.saved ? write(entry, true) : saved;
  }, [onSaved, publish]);

  const findDraft = useCallback(path => drafts.current.get(path), []);

  const begin = useCallback((path, text) => {
    let entry = drafts.current.get(path);
    if (!entry) {
      entry = { path, version: 0, reset: 0 };
      drafts.current.set(path, entry);
      loadDraft(entry, text);
    }
    activeDraft.current = entry;
    publish(entry);
  }, [publish]);

  const detach = useCallback(() => {
    const entry = activeDraft.current;
    if (!entry) return;
    activeDraft.current = null;
    setEditor(null);
    save(entry, true).then(saved => {
      if (activeDraft.current === entry || drafts.current.get(entry.path) !== entry) return;
      if (saved && entry.text === entry.saved) {
        drafts.current.delete(entry.path);
      } else if (!saved) {
        report('Could not save your edits. Reopen Edit Mode in that tab to recover them. ' + entry.error);
      }
    });
  }, [report, save]);

  const change = useCallback((path, text, composing) => {
    const entry = activeDraft.current;
    if (!entry || entry.path !== path || (text === entry.text && composing === entry.composing)) return;
    clearTimeout(entry.timer);
    entry.text = text;
    entry.composing = composing;
    entry.version += 1;
    if (text === entry.saved && !entry.pending) entry.error = null;
    if (!composing && (text !== entry.saved || entry.pending)) {
      entry.saveAt = performance.now() + autosaveDelay;
      entry.timer = setTimeout(() => save(entry, false), autosaveDelay);
    }
    publish(entry);
  }, [publish, save]);

  const observe = useCallback((entry, version, doc) => {
    if (!entry || entry.version !== version || entry.pending || entry.text !== entry.saved || entry.composing) return;
    if (doc.status === 'ready') {
      if (entry.expected !== doc.text) loadDraft(entry, doc.text);
      entry.error = null;
    } else {
      entry.error = doc.status === 'missing' ? 'The file is missing.' : doc.message;
    }
    publish(entry);
  }, [publish]);

  const flush = useCallback(async path => {
    const entry = path ? drafts.current.get(path) : activeDraft.current;
    const saved = await save(entry, true);
    if (!saved && activeDraft.current !== entry) report('Could not save your edits. ' + entry.error);
    return saved;
  }, [report, save]);

  const flushAll = useCallback(async () => {
    for (const path of drafts.current.keys()) {
      if (!await flush(path)) return false;
    }
    return true;
  }, [flush]);

  const discard = useCallback(async entry => {
    clearTimeout(entry.timer);
    if (entry.pending) await entry.pending;
    drafts.current.delete(entry.path);
    if (activeDraft.current === entry) {
      activeDraft.current = null;
      setEditor(null);
    }
  }, []);

  return { editor, activeDraft, findDraft, begin, detach, change, observe, flush, flushAll, discard };
}
