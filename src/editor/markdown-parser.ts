export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'bold'; children: InlineNode[] }
  | { type: 'italic'; children: InlineNode[] }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; url: string }
  | { type: 'image'; alt: string; src: string };

export type BlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; children: InlineNode[] }
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'blockquote'; children: InlineNode[] }
  | { type: 'bullet-list'; items: InlineNode[][] }
  | { type: 'ordered-list'; items: InlineNode[][] }
  | {
      type: 'checklist';
      items: Array<{ checked: boolean; lineIndex: number; children: InlineNode[] }>;
    };

export function isSafeUrl(rawUrl: string): boolean {
  // Strip ASCII control characters (e.g. tabs/newlines) before scheme inspection.
  const cleaned = rawUrl.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned) return false;
  if (
    cleaned.startsWith('#') ||
    cleaned.startsWith('/') ||
    cleaned.startsWith('./') ||
    cleaned.startsWith('../')
  ) {
    return true;
  }
  const lower = cleaned.toLowerCase();
  if (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('folium-img://')
  ) {
    return true;
  }
  // Reject schemes like javascript:, data:, vbscript:
  return !/^[a-z0-9+.-]+:/i.test(cleaned);
}

function findMatchingParen(input: string, openParenIdx: number): number {
  let depth = 0;
  for (let idx = openParenIdx; idx < input.length; idx += 1) {
    if (input[idx] === '(') depth += 1;
    else if (input[idx] === ')') {
      depth -= 1;
      if (depth === 0) return idx;
    }
  }
  return -1;
}

