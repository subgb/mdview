import { useLayoutEffect, useRef } from 'react';

function matchingOffset(view, preview, fromEditor) {
  const source = fromEditor ? view.scrollDOM : preview;
  const target = fromEditor ? preview : view.scrollDOM;
  const sourceMax = source.scrollHeight - source.clientHeight;
  const targetMax = target.scrollHeight - target.clientHeight;
  if (sourceMax <= 0 || targetMax <= 0 || source.scrollTop <= 0) return 0;
  if (source.scrollTop >= sourceMax - 1) return targetMax;

  const editor = view.scrollDOM;
  const editorTop = view.documentTop - editor.getBoundingClientRect().top + editor.scrollTop;
  const padding = parseFloat(getComputedStyle(preview).scrollPaddingTop) || 0;
  const previewTop = preview.getBoundingClientRect().top - preview.scrollTop + padding + 18;
  const blocks = preview.querySelectorAll('[data-source-line]');
  const step = Math.max(1, Math.ceil(blocks.length / 400));
  let previousSource = 0;
  let previousTarget = 0;
  let nextSource = sourceMax;
  let nextTarget = targetMax;
  for (let index = 0; index < blocks.length; index += step) {
    const block = blocks[index];
    const number = Number(block.dataset.sourceLine);
    if (number < 1 || number > view.state.doc.lines) continue;
    const bounds = block.getBoundingClientRect();
    if (!bounds.height) continue;
    const editorOffset = editorTop + view.lineBlockAt(view.state.doc.line(number).from).top;
    const previewOffset = bounds.top - previewTop;
    const from = fromEditor ? editorOffset : previewOffset;
    const to = fromEditor ? previewOffset : editorOffset;
    if (from <= previousSource || to <= previousTarget || from >= sourceMax || to >= targetMax) continue;
    if (from > source.scrollTop) {
      nextSource = from;
      nextTarget = to;
      break;
    }
    previousSource = from;
    previousTarget = to;
  }
  const fraction = (source.scrollTop - previousSource) / (nextSource - previousSource);
  return previousTarget + fraction * (nextTarget - previousTarget);
}

export function useEditorScroll(viewRef, viewport, editorReset) {
  const scheduleRef = useRef(null);
  useLayoutEffect(() => {
    if (editorReset === undefined) return;
    const view = viewRef.current;
    const preview = viewport.current;
    if (!view || !preview) return;
    const editor = view.scrollDOM;
    const expected = new Map();
    let source = 'preview';
    let frame = 0;

    function schedule(side = source) {
      source = side;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const fromEditor = source === 'editor';
        const target = fromEditor ? preview : editor;
        const top = matchingOffset(view, preview, fromEditor);
        if (Math.abs(target.scrollTop - top) > 1) {
          target.scrollTop = top;
          expected.set(target, target.scrollTop);
        }
      });
    }

    function onScroll(element, side) {
      const programmed = expected.get(element);
      expected.delete(element);
      if (programmed !== element.scrollTop) schedule(side);
    }
    const fromEditor = () => onScroll(editor, 'editor');
    const fromPreview = () => onScroll(preview, 'preview');
    editor.addEventListener('scroll', fromEditor, { passive: true });
    preview.addEventListener('scroll', fromPreview, { passive: true });

    const resize = new ResizeObserver(() => schedule());
    resize.observe(editor);
    resize.observe(preview);
    const article = preview.querySelector('article');
    if (article) resize.observe(article);
    scheduleRef.current = schedule;
    schedule();
    return () => {
      scheduleRef.current = null;
      cancelAnimationFrame(frame);
      editor.removeEventListener('scroll', fromEditor);
      preview.removeEventListener('scroll', fromPreview);
      resize.disconnect();
    };
  }, [viewRef, viewport, editorReset]);
  return scheduleRef;
}
