import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { documentTitle } from './files.js';

function findDrop(list, source, x, y) {
  const bar = list.parentElement.getBoundingClientRect();
  if (x < bar.left || x >= bar.right || y < bar.top || y >= bar.bottom) return null;
  const viewport = list.getBoundingClientRect();
  const point = Math.max(viewport.left, Math.min(x, viewport.right));
  const next = Array.from(list.children).find(tab => {
    const bounds = tab.getBoundingClientRect();
    return point < bounds.left + bounds.width / 2;
  });
  const target = next ?? list.lastElementChild;
  const neighbor = next ? target.previousElementSibling : target?.nextElementSibling;
  if (!target || target === source || neighbor === source) return null;
  return { target: target.dataset.path, after: !next };
}

export function FileMark({ large = false, watching = false }) {
  const className = 'file-mark' + (large ? ' file-mark-large' : '') + (watching ? ' file-mark-watched' : '');
  return <span className={className} aria-hidden="true"><i /></span>;
}

export default function TabBar({ session, open, select, move, close, windowAction, maximized }) {
  const strip = useRef(null);
  const pathTooltip = useRef(null);
  const gesture = useRef(null);
  const ignoreClick = useRef(null);
  const [drag, setDrag] = useState(null);
  const [hoveredTab, setHoveredTab] = useState(null);
  const missingPaths = new Set(session?.missingPaths);
  const watchedPaths = new Set(session?.watchedPaths);
  const statusFor = path => missingPaths.has(path) ? 'File not found'
    : watchedPaths.has(path) ? 'Watching for changes' : undefined;
  const tooltipPath = hoveredTab && session?.paths.includes(hoveredTab.path) ? hoveredTab.path : null;
  const tooltipStatus = statusFor(tooltipPath);

  useLayoutEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [session?.active]);

  useLayoutEffect(() => {
    if (!hoveredTab) return;
    const tooltip = pathTooltip.current;
    if (!tooltip) {
      setHoveredTab(null);
      return;
    }
    function placeTooltip() {
      const { left } = hoveredTab.button.getBoundingClientRect();
      const limit = document.documentElement.clientWidth - tooltip.offsetWidth - 8;
      tooltip.style.left = `${Math.max(8, Math.min(left, limit))}px`;
    }
    const dismiss = () => setHoveredTab(null);
    const onKeyDown = event => { if (event.key === 'Escape') dismiss(); };
    placeTooltip();
    window.addEventListener('resize', placeTooltip);
    window.addEventListener('blur', dismiss);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', placeTooltip);
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [hoveredTab, tooltipPath, tooltipStatus, session?.paths]);

  const stopDrag = useCallback(() => {
    const current = gesture.current;
    if (!current) return;
    gesture.current = null;
    cancelAnimationFrame(current.frame);
    if (current.button.hasPointerCapture(current.pointerId)) {
      current.button.releasePointerCapture(current.pointerId);
    }
    if (current.started) {
      ignoreClick.current = current.path;
      setDrag(null);
    }
  }, []);

  useLayoutEffect(() => {
    if (gesture.current && !session?.paths.includes(gesture.current.path)) stopDrag();
  }, [session?.paths, stopDrag]);

  function startDrag(event, path) {
    setHoveredTab(null);
    if (!event.isPrimary || event.button !== 0) return;
    ignoreClick.current = null;
    if (session.paths.length < 2) return;
    const { currentTarget: button, pointerId, clientX, clientY } = event;
    button.setPointerCapture(pointerId);
    gesture.current = { button, path, pointerId, startX: clientX, startY: clientY, frame: 0 };
  }

  function updateDrag() {
    const current = gesture.current;
    if (!current) return;
    const list = strip.current;
    const bounds = list.getBoundingClientRect();
    const edge = Math.min(28, bounds.width / 4);
    const previousScroll = list.scrollLeft;
    if (current.y >= bounds.top && current.y < bounds.bottom
        && current.x >= bounds.left - edge && current.x <= bounds.right + edge) {
      const distance = Math.min(0, current.x - bounds.left - edge)
        + Math.max(0, current.x - bounds.right + edge);
      list.scrollLeft += Math.max(-18, Math.min(18, distance));
    }
    const drop = findDrop(list, current.button.parentElement, current.x, current.y);
    if (current.drop === undefined || drop?.target !== current.drop?.target || drop?.after !== current.drop?.after) {
      current.drop = drop;
      setDrag({ path: current.path, drop });
    }
    // Keep scrolling when the pointer is held at the edge of an overflowing tab strip.
    current.frame = list.scrollLeft === previousScroll ? 0 : requestAnimationFrame(updateDrag);
  }

  function movePointer(event) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    current.x = event.clientX;
    current.y = event.clientY;
    if (!current.started && Math.hypot(current.x - current.startX, current.y - current.startY) < 5) return;
    current.started = true;
    if (!current.frame) current.frame = requestAnimationFrame(updateDrag);
  }

  function endDrag(event) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const drop = current.started && event.type === 'pointerup'
      ? findDrop(strip.current, current.button.parentElement, event.clientX, event.clientY)
      : null;
    stopDrag();
    if (drop) move(current.path, drop.target, drop.after);
  }

  function navigate(event, index) {
    if (gesture.current?.started && event.key === 'Escape') {
      event.preventDefault();
      stopDrag();
      return;
    }
    const paths = session.paths;
    const positions = {
      ArrowLeft: (index + paths.length - 1) % paths.length,
      ArrowRight: (index + 1) % paths.length,
      Home: 0,
      End: paths.length - 1,
    };
    if (!(event.key in positions)) return;
    event.preventDefault();
    const next = positions[event.key];
    strip.current.querySelectorAll('[role="tab"]')[next]?.focus();
    select(paths[next]);
  }

  return (
    <header className="tab-bar" data-tauri-drag-region>
      <div className={drag ? 'tabs dragging' : 'tabs'} ref={strip} role="tablist" aria-label="Open documents"
        onPointerMove={movePointer} onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}
        onScroll={() => setHoveredTab(null)}
        onWheel={event => { if (event.deltaY) strip.current.scrollLeft += event.deltaY; }}>
        {session?.paths.map((path, index) => {
          const title = documentTitle(path);
          const missing = missingPaths.has(path);
          const watching = watchedPaths.has(path);
          const status = statusFor(path);
          const dropClass = drag?.drop?.target === path ? (drag.drop.after ? ' drop-after' : ' drop-before') : '';
          return (
            <div className={'tab' + (session.active === path ? ' selected' : '') + (drag?.path === path ? ' dragged' : '') + dropClass}
              key={path} data-path={path}
              onAuxClick={event => { if (event.button === 1) { event.preventDefault(); close(path); } }}>
              <button className="tab-select" type="button" role="tab"
                id={'tab-' + index} aria-selected={session.active === path}
                aria-controls={session.active === path ? 'reader' : undefined}
                aria-description={status ? `${path}. ${status}` : path}
                tabIndex={session.active === path ? 0 : -1}
                onPointerEnter={event => {
                  if (event.pointerType !== 'touch' && event.buttons === 0 && !gesture.current) {
                    setHoveredTab({ path, button: event.currentTarget });
                  }
                }}
                onPointerLeave={() => setHoveredTab(null)}
                onPointerDown={event => startDrag(event, path)}
                onClick={event => { if (!event.detail || ignoreClick.current !== path) select(path); }}
                onKeyDown={event => navigate(event, index)}>
                <span className="tab-file-icon" aria-hidden="true">
                  {missing ? <span className="file-missing" /> : <FileMark watching={watching} />}
                </span>
                <span className="tab-name">{title}</span>
              </button>
              <button className="tab-close" type="button" title="Close tab (Ctrl+W)"
                aria-label={'Close ' + title} onClick={() => close(path)}>
                <span className="glyph cross" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      <button className="add-tab" type="button" title="Open Markdown files (Ctrl+O)"
        aria-label="Open Markdown files" onClick={open}><span className="glyph plus" aria-hidden="true" /></button>
      <div className="drag-space" data-tauri-drag-region />
      <div className="window-controls">
        <button type="button" aria-label="Minimize" title="Minimize" onClick={() => windowAction('minimize')}><span className="glyph minimize" /></button>
        <button type="button" aria-label={maximized ? 'Restore' : 'Maximize'} title={maximized ? 'Restore' : 'Maximize'}
          onClick={() => windowAction('toggleMaximize')}><span className={'glyph ' + (maximized ? 'restore' : 'maximize')} /></button>
        <button className="window-close" type="button" aria-label="Close window" title="Close" onClick={() => windowAction('close')}><span className="glyph cross" /></button>
      </div>
      {tooltipPath && <div className="tab-path-tooltip" ref={pathTooltip} aria-hidden="true">
        {tooltipPath}
        {tooltipStatus && <span className="tab-path-status">{tooltipStatus}</span>}
      </div>}
    </header>
  );
}
