import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { Tag, styleTags, tags } from '@lezer/highlight';

const listMark = Tag.define();
const quoteMark = Tag.define();
const headingSizes = ['1.35em', '1.23em', '1.14em', '1.07em', '1em', '1em'];
const headings = [tags.heading1, tags.heading2, tags.heading3, tags.heading4, tags.heading5, tags.heading6]
  .map((tag, level) => ({
    tag,
    fontSize: headingSizes[level],
    fontWeight: level < 4 ? '700' : '600',
    color: level === 5 ? 'var(--source-muted)' : 'var(--source-blue)',
  }));

const highlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: '700', color: 'var(--source-blue)' },
  ...headings,
  { tag: [tags.comment, tags.contentSeparator, tags.processingInstruction, tags.meta], color: 'var(--source-muted)' },
  { tag: [tags.keyword, tags.operatorKeyword], color: 'var(--source-keyword)' },
  { tag: [tags.atom, tags.bool, tags.null, tags.number, tags.monospace], color: 'var(--source-blue)' },
  { tag: tags.string, color: 'var(--source-string)' },
  { tag: [tags.character, tags.escape, tags.regexp, tags.tagName, tags.typeName, quoteMark], color: 'var(--source-green)' },
  { tag: [tags.function(tags.variableName), tags.attributeName, tags.labelName], color: 'var(--source-entity)' },
  { tag: [tags.propertyName, tags.definition(tags.variableName)], color: 'var(--source-variable)' },
  { tag: listMark, color: 'var(--source-list)' },
  { tag: [tags.link, tags.url], textDecoration: 'underline', color: 'var(--source-string)' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.inserted, color: 'var(--source-green)', backgroundColor: 'var(--source-inserted)' },
  { tag: tags.deleted, color: 'var(--source-keyword)', backgroundColor: 'var(--source-deleted)' },
  { tag: tags.changed, color: 'var(--source-variable)', backgroundColor: 'var(--source-changed)' },
]);

export const markdownSyntax = [
  markdown({
    base: markdownLanguage,
    codeLanguages: languages,
    addKeymap: false,
    completeHTMLTags: false,
    pasteURLAsLink: false,
    extensions: { props: [styleTags({ ListMark: listMark, QuoteMark: quoteMark, CodeMark: tags.monospace })] },
  }),
  syntaxHighlighting(highlight),
];
