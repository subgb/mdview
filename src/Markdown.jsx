import React, { memo, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import Markdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import rehypeSlug from 'rehype-slug';
import rehypeHighlight from 'rehype-highlight';
import { decodePart, isMarkdown } from './files.js';

const standardRemarkPlugins = [remarkGfm];
const preserveLineBreaksPlugins = [remarkGfm, remarkBreaks];
const rehypePlugins = [rehypeRaw, rehypeSanitize, [rehypeSlug, { prefix: 'user-content-' }], rehypeHighlight];
const sourceBlocks = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'pre', 'li', 'blockquote', 'table', 'hr', 'details']);
const webAddress = url => url?.startsWith('//') ? 'https:' + url : url;
const localImageSources = new WeakMap();

export function findPreviewTarget(target) {
  if (!(target instanceof Element) || !target.closest('article.markdown-body')) return null;
  const href = target.closest('a[href]')?.getAttribute('href');
  if (href) return { kind: 'link', address: webAddress(href) };
  const src = localImageSources.get(target) ?? (target instanceof HTMLImageElement ? target.getAttribute('src') : null);
  return src ? { kind: 'img', address: webAddress(src) } : null;
}

function markSourceLines() {
  return tree => {
    const nodes = [tree];
    while (nodes.length) {
      const node = nodes.pop();
      if (sourceBlocks.has(node.tagName) && node.position?.start.line) {
        node.properties['data-source-line'] = node.position.start.line;
      }
      for (const child of node.children ?? []) nodes.push(child);
    }
  };
}

const editorRehypePlugins = [...rehypePlugins, markSourceLines];
const remarkRehypeOptions = { clobberPrefix: '' };

export function scrollToAnchor(container, fragment) {
  if (!container) return;
  if (!fragment) { container.scrollTop = 0; return; }
  const id = decodePart(fragment);
  for (const candidate of ['user-content-' + id, id]) {
    const element = container.ownerDocument.getElementById(candidate);
    if (element && container.contains(element)) {
      element.scrollIntoView({ block: 'start' });
      return;
    }
  }
}

function LocalImage({ source, src, alt, ...props }) {
  const [image, setImage] = useState(null);
  useEffect(() => {
    let current = true;
    if (src) {
      const relative = decodePart(src.split(/[?#]/, 1)[0]);
      invoke('read_image', { source, relative }).then(
        url => { if (current) setImage({ src, url }); },
        () => { if (current) setImage(null); },
      );
    }
    return () => { current = false; };
  }, [source, src]);
  const rememberSource = node => { if (node) localImageSources.set(node, src); };
  if (!image || image.src !== src) return <span className="image-alt" ref={rememberSource}>{alt || 'Image'}</span>;
  return <img {...props} src={image.url} alt={alt || ''} ref={rememberSource} />;
}

export default memo(function MarkdownBody({ text, source, standardLineBreaks, darkCodeMode, editing, openRelative, report, onPreviewTarget }) {
  const components = useMemo(() => ({
    a({ node: _node, href, children, ...props }) {
      if (!href) return <span>{children}</span>;
      let visit;
      if (href.startsWith('#')) {
        visit = event => scrollToAnchor(event.currentTarget.closest('.reader'), href.slice(1));
      } else if (/^(?:https?:\/\/|mailto:)/i.test(href) || href.startsWith('//')) {
        const url = webAddress(href);
        visit = () => openUrl(url).catch(error => report(String(error)));
      } else {
        const hash = href.indexOf('#');
        const relative = decodePart((hash < 0 ? href : href.slice(0, hash)).split('?', 1)[0]);
        if (!isMarkdown(relative)) return <span>{children}</span>;
        visit = () => openRelative(source, relative, hash < 0 ? null : href.slice(hash + 1));
      }
      return <a {...props} href={href} onClick={event => { event.preventDefault(); visit(event); }}>{children}</a>;
    },
    img({ node: _node, src, alt, ...props }) {
      const address = webAddress(src);
      if (/^https?:\/\//i.test(address || '')) {
        return <img {...props} src={address} alt={alt || ''} referrerPolicy="no-referrer" />;
      }
      return <LocalImage {...props} source={source} src={src} alt={alt} />;
    },
  }), [source, openRelative, report]);

  return (
    <article className={darkCodeMode ? 'markdown-body dark-code-mode' : 'markdown-body'}
      onPointerOver={event => { if (event.pointerType !== 'touch') onPreviewTarget(findPreviewTarget(event.target)); }}
      onPointerLeave={() => onPreviewTarget(null)}>
      <Markdown remarkPlugins={standardLineBreaks ? standardRemarkPlugins : preserveLineBreaksPlugins}
        rehypePlugins={editing ? editorRehypePlugins : rehypePlugins}
        remarkRehypeOptions={remarkRehypeOptions} components={components}>{text}</Markdown>
    </article>
  );
});
