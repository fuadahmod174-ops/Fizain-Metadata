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
    name: 'Freepik',
    fileSuffix: 'freepik',
    columnsSummary: 'File name, Title, Keywords, Prompt, Model',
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
    columnsSummary: 'Filename, Image Name, Description, Categories, Keywords',
  },
  {
    id: 'others',
    name: 'Others (123RF / General)',
    fileSuffix: 'general_stock',
    columnsSummary: 'Filename, Title, Description, Keywords, Content Type, Category',
  },
];

export const AI_GENERATOR_MODELS = [
  'Midjourney 6',
  'Midjourney 5',
  'Flux',
  'Stable Diffusion XL',
  'DALL-E',
  'Ideogram',
  'Leonardo',
  'Google Imagen',
  'Freepik Pikaso',
] as const;

export interface CsvExportOptions {
  isGenerativeAi?: boolean;
  aiGeneratorModel?: string;
}

export interface ExtractedMetadataItem {
  id: string;
  originalFilename: string;
  customFilename?: string;
  title: string;
  description: string;
  tags: string[];
  contentType: 'Photo' | 'Illustration' | 'Vector' | '3D Render';
  category: string;
  prompt?: string;
  modelUsed: string;
  attempts: number;
}

const ADOBE_CATEGORY_MAP: Record<string, number> = {
  Animals: 1,
  Architecture: 2,
  Backgrounds: 8,
  Business: 3,
  Education: 15,
  'Food & Drink': 7,
  Health: 12,
  Holidays: 15,
  Industrial: 10,
  Lifestyle: 12,
  Nature: 11,
  People: 13,
  Science: 16,
  Sports: 18,
  Technology: 19,
  Transport: 20,
  Travel: 21,
  Abstract: 8,
};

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
  if (custom) return custom;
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

function mergeAiTags(
  tags: string[],
  maxCount: number,
  isGenerativeAi?: boolean,
  requiredAiTags: string[] = ['ai generated', 'generative ai']
): string[] {
  if (!isGenerativeAi) return tags.slice(0, maxCount);
  const merged = [...tags];
  for (const aiTag of requiredAiTags) {
    if (!merged.some((t) => t.toLowerCase() === aiTag.toLowerCase())) {
      if (merged.length < maxCount) {
        merged.push(aiTag);
      } else {
        merged[maxCount - 1] = aiTag;
      }
    }
  }
  return merged.slice(0, maxCount);
}

