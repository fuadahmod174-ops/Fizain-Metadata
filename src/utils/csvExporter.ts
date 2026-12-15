import JSZip from 'jszip';
import type { TargetFormat } from '../lib/firebase';
import { getMediaFileFromStorage } from './mediaStorage';
import {
  embedMetadataIntoMediaFile,
  resolveEmbeddedMediaFilename,
} from './exifEmbedder';
import {
  isAiSignatureTag,
  sanitizeFilenameAgainstAiSignatures,
  stripAiSignaturesFromText,
} from './aiSignatureSanitizer';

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
  mediaStorageId?: string;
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
  'animals/wildlife': 1,
  wildlife: 1,
  architecture: 2,
  buildings: 2,
  'buildings/landmarks': 2,
  landmarks: 2,
  interiors: 2,
  business: 3,
  'business/finance': 3,
  finance: 3,
  office: 3,
  drinks: 4,
  beverages: 4,
  environment: 5,
  'the environment': 5,
  'states of mind': 6,
  emotions: 6,
  mood: 6,
  food: 7,
  'food & drink': 7,
  'food and drink': 7,
  abstract: 8,
  backgrounds: 8,
  'backgrounds/textures': 8,
  textures: 8,
  'graphic resources': 8,
  graphics: 8,
  objects: 8,
  'signs/symbols': 8,
  hobbies: 9,
  leisure: 9,
  'hobbies and leisure': 9,
  industrial: 10,
  industry: 10,
  nature: 11,
  landscape: 11,
  landscapes: 11,
  'parks/outdoor': 11,
  outdoors: 11,
  health: 12,
  healthcare: 12,
  'healthcare/medical': 12,
  'health care': 12,
  medical: 12,
  wellness: 12,
  lifestyle: 12,
  beauty: 12,
  fashion: 12,
  'beauty/fashion': 12,
  people: 13,
  portraits: 13,
  celebrities: 13,
  plants: 14,
  flowers: 14,
  'plants and flowers': 14,
  art: 15,
  arts: 15,
  culture: 15,
  religion: 15,
  education: 15,
  holidays: 15,
  vintage: 15,
  science: 16,
  'social issues': 17,
  sports: 18,
  'sports/recreation': 18,
  recreation: 18,
  fitness: 18,
  technology: 19,
  transport: 20,
  transportation: 20,
  travel: 21,
  tourism: 21,
};

const SHUTTERSTOCK_IMAGE_CATEGORY_MAP: Record<string, string> = {
  abstract: 'Abstract',
  animals: 'Animals/Wildlife',
  'animals/wildlife': 'Animals/Wildlife',
  wildlife: 'Animals/Wildlife',
  art: 'Arts',
  arts: 'Arts',
  culture: 'Arts',
  architecture: 'Buildings/Landmarks',
  buildings: 'Buildings/Landmarks',
  'buildings/landmarks': 'Buildings/Landmarks',
  landmarks: 'Buildings/Landmarks',
  backgrounds: 'Backgrounds/Textures',
  'backgrounds/textures': 'Backgrounds/Textures',
  textures: 'Backgrounds/Textures',
  'graphic resources': 'Backgrounds/Textures',
  beauty: 'Beauty/Fashion',
  fashion: 'Beauty/Fashion',
  'beauty/fashion': 'Beauty/Fashion',
  business: 'Business/Finance',
  'business/finance': 'Business/Finance',
  finance: 'Business/Finance',
  celebrities: 'Celebrities',
  education: 'Education',
  food: 'Food and Drink',
  drinks: 'Food and Drink',
  beverages: 'Food and Drink',
  'food & drink': 'Food and Drink',
  'food and drink': 'Food and Drink',
  health: 'Healthcare/Medical',
  healthcare: 'Healthcare/Medical',
  'healthcare/medical': 'Healthcare/Medical',
  'health care': 'Healthcare/Medical',
  medical: 'Healthcare/Medical',
  wellness: 'Healthcare/Medical',
  holidays: 'Holidays',
  industrial: 'Industrial',
  industry: 'Industrial',
  interiors: 'Interiors',
  lifestyle: 'People',
  nature: 'Nature',
  landscape: 'Nature',
  landscapes: 'Nature',
  environment: 'Nature',
  plants: 'Nature',
  flowers: 'Nature',
  objects: 'Objects',
  people: 'People',
  portraits: 'People',
  religion: 'Religion',
  science: 'Science',
  signs: 'Signs/Symbols',
  symbols: 'Signs/Symbols',
  'signs/symbols': 'Signs/Symbols',
  sports: 'Sports/Recreation',
  'sports/recreation': 'Sports/Recreation',
  recreation: 'Sports/Recreation',
  fitness: 'Sports/Recreation',
  hobbies: 'Sports/Recreation',
  technology: 'Technology',
  transport: 'Transportation',
  transportation: 'Transportation',
  travel: 'Parks/Outdoor',
  'parks/outdoor': 'Parks/Outdoor',
  parks: 'Parks/Outdoor',
  outdoors: 'Parks/Outdoor',
  vintage: 'Vintage',
};

