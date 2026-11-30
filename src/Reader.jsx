import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import MarkdownBody, { scrollToAnchor } from './Markdown.jsx';
import { FileMark } from './TabBar.jsx';
import Contents, { readContents } from './Contents.jsx';
import Editor from './Editor.jsx';
import { useEditorScroll } from './editorScroll.js';

export function EmptyReader({ open }) {
  return (
    <main className="message-page">
      <div className="empty-content">
        <FileMark large />
        <button className="open-file" type="button" onClick={open}>Open Markdown File</button>
        <p>Drop files here or press <kbd>Ctrl</kbd><span className="key-plus">+</span><kbd>O</kbd></p>
      </div>
    </main>
  );
}

function SplitDivider({ share, minimumShare, maximumShare, resize }) {
  const drag = useRef(null);

  function start(event) {
    if (!event.isPrimary || event.button !== 0) return;
    const divider = event.currentTarget;
    drag.current = { id: event.pointerId, offset: event.clientX - divider.getBoundingClientRect().left };
    divider.setPointerCapture(event.pointerId);
    divider.focus({ preventScroll: true });
    event.preventDefault();
  }

  function move(event) {
    if (drag.current?.id !== event.pointerId) return;
    const divider = event.currentTarget;
    const layout = divider.parentElement.getBoundingClientRect();
    const available = layout.width - divider.getBoundingClientRect().width;
    if (available > 0) resize(100 * (event.clientX - layout.left - drag.current.offset) / available);
  }

  function end(event) {
    if (drag.current?.id === event.pointerId) drag.current = null;
  }

  function keyDown(event) {
    let next;
    switch (event.key) {
      case 'ArrowLeft': next = share - 2.5; break;
      case 'ArrowRight': next = share + 2.5; break;
      case 'Home': next = minimumShare; break;
      case 'End': next = maximumShare; break;
      default: return;
    }
    event.preventDefault();
    resize(next);
  }

  return (
    <div className="split-divider" role="separator" tabIndex={0} aria-label="Resize editor and preview"
      aria-orientation="vertical" aria-controls="markdown-editor"
      aria-valuenow={Math.round(share)} aria-valuemin={Math.round(minimumShare)} aria-valuemax={Math.round(maximumShare)}
      onPointerDown={start} onPointerMove={move} onPointerUp={move} onLostPointerCapture={end} onPointerCancel={end}
      onKeyDown={keyDown} />
  );
}

export default function Reader({ path, tabIndex, doc, editor, split, onEdit, retrySave, watching, standardLineBreaks, darkCodeMode, positions, anchor, consumeAnchor, openRelative, report, onPreviewTarget }) {
  const [chapters, setChapters] = useState(null);
  const viewport = useRef(null);
  const view = useRef(null);
  const restored = useRef(false);
  const synchronize = useEditorScroll(view, viewport, editor?.reset);
  const editing = !!editor;
  const text = editor?.text ?? (doc?.status === 'ready' ? doc.text : null);
  const handleEdit = useCallback((source, composing) => {
    onEdit(path, source, composing);
    synchronize.current?.('editor');
  }, [onEdit, path, synchronize]);

  useLayoutEffect(() => {
    onPreviewTarget(null);
    const article = viewport.current.querySelector('article.markdown-body');
    setChapters(article ? readContents(article) : null);
    synchronize.current?.();
  }, [text, editing, standardLineBreaks, darkCodeMode, synchronize, onPreviewTarget]);

  useLayoutEffect(() => {
    if (text === null || !chapters) return;
    if (!restored.current) {
      viewport.current.scrollTop = positions.get(path) || 0;
      restored.current = true;
    }
    if (anchor?.path === path) {
      scrollToAnchor(viewport.current, anchor.fragment);
      consumeAnchor(anchor);
    }
  }, [text, chapters, path, positions, anchor, consumeAnchor]);

  let content;
  if (text !== null) {
    content = <MarkdownBody text={text} source={path} standardLineBreaks={standardLineBreaks} darkCodeMode={darkCodeMode}
      editing={editing} openRelative={openRelative} report={report} onPreviewTarget={onPreviewTarget} />;
  } else if (!doc) {
    content = <div className="reader-status" role="status">Loading…</div>;
  } else {
    const missing = doc.status === 'missing';
    content = (
      <div className="message-page">
        <div className="file-status" role="status">
          <FileMark large />
          <h1>{missing ? 'File not found' : 'Could not read file'}</h1>
          <p className="file-path" title={path}>{path}</p>
          <p>{missing
            ? watching
              ? 'The document will reload when the file returns to this location.'
              : 'Press F5 to check again.'
            : doc.message}</p>
        </div>
      </div>
    );
  }
  const hasContents = text !== null && !!chapters?.length;
  return (
    <div className={editing ? 'document-view split-view' : 'document-view'} style={split?.style}>
      {editor && <Editor key={editor.reset} draft={editor} view={view} onEdit={handleEdit} retry={() => retrySave(path)} />}
      {split && <SplitDivider {...split} />}
      <div className="reader-layout">
        <main id="reader" className={hasContents ? 'reader with-contents' : 'reader'} ref={viewport}
          role="tabpanel" tabIndex={0} data-source={path}
          aria-labelledby={'tab-' + tabIndex}
          onScroll={event => { if (text !== null) positions.set(path, event.currentTarget.scrollTop); }}>
          {content}
          {hasContents && <Contents chapters={chapters} viewport={viewport} />}
        </main>
      </div>
    </div>
  );
}
