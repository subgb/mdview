import markdownStyles from './markdown.css?inline';
import { decodePart, fileName } from './files.js';

function currentStyles(article) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(markdownStyles);
  const rules = [];
  for (const rule of sheet.cssRules) {
    if (rule instanceof CSSMediaRule && rule.conditionText.includes('prefers-color-scheme')) {
      if (matchMedia(rule.conditionText).matches) {
        for (const child of rule.cssRules) rules.push(child.cssText);
      }
    } else {
      rules.push(rule.cssText);
    }
  }
  const theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  rules.push(`html { color-scheme: ${theme}; background: ${getComputedStyle(article).backgroundColor}; } body { margin: 0; }`);
  return rules.join('\n');
}

export function renderHtml(article, source) {
  const page = document.implementation.createHTMLDocument(fileName(source));
  page.documentElement.lang = document.documentElement.lang;
  const charset = page.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  page.head.prepend(charset);
  const viewport = page.createElement('meta');
  viewport.name = 'viewport';
  viewport.content = 'width=device-width, initial-scale=1';
  const style = page.createElement('style');
  style.textContent = currentStyles(article);
  page.head.append(viewport, style);

  page.body.append(page.importNode(article, true));
  for (const block of page.querySelectorAll('[data-source-line]')) {
    block.removeAttribute('data-source-line');
  }
  for (const link of page.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href');
    if (href.startsWith('#')) {
      const id = decodePart(href.slice(1));
      const target = page.getElementById('user-content-' + id) || page.getElementById(id);
      if (target) link.setAttribute('href', '#' + encodeURIComponent(target.id));
    } else if (href.startsWith('//')) {
      link.setAttribute('href', 'https:' + href);
    }
  }
  for (const box of page.querySelectorAll('input[type="checkbox"]')) {
    box.toggleAttribute('checked', box.checked);
  }
  return '<!doctype html>\n' + page.documentElement.outerHTML;
}
