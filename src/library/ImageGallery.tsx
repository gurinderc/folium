import { useEffect, useState } from 'react';
import { uploadImageAsset } from '@core/images';
import type { FileMetadata } from '@core/models';
import type { StorageProvider } from '@storage/providers';

interface ImageGalleryProps {
  storage: StorageProvider;
  refreshToken: number;
  canInsertIntoActiveNote: boolean;
  onInsertImage: (image: FileMetadata) => void;
  onOpenImageModal: (image: FileMetadata, url: string) => void;
  onImagesChanged: () => void;
}

export function ImageGallery({
  storage,
  refreshToken,
  canInsertIntoActiveNote,
  onInsertImage,
  onOpenImageModal,
  onImagesChanged,
}: ImageGalleryProps) {
  const [images, setImages] = useState<FileMetadata[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const createdUrls: string[] = [];

    async function load() {
      try {
        const allFiles = await storage.listAllFiles();
        const imgFiles = allFiles
          .filter((f) => f.kind === 'image')
          .sort((a, b) => a.name.localeCompare(b.name));

        const nextUrls: Record<string, string> = {};
        for (const img of imgFiles) {
          try {
            const asset = await storage.readBinaryAsset(img.id);
            const blob = new Blob([asset.data as unknown as BlobPart], {
              type: img.mimeType,
            });
            const url = URL.createObjectURL(blob);
            createdUrls.push(url);
            nextUrls[img.id] = url;
          } catch {
            // Image not cached locally yet.
          }
        }

        if (active) {
          setImages(imgFiles);
          setUrls(nextUrls);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load image gallery.');
        }
      }
    }

    void load();

    return () => {
      active = false;
      for (const u of createdUrls) {
        URL.revokeObjectURL(u);
      }
    };
  }, [storage, refreshToken]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBusy(true);
    setError(null);
    try {
      const buffer = await file.arrayBuffer();
      await uploadImageAsset(storage, {
        name: file.name,
        mimeType: file.type || undefined,
        data: new Uint8Array(buffer),
      });
      onImagesChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Image upload failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (image: FileMetadata) => {
    setError(null);
    try {
      await storage.deleteFile(image.id);
      onImagesChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete image.');
    }
  };

  return (
    <div className="library-list" aria-label="Image Gallery">
      <div style={{ padding: '4px 0 8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
        <span style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
          {images.length} {images.length === 1 ? 'image' : 'images'}
        </span>
        <label className="btn btn-primary btn-sm" style={{ cursor: busy ? 'not-allowed' : 'pointer' }}>
          {busy ? 'Uploading...' : '+ Upload Image'}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
            onChange={(e) => void handleFileUpload(e)}
            disabled={busy}
            style={{ display: 'none' }}
          />
        </label>
      </div>

      {error && (
        <p
          role="alert"
          style={{
            margin: '0 0 8px',
            padding: '6px 8px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--accent-coral-soft)',
            color: 'var(--accent-hibiscus)',
            fontSize: '12px',
          }}
        >
          {error}
        </p>
      )}

      {images.length === 0 ? (
        <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '13px' }}>
          No images uploaded yet. Supported: JPEG, PNG, WebP.
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {images.map((img) => {
            const url = urls[img.id];
            return (
              <div
                key={img.id}
                style={{
                  padding: '8px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-surface)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                }}
              >
                {url && (
                  <img
                    src={url}
                    alt={img.name}
                    style={{
                      width: '100%',
                      maxHeight: '140px',
                      objectFit: 'cover',
                      borderRadius: 'var(--radius-sm)',
                      cursor: 'zoom-in',
                    }}
                    onClick={() => onOpenImageModal(img, url)}
                  />
                )}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                  <span className="library-item-name" title={img.name}>
                    {img.name}
                  </span>
                  <div style={{ display: 'flex', gap: '4px' }}>
                    {canInsertIntoActiveNote && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => onInsertImage(img)}
                      >
                        Insert
                      </button>
                    )}
                    {url && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onOpenImageModal(img, url)}
                      >
                        View
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      aria-label={`Delete ${img.name}`}
                      onClick={() => void handleDelete(img)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
