export const extensions = ['md', 'markdown', 'mdown', 'mkd', 'mkdn', 'mdwn', 'mdtxt', 'mdtext'];

export function fileName(path) {
  return path.split(/[\\/]/).pop() || path;
}

export function documentTitle(path) {
  const name = fileName(path);
  if (name.toLowerCase() !== 'readme.md') return name;
  const directory = path.split(/[\\/]+/).at(-2);
  return directory ? directory + '/' : name;
}

export function isMarkdown(path) {
  const name = fileName(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 && extensions.includes(name.slice(dot + 1).toLowerCase());
}

export function decodePart(value) {
  try { return decodeURIComponent(value); }
  catch { return value; }
}
