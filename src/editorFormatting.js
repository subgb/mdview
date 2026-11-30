import { isolateHistory } from '@codemirror/commands';

const tick = String.fromCharCode(96);
const headingMarker = /^(#{1,6})(?:[ \t]+|$)/;
const listMarker = /^((?:[-+*]|\d+[.)]))(?:[ \t]+|$)/;
const quoteMarker = /^(>)[ \t]?/;

function insert(view, from, to, text, start, end = start) {
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + start, head: from + end },
    scrollIntoView: true,
    userEvent: 'input',
    annotations: isolateHistory.of('full'),
  });
}

function wrap(view, marker, placeholder) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const selected = state.sliceDoc(from, to);
  const before = from - marker.length;
  const after = to + marker.length;
  if (selected && before >= 0 && after <= state.doc.length
      && state.sliceDoc(before, from) === marker && state.sliceDoc(to, after) === marker) {
    insert(view, before, after, selected, 0, selected.length);
  } else {
    const text = selected || placeholder;
    insert(view, from, to, marker + text + marker, marker.length, marker.length + text.length);
  }
}

function prefixLines(view, rule, marker, prefix) {
  const { state } = view;
  const range = state.selection.main;
  const first = state.doc.lineAt(range.from).number;
  const last = state.doc.lineAt(range.empty ? range.to : range.to - 1).number;
  const lines = [];
  for (let number = first; number <= last; number += 1) {
    const line = state.doc.line(number);
    const indent = line.text.match(/^[ \t]*/)[0].length;
    lines.push({ from: line.from + indent, match: line.text.slice(indent).match(rule) });
  }
  const remove = lines.every(line => line.match && marker.test(line.match[1]));
  const changes = state.changes(lines.map(({ from, match }, index) => ({
    from, to: from + (match?.[0].length ?? 0), insert: remove ? '' : prefix(index),
  })));
  view.dispatch({
    changes, selection: state.selection.map(changes, 1), scrollIntoView: true,
    userEvent: 'input', annotations: isolateHistory.of('full'),
  });
}

function insertBlock(view, body, start = body.length, end = start) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const before = state.sliceDoc(Math.max(0, from - 2), from);
  const after = state.sliceDoc(to, Math.min(state.doc.length, to + 2));
  const lead = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const trail = !after || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  insert(view, from, to, lead + body + trail, lead.length + start, lead.length + end);
}

function fenceFor(text, minimum) {
  const runs = text.match(new RegExp(tick + '+', 'g')) ?? [];
  return tick.repeat(runs.reduce((length, run) => Math.max(length, run.length + 1), minimum));
}

function insertLink(view, image) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const label = state.sliceDoc(from, to) || (image ? 'alt text' : 'link text');
  const safeLabel = label.replace(/[\[\]]/g, '\\$&').replace(/\n/g, ' ');
  const url = image ? 'image.png' : 'https://example.com';
  const stem = (image ? '![' : '[') + safeLabel + '](';
  insert(view, from, to, stem + url + ')', stem.length, stem.length + url.length);
}

export function formatMarkdown(view, tool) {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);
  switch (tool) {
    case 'bold': return wrap(view, '**', 'bold text');
    case 'italic': return wrap(view, '*', 'italic text');
    case 'strike': return wrap(view, '~~', 'text');
    case 'h1': return prefixLines(view, headingMarker, /^#$/, () => '# ');
    case 'h2': return prefixLines(view, headingMarker, /^##$/, () => '## ');
    case 'h3': return prefixLines(view, headingMarker, /^###$/, () => '### ');
    case 'link': return insertLink(view, false);
    case 'image': return insertLink(view, true);
    case 'inline': {
      const text = selected || 'code';
      const fence = fenceFor(text, 1);
      const pad = text.startsWith(tick) || text.endsWith(tick)
        || (text.startsWith(' ') && text.endsWith(' ') && text.trim()) ? ' ' : '';
      return insert(view, from, to, fence + pad + text + pad + fence,
        fence.length + pad.length, fence.length + pad.length + text.length);
    }
    case 'block': {
      const text = selected || 'code';
      const fence = fenceFor(text, 3);
      const start = fence.length + 1;
      return insertBlock(view, fence + '\n' + text + '\n' + fence, start, start + text.length);
    }
    case 'bullet': return prefixLines(view, listMarker, /^[-+*]$/, () => '- ');
    case 'ordered': return prefixLines(view, listMarker, /^\d+[.)]$/, index => `${index + 1}. `);
    case 'quote': return prefixLines(view, quoteMarker, /^>$/, () => '> ');
    case 'table': return insertBlock(view, '| Column 1 | Column 2 |\n| --- | --- |\n| Cell | Cell |', 2, 10);
    case 'rule': return insertBlock(view, '---');
  }
}