export function buildPlatformCsvContent(
  platformId: StockPlatformId,
  items: ExtractedMetadataItem[],
  targetFormat: TargetFormat,
  options: CsvExportOptions = {}
): string {
  const isVectorFormat = ['eps', 'ai', 'svg', 'pdf'].includes(targetFormat);
  const isGenerativeAi = Boolean(options.isGenerativeAi);
  const aiModelName = (options.aiGeneratorModel || 'Midjourney 6').trim();
  const rows: string[] = [];

  // Prevent duplicate Filename rows (e.g. from subfolders or preview+source pairs) that break portal matching
  const seenFilenames = new Set<string>();
  const uniqueItems: Array<{ item: ExtractedMetadataItem; fname: string }> = [];
  for (const item of items) {
    const fname = resolveCsvFilename(item, targetFormat);
    if (!fname || seenFilenames.has(fname)) continue;
    seenFilenames.add(fname);
    uniqueItems.push({ item, fname });
  }

  switch (platformId) {
    case 'adobe_stock': {
      rows.push(toCsvRow(['Filename', 'Title', 'Keywords', 'Category', 'Releases']));
      for (const { item, fname } of uniqueItems) {
        const catId = ADOBE_CATEGORY_MAP[item.category] ?? 8;
        const tags = mergeAiTags(item.tags, 49, isGenerativeAi);
        rows.push(
          toCsvRow([
            fname,
            item.title.slice(0, 200),
            tags.join(', '),
            catId,
            '',
          ])
        );
      }
      break;
    }

    case 'shutterstock': {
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
      for (const { item, fname } of uniqueItems) {
        const isIllus =
          isGenerativeAi ||
          isVectorFormat ||
          item.contentType === 'Vector' ||
          item.contentType === 'Illustration'
            ? 'yes'
            : 'no';
        const tags = mergeAiTags(item.tags, 50, isGenerativeAi);
        rows.push(
          toCsvRow([
            fname,
            item.title.slice(0, 200),
            tags.join(', '),
            item.category,
            'no',
            'no',
            isIllus,
          ])
        );
      }
      break;
    }

    case 'istock': {
      rows.push(toCsvRow(['file name', 'title', 'description', 'keywords', 'country']));
      for (const { item, fname } of uniqueItems) {
        const tags = mergeAiTags(item.tags, 45, isGenerativeAi);
        rows.push(
          toCsvRow([
            fname,
            item.title.slice(0, 200),
            item.description.slice(0, 300),
            tags.join(','),
            '',
          ])
        );
      }
      break;
    }

    case 'freepik': {
      rows.push(toCsvRow(['File name', 'Title', 'Keywords', 'Prompt', 'Model'], ';'));
      for (const { item, fname } of uniqueItems) {
        // Freepik CSV uses _ai_generated + Prompt + Model to auto-flag AI-generated submissions
        const tags = mergeAiTags(item.tags, 50, isGenerativeAi, [
          '_ai_generated',
          'ai generated',
          'generative ai',
        ]);
        const promptValue = isGenerativeAi
          ? (item.prompt || item.description || item.title).slice(0, 300)
          : '';
        const modelValue = isGenerativeAi ? aiModelName : '';
        rows.push(
          toCsvRow(
            [
              fname,
              item.title.slice(0, 200),
              tags.join(', '),
              promptValue,
              modelValue,
            ],
            ';'
          )
        );
      }
      break;
    }

    case 'vecteezy': {
      rows.push(toCsvRow(['Filename', 'Title', 'Description', 'Keywords', 'License']));
      for (const { item, fname } of uniqueItems) {
        const tags = mergeAiTags(item.tags, 45, isGenerativeAi);
        rows.push(
          toCsvRow([
            fname,
            item.title.slice(0, 200),
            item.description.slice(0, 300),
            tags.join(', '),
            'Free',
          ])
        );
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
          'Keywords',
        ])
      );
      for (const { item, fname } of uniqueItems) {
        const tags = mergeAiTags(item.tags, 50, isGenerativeAi);
        const cat1 = isGenerativeAi ? 'Illustrations & Clipart' : item.category;
        const cat2 = isGenerativeAi ? 'Generative AI' : '';
        const cat3 = isGenerativeAi ? item.category : '';
        rows.push(
          toCsvRow([
            fname,
            item.title.slice(0, 180),
            item.description.slice(0, 300),
            cat1,
            cat2,
            cat3,
            tags.join(', '),
          ])
        );
      }
      break;
    }

    case 'others':
    default: {
      rows.push(
        toCsvRow([
          'Filename',
          'Title',
          'Description',
          'Keywords',
          'Content Type',
          'Category',
          'Generative AI',
          'Prompt',
          'AI Model',
        ])
      );
      for (const { item, fname } of uniqueItems) {
        const finalType = isVectorFormat ? 'Vector' : item.contentType;
        const tags = mergeAiTags(item.tags, 50, isGenerativeAi);
        const promptValue = isGenerativeAi
          ? (item.prompt || item.description || item.title).slice(0, 300)
          : '';
        rows.push(
          toCsvRow([
            fname,
            item.title,
            item.description,
            tags.join(', '),
            finalType,
            item.category,
            isGenerativeAi ? 'Yes' : 'No',
            promptValue,
            isGenerativeAi ? aiModelName : '',
          ])
        );
      }
      break;
    }
  }

  return rows.join('\r\n');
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
  targetFormat: TargetFormat,
  folderName: string,
  options: CsvExportOptions = {}
): Promise<{ mode: 'single' | 'folder'; downloadName: string; fileCount: number }> {
  const safeBase =
    (folderName || 'stock_batch')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'stock_batch';

  const formatTag = targetFormat === 'original' ? '' : `_${targetFormat}`;
  const aiTag = options.isGenerativeAi ? '_ai' : '';

  if (platformIds.length === 1) {
    const pid = platformIds[0];
    const info = STOCK_PLATFORMS.find((p) => p.id === pid);
    const suffix = info?.fileSuffix ?? pid;
    const filename = `${safeBase}_${suffix}${formatTag}${aiTag}.csv`;
    const content = buildPlatformCsvContent(pid, items, targetFormat, options);
    triggerBlobDownload(filename, new Blob([content], { type: 'text/csv;charset=utf-8;' }));
    return { mode: 'single', downloadName: filename, fileCount: 1 };
  }

  const zip = new JSZip();
  const folderInsideZip = zip.folder(`${safeBase}_csvs`) || zip;

  for (const pid of platformIds) {
    const info = STOCK_PLATFORMS.find((p) => p.id === pid);
    const suffix = info?.fileSuffix ?? pid;
    const filename = `${safeBase}_${suffix}${formatTag}${aiTag}.csv`;
    const content = buildPlatformCsvContent(pid, items, targetFormat, options);
    folderInsideZip.file(filename, content);
  }

  const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const zipFilename = `${safeBase}_csvs${formatTag}${aiTag}.zip`;
  triggerBlobDownload(zipFilename, zipBlob);

  return { mode: 'folder', downloadName: zipFilename, fileCount: platformIds.length };
}
