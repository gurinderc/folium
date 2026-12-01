import {
  FileKind,
  SUPPORTED_IMAGE_MIME_TYPES,
  SUPPORTED_TEXT_MIME_TYPES,
} from './models';

export class InvalidFilenameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidFilenameError';
  }
}

export function validateEntryName(rawName: string): string {
  const name = rawName.trim();
  if (!name) {
    throw new InvalidFilenameError('Name cannot be empty.');
  }
  if (name === '.' || name === '..') {
    throw new InvalidFilenameError('Name cannot be "." or "..".');
  }
  if (/[/\\\0]/.test(name)) {
    throw new InvalidFilenameError('Name cannot contain path separators or null bytes.');
  }
  return name;
}

export function getExtension(filename: string): string {
  const dotIdx = filename.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === filename.length - 1) {
    return '';
  }
  return filename.slice(dotIdx + 1).toLowerCase();
}

export function resolveFileTypeInfo(
  filename: string,
  explicitMime?: string,
): { kind: FileKind; mimeType: string } {
  const ext = getExtension(filename);
  if (ext === 'md') {
    return { kind: 'markdown', mimeType: SUPPORTED_TEXT_MIME_TYPES.md };
  }
  if (ext === 'txt') {
    return { kind: 'text', mimeType: SUPPORTED_TEXT_MIME_TYPES.txt };
  }
  if (ext in SUPPORTED_IMAGE_MIME_TYPES) {
    return {
      kind: 'image',
      mimeType:
        SUPPORTED_IMAGE_MIME_TYPES[ext as keyof typeof SUPPORTED_IMAGE_MIME_TYPES],
    };
  }

  if (explicitMime === 'text/markdown') {
    return { kind: 'markdown', mimeType: 'text/markdown' };
  }
  if (explicitMime === 'text/plain') {
    return { kind: 'text', mimeType: 'text/plain' };
  }
  if (
    explicitMime === 'image/jpeg' ||
    explicitMime === 'image/png' ||
    explicitMime === 'image/webp'
  ) {
    return { kind: 'image', mimeType: explicitMime };
  }

  throw new InvalidFilenameError(
    `Unsupported file format for "${filename}". Supported: .md, .txt, .jpg, .jpeg, .png, .webp.`,
  );
}

export function ensureExtension(name: string, kind: 'markdown' | 'text'): string {
  const validated = validateEntryName(name);
  const ext = getExtension(validated);
  if (kind === 'markdown') {
    return ext === 'md' ? validated : `${validated}.md`;
  }
  return ext === 'txt' ? validated : `${validated}.txt`;
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}