export function parseInline(input: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let i = 0;

  const pushText = (text: string) => {
    if (!text) return;
    const prev = nodes[nodes.length - 1];
    if (prev && prev.type === 'text') {
      prev.text += text;
    } else {
      nodes.push({ type: 'text', text });
    }
  };

  while (i < input.length) {
    // Image: ![alt](src)
    if (input[i] === '!' && input[i + 1] === '[') {
      const closeBracket = input.indexOf(']', i + 2);
      if (closeBracket !== -1 && input[closeBracket + 1] === '(') {
        const closeParen = findMatchingParen(input, closeBracket + 1);
        if (closeParen !== -1) {
          const alt = input.slice(i + 2, closeBracket);
          const src = input.slice(closeBracket + 2, closeParen).trim();
          if (src) {
            nodes.push({ type: 'image', alt, src });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // Link: [text](url)
    if (input[i] === '[') {
      const closeBracket = input.indexOf(']', i + 1);
      if (closeBracket !== -1 && input[closeBracket + 1] === '(') {
        const closeParen = findMatchingParen(input, closeBracket + 1);
        if (closeParen !== -1) {
          const text = input.slice(i + 1, closeBracket);
          const url = input.slice(closeBracket + 2, closeParen).trim();
          if (isSafeUrl(url)) {
            nodes.push({ type: 'link', text, url });
          } else {
            pushText(text);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold: **text**
    if (input[i] === '*' && input[i + 1] === '*') {
      const end = input.indexOf('**', i + 2);
      if (end !== -1 && end > i + 2) {
        nodes.push({ type: 'bold', children: parseInline(input.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }

    // Italic: *text*
    if (input[i] === '*') {
      const end = input.indexOf('*', i + 1);
      if (end !== -1 && end > i + 1) {
        nodes.push({ type: 'italic', children: parseInline(input.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }

    // Inline code: `code`
    if (input[i] === '`') {
      const end = input.indexOf('`', i + 1);
      if (end !== -1 && end > i + 1) {
        nodes.push({ type: 'code', text: input.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    pushText(input[i]);
    i += 1;
  }

  return nodes;
}

export function parseMarkdown(source: string): BlockNode[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: BlockNode[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const line = lines[idx];
    const trimmed = line.trim();

    if (!trimmed) {
      idx += 1;
      continue;
    }

    // Headings # .. ####
    const headingMatch = /^(#{1,4})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4;
      blocks.push({
        type: 'heading',
        level,
        children: parseInline(headingMatch[2].trim()),
      });
      idx += 1;
      continue;
    }

    // Blockquote > text
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (idx < lines.length && /^>\s?/.test(lines[idx])) {
        quoteLines.push(lines[idx].replace(/^>\s?/, ''));
        idx += 1;
      }
      blocks.push({
        type: 'blockquote',
        children: parseInline(quoteLines.join(' ').trim()),
      });
      continue;
    }

    // Checklist: - [ ] item or - [x] item
    if (/^[-*]\s+\[( |x|X)\]\s+/.test(line)) {
      const items: Array<{ checked: boolean; lineIndex: number; children: InlineNode[] }> = [];
      while (idx < lines.length) {
        const m = /^[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(lines[idx]);
        if (!m) break;
        items.push({
          checked: m[1].toLowerCase() === 'x',
          lineIndex: idx,
          children: parseInline(m[2]),
        });
        idx += 1;
      }
      blocks.push({ type: 'checklist', items });
      continue;
    }

    // Bullet list: - item or * item
    if (/^[-*]\s+/.test(line)) {
      const items: InlineNode[][] = [];
      while (idx < lines.length) {
        if (/^[-*]\s+\[( |x|X)\]\s+/.test(lines[idx])) break;
        const m = /^[-*]\s+(.*)$/.exec(lines[idx]);
        if (!m) break;
        items.push(parseInline(m[1]));
        idx += 1;
      }
      blocks.push({ type: 'bullet-list', items });
      continue;
    }

    // Numbered list: 1. item
    if (/^\d+\.\s+/.test(line)) {
      const items: InlineNode[][] = [];
      while (idx < lines.length) {
        const m = /^\d+\.\s+(.*)$/.exec(lines[idx]);
        if (!m) break;
        items.push(parseInline(m[1]));
        idx += 1;
      }
      blocks.push({ type: 'ordered-list', items });
      continue;
    }

    // Paragraph (consecutive non-empty, non-block-starter lines)
    const paraLines: string[] = [];
    while (
      idx < lines.length &&
      lines[idx].trim() !== '' &&
      !/^(#{1,4})\s+/.test(lines[idx]) &&
      !/^>\s?/.test(lines[idx]) &&
      !/^[-*]\s+/.test(lines[idx]) &&
      !/^\d+\.\s+/.test(lines[idx])
    ) {
      paraLines.push(lines[idx]);
      idx += 1;
    }
    blocks.push({
      type: 'paragraph',
      children: parseInline(paraLines.join(' ')),
    });
  }

  return blocks;
}

export function toggleChecklistAtLine(source: string, lineIndex: number): string {
  const usesCrLf = source.includes('\r\n');
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const target = lines[lineIndex];
  if (target === undefined) return source;

  const match = /^([-*]\s+\[)( |x|X)(\]\s+.*)$/.exec(target);
  if (!match) return source;

  const nextMark = match[2].toLowerCase() === 'x' ? ' ' : 'x';
  lines[lineIndex] = `${match[1]}${nextMark}${match[3]}`;
  return lines.join(usesCrLf ? '\r\n' : '\n');
}

export type MarkdownFormatAction =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'bold'
  | 'italic'
  | 'bullet'
  | 'ordered'
  | 'checklist'
  | 'quote'
  | 'link';

export function applyMarkdownFormat(
  source: string,
  selectionStart: number,
  selectionEnd: number,
  action: MarkdownFormatAction,
): { nextValue: string; nextSelectionStart: number; nextSelectionEnd: number } {
  const selected = source.slice(selectionStart, selectionEnd);

  const wrapInline = (prefix: string, suffix: string, placeholder: string) => {
    const inner = selected || placeholder;
    const replacement = `${prefix}${inner}${suffix}`;
    const nextValue =
      source.slice(0, selectionStart) + replacement + source.slice(selectionEnd);
    return {
      nextValue,
      nextSelectionStart: selectionStart + prefix.length,
      nextSelectionEnd: selectionStart + prefix.length + inner.length,
    };
  };

  const prefixLine = (prefix: string, placeholder: string) => {
    const lineStart = source.lastIndexOf('\n', Math.max(0, selectionStart - 1)) + 1;
    const textAfterLineStart = source.slice(lineStart);
    if (selected) {
      const replacement = `${prefix}${selected}`;
      const nextValue =
        source.slice(0, selectionStart) + replacement + source.slice(selectionEnd);
      return {
        nextValue,
        nextSelectionStart: selectionStart + prefix.length,
        nextSelectionEnd: selectionStart + replacement.length,
      };
    }
    if (textAfterLineStart.startsWith('\n') || selectionStart === lineStart) {
      const insert = textAfterLineStart.length === 0 ? `${prefix}${placeholder}` : prefix;
      const nextValue =
        source.slice(0, lineStart) + insert + source.slice(lineStart);
      return {
        nextValue,
        nextSelectionStart: lineStart + prefix.length,
        nextSelectionEnd: lineStart + insert.length,
      };
    }
    const nextValue = source.slice(0, lineStart) + prefix + source.slice(lineStart);
    return {
      nextValue,
      nextSelectionStart: selectionStart + prefix.length,
      nextSelectionEnd: selectionEnd + prefix.length,
    };
  };

  switch (action) {
    case 'bold':
      return wrapInline('**', '**', 'bold text');
    case 'italic':
      return wrapInline('*', '*', 'italic text');
    case 'link': {
      const label = selected || 'link text';
      const replacement = `[${label}](https://)`;
      const nextValue =
        source.slice(0, selectionStart) + replacement + source.slice(selectionEnd);
      const urlStart = selectionStart + label.length + 3;
      return {
        nextValue,
        nextSelectionStart: urlStart,
        nextSelectionEnd: urlStart + 'https://'.length,
      };
    }
    case 'h1':
      return prefixLine('# ', 'Heading');
    case 'h2':
      return prefixLine('## ', 'Heading');
    case 'h3':
      return prefixLine('### ', 'Heading');
    case 'h4':
      return prefixLine('#### ', 'Heading');
    case 'bullet':
      return prefixLine('- ', 'List item');
    case 'ordered':
      return prefixLine('1. ', 'List item');
    case 'checklist':
      return prefixLine('- [ ] ', 'Task');
    case 'quote':
      return prefixLine('> ', 'Quote');
  }
}
