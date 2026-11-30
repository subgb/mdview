import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { history, historyKeymap, standardKeymap, undo, redo, undoDepth, redoDepth } from '@codemirror/commands';
import {
  Bold, Braces, Check, CircleAlert, Code, Heading1, Heading2, Heading3, Image, Italic, Link,
  List, ListOrdered, LoaderCircle, Minus, Quote, Redo2, Strikethrough, Table, Undo2,
} from 'lucide-react';
import lucideLicense from '../node_modules/lucide-react/LICENSE?raw';
import { formatMarkdown } from './editorFormatting.js';
import { markdownSyntax } from './editorHighlight.js';

const toolGroups = [
  [['undo', Undo2, 'Undo'], ['redo', Redo2, 'Redo']],
  [['bold', Bold, 'Bold'], ['italic', Italic, 'Italic'], ['strike', Strikethrough, 'Strikethrough']],
  [['h1', Heading1, 'Heading 1'], ['h2', Heading2, 'Heading 2'], ['h3', Heading3, 'Heading 3']],
  [['link', Link, 'Insert Link'], ['image', Image, 'Insert Image']],
  [['inline', Code, 'Inline Code'], ['block', Braces, 'Code Block']],
  [['bullet', List, 'Unordered List'], ['ordered', ListOrdered, 'Ordered List'], ['quote', Quote, 'Blockquote']],
  [['table', Table, 'Insert Table'], ['rule', Minus, 'Horizontal Rule']],
];

const editorLicenses = import.meta.glob(
  '../node_modules/{@codemirror/*,@lezer/*,@marijn/find-cluster-break,crelt,style-mod,w3c-keyname}/LICENSE*',
  { eager: true, exhaustive: true, import: 'default', query: '?raw' },
);
const editorNotices = [...new Set([lucideLicense, ...Object.values(editorLicenses)])].join('\n\n');

const bottomPadding = 32;
const editorTheme = EditorView.theme({
  '&.cm-editor': { height: '100%', fontSize: '14px', color: 'var(--ink)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'Consolas, "Cascadia Mono", monospace', lineHeight: '1.55' },
  '.cm-content': { padding: `12px 9px ${bottomPadding}px`, caretColor: 'var(--source-caret)' },
  '.cm-line::selection, .cm-line ::selection': { backgroundColor: 'var(--source-selection)' },
  '.cm-line': { padding: '0 3px' },
  '.cm-gutters': { backgroundColor: 'var(--status-bar)', color: 'var(--muted)', borderRight: '1px solid var(--line)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--hover)', color: 'var(--ink)' },
});
const lastLineScrollMargin = EditorView.scrollMargins.of(({ state }) => {
  const lastLine = state.doc.line(state.doc.lines);
  return state.selection.main.head >= lastLine.from ? { bottom: bottomPadding } : null;
});

export function EditorStatus({ draft }) {
  const { text } = draft;
  const metrics = useMemo(() => {
    const words = text.match(/\S+/g)?.length ?? 0;
    const lines = text.split('\n').length;
    return [
      words + (words === 1 ? ' word' : ' words'),
      text.length + ' chars',
      lines + (lines === 1 ? ' line' : ' lines'),
    ].join(' · ');
  }, [text]);
  let status = { state: 'saved', icon: Check, label: 'Saved' };
  if (draft.error) {
    status = { state: 'blocked', icon: CircleAlert, label: 'Save blocked' };
  } else if (draft.saving || draft.dirty) {
    status = { state: 'pending', icon: LoaderCircle, label: draft.saving ? 'Saving…' : 'Unsaved' };
  }
  const StatusIcon = status.icon;
  return (
    <div className="status-section status-editor">
      <span className="status-metrics" title={metrics}>{metrics}</span>
      <span className="editor-save-status" data-state={status.state} role="status">
        <StatusIcon size={13} aria-hidden="true" />
        {status.label}
      </span>
    </div>
  );
}

export default function Editor({ draft, view, onEdit, retry }) {
  const host = useRef(null);
  const initialText = useRef(draft.text);
  const [available, setAvailable] = useState({ undo: false, redo: false });

  useLayoutEffect(() => {
    let mounted = true;
    const instance = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: initialText.current,
        extensions: [
          editorTheme, lastLineScrollMargin, markdownSyntax, EditorView.lineWrapping,
          lineNumbers(), highlightActiveLineGutter(), history(),
          keymap.of([...historyKeymap, ...standardKeymap]),
          EditorView.contentAttributes.of({ 'aria-label': 'Markdown source', spellcheck: 'false' }),
          EditorView.updateListener.of(update => {
            const canUndo = undoDepth(update.state) > 0;
            const canRedo = redoDepth(update.state) > 0;
            setAvailable(old => old.undo === canUndo && old.redo === canRedo ? old : { undo: canUndo, redo: canRedo });
            if (update.docChanged) onEdit(update.state.doc.toString(), update.view.compositionStarted);
          }),
          EditorView.domEventHandlers({
            copy(_event, editingView) {
              // CodeMirror otherwise copies the current line for an empty selection.
              return editingView.state.selection.ranges.every(range => range.empty);
            },
            compositionend(_event, editingView) {
              queueMicrotask(() => {
                if (mounted) onEdit(editingView.state.doc.toString(), false);
              });
            },
          }),
        ],
      }),
    });
    view.current = instance;
    instance.focus();
    return () => {
      mounted = false;
      view.current = null;
      instance.destroy();
    };
  }, [view, onEdit]);

  function apply(tool) {
    const instance = view.current;
    if (!instance) return;
    if (tool === 'undo') undo(instance);
    else if (tool === 'redo') redo(instance);
    else formatMarkdown(instance, tool);
    instance.focus();
  }

  return (
    <section id="markdown-editor" className="markdown-source" aria-label="Markdown editor">
      <div className="edit-toolbar" role="toolbar" aria-label="Markdown formatting" data-license-notices={editorNotices}>
        {toolGroups.map(group => (
          <div className="edit-tool-group" key={group[0][0]}>
            {group.map(([tool, Icon, title]) => (
              <button type="button" key={tool} className="edit-tool"
                title={title} aria-label={title} disabled={available[tool] === false}
                onMouseDown={event => event.preventDefault()} onClick={() => apply(tool)}>
                <Icon size={14} aria-hidden="true" />
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className="source-text" ref={host} />
      {draft.error && <div className="edit-error" role="alert">
        <span>{(draft.dirty ? 'Could not save changes. ' : 'Could not reload the file. ') + draft.error}</span>
        {draft.dirty && <button type="button" onClick={retry}>Retry</button>}
      </div>}
    </section>
  );
}
