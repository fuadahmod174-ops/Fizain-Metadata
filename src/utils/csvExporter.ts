import JSZip from 'jszip';
import type { TargetFormat } from '../lib/firebase';

export type StockPlatformId =
  | 'adobe_stock'
  | 'shutterstock'
  | 'istock'
  | 'freepik'
  | 'vecteezy'
  | 'dreamstime'
  | 'others';

export interface StockPlatformInfo {
  id: StockPlatformId;
  name: string;
  fileSuffix: string;
  columnsSummary: string;
}

export const STOCK_PLATFORMS: StockPlatformInfo[] = [
  {
    id: 'adobe_stock',
    name: 'Adobe Stock',
    fileSuffix: 'adobe_stock',
    columnsSummary: 'Filename, Title, Keywords, Category, Releases',
  },
  {
    id: 'shutterstock',
    name: 'Shutterstock',
    fileSuffix: 'shutterstock',
    columnsSummary: 'Filename, Description, Keywords, Categories, Editorial, Mature, Illustration',
  },
  {
    id: 'istock',
    name: 'iStock / Getty',
    fileSuffix: 'istock',
    columnsSummary: 'file name, title, description, keywords, country',
  },
  {
    id: 'freepik',
    name: 'Freepik / Magnific',
    fileSuffix: 'freepik_magnific',
    columnsSummary: 'filename; title; keywords; prompt; model',
  },
  {
    id: 'vecteezy',
    name: 'Vecteezy',
    fileSuffix: 'vecteezy',
    columnsSummary: 'Filename, Title, Description, Keywords, License',
  },
  {
    id: 'dreamstime',
    name: 'Dreamstime',
    fileSuffix: 'dreamstime',
    columnsSummary: 'Filename, Image Name, Description, Category 1..3, keywords, Licenses',
  },
  {
    id: 'others',
    name: 'Others (123RF / General)',
    fileSuffix: 'general_stock',
    columnsSummary: 'Filename, Title, Description, Keywords, Content Type, Category',
  },
];

export const STOCK_VIDEO_PLATFORMS: StockPlatformInfo[] = [
  {
    id: 'adobe_stock',
    name: 'Adobe Stock',
    fileSuffix: 'adobe_stock_video',
    columnsSummary: 'Filename, Title, Keywords, Category, Releases (.mov / .mp4)',
  },
  {
    id: 'shutterstock',
    name: 'Shutterstock',
    fileSuffix: 'shutterstock_video',
    columnsSummary: 'Filename, Description, Keywords, Categories, Editorial, Mature Content',
  },
  {
    id: 'istock',
    name: 'iStock / Getty',
    fileSuffix: 'istock_video',
    columnsSummary: 'file name, created date, title, description, keywords',
  },
  {
    id: 'freepik',
    name: 'Freepik / Magnific',
    fileSuffix: 'freepik_magnific_video',
    columnsSummary: 'filename; title; keywords; prompt; model (.mp4 / .mov / .zip)',
  },
  {
    id: 'vecteezy',
    name: 'Vecteezy',
    fileSuffix: 'vecteezy_video',
    columnsSummary: 'Filename, Title, Description, Keywords, License',
  },
  {
    id: 'dreamstime',
    name: 'Dreamstime',
    fileSuffix: 'dreamstime_video',
    columnsSummary: 'Filename, Image Name, Description, Category 1..3, keywords, Licenses',
  },
  {
    id: 'others',
    name: 'Pond5 / General',
    fileSuffix: 'pond5_general_video',
    columnsSummary: 'originalfilename, title, description, keywords, editorial',
  },
];

export interface ExtractedMetadataItem {
  id: string;
  originalFilename: string;
  customFilename?: string;
  title: string;
  description: string;
  tags: string[];
  contentType: 'Photo' | 'Illustration' | 'Vector' | '3D Render' | 'Video' | 'Animation';
  category: string;
  modelUsed: string;
  attempts: number;
}

const ADOBE_CATEGORY_MAP: Record<string, number> = {
  animals: 1,
  architecture: 2,
  backgrounds: 8,
  business: 3,
  education: 15,
  'food & drink': 7,
  health: 12,
  holidays: 15,
  industrial: 10,
  lifestyle: 12,
  nature: 11,
  people: 13,
  science: 16,
  sports: 18,
  technology: 19,
  transport: 20,
  travel: 21,
  abstract: 8,
};

