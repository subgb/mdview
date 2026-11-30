import React, { useLayoutEffect, useRef, useState } from 'react';

const headingSelector = 'h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]';

export function readContents(article) {
  const chapters = [];
  for (const element of article.querySelectorAll(headingSelector)) {
    if (element.closest('[data-footnotes], [hidden]')) continue;
    const title = element.textContent.replace(/\s+/g, ' ').trim()
      || element.querySelector('img[alt]')?.alt.trim();
    if (title) chapters.push({ element, title, level: Number(element.tagName[1]) });
  }
  return chapters;
}

export default function Contents({ chapters, viewport }) {
  const [active, setActive] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const toggle = useRef(null);
  const jumpPosition = useRef(null);
  const baseLevel = chapters.reduce((level, chapter) => Math.min(level, chapter.level), 6);

  useLayoutEffect(() => {
    const reader = viewport.current;
    let frame = 0;
    function updateActive() {
      frame = 0;
      if (jumpPosition.current?.top === reader.scrollTop && reader.contains(jumpPosition.current.element)) return;
      jumpPosition.current = null;
      const padding = parseFloat(getComputedStyle(reader).scrollPaddingTop) || 0;
      const top = reader.getBoundingClientRect().top + padding + 32;
      let current = null;
      for (const chapter of chapters) {
        const bounds = chapter.element.getBoundingClientRect();
        if (!bounds.height) continue;
        if (current && bounds.top > top) break;
        current = chapter.element;
      }
      setActive(current);
    }
    function scheduleUpdate() {
      if (!frame) frame = requestAnimationFrame(updateActive);
    }
    const resize = new ResizeObserver(scheduleUpdate);
    resize.observe(reader);
    resize.observe(chapters[0].element.closest('article.markdown-body'));
    reader.addEventListener('scroll', scheduleUpdate, { passive: true });
    scheduleUpdate();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      reader.removeEventListener('scroll', scheduleUpdate);
    };
  }, [chapters, viewport]);

  function jump(event, chapter) {
    event.preventDefault();
    for (let details = chapter.element.closest('details'); details; details = details.parentElement.closest('details')) {
      details.open = true;
    }
    chapter.element.scrollIntoView({ block: 'start' });
    jumpPosition.current = { top: viewport.current.scrollTop, element: chapter.element };
    setActive(chapter.element);
    if (expanded) {
      setExpanded(false);
      viewport.current.focus({ preventScroll: true });
    }
  }

  return (
    <nav className="contents" aria-label="Table of contents" onKeyDown={event => {
      if (expanded && event.key === 'Escape') {
        setExpanded(false);
        toggle.current.focus();
      }
    }}>
      <div className={expanded ? 'contents-card expanded' : 'contents-card'}>
        <p className="contents-label">Contents</p>
        <button ref={toggle} className="contents-toggle" type="button" aria-expanded={expanded}
          aria-controls="chapters" onClick={() => setExpanded(value => !value)}>Contents</button>
        <ul className="contents-list" id="chapters">
          {chapters.map((chapter, index) => (
            <li key={chapter.element.id + ':' + index}>
              <a className="contents-link" href={'#' + encodeURIComponent(chapter.element.id)}
                aria-current={active === chapter.element ? 'location' : undefined}
                style={{ '--chapter-depth': chapter.level - baseLevel }}
                onClick={event => jump(event, chapter)}>{chapter.title}</a>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
