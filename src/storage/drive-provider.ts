import type { DriveFolderRef } from '@core/models';
import type {
  AuthenticationProvider,
  RemoteDriveProvider,
  RemoteFileRecord,
} from './providers';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const RESUMABLE_UPLOAD_THRESHOLD_BYTES = 5 * 1024 * 1024;

const FILE_FIELDS =
  'id,name,mimeType,parents,headRevisionId,modifiedTime,size,trashed';

export class DriveApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'DriveApiError';
  }
}

interface DriveApiFileJson {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  headRevisionId?: string;
  modifiedTime?: string;
  size?: string | number;
  trashed?: boolean;
}

function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function toRemoteRecord(raw: DriveApiFileJson): RemoteFileRecord {
  return {
    driveFileId: raw.id,
    name: raw.name,
    mimeType: raw.mimeType,
    driveParentId: raw.parents?.[0] ?? null,
    revisionId: raw.headRevisionId ?? null,
    modifiedTime: raw.modifiedTime ?? new Date().toISOString(),
    size: typeof raw.size === 'string' ? Number(raw.size) || 0 : raw.size ?? 0,
    trashed: Boolean(raw.trashed),
  };
}

function toFolderRef(raw: DriveApiFileJson): DriveFolderRef {
  return {
    id: raw.id,
    name: raw.name,
    parentId: raw.parents?.[0] ?? null,
    modifiedTime: raw.modifiedTime ?? null,
  };
}

function buildMultipartBody(
  metadata: Record<string, unknown>,
  mimeType: string,
  content: Uint8Array,
): { body: Uint8Array; contentType: string } {
  const boundary = `folium_boundary_${Math.random().toString(16).slice(2)}`;
  const encoder = new TextEncoder();

  const part1 = encoder.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(
      metadata,
    )}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
  );
  const closing = encoder.encode(`\r\n--${boundary}--`);

  const combined = new Uint8Array(part1.byteLength + content.byteLength + closing.byteLength);
  combined.set(part1, 0);
  combined.set(content, part1.byteLength);
  combined.set(closing, part1.byteLength + content.byteLength);

  return {
    body: combined,
    contentType: `multipart/related; boundary=${boundary}`,
  };
}