const SHUTTERSTOCK_CATEGORY_MAP: Record<string, string> = {
  abstract: 'Abstract',
  animals: 'Animals/Wildlife',
  architecture: 'Buildings/Landmarks',
  backgrounds: 'Backgrounds/Textures',
  business: 'Business/Finance',
  education: 'Education',
  'food & drink': 'Food and Drink',
  health: 'Healthcare/Medical',
  holidays: 'Holidays',
  industrial: 'Industrial',
  lifestyle: 'People',
  nature: 'Nature',
  people: 'People',
  science: 'Science',
  sports: 'Sports/Recreation',
  technology: 'Technology',
  transport: 'Transportation',
  travel: 'Parks/Outdoor',
};

function cleanSingleLine(value: string | undefined, maxLen?: number): string {
  const cleaned = String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return typeof maxLen === 'number' ? cleaned.slice(0, maxLen) : cleaned;
}

function cleanKeywords(tags: string[], maxCount: number): string[] {
  return Array.from(
    new Set(
      tags
        .map((t) =>
          cleanSingleLine(t)
            .replace(/[,;"#<>|]+/g, '')
            .trim()
        )
        .filter((t) => t.length >= 2 && t.length <= 40)
    )
  ).slice(0, maxCount);
}

function cleanFreepikTitle(value: string | undefined): string {
  const cleaned = cleanSingleLine(value)
    .replace(/[,;"#<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Commercial stock visual';
  if (cleaned.length <= 100) return cleaned.length >= 5 ? cleaned : `${cleaned} asset`;
  const cut = cleaned.slice(0, 100);
  const lastSpace = cut.lastIndexOf(' ');
  const trimmed = (lastSpace >= 50 ? cut.slice(0, lastSpace) : cut).trim();
  return trimmed.length >= 5 ? trimmed : cut.trim();
}

function buildFreepikKeywords(tags: string[], titleFallback: string, categoryFallback: string): string {
  const base = cleanKeywords(tags, 50);
  if (base.length < 5) {
    const extras = `${titleFallback} ${categoryFallback} design commercial stock`
      .toLowerCase()
      .split(/\s+/)
      .map((w) => w.replace(/[^a-z0-9-]/g, '').trim())
      .filter((w) => w.length >= 3 && w.length <= 30);
    for (const w of extras) {
      if (!base.includes(w)) {
        base.push(w);
        if (base.length >= 5) break;
      }
    }
  }
  return base.slice(0, 50).join(', ');
}

export function convertFilenameExtension(filename: string, targetFormat: TargetFormat): string {
  if (targetFormat === 'original') return filename;
  const lastDot = filename.lastIndexOf('.');
  const base = lastDot > 0 ? filename.slice(0, lastDot) : filename;
  return `${base}.${targetFormat}`;
}

export function resolveCsvFilename(
  item: Pick<ExtractedMetadataItem, 'originalFilename' | 'customFilename'>,
  targetFormat: TargetFormat
): string {
  const custom = item.customFilename?.trim();
  if (custom) {
    return targetFormat === 'original' ? custom : convertFilenameExtension(custom, targetFormat);
  }
  return convertFilenameExtension(item.originalFilename, targetFormat);
}

function escapeCsvCell(value: string | number, delimiter = ','): string {
  const str = String(value ?? '');
  if (str.includes(delimiter) || /[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsvRow(cells: Array<string | number>, delimiter = ','): string {
  return cells.map((cell) => escapeCsvCell(cell, delimiter)).join(delimiter);
}

interface PrecomputedCsvRow {
  fname: string;
  title200: string;
  title180: string;
  title80: string;
  titleFull: string;
  freepikTitle100: string;
  desc300: string;
  desc200: string;
  descFull: string;
  tags49: string;
  tags50: string;
  freepikTags: string;
  adobeCatId: number;
  shutterstockCat: string;
  rawCategory: string;
  isIllustration: 'yes' | 'no';
  finalContentType: ExtractedMetadataItem['contentType'];
}

function precomputeCsvRows(
  items: ExtractedMetadataItem[],
  targetFormat: TargetFormat,
  mediaMode: 'image' | 'video' = 'image'
): PrecomputedCsvRow[] {
  const isVectorFormat = mediaMode === 'image' && ['eps', 'ai', 'svg', 'pdf'].includes(targetFormat);
  const seenFilenames = new Set<string>();
  const rows: PrecomputedCsvRow[] = [];

  for (const item of items) {
    const fname = cleanSingleLine(resolveCsvFilename(item, targetFormat));
    if (!fname || seenFilenames.has(fname)) continue;
    seenFilenames.add(fname);

    const titleFull = cleanSingleLine(item.title);
    const descFull = cleanSingleLine(item.description || item.title);
    const rawCategory = cleanSingleLine(item.category);
    const catKey = rawCategory.toLowerCase();
    const cleaned50 = cleanKeywords(item.tags, 50);
    const freepikTitle100 = cleanFreepikTitle(titleFull);

    rows.push({
      fname,
      title200: titleFull.slice(0, 200),
      title180: titleFull.slice(0, 180),
      title80: titleFull.slice(0, 80),
      titleFull,
      freepikTitle100,
      desc300: descFull.slice(0, 300),
      desc200: descFull.slice(0, 200),
      descFull,
      tags49: cleaned50.slice(0, 49).join(', '),
      tags50: cleaned50.join(', '),
      freepikTags: buildFreepikKeywords(item.tags, freepikTitle100, rawCategory),
      adobeCatId: ADOBE_CATEGORY_MAP[catKey] ?? 8,
      shutterstockCat: SHUTTERSTOCK_CATEGORY_MAP[catKey] ?? 'Miscellaneous',
      rawCategory,
      isIllustration:
        isVectorFormat || item.contentType === 'Vector' || item.contentType === 'Illustration'
          ? 'yes'
          : 'no',
      finalContentType: isVectorFormat ? 'Vector' : item.contentType,
    });
  }

  return rows;
}

function buildPlatformCsvFromPrecomputed(
  platformId: StockPlatformId,
  precomputed: PrecomputedCsvRow[],
  mediaMode: 'image' | 'video' = 'image'
): string {
  const rows: string[] = [];

  switch (platformId) {
    case 'adobe_stock': {
      rows.push(toCsvRow(['Filename', 'Title', 'Keywords', 'Category', 'Releases']));
      for (const r of precomputed) {
        rows.push(toCsvRow([r.fname, r.title200, r.tags49, r.adobeCatId, '']));
      }
      break;
    }

    case 'shutterstock': {
      if (mediaMode === 'video') {
        rows.push(
          toCsvRow(['Filename', 'Description', 'Keywords', 'Categories', 'Editorial', 'Mature Content'])
        );
        for (const r of precomputed) {
          rows.push(toCsvRow([r.fname, r.desc200, r.tags50, r.shutterstockCat, 'no', 'no']));
        }
      } else {
        rows.push(
          toCsvRow([
            'Filename',
            'Description',
            'Keywords',
            'Categories',
            'Editorial',
            'Mature Content',
            'Illustration',
          ])
        );
        for (const r of precomputed) {
          rows.push(
            toCsvRow([r.fname, r.desc200, r.tags50, r.shutterstockCat, 'no', 'no', r.isIllustration])
          );
        }
      }
      break;
    }

    case 'istock': {
      rows.push(
        toCsvRow([
          'file name',
          'created date',
          'title',
          'description',
          'country',
          'brief code',
          'keywords',
          'releases',
        ])
      );
      for (const r of precomputed) {
        rows.push(toCsvRow([r.fname, '', r.title200, r.desc300, '', '', r.tags50, '']));
      }
      break;
    }

    case 'freepik': {
      // Freepik / Magnific Contributor: semicolon-delimited, lowercase `filename` header, <=100-char clean title, 5..50 keywords
      rows.push(toCsvRow(['filename', 'title', 'keywords', 'prompt', 'model'], ';'));
      for (const r of precomputed) {
        rows.push(toCsvRow([r.fname, r.freepikTitle100, r.freepikTags, '', ''], ';'));
      }
      break;
    }

    case 'vecteezy': {
      rows.push(toCsvRow(['Filename', 'Title', 'Description', 'Keywords', 'License']));
      for (const r of precomputed) {
        rows.push(toCsvRow([r.fname, r.title200, r.desc300, r.tags50, 'Free']));
      }
      break;
    }

    case 'dreamstime': {
      rows.push(
        toCsvRow([
          'Filename',
          'Image Name',
          'Description',
          'Category 1',
          'Category 2',
          'Category 3',
          'keywords',
          'Free',
          'W-EL',
          'P-EL',
          'SR-EL',
          'SR-Price',
          'Editorial',
          'MR doc Ids',
          'Pr Docs',
        ])
      );
      for (const r of precomputed) {
        rows.push(
          toCsvRow([
            r.fname,
            r.title180,
            r.desc300,
            '',
            '0',
            '0',
            r.tags50,
            '0',
            '1',
            '1',
            '0',
            '0',
            '0',
            '',
            '0',
          ])
        );
      }
      break;
    }

    case 'others':
    default: {
      if (mediaMode === 'video') {
        // Pond5 / General Video footage CSV format
        rows.push(toCsvRow(['originalfilename', 'title', 'description', 'keywords', 'editorial']));
        for (const r of precomputed) {
          rows.push(toCsvRow([r.fname, r.title80, r.desc300, r.tags50, 'no']));
        }
      } else {
        rows.push(toCsvRow(['Filename', 'Title', 'Description', 'Keywords', 'Content Type', 'Category']));
        for (const r of precomputed) {
          rows.push(
            toCsvRow([r.fname, r.titleFull, r.descFull, r.tags50, r.finalContentType, r.rawCategory])
          );
        }
      }
      break;
    }
  }

  return rows.join('\r\n');
}

export function buildPlatformCsvContent(
  platformId: StockPlatformId,
  items: ExtractedMetadataItem[],
  targetFormat: TargetFormat,
  mediaMode: 'image' | 'video' = 'image'
): string {
  return buildPlatformCsvFromPrecomputed(
    platformId,
    precomputeCsvRows(items, targetFormat, mediaMode),
    mediaMode
  );
}

function triggerBlobDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function downloadSelectedPlatformCsvs(
  platformIds: StockPlatformId[],
  items: ExtractedMetadataItem[],
  targetFormats: TargetFormat | TargetFormat[],
  folderName: string,
  mediaMode: 'image' | 'video' = 'image'
): Promise<{
  mode: 'single' | 'folder';
  downloadName: string;
  fileCount: number;
  formatCount: number;
}> {
  const safeBase =
    (folderName || (mediaMode === 'video' ? 'video_stock_batch' : 'stock_batch'))
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || (mediaMode === 'video' ? 'video_stock_batch' : 'stock_batch');

  const platformCatalog = mediaMode === 'video' ? STOCK_VIDEO_PLATFORMS : STOCK_PLATFORMS;
  const rawFormats = Array.isArray(targetFormats) ? targetFormats : [targetFormats];
  const uniqueFormats: TargetFormat[] = Array.from(
    new Set(rawFormats.length > 0 ? rawFormats : ['original'])
  );

  // Single format + single platform -> direct .csv download
  if (uniqueFormats.length === 1 && platformIds.length === 1) {
    const fmt = uniqueFormats[0];
    const pid = platformIds[0];
    const formatTag = fmt === 'original' ? '' : `_${fmt}`;
    const info = platformCatalog.find((p) => p.id === pid);
    const suffix = info?.fileSuffix ?? pid;
    const filename = `${safeBase}_${suffix}${formatTag}.csv`;
    const precomputed = precomputeCsvRows(items, fmt, mediaMode);
    const content = buildPlatformCsvFromPrecomputed(pid, precomputed, mediaMode);
    triggerBlobDownload(filename, new Blob([content], { type: 'text/csv;charset=utf-8;' }));
    return { mode: 'single', downloadName: filename, fileCount: 1, formatCount: 1 };
  }

  const zip = new JSZip();

  if (uniqueFormats.length === 1) {
    const fmt = uniqueFormats[0];
    const formatTag = fmt === 'original' ? '' : `_${fmt}`;
    const precomputed = precomputeCsvRows(items, fmt, mediaMode);
    const folderInsideZip = zip.folder(`${safeBase}_csvs${formatTag}`) || zip;

    for (const pid of platformIds) {
      const info = platformCatalog.find((p) => p.id === pid);
      const suffix = info?.fileSuffix ?? pid;
      const filename = `${safeBase}_${suffix}${formatTag}.csv`;
      const content = buildPlatformCsvFromPrecomputed(pid, precomputed, mediaMode);
      folderInsideZip.file(filename, content);
    }

    // STORE skips heavy main-thread JS DEFLATE compression so multi-CSV ZIP downloads are instantaneous
    const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    const zipFilename = `${safeBase}_csvs${formatTag}.zip`;
    triggerBlobDownload(zipFilename, zipBlob);

    return {
      mode: 'folder',
      downloadName: zipFilename,
      fileCount: platformIds.length,
      formatCount: 1,
    };
  }

  // Multiple filename formats -> create one dedicated folder per format inside the ZIP
  for (const fmt of uniqueFormats) {
    const formatFolderName = fmt === 'original' ? 'original' : fmt;
    const formatFolder = zip.folder(formatFolderName) || zip;
    const formatTag = fmt === 'original' ? '' : `_${fmt}`;
    const precomputed = precomputeCsvRows(items, fmt, mediaMode);

    for (const pid of platformIds) {
      const info = platformCatalog.find((p) => p.id === pid);
      const suffix = info?.fileSuffix ?? pid;
      const filename = `${safeBase}_${suffix}${formatTag}.csv`;
      const content = buildPlatformCsvFromPrecomputed(pid, precomputed, mediaMode);
      formatFolder.file(filename, content);
    }
  }

  const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
  const zipFilename = `${safeBase}_csvs_${uniqueFormats.length}_formats.zip`;
  triggerBlobDownload(zipFilename, zipBlob);

  return {
    mode: 'folder',
    downloadName: zipFilename,
    fileCount: platformIds.length * uniqueFormats.length,
    formatCount: uniqueFormats.length,
  };
}
