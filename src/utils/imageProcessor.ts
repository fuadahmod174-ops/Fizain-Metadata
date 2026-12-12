const SUPPORTED_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'bmp',
  'avif',
  'tif',
  'tiff',
]);

export interface DetectedImageFile {
  file: File;
  relativePath: string;
}

export function isSupportedImageFile(file: File): boolean {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (SUPPORTED_EXTENSIONS.has(ext)) {
    return true;
  }
  if (file.type && file.type.startsWith('image/')) {
    return file.type !== 'image/svg+xml';
  }
  return false;
}

export function getRelativePath(file: File): string {
  const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
  return rel && rel.length > 0 ? rel : file.name;
}

export function extractFolderName(items: DetectedImageFile[]): string {
  for (const item of items) {
    if (item.relativePath.includes('/')) {
      return item.relativePath.split('/')[0];
    }
  }
  return `Batch (${items.length} images)`;
}

export function normalizeSelectedFiles(rawFiles: File[]): DetectedImageFile[] {
  return rawFiles
    .filter(isSupportedImageFile)
    .map((file) => ({
      file,
      relativePath: getRelativePath(file),
    }))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath, undefined, { numeric: true }));
}

export async function readDroppedItems(
  dataTransfer: DataTransfer
): Promise<{ files: DetectedImageFile[]; folderName: string }> {
  const items = Array.from(dataTransfer.items || []);
  const collected: DetectedImageFile[] = [];
  let rootFolderName = '';

  const readEntry = async (entry: FileSystemEntry, parentPath: string): Promise<void> => {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      await new Promise<void>((resolve) => {
        fileEntry.file(
          (file) => {
            if (isSupportedImageFile(file)) {
              const rel = parentPath ? `${parentPath}/${file.name}` : file.name;
              collected.push({ file, relativePath: rel });
            }
            resolve();
          },
          () => resolve()
        );
      });
    } else if (entry.isDirectory) {
      if (!rootFolderName) rootFolderName = entry.name;
      const nextPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      await new Promise<void>((resolve) => {
        const readBatch = () => {
          reader.readEntries(
            async (entries) => {
              if (!entries.length) {
                resolve();
                return;
              }
              for (const child of entries) {
                await readEntry(child, nextPath);
              }
              readBatch();
            },
            () => resolve()
          );
        };
        readBatch();
      });
    }
  };

  const entries = items
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => Boolean(entry));

  if (entries.length > 0) {
    for (const entry of entries) {
      await readEntry(entry, '');
    }
  } else {
    const rawFiles = Array.from(dataTransfer.files || []).filter(isSupportedImageFile);
    for (const f of rawFiles) {
      collected.push({ file: f, relativePath: getRelativePath(f) });
    }
  }

  collected.sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath, undefined, { numeric: true })
  );

  return {
    files: collected,
    folderName: rootFolderName || extractFolderName(collected),
  };
}

/**
 * Downscales an image in-memory to max 768px on the longest side at JPEG 0.78 quality.
 * Reduces 10MB raw photos down to ~45KB so 100+ images upload and process in under 1 minute,
 * and frees the decoded bitmap immediately without persisting any image bytes.
 */
export async function compressImageForAI(file: File): Promise<{ base64: string; mimeType: string }> {
  const maxDim = 768;

  try {
    const bitmap = await createImageBitmap(file);
    try {
      const { width, height } = bitmap;
      const scale = Math.min(1, maxDim / Math.max(width, height));
      const targetW = Math.max(1, Math.round(width * scale));
      const targetH = Math.max(1, Math.round(height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D unavailable');

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);

      const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
      canvas.width = 0;
      canvas.height = 0;
      const base64 = dataUrl.split(',')[1] || '';
      return { base64, mimeType: 'image/jpeg' };
    } finally {
      bitmap.close();
    }
  } catch {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return {
      base64: btoa(binary),
      mimeType: file.type || 'image/jpeg',
    };
  }
}