export class GoogleDriveProvider implements RemoteDriveProvider {
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly auth: AuthenticationProvider,
    fetchFn?: typeof fetch,
  ) {
    this.fetchFn = fetchFn ?? ((input, init) => fetch(input, init));
  }

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.auth.getAccessToken();
    if (!token) {
      throw new DriveApiError('Not authenticated with Google Drive.', 401);
    }

    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);

    const response = await this.fetchFn(url, {
      ...init,
      headers,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new DriveApiError(
        `Google Drive API error (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
        response.status,
      );
    }

    return response;
  }

  async listFolders(parentDriveId: string | null): Promise<DriveFolderRef[]> {
    const clauses = [
      `mimeType = '${FOLDER_MIME}'`,
      'trashed = false',
      parentDriveId
        ? `'${escapeDriveQueryValue(parentDriveId)}' in parents`
        : `'root' in parents`,
    ];
    const results: DriveFolderRef[] = [];
    let pageToken: string | undefined;

    do {
      const params = new URLSearchParams({
        q: clauses.join(' and '),
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        orderBy: 'name',
        pageSize: '200',
      });
      if (pageToken) params.set('pageToken', pageToken);

      const res = await this.request(`${DRIVE_API_BASE}/files?${params.toString()}`);
      const data = (await res.json()) as {
        files?: DriveApiFileJson[];
        nextPageToken?: string;
      };
      results.push(...(data.files ?? []).map(toFolderRef));
      pageToken = data.nextPageToken;
    } while (pageToken);

    return results;
  }

  async createFolder(name: string, parentDriveId: string | null): Promise<DriveFolderRef> {
    const payload: Record<string, unknown> = {
      name,
      mimeType: FOLDER_MIME,
    };
    if (parentDriveId) {
      payload.parents = [parentDriveId];
    }

    const params = new URLSearchParams({ fields: FILE_FIELDS });
    const res = await this.request(`${DRIVE_API_BASE}/files?${params.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const created = (await res.json()) as DriveApiFileJson;
    return toFolderRef(created);
  }

  async getFolder(driveFolderId: string): Promise<DriveFolderRef | null> {
    const params = new URLSearchParams({ fields: FILE_FIELDS });
    try {
      const res = await this.request(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(driveFolderId)}?${params.toString()}`,
      );
      const item = (await res.json()) as DriveApiFileJson;
      if (item.trashed || item.mimeType !== FOLDER_MIME) {
        return null;
      }
      return toFolderRef(item);
    } catch (err) {
      if (err instanceof DriveApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  }

  async listFilesInFolder(folderDriveId: string): Promise<RemoteFileRecord[]> {
    const q = `'${escapeDriveQueryValue(folderDriveId)}' in parents and trashed = false`;
    const results: RemoteFileRecord[] = [];
    let pageToken: string | undefined;

    do {
      const params = new URLSearchParams({
        q,
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        orderBy: 'name',
        pageSize: '500',
      });
      if (pageToken) params.set('pageToken', pageToken);

      const res = await this.request(`${DRIVE_API_BASE}/files?${params.toString()}`);
      const data = (await res.json()) as {
        files?: DriveApiFileJson[];
        nextPageToken?: string;
      };
      results.push(...(data.files ?? []).map(toRemoteRecord));
      pageToken = data.nextPageToken;
    } while (pageToken);

    return results;
  }

  async getFileMetadata(driveFileId: string): Promise<RemoteFileRecord | null> {
    const params = new URLSearchParams({ fields: FILE_FIELDS });
    try {
      const res = await this.request(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(driveFileId)}?${params.toString()}`,
      );
      const raw = (await res.json()) as DriveApiFileJson;
      return toRemoteRecord(raw);
    } catch (err) {
      if (err instanceof DriveApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  }

  async downloadFile(driveFileId: string): Promise<Uint8Array> {
    const res = await this.request(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(driveFileId)}?alt=media`,
    );
    const buffer = await res.arrayBuffer();
    return new Uint8Array(buffer);
  }

  async generateIds(count = 1): Promise<string[]> {
    const params = new URLSearchParams({
      count: String(count),
      space: 'drive',
    });
    const res = await this.request(`${DRIVE_API_BASE}/files/generateIds?${params.toString()}`);
    const data = (await res.json()) as { ids?: string[] };
    return data.ids ?? [];
  }

  private async uploadResumable(params: {
    method: 'POST' | 'PATCH';
    url: string;
    metadata: Record<string, unknown>;
    mimeType: string;
    content: Uint8Array;
  }): Promise<RemoteFileRecord> {
    const initRes = await this.request(params.url, {
      method: params.method,
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': params.mimeType,
        'X-Upload-Content-Length': String(params.content.byteLength),
      },
      body: JSON.stringify(params.metadata),
    });

    const uploadUrl = initRes.headers.get('Location');
    if (!uploadUrl) {
      throw new DriveApiError('Drive resumable upload did not return a session Location.', 500);
    }

    const putRes = await this.fetchFn(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': params.mimeType },
      body: params.content as unknown as BodyInit,
    });
    if (!putRes.ok) {
      const detail = await putRes.text().catch(() => '');
      throw new DriveApiError(
        `Google Drive resumable upload failed (HTTP ${putRes.status})${detail ? `: ${detail}` : ''}`,
        putRes.status,
      );
    }
    return toRemoteRecord((await putRes.json()) as DriveApiFileJson);
  }

  async createFile(params: {
    id?: string;
    name: string;
    mimeType: string;
    parentDriveId: string;
    content: Uint8Array;
  }): Promise<RemoteFileRecord> {
    const metadata: Record<string, unknown> = {
      name: params.name,
      mimeType: params.mimeType,
      parents: [params.parentDriveId],
    };
    if (params.id) {
      metadata.id = params.id;
    }

    if (params.content.byteLength > RESUMABLE_UPLOAD_THRESHOLD_BYTES) {
      const query = new URLSearchParams({
        uploadType: 'resumable',
        fields: FILE_FIELDS,
      });
      return this.uploadResumable({
        method: 'POST',
        url: `${DRIVE_UPLOAD_BASE}/files?${query.toString()}`,
        metadata,
        mimeType: params.mimeType,
        content: params.content,
      });
    }

    const { body, contentType } = buildMultipartBody(
      metadata,
      params.mimeType,
      params.content,
    );

    const query = new URLSearchParams({
      uploadType: 'multipart',
      fields: FILE_FIELDS,
    });

    const res = await this.request(`${DRIVE_UPLOAD_BASE}/files?${query.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body: body as unknown as BodyInit,
    });

    const raw = (await res.json()) as DriveApiFileJson;
    return toRemoteRecord(raw);
  }

  async updateFile(params: {
    driveFileId: string;
    name?: string;
    mimeType?: string;
    content?: Uint8Array;
    addParentId?: string;
    removeParentId?: string;
  }): Promise<RemoteFileRecord> {
    const metadata: Record<string, unknown> = {};
    if (params.name !== undefined) metadata.name = params.name;
    if (params.mimeType !== undefined) metadata.mimeType = params.mimeType;

    const query = new URLSearchParams({ fields: FILE_FIELDS });
    if (params.addParentId) query.set('addParents', params.addParentId);
    if (params.removeParentId) query.set('removeParents', params.removeParentId);

    const encodedId = encodeURIComponent(params.driveFileId);

    if (params.content !== undefined) {
      const contentMime = params.mimeType ?? 'application/octet-stream';
      if (params.content.byteLength > RESUMABLE_UPLOAD_THRESHOLD_BYTES) {
        query.set('uploadType', 'resumable');
        return this.uploadResumable({
          method: 'PATCH',
          url: `${DRIVE_UPLOAD_BASE}/files/${encodedId}?${query.toString()}`,
          metadata,
          mimeType: contentMime,
          content: params.content,
        });
      }
      query.set('uploadType', 'multipart');
      const { body, contentType } = buildMultipartBody(
        metadata,
        contentMime,
        params.content,
      );
      const res = await this.request(
        `${DRIVE_UPLOAD_BASE}/files/${encodedId}?${query.toString()}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': contentType },
          body: body as unknown as BodyInit,
        },
      );
      return toRemoteRecord((await res.json()) as DriveApiFileJson);
    }

    const res = await this.request(`${DRIVE_API_BASE}/files/${encodedId}?${query.toString()}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(metadata),
    });
    return toRemoteRecord((await res.json()) as DriveApiFileJson);
  }

  async deleteFile(driveFileId: string): Promise<void> {
    await this.request(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(driveFileId)}?fields=id,trashed`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trashed: true }),
      },
    );
  }
}

export async function initializeDriveWorkspace(
  drive: RemoteDriveProvider,
  rootFolderName: string,
  createDefaultSubfolders = true,
): Promise<{
  rootFolder: DriveFolderRef;
  notesFolder: DriveFolderRef | null;
  imagesFolder: DriveFolderRef | null;
}> {
  const existingFolders = await drive.listFolders(null);
  let rootFolder = existingFolders.find(
    (f) => f.name.toLowerCase() === rootFolderName.trim().toLowerCase(),
  );
  if (!rootFolder) {
    rootFolder = await drive.createFolder(rootFolderName.trim(), null);
  }

  if (!createDefaultSubfolders) {
    return { rootFolder, notesFolder: null, imagesFolder: null };
  }

  const children = await drive.listFolders(rootFolder.id);
  const notesFolder =
    children.find((f) => f.name.toLowerCase() === 'notes') ??
    (await drive.createFolder('Notes', rootFolder.id));
  const imagesFolder =
    children.find((f) => f.name.toLowerCase() === 'images') ??
    (await drive.createFolder('Images', rootFolder.id));

  return { rootFolder, notesFolder, imagesFolder };
}
