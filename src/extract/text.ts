// Turns Confluence storage format and Jira ADF into plain text (M2, Member A).

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  ndash: '–',
  mdash: '—',
  hellip: '…',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}

function tidy(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Confluence storage (XHTML): block elements become line breaks, macros and tags go. */
export function storageToText(storage: string): string {
  const text = storage
    .replace(/<ac:parameter\b[^>]*>[\s\S]*?<\/ac:parameter>/gi, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|h[1-6]|li|tr|table|ul|ol|blockquote|pre|ac:task)\b[^>]*>/gi, '\n')
    .replace(/<\/?(td|th)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '');
  return tidy(decodeEntities(text));
}

interface AdfNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
}

const ADF_BLOCKS = new Set([
  'paragraph',
  'heading',
  'listItem',
  'blockquote',
  'codeBlock',
  'panel',
  'tableRow',
  'rule',
]);

/** Jira Atlassian Document Format: text nodes joined, blocks on their own lines. */
export function adfToText(doc: unknown): string {
  if (typeof doc === 'string') return tidy(doc);
  const out: string[] = [];
  const walk = (node: AdfNode | undefined): void => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'text' && typeof node.text === 'string') out.push(node.text);
    else if (node.type === 'hardBreak') out.push('\n');
    else if (node.type === 'mention') out.push(String(node.attrs?.['text'] ?? ''));
    else if (node.type === 'inlineCard') out.push(String(node.attrs?.['url'] ?? ''));
    for (const child of node.content ?? []) walk(child);
    if (node.type && ADF_BLOCKS.has(node.type)) out.push('\n');
  };
  walk(doc as AdfNode);
  return tidy(out.join(''));
}
