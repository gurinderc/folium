import { getExtension, validateEntryName } from './filenames';
import type { BinaryAsset, FileMetadata, FolderEntry } from './models';
import { ROOT_FOLDER_ID, StorageProvider } from '@storage/providers';

export const IMAGES_FOLDER_NAME = 'Images';

export async function ensureImagesFolder(storage: StorageProvider): Promise<string> {
  const rootListing = await storage.listFolder(ROOT_FOLDER_ID);
  const existing = rootListing.folders.find(
    (f) => f.name.toLowerCase() === IMAGES_FOLDER_NAME.toLowerCase(),
  );
  if (existing) {
    return existing.id;
  }
  const created = await storage.createFolder(IMAGES_FOLDER_NAME, ROOT_FOLDER_ID);
  return created.id;
}

async function pickUniqueImageName(
  storage: StorageProvider,
  folderId: string,
  desiredName: string,
): Promise<string> {
  const clean = validateEntryName(desiredName);
  const listing = await storage.listFolder(folderId);
  const existingNames = new Set(listing.files.map((f) => f.name.toLowerCase()));
  if (!existingNames.has(clean.toLowerCase())) {
    return clean;
  }

  const ext = getExtension(clean);
  const stem = ext ? clean.slice(0, -(ext.length + 1)) : clean;
  let counter = 2;
  while (counter < 1000) {
    const candidate = ext ? `${stem}-${counter}.${ext}` : `${stem}-${counter}`;
    if (!existingNames.has(candidate.toLowerCase())) {
      return candidate;
    }
    counter += 1;
  }
  return `${stem}-${Date.now()}${ext ? `.${ext}` : ''}`;
}

export async function uploadImageAsset(
  storage: StorageProvider,
  params: { name: string; mimeType?: string; data: Uint8Array },
): Promise<BinaryAsset> {
  const imagesFolderId = await ensureImagesFolder(storage);
  const uniqueName = await pickUniqueImageName(storage, imagesFolderId, params.name);
  return storage.saveBinaryAsset({
    name: uniqueName,
    mimeType: params.mimeType,
    parentId: imagesFolderId,
    data: params.data,
  });
}

export function getFolderDepth(
  folderId: string | null | undefined,
  folders: Pick<FolderEntry, 'id' | 'parentId'>[],
): number {
  if (!folderId || folderId === ROOT_FOLDER_ID) return 0;
  const map = new Map(folders.map((f) => [f.id, f]));
  let depth = 0;
  let cursor: string | null = folderId;
  while (cursor && cursor !== ROOT_FOLDER_ID && depth < 32) {
    const folder = map.get(cursor);
    if (!folder) break;
    depth += 1;
    cursor = folder.parentId;
  }
  return depth;
}

export function formatImageMarkdown(image: FileMetadata, noteFolderDepth = 0): string {
  const alt = image.name.replace(/\.[^.]+$/, '');
  const prefix = noteFolderDepth > 0 ? '../'.repeat(noteFolderDepth) : '';
  return `![${alt}](${prefix}${IMAGES_FOLDER_NAME}/${image.name})`;
}

export function resolveImageMetadata(
  allFiles: FileMetadata[],
  src: string,
): FileMetadata | null {
  const trimmed = src.trim();
  const images = allFiles.filter((f) => f.kind === 'image' && !f.deleted);

  if (trimmed.startsWith('folium-img://')) {
    const id = trimmed.slice('folium-img://'.length);
    return images.find((img) => img.id === id) ?? null;
  }

  const normalized = trimmed.replace(/^\.\//, '');
  const filename = normalized.split('/').pop()?.toLowerCase();
  if (!filename) return null;
  return images.find((img) => img.name.toLowerCase() === filename) ?? null;
}

export function removeImageReferencesFromMarkdown(
  source: string,
  image: Pick<FileMetadata, 'id' | 'name'>,
): string {
  const escapedId = image.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedName = image.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `!\\[[^\\]]*\\]\\((?:folium-img://${escapedId}|(?:(?:\\.\\./)*\\.?/)?(?:Images/)?${escapedName})\\)\\n?`,
    'gi',
  );
  return source.replace(pattern, '');
}