// Shutterstock Video CSV uses its own stricter 19-category taxonomy (no Abstract, Parks/Outdoor, Miscellaneous, Interiors, Beauty/Fashion, Vintage, Celebrities)
const SHUTTERSTOCK_VIDEO_CATEGORY_MAP: Record<string, string> = {
  abstract: 'Backgrounds/Textures',
  animals: 'Animals/Wildlife',
  'animals/wildlife': 'Animals/Wildlife',
  wildlife: 'Animals/Wildlife',
  art: 'Art',
  arts: 'Art',
  culture: 'Art',
  architecture: 'Buildings/Landmarks',
  buildings: 'Buildings/Landmarks',
  'buildings/landmarks': 'Buildings/Landmarks',
  landmarks: 'Buildings/Landmarks',
  interiors: 'Buildings/Landmarks',
  backgrounds: 'Backgrounds/Textures',
  'backgrounds/textures': 'Backgrounds/Textures',
  textures: 'Backgrounds/Textures',
  'graphic resources': 'Backgrounds/Textures',
  business: 'Business/Finance',
  'business/finance': 'Business/Finance',
  finance: 'Business/Finance',
  education: 'Education',
  food: 'Food and drink',
  drinks: 'Food and drink',
  beverages: 'Food and drink',
  'food & drink': 'Food and drink',
  'food and drink': 'Food and drink',
  health: 'Health care',
  healthcare: 'Health care',
  'healthcare/medical': 'Health care',
  'health care': 'Health care',
  medical: 'Health care',
  wellness: 'Health care',
  holidays: 'Holidays',
  industrial: 'Industrial',
  industry: 'Industrial',
  lifestyle: 'People',
  beauty: 'People',
  fashion: 'People',
  'beauty/fashion': 'People',
  celebrities: 'People',
  people: 'People',
  portraits: 'People',
  nature: 'Nature',
  landscape: 'Nature',
  landscapes: 'Nature',
  environment: 'Nature',
  plants: 'Nature',
  flowers: 'Nature',
  travel: 'Nature',
  tourism: 'Nature',
  'parks/outdoor': 'Nature',
  parks: 'Nature',
  outdoors: 'Nature',
  objects: 'Objects',
  vintage: 'Objects',
  religion: 'Religion',
  science: 'Science',
  signs: 'Signs/Symbols',
  symbols: 'Signs/Symbols',
  'signs/symbols': 'Signs/Symbols',
  sports: 'Sports/Recreation',
  'sports/recreation': 'Sports/Recreation',
  recreation: 'Sports/Recreation',
  fitness: 'Sports/Recreation',
  hobbies: 'Sports/Recreation',
  technology: 'Technology',
  transport: 'Transportation',
  transportation: 'Transportation',
};

function normalizeCategoryKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s*&\s*/g, ' & ')
    .replace(/\s*\/\s*/g, '/')
    .replace(/[_-]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function resolveAdobeCategoryId(rawCategory: string): number {
  const key = normalizeCategoryKey(rawCategory);
  if (key in ADOBE_CATEGORY_MAP) return ADOBE_CATEGORY_MAP[key];
  for (const [candidate, id] of Object.entries(ADOBE_CATEGORY_MAP)) {
    if (key.includes(candidate)) return id;
  }
  return 8;
}

function resolveShutterstockCategory(
  rawCategory: string,
  mediaMode: 'image' | 'video'
): string {
  const map = mediaMode === 'video' ? SHUTTERSTOCK_VIDEO_CATEGORY_MAP : SHUTTERSTOCK_IMAGE_CATEGORY_MAP;
  const key = normalizeCategoryKey(rawCategory);
  if (key in map) return map[key];
  for (const [candidate, official] of Object.entries(map)) {
    if (key.includes(candidate)) return official;
  }
  return 'Objects';
}

function stripUnsafeChars(value: string | undefined): string {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ' ')
    .replace(/[\u2600-\u27BF\uFE0F]/g, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function truncateWordSafe(cleaned: string, maxLen: number): string {
  if (cleaned.length <= maxLen) return cleaned;
  const cut = cleaned.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(' ');
  const trimmed = (lastSpace >= Math.floor(maxLen * 0.6) ? cut.slice(0, lastSpace) : cut).trim();
  return trimmed || cut.trim();
}

function cleanSingleLine(value: string | undefined, maxLen?: number): string {
  const cleaned = stripAiSignaturesFromText(stripUnsafeChars(value));
  return typeof maxLen === 'number' ? truncateWordSafe(cleaned, maxLen) : cleaned;
}

function cleanKeywords(tags: string[], maxCount: number): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const rawTag of tags) {
    const cleaned = stripAiSignaturesFromText(stripUnsafeChars(rawTag))
      .toLowerCase()
      .replace(/^#+/, '')
      .replace(/[,;"#<>|]+/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (cleaned.length < 2 || cleaned.length > 40) continue;
    if (isAiSignatureTag(cleaned)) continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
    if (result.length >= maxCount) break;
  }

  return result;
}

function padKeywordsToMinimum(
  baseKeywords: string[],
  titleFallback: string,
  categoryFallback: string,
  mediaMode: 'image' | 'video',
  minCount: number,
  maxCount: number
): string[] {
  const result = baseKeywords.slice(0, maxCount);
  if (result.length >= minCount) return result;

  const seen = new Set(result.map((k) => k.toLowerCase()));
  const fillerSource =
    mediaMode === 'video'
      ? `${titleFallback} ${categoryFallback} video footage clip motion background commercial digital creative visual scene`
      : `${titleFallback} ${categoryFallback} stock commercial background design visual creative concept asset image`;

  const candidates = fillerSource
    .toLowerCase()
    .split(/[\s/,&-]+/)
    .map((w) => w.replace(/[^a-z0-9]/g, '').trim())
    .filter((w) => w.length >= 3 && w.length <= 30);

  for (const word of candidates) {
    if (!seen.has(word)) {
      seen.add(word);
      result.push(word);
      if (result.length >= minCount || result.length >= maxCount) break;
    }
  }

  return result;
}

function ensureShutterstockDescription(
  rawDesc: string,
  titleFallback: string,
  categoryFallback: string,
  mediaMode: 'image' | 'video'
): string {
  const base = cleanSingleLine(rawDesc || titleFallback);
  const words = base.split(/\s+/).filter(Boolean);
  if (words.length >= 5) {
    return truncateWordSafe(base, 200);
  }

  const expanded =
    mediaMode === 'video'
      ? `${base || titleFallback || 'Commercial footage'} stock video clip in ${categoryFallback || 'general'} category`
      : `${base || titleFallback || 'Commercial visual'} stock image in ${categoryFallback || 'general'} category`;

  return truncateWordSafe(cleanSingleLine(expanded), 200);
}

function cleanFreepikTitle(value: string | undefined, mediaMode: 'image' | 'video'): string {
  const cleaned = stripAiSignaturesFromText(stripUnsafeChars(value))
    .replace(/[,;"#<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return mediaMode === 'video' ? 'Commercial stock video footage' : 'Commercial stock visual';
  if (cleaned.length <= 100) return cleaned.length >= 5 ? cleaned : `${cleaned} asset`;
  const trimmed = truncateWordSafe(cleaned, 100);
  return trimmed.length >= 5 ? trimmed : cleaned.slice(0, 100).trim();
}

export function convertFilenameExtension(filename: string, targetFormat: TargetFormat): string {
  if (targetFormat === 'original') return filename;
  const lastDot = filename.lastIndexOf('.');
  const base = lastDot > 0 ? filename.slice(0, lastDot) : filename;
  return `${base}.${targetFormat}`;
}

function sanitizeFilenameSegment(raw: string): string {
  return raw
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function makeSeoFilenameFromTitle(title: string, originalFilename: string): string {
  const dotIdx = originalFilename.lastIndexOf('.');
  const ext = dotIdx > 0 ? originalFilename.slice(dotIdx).toLowerCase() : '';
  const cleanedTitle = cleanSingleLine(title)
    .replace(/[^a-zA-Z0-9\s-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const wordsSlug = truncateWordSafe(cleanedTitle, 72);

  const origStem = (dotIdx > 0 ? originalFilename.slice(0, dotIdx) : originalFilename)
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = wordsSlug || origStem || 'Commercial stock asset';
  return `${base}${ext}`;
}

export function resolveCsvFilename(
  item: Pick<ExtractedMetadataItem, 'originalFilename' | 'customFilename'>,
  targetFormat: TargetFormat
): string {
  const custom = sanitizeFilenameSegment(item.customFilename?.trim() || '');
  if (custom) {
    if (targetFormat === 'original') {
      if (/\.[a-z0-9]{2,6}$/i.test(custom)) return custom;
      const origDot = item.originalFilename.lastIndexOf('.');
      const origExt = origDot > 0 ? item.originalFilename.slice(origDot) : '';
      return `${custom}${origExt}`;
    }
    return convertFilenameExtension(custom, targetFormat);
  }
  return convertFilenameExtension(sanitizeFilenameSegment(item.originalFilename) || item.originalFilename, targetFormat);
}

function makeUniqueFilename(candidate: string, seen: Set<string>): string {
  const lower = candidate.toLowerCase();
  if (!seen.has(lower)) {
    seen.add(lower);
    return candidate;
  }
  const dotIdx = candidate.lastIndexOf('.');
  const stem = dotIdx > 0 ? candidate.slice(0, dotIdx) : candidate;
  const ext = dotIdx > 0 ? candidate.slice(dotIdx) : '';
  let counter = 2;
  while (seen.has(`${stem} ${counter}${ext}`.toLowerCase())) {
    counter++;
  }
  const unique = `${stem} ${counter}${ext}`;
  seen.add(unique.toLowerCase());
  return unique;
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
  sourceItem: ExtractedMetadataItem;
  fname: string;
  title200: string;
  title180: string;
  title80: string;
  titleFull: string;
  freepikTitle100: string;
  desc300: string;
  shutterstockDesc200: string;
  descFull: string;
  tags49: string;
  tags50: string;
  tags50Min7: string;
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
  mediaMode: 'image' | 'video' = 'image',
  scrubAiFilenames = false
): PrecomputedCsvRow[] {
  const isVectorFormat = mediaMode === 'image' && ['eps', 'ai', 'svg', 'pdf'].includes(targetFormat);
  const seenFilenames = new Set<string>();
  const rows: PrecomputedCsvRow[] = [];

  for (const item of items) {
    const titleFull =
      cleanSingleLine(item.title) ||
      (mediaMode === 'video' ? 'Commercial stock video footage' : 'Commercial stock visual');
    const resolvedName = stripUnsafeChars(resolveCsvFilename(item, targetFormat));
    const rawFname = scrubAiFilenames
      ? sanitizeFilenameAgainstAiSignatures(resolvedName, titleFull)
      : resolvedName;
    if (!rawFname) continue;
    const fname = makeUniqueFilename(rawFname, seenFilenames);

    const descFull = cleanSingleLine(item.description || titleFull) || titleFull;
    const rawCategory = cleanSingleLine(item.category) || 'Backgrounds';
    const cleaned50 = cleanKeywords(item.tags, 50);
    const paddedMin5 = padKeywordsToMinimum(cleaned50, titleFull, rawCategory, mediaMode, 5, 50);
    const paddedMin7 = padKeywordsToMinimum(cleaned50, titleFull, rawCategory, mediaMode, 7, 50);
    const freepikTitle100 = cleanFreepikTitle(titleFull, mediaMode);

    rows.push({
      sourceItem: item,
      fname,
      title200: truncateWordSafe(titleFull, 200),
      title180: truncateWordSafe(titleFull, 180),
      title80: truncateWordSafe(titleFull, 80),
      titleFull,
      freepikTitle100,
      desc300: truncateWordSafe(descFull, 300),
      shutterstockDesc200: ensureShutterstockDescription(descFull, titleFull, rawCategory, mediaMode),
      descFull,
      tags49: paddedMin5.slice(0, 49).join(', '),
      tags50: paddedMin5.join(', '),
      tags50Min7: paddedMin7.join(', '),
      freepikTags: paddedMin5.join(', '),
      adobeCatId: resolveAdobeCategoryId(rawCategory),
      shutterstockCat: resolveShutterstockCategory(rawCategory, mediaMode),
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
          rows.push(
            toCsvRow([r.fname, r.shutterstockDesc200, r.tags50Min7, r.shutterstockCat, 'no', 'no'])
          );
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
            toCsvRow([
              r.fname,
              r.shutterstockDesc200,
              r.tags50Min7,
              r.shutterstockCat,
              'no',
              'no',
              r.isIllustration,
            ])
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
      // Vecteezy requires lowercase license value: 'free', 'pro', or 'editorial'
      rows.push(toCsvRow(['Filename', 'Title', 'Description', 'Keywords', 'License']));
      for (const r of precomputed) {
        rows.push(toCsvRow([r.fname, r.title200, r.desc300, r.tags50, 'free']));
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
            '0',
            '0',
            '0',
            r.tags50Min7,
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

export function triggerBlobDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function pauseMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface GeneratedZipPayload {
  filename: string;
  blob: Blob;
  partIndex: number;
}

export interface DownloadExportOptions {
  includeEmbeddedMedia?: boolean;
  onProgress?: (done: number, total: number, currentFilename: string) => void;
  onZipGenerated?: (payload: GeneratedZipPayload) => Promise<void> | void;
}

interface MediaExportTask {
  item: ExtractedMetadataItem;
  row: PrecomputedCsvRow;
  format: TargetFormat;
  mediaFilename: string;
}

function buildUniqueMediaTasks(
  items: ExtractedMetadataItem[],
  uniqueFormats: TargetFormat[],
  mediaMode: 'image' | 'video',
  hasAnyStoredMedia: boolean,
  platformIds: StockPlatformId[],
  platformCatalog: StockPlatformInfo[],
  safeBase: string
): {
  csvFiles: Array<{ filename: string; content: string }>;
  mediaTasks: MediaExportTask[];
} {
  const csvFiles: Array<{ filename: string; content: string }> = [];
  const mediaTasks: MediaExportTask[] = [];
  const writtenItemMediaPairs = new Set<string>();
  const writtenMediaNames = new Set<string>();

  for (const fmt of uniqueFormats) {
    const formatTag = fmt === 'original' ? '' : `_${fmt}`;
    const precomputed = precomputeCsvRows(items, fmt, mediaMode, hasAnyStoredMedia);

    for (const pid of platformIds) {
      const info = platformCatalog.find((p) => p.id === pid);
      const suffix = info?.fileSuffix ?? pid;
      const filename = `${safeBase}_${suffix}${formatTag}.csv`;
      const content = buildPlatformCsvFromPrecomputed(pid, precomputed, mediaMode);
      csvFiles.push({ filename, content });
    }

    if (hasAnyStoredMedia) {
      for (const row of precomputed) {
        const item = row.sourceItem;
        if (!item.mediaStorageId) continue;

        const rawMediaFilename = resolveEmbeddedMediaFilename(
          row.fname,
          item.originalFilename,
          fmt
        );
        const itemMediaPair = `${item.id}::${rawMediaFilename.toLowerCase()}`;
        if (writtenItemMediaPairs.has(itemMediaPair)) {
          continue;
        }
        writtenItemMediaPairs.add(itemMediaPair);

        const uniqueMediaFilename = makeUniqueFilename(rawMediaFilename, writtenMediaNames);
        mediaTasks.push({
          item,
          row,
          format: fmt,
          mediaFilename: uniqueMediaFilename,
        });
      }
    }
  }

  return { csvFiles, mediaTasks };
}

async function prepareEmbeddedBlobSafe(
  task: MediaExportTask,
  mediaMode: 'image' | 'video'
): Promise<Blob | null> {
  if (!task.item.mediaStorageId) return null;
  const storedFile = await getMediaFileFromStorage(task.item.mediaStorageId);
  if (!storedFile) return null;

  try {
    return await embedMetadataIntoMediaFile(
      storedFile,
      {
        title: task.row.titleFull,
        description: task.row.descFull,
        tags: cleanKeywords(task.item.tags, 50),
        category: task.row.rawCategory,
        rating: 5,
        outputFilename: task.mediaFilename,
      },
      mediaMode,
      task.format
    );
  } catch {
    // Never silently drop a file if an exotic container fails metadata splicing
    return storedFile;
  }
}

function buildSafeBaseName(folderName: string, mediaMode: 'image' | 'video'): string {
  return (
    (folderName || (mediaMode === 'video' ? 'video_stock_batch' : 'stock_batch'))
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || (mediaMode === 'video' ? 'video_stock_batch' : 'stock_batch')
  );
}

export function supportsDirectoryPickerSave(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

/**
 * Writes CSVs + every embedded media file straight into a user-selected disk folder one-by-one.
 * Bypasses browser ZIP RAM limits completely for 1,000+ files and multi-GB 4K video batches.
 */
export async function saveExportDirectlyToFolder(
  platformIds: StockPlatformId[],
  items: ExtractedMetadataItem[],
  targetFormats: TargetFormat | TargetFormat[],
  folderName: string,
  mediaMode: 'image' | 'video' = 'image',
  options?: DownloadExportOptions
): Promise<{
  mode: 'disk';
  downloadName: string;
  fileCount: number;
  formatCount: number;
  embeddedMediaCount: number;
}> {
  if (!supportsDirectoryPickerSave()) {
    throw new Error('Direct disk folder saving is not supported in this browser.');
  }

  const picker = (
    window as unknown as {
      showDirectoryPicker: (opts?: { mode?: 'readwrite' | 'read' }) => Promise<FileSystemDirectoryHandle>;
    }
  ).showDirectoryPicker;

  const pickedRoot = await picker({ mode: 'readwrite' });
  const safeBase = buildSafeBaseName(folderName, mediaMode);
  const targetDir = await pickedRoot.getDirectoryHandle(safeBase, { create: true });

  const platformCatalog = mediaMode === 'video' ? STOCK_VIDEO_PLATFORMS : STOCK_PLATFORMS;
  const rawFormats = Array.isArray(targetFormats) ? targetFormats : [targetFormats];
  const uniqueFormats: TargetFormat[] = Array.from(
    new Set(rawFormats.length > 0 ? rawFormats : ['original'])
  );

  const wantsEmbeddedMedia = options?.includeEmbeddedMedia ?? true;
  const hasAnyStoredMedia =
    wantsEmbeddedMedia && items.some((item) => Boolean(item.mediaStorageId));

  const { csvFiles, mediaTasks } = buildUniqueMediaTasks(
    items,
    uniqueFormats,
    mediaMode,
    hasAnyStoredMedia,
    platformIds,
    platformCatalog,
    safeBase
  );

  for (const csv of csvFiles) {
    const fileHandle = await targetDir.getFileHandle(csv.filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(csv.content);
    await writable.close();
  }

  let embeddedMediaCount = 0;
  let completedTasks = 0;
  let nextIdx = 0;
  const concurrency = mediaMode === 'video' ? 2 : 4;

  const worker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= mediaTasks.length) break;
      const task = mediaTasks[idx];

      const blob = await prepareEmbeddedBlobSafe(task, mediaMode);
      if (blob) {
        const handle = await targetDir.getFileHandle(task.mediaFilename, { create: true });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        embeddedMediaCount++;
      }

      completedTasks++;
      options?.onProgress?.(completedTasks, mediaTasks.length, task.mediaFilename);
    }
  };

  if (mediaTasks.length > 0) {
    await Promise.all(
      Array.from({ length: Math.min(concurrency, mediaTasks.length) }, () => worker())
    );
  }

  return {
    mode: 'disk',
    downloadName: `${pickedRoot.name}/${safeBase}/`,
    fileCount: csvFiles.length,
    formatCount: uniqueFormats.length,
    embeddedMediaCount,
  };
}

export async function downloadSelectedPlatformCsvs(
  platformIds: StockPlatformId[],
  items: ExtractedMetadataItem[],
  targetFormats: TargetFormat | TargetFormat[],
  folderName: string,
  mediaMode: 'image' | 'video' = 'image',
  options?: DownloadExportOptions
): Promise<{
  mode: 'single' | 'folder';
  downloadName: string;
  fileCount: number;
  formatCount: number;
  embeddedMediaCount: number;
  zipPartCount?: number;
}> {
  const safeBase = buildSafeBaseName(folderName, mediaMode);
  const platformCatalog = mediaMode === 'video' ? STOCK_VIDEO_PLATFORMS : STOCK_PLATFORMS;
  const rawFormats = Array.isArray(targetFormats) ? targetFormats : [targetFormats];
  const uniqueFormats: TargetFormat[] = Array.from(
    new Set(rawFormats.length > 0 ? rawFormats : ['original'])
  );

  const wantsEmbeddedMedia = options?.includeEmbeddedMedia ?? true;
  const hasAnyStoredMedia =
    wantsEmbeddedMedia && items.some((item) => Boolean(item.mediaStorageId));

  // Single format + single platform + no stored media -> direct .csv download
  if (!hasAnyStoredMedia && uniqueFormats.length === 1 && platformIds.length === 1) {
    const fmt = uniqueFormats[0];
    const pid = platformIds[0];
    const formatTag = fmt === 'original' ? '' : `_${fmt}`;
    const info = platformCatalog.find((p) => p.id === pid);
    const suffix = info?.fileSuffix ?? pid;
    const filename = `${safeBase}_${suffix}${formatTag}.csv`;
    const precomputed = precomputeCsvRows(items, fmt, mediaMode);
    const content = buildPlatformCsvFromPrecomputed(pid, precomputed, mediaMode);
    triggerBlobDownload(filename, new Blob([content], { type: 'text/csv;charset=utf-8;' }));
    return {
      mode: 'single',
      downloadName: filename,
      fileCount: 1,
      formatCount: 1,
      embeddedMediaCount: 0,
    };
  }

  const { csvFiles, mediaTasks } = buildUniqueMediaTasks(
    items,
    uniqueFormats,
    mediaMode,
    hasAnyStoredMedia,
    platformIds,
    platformCatalog,
    safeBase
  );

  // Safe chunk budgets so 1,000+ files or multi-GB video batches never crash browser RAM
  const MAX_ZIP_BYTES = 260 * 1024 * 1024; // 260 MB per ZIP part
  const MAX_ZIP_FILES = 300; // 300 media files per ZIP part
  const OVERSIZED_SINGLE_FILE_BYTES = 950 * 1024 * 1024; // >950 MB downloads directly without JSZip RAM copy

  let zip = new JSZip();
  let singleFolder = zip.folder(safeBase) || zip;
  for (const csv of csvFiles) {
    singleFolder.file(csv.filename, csv.content);
  }

  let partIndex = 1;
  let hasSplitParts = false;
  let currentZipBytes = 0;
  let currentZipMediaCount = 0;
  let hasEntriesInCurrentZip = csvFiles.length > 0;
  let totalEmbedded = 0;
  let completedTasks = 0;

  const flushCurrentZip = async (isFinal: boolean) => {
    if (!hasEntriesInCurrentZip) return;
    const zipFilename =
      !hasSplitParts && isFinal ? `${safeBase}.zip` : `${safeBase}_part${partIndex}.zip`;
    const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    triggerBlobDownload(zipFilename, zipBlob);
    if (options?.onZipGenerated) {
      await options.onZipGenerated({ filename: zipFilename, blob: zipBlob, partIndex });
    }

    if (!isFinal) {
      hasSplitParts = true;
      partIndex += 1;
      zip = new JSZip();
      singleFolder = zip.folder(safeBase) || zip;
      currentZipBytes = 0;
      currentZipMediaCount = 0;
      hasEntriesInCurrentZip = false;
      await pauseMs(350);
    }
  };

  // Process media in small bounded waves so main-thread memory stays flat for thousands of files
  const WAVE_SIZE = mediaMode === 'video' ? 2 : 4;
  for (let i = 0; i < mediaTasks.length; i += WAVE_SIZE) {
    const wave = mediaTasks.slice(i, i + WAVE_SIZE);
    const prepared = await Promise.all(
      wave.map(async (task) => ({
        task,
        blob: await prepareEmbeddedBlobSafe(task, mediaMode),
      }))
    );

    for (const { task, blob } of prepared) {
      if (blob) {
        if (blob.size > OVERSIZED_SINGLE_FILE_BYTES) {
          triggerBlobDownload(task.mediaFilename, blob);
          totalEmbedded++;
          await pauseMs(250);
        } else {
          if (
            currentZipMediaCount > 0 &&
            (currentZipBytes + blob.size > MAX_ZIP_BYTES || currentZipMediaCount >= MAX_ZIP_FILES)
          ) {
            await flushCurrentZip(false);
          }
          singleFolder.file(task.mediaFilename, blob);
          currentZipBytes += blob.size;
          currentZipMediaCount += 1;
          hasEntriesInCurrentZip = true;
          totalEmbedded++;
        }
      }

      completedTasks++;
      options?.onProgress?.(completedTasks, mediaTasks.length, task.mediaFilename);
    }
  }

  await flushCurrentZip(true);

  const summaryName = hasSplitParts
    ? `${safeBase}_part1..${partIndex}.zip`
    : `${safeBase}.zip`;

  return {
    mode: 'folder',
    downloadName: summaryName,
    fileCount: csvFiles.length,
    formatCount: uniqueFormats.length,
    embeddedMediaCount: totalEmbedded,
    zipPartCount: partIndex,
  };
}
