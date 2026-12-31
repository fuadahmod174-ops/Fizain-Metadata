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
import {
  filterProhibitedKeywordsForPlatform,
  filterUniversalProhibitedTags,
  isProhibitedKeywordForPlatform,
  isTransparencyDependentKeyword,
  isUniversalProhibitedTag,
} from './prohibitedKeywords';

export type StockPlatformId =
  | 'adobe_stock'
  | 'shutterstock'
  | 'istock'
  | 'getty_images'
  | 'freepik'
  | 'vecteezy'
  | 'dreamstime'
  | 'miricanvas'
  | 'canva'
  | 'rf123'
  | 'depositphotos'
  | 'alamy'
  | 'pngtree'
  | 'pikbest'
  | 'pond5'
  | 'envato'
  | 'bigstock'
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
    columnsSummary: 'Filename, Description, Keywords, Categories (Cat 1, Cat 2), Editorial, Mature, Illustration',
  },
  {
    id: 'istock',
    name: 'iStock',
    fileSuffix: 'istock',
    columnsSummary: 'file name, created date, title, description, country, brief code, keywords, releases',
  },
  {
    id: 'getty_images',
    name: 'Getty Images',
    fileSuffix: 'getty_images',
    columnsSummary: 'file name, created date, title, description, country, brief code, keywords, releases',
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
    id: 'miricanvas',
    name: 'MiriCanvas',
    fileSuffix: 'miricanvas',
    columnsSummary: 'fileName (no extension), elementName (max 100), keywords (max 25)',
  },
  {
    id: 'canva',
    name: 'Canva',
    fileSuffix: 'canva',
    columnsSummary: 'filename, title, keywords, artist, locale, description',
  },
  {
    id: 'rf123',
    name: '123RF',
    fileSuffix: '123rf',
    columnsSummary: 'oldfilename, 123rf_filename, description, keywords, country',
  },
  {
    id: 'depositphotos',
    name: 'Depositphotos',
    fileSuffix: 'depositphotos',
    columnsSummary: 'Filename, Title, Description, Keywords, Categories, Editorial',
  },
  {
    id: 'alamy',
    name: 'Alamy',
    fileSuffix: 'alamy',
    columnsSummary: 'Filename, Caption, Keywords, Category, Date, Location, Editorial',
  },
  {
    id: 'pngtree',
    name: 'Pngtree',
    fileSuffix: 'pngtree',
    columnsSummary: 'Filename, Title, Description, Keywords, Category',
  },
  {
    id: 'pikbest',
    name: 'Pikbest',
    fileSuffix: 'pikbest',
    columnsSummary: 'Filename, Title, Description, Keywords, Category',
  },
  {
    id: 'pond5',
    name: 'Pond5',
    fileSuffix: 'pond5',
    columnsSummary: 'originalfilename, title, description, keywords, editorial',
  },
  {
    id: 'envato',
    name: 'Envato',
    fileSuffix: 'envato',
    columnsSummary: 'Filename, Title, Description, Tags',
  },
  {
    id: 'bigstock',
    name: 'Bigstock',
    fileSuffix: 'bigstock',
    columnsSummary: 'Filename, Description, Keywords, Category',
  },
  {
    id: 'others',
    name: 'Others (General)',
    fileSuffix: 'general_stock',
    columnsSummary: 'Filename, Title, Description, Keywords, Image Type, Category 1, Category 2',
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
    columnsSummary: 'Filename, Description, Keywords, Categories (Cat 1, Cat 2), Editorial, Mature Content',
  },
  {
    id: 'istock',
    name: 'iStock',
    fileSuffix: 'istock_video',
    columnsSummary: 'file name, created date, title, description, country, brief code, keywords, releases',
  },
  {
    id: 'getty_images',
    name: 'Getty Images',
    fileSuffix: 'getty_images_video',
    columnsSummary: 'file name, created date, title, description, country, brief code, keywords, releases',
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
    id: 'miricanvas',
    name: 'MiriCanvas',
    fileSuffix: 'miricanvas_video',
    columnsSummary: 'fileName (no extension), elementName (max 100), keywords (max 25)',
  },
  {
    id: 'canva',
    name: 'Canva',
    fileSuffix: 'canva_video',
    columnsSummary: 'filename, title, keywords, artist, locale, description',
  },
  {
    id: 'rf123',
    name: '123RF',
    fileSuffix: '123rf_video',
    columnsSummary: 'oldfilename, 123rf_filename, description, keywords, country',
  },
  {
    id: 'depositphotos',
    name: 'Depositphotos',
    fileSuffix: 'depositphotos_video',
    columnsSummary: 'Filename, Title, Description, Keywords, Categories, Editorial',
  },
  {
    id: 'alamy',
    name: 'Alamy',
    fileSuffix: 'alamy_video',
    columnsSummary: 'Filename, Caption, Keywords, Category, Date, Location, Editorial',
  },
  {
    id: 'pngtree',
    name: 'Pngtree',
    fileSuffix: 'pngtree_video',
    columnsSummary: 'Filename, Title, Description, Keywords, Category',
  },
  {
    id: 'pikbest',
    name: 'Pikbest',
    fileSuffix: 'pikbest_video',
    columnsSummary: 'Filename, Title, Description, Keywords, Category',
  },
  {
    id: 'pond5',
    name: 'Pond5',
    fileSuffix: 'pond5_video',
    columnsSummary: 'originalfilename, title, description, keywords, editorial',
  },
  {
    id: 'envato',
    name: 'Envato',
    fileSuffix: 'envato_video',
    columnsSummary: 'Filename, Title, Description, Tags',
  },
  {
    id: 'bigstock',
    name: 'Bigstock',
    fileSuffix: 'bigstock_video',
    columnsSummary: 'Filename, Description, Keywords, Category',
  },
  {
    id: 'others',
    name: 'Others (General)',
    fileSuffix: 'general_video',
    columnsSummary: 'Filename, Title, Description, Keywords, Content Type, Category 1, Category 2, Editorial',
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
  category2?: string;
  modelUsed: string;
  attempts: number;
  hasTransparency?: boolean;
  editorial?: boolean;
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

const SECONDARY_CATEGORY_KEYWORDS: Array<{ category: string; terms: string[] }> = [
  { category: 'Technology', terms: ['tech', 'digital', 'computer', 'laptop', 'phone', 'smartphone', 'software', 'cyber', 'data', 'network', 'circuit', 'code', 'futuristic', 'robot', 'screen', 'device', 'gadget'] },
  { category: 'Business', terms: ['business', 'office', 'corporate', 'finance', 'money', 'meeting', 'team', 'chart', 'graph', 'work', 'desk', 'career', 'marketing', 'startup', 'briefcase', 'coin', 'growth'] },
  { category: 'People', terms: ['person', 'people', 'woman', 'man', 'child', 'portrait', 'family', 'smile', 'hand', 'hands', 'crowd', 'human', 'girl', 'boy', 'friend', 'couple', 'face'] },
  { category: 'Nature', terms: ['nature', 'forest', 'mountain', 'ocean', 'sea', 'sky', 'sunset', 'sunrise', 'tree', 'trees', 'leaf', 'leaves', 'plant', 'flower', 'water', 'river', 'beach', 'cloud', 'landscape', 'green', 'outdoor'] },
  { category: 'Animals', terms: ['animal', 'wildlife', 'dog', 'cat', 'bird', 'horse', 'lion', 'tiger', 'bear', 'fish', 'butterfly', 'deer', 'wolf', 'pet', 'eagle'] },
  { category: 'Food & Drink', terms: ['food', 'drink', 'coffee', 'tea', 'meal', 'fruit', 'vegetable', 'cake', 'bread', 'pizza', 'burger', 'wine', 'juice', 'restaurant', 'kitchen', 'cooking', 'breakfast', 'salad', 'dessert'] },
  { category: 'Architecture', terms: ['building', 'architecture', 'city', 'urban', 'house', 'home', 'interior', 'room', 'bridge', 'street', 'skyline', 'tower', 'facade', 'modern room', 'window', 'wall'] },
  { category: 'Health', terms: ['health', 'medical', 'doctor', 'hospital', 'medicine', 'fitness', 'yoga', 'wellness', 'care', 'clinic', 'heart', 'pill', 'therapy', 'skincare', 'spa'] },
  { category: 'Sports', terms: ['sport', 'sports', 'run', 'running', 'soccer', 'football', 'basketball', 'gym', 'workout', 'exercise', 'athlete', 'bicycle', 'cycling', 'swim', 'tennis', 'hike'] },
  { category: 'Transport', terms: ['car', 'vehicle', 'truck', 'airplane', 'plane', 'train', 'ship', 'boat', 'road', 'highway', 'traffic', 'bus', 'motorcycle', 'transport', 'flight'] },
  { category: 'Travel', terms: ['travel', 'tourism', 'vacation', 'holiday', 'trip', 'destination', 'map', 'luggage', 'suitcase', 'passport', 'resort', 'landmark', 'adventure', 'explore'] },
  { category: 'Education', terms: ['education', 'school', 'book', 'books', 'student', 'teacher', 'study', 'notebook', 'pencil', 'classroom', 'university', 'learn', 'library', 'diploma'] },
  { category: 'Holidays', terms: ['christmas', 'halloween', 'easter', 'valentine', 'wedding', 'birthday', 'party', 'celebration', 'festive', 'ramadan', 'eid', 'gift', 'new year', 'fireworks'] },
  { category: 'Science', terms: ['science', 'lab', 'laboratory', 'microscope', 'dna', 'chemistry', 'physics', 'space', 'planet', 'galaxy', 'star', 'research', 'atom', 'molecule'] },
  { category: 'Industrial', terms: ['industrial', 'factory', 'construction', 'engineer', 'machinery', 'metal', 'steel', 'warehouse', 'crane', 'tools', 'manufacturing', 'energy', 'solar', 'power'] },
  { category: 'Abstract', terms: ['abstract', 'pattern', 'geometric', 'gradient', 'wave', 'glow', 'minimal', 'minimalist', 'modern', 'blur', 'bokeh', 'texture', 'shape', 'neon', 'colorful'] },
  { category: 'Backgrounds', terms: ['background', 'backdrop', 'wallpaper', 'texture', 'surface', 'banner', 'template', 'frame', 'border', 'copy space', 'blank', 'empty'] },
  { category: 'Lifestyle', terms: ['lifestyle', 'relax', 'morning', 'casual', 'fashion', 'beauty', 'shopping', 'cafe', 'hobby', 'music', 'reading', 'home life', 'wellness'] },
];

function resolveSecondaryCategory(
  primaryCategory: string,
  explicitCategory2: string | undefined,
  title: string,
  tags: string[],
  contentType: ExtractedMetadataItem['contentType']
): string {
  const normPrimary = normalizeCategoryKey(primaryCategory);
  if (explicitCategory2 && explicitCategory2.trim()) {
    const cleanExplicit = cleanSingleLine(explicitCategory2);
    if (cleanExplicit && normalizeCategoryKey(cleanExplicit) !== normPrimary) {
      return cleanExplicit;
    }
  }

  const haystack = `${title} ${tags.join(' ')}`.toLowerCase();
  let bestCategory = '';
  let bestScore = 0;

  for (const bucket of SECONDARY_CATEGORY_KEYWORDS) {
    if (normalizeCategoryKey(bucket.category) === normPrimary) continue;
    let score = 0;
    for (const term of bucket.terms) {
      if (haystack.includes(term)) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      bestCategory = bucket.category;
    }
  }

  if (bestCategory) return bestCategory;
  if (contentType === 'Vector' || contentType === 'Illustration' || contentType === '3D Render') {
    return normPrimary.includes('abstract') || normPrimary.includes('background')
      ? 'Arts'
      : 'Abstract';
  }
  return normPrimary.includes('background') ? 'Abstract' : 'Backgrounds';
}

function humanizeCopy(raw: string): string {
  let text = stripAiSignaturesFromText(stripUnsafeChars(raw));
  if (!text) return '';

  // Remove robotic AI lead-in phrases so copy reads like a human stock contributor wrote it
  text = text
    .replace(
      /^(?:this\s+(?:image|photo|photograph|picture|illustration|vector|artwork|render|video|clip|footage)\s+(?:captures|depicts|shows|features|presents|displays|illustrates|highlights|showcases)\s+)/i,
      ''
    )
    .replace(/^(?:here\s+(?:is|we\s+see)\s+)/i, '')
    .replace(/\b(?:stunning|breathtaking|mesmerizing|awe-inspiring|jaw-dropping|captivating|exquisite|meticulously crafted|intricately detailed)\s+/gi, '')
    .replace(/\b(?:rich\s+tapestry\s+of|symphony\s+of|testament\s+to|evokes?\s+a\s+sense\s+of|exuding\s+a\s+sense\s+of)\s+/gi, '')
    .replace(/\bseamlessly\s+(?:blends?|combines?|merges?|integrates?)\b/gi, 'combines')
    .replace(/\bshowcasing\b/gi, 'showing')
    .replace(/\bdepicting\b/gi, 'showing')
    .replace(/\bperfect\s+for\s+[^.?!]+[.?!]?$/i, '')
    .replace(/\bideal\s+for\s+[^.?!]+[.?!]?$/i, '')
    .replace(/^[\s,.;:\-–—/|]+|[\s,;:\-–—/|]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!text) return stripAiSignaturesFromText(stripUnsafeChars(raw));
  return text.charAt(0).toUpperCase() + text.slice(1);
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

function cleanKeywords(
  tags: string[],
  maxCount: number,
  mediaMode: 'image' | 'video' = 'image'
): string[] {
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
    if (isUniversalProhibitedTag(cleaned, mediaMode)) continue;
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
  maxCount: number,
  platformId?: StockPlatformId
): string[] {
  const result = baseKeywords.slice(0, maxCount);
  if (result.length >= minCount) return result;

  const seen = new Set(result.map((k) => k.toLowerCase()));
  const fillerSource =
    mediaMode === 'video'
      ? `${titleFallback} ${categoryFallback} video footage clip motion background commercial digital creative visual scene`
      : `${titleFallback} ${categoryFallback} commercial background design visual creative concept asset modern texture composition`;

  const candidates = fillerSource
    .toLowerCase()
    .split(/[\s/,&-]+/)
    .map((w) => w.replace(/[^a-z0-9]/g, '').trim())
    .filter((w) => w.length >= 3 && w.length <= 30);

  for (const word of candidates) {
    if (platformId && isProhibitedKeywordForPlatform(word, platformId, mediaMode)) continue;
    if (!platformId && isUniversalProhibitedTag(word, mediaMode)) continue;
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
  const base = humanizeCopy(rawDesc || titleFallback);
  const words = base.split(/\s+/).filter(Boolean);
  if (words.length >= 5) {
    return truncateWordSafe(base, 200);
  }

  const expanded =
    mediaMode === 'video'
      ? `${base || titleFallback || 'Commercial footage'} video clip in ${categoryFallback || 'general'} setting`
      : `${base || titleFallback || 'Commercial scene'} visual in ${categoryFallback || 'general'} style`;

  return truncateWordSafe(humanizeCopy(expanded), 200);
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
  originalFname: string;
  title200: string;
  title180: string;
  title80: string;
  titleFull: string;
  freepikTitle100: string;
  desc300: string;
  desc500: string;
  desc250: string;
  shutterstockDesc200: string;
  descFull: string;
  cleanTags: string[];
  adobeCatId: number;
  shutterstockCat1: string;
  shutterstockCat2: string;
  shutterstockCatsCsv: string;
  rawCategory: string;
  rawCategory2: string;
  isIllustration: 'yes' | 'no';
  finalContentType: ExtractedMetadataItem['contentType'];
}

function buildPlatformKeywordString(
  row: PrecomputedCsvRow,
  platformId: StockPlatformId,
  mediaMode: 'image' | 'video',
  minCount: number,
  maxCount: number
): string {
  let filtered = filterProhibitedKeywordsForPlatform(row.cleanTags, platformId, mediaMode);
  if (platformId === 'pond5' && !row.sourceItem.hasTransparency) {
    filtered = filtered.filter((kw) => !isTransparencyDependentKeyword(kw));
  }
  const padded = padKeywordsToMinimum(
    filtered,
    row.titleFull,
    row.rawCategory,
    mediaMode,
    minCount,
    maxCount,
    platformId
  );
  const finalTags =
    platformId === 'pond5' && !row.sourceItem.hasTransparency
      ? padded.filter((kw) => !isTransparencyDependentKeyword(kw))
      : padded;
  return finalTags.slice(0, maxCount).join(', ');
}

function precomputeCsvRows(
  items: ExtractedMetadataItem[],
  targetFormat: TargetFormat,
  mediaMode: 'image' | 'video' = 'image',
  scrubAiFilenames = false,
  useOriginalFilenames = false
): PrecomputedCsvRow[] {
  const isVectorFormat = mediaMode === 'image' && ['eps', 'ai', 'svg', 'pdf'].includes(targetFormat);
  const seenFilenames = new Set<string>();
  const seenOriginalFilenames = new Set<string>();
  const rows: PrecomputedCsvRow[] = [];

  for (const item of items) {
    const titleFull =
      humanizeCopy(item.title) ||
      (mediaMode === 'video' ? 'Commercial video footage' : 'Commercial visual asset');
    const resolvedOriginal = stripUnsafeChars(
      convertFilenameExtension(
        sanitizeFilenameSegment(item.originalFilename) || item.originalFilename,
        targetFormat
      )
    );
    const originalFname = resolvedOriginal
      ? makeUniqueFilename(resolvedOriginal, seenOriginalFilenames)
      : '';

    const resolvedName = useOriginalFilenames
      ? resolvedOriginal
      : stripUnsafeChars(resolveCsvFilename(item, targetFormat));
    const rawFname =
      !useOriginalFilenames && scrubAiFilenames
        ? sanitizeFilenameAgainstAiSignatures(resolvedName, titleFull)
        : resolvedName;
    const safeRawFname =
      rawFname ||
      convertFilenameExtension(
        item.originalFilename || `asset_${rows.length + 1}`,
        targetFormat
      );
    const fname = useOriginalFilenames
      ? originalFname || makeUniqueFilename(safeRawFname, seenFilenames)
      : makeUniqueFilename(safeRawFname, seenFilenames);

    const descFull = humanizeCopy(item.description || titleFull) || titleFull;
    const rawCategory = cleanSingleLine(item.category) || 'Backgrounds';
    const cleaned50 = filterUniversalProhibitedTags(
      cleanKeywords(item.tags, 60, mediaMode),
      mediaMode
    );
    const finalContentType: ExtractedMetadataItem['contentType'] = isVectorFormat
      ? 'Vector'
      : item.contentType;
    const rawCategory2 = resolveSecondaryCategory(
      rawCategory,
      item.category2,
      titleFull,
      cleaned50,
      finalContentType
    );
    const shutterstockCat1 = resolveShutterstockCategory(rawCategory, mediaMode);
    let shutterstockCat2 = resolveShutterstockCategory(rawCategory2, mediaMode);
    if (shutterstockCat2 === shutterstockCat1) {
      const fallbackCat = mediaMode === 'video'
        ? shutterstockCat1 === 'Backgrounds/Textures'
          ? 'Objects'
          : 'Backgrounds/Textures'
        : shutterstockCat1 === 'Backgrounds/Textures'
          ? 'Abstract'
          : 'Backgrounds/Textures';
      shutterstockCat2 = fallbackCat;
    }
    const shutterstockCatsCsv =
      shutterstockCat2 && shutterstockCat2 !== shutterstockCat1
        ? `${shutterstockCat1},${shutterstockCat2}`
        : shutterstockCat1;
    const freepikTitle100 = cleanFreepikTitle(titleFull, mediaMode);

    rows.push({
      sourceItem: item,
      fname,
      originalFname: originalFname || fname,
      title200: truncateWordSafe(titleFull, 200),
      title180: truncateWordSafe(titleFull, 180),
      title80: truncateWordSafe(titleFull, 80),
      titleFull,
      freepikTitle100,
      desc300: truncateWordSafe(descFull, 300),
      desc500: truncateWordSafe(descFull, 500),
      desc250: truncateWordSafe(descFull, 250),
      shutterstockDesc200: ensureShutterstockDescription(descFull, titleFull, rawCategory, mediaMode),
      descFull,
      cleanTags: cleaned50,
      adobeCatId: resolveAdobeCategoryId(rawCategory),
      shutterstockCat1,
      shutterstockCat2,
      shutterstockCatsCsv,
      rawCategory,
      rawCategory2,
      isIllustration:
        isVectorFormat ||
        item.contentType === 'Vector' ||
        item.contentType === 'Illustration' ||
        item.contentType === '3D Render'
          ? 'yes'
          : 'no',
      finalContentType,
    });
  }

  return rows;
}

function buildPlatformCsvFromPrecomputed(
  platformId: StockPlatformId,
  precomputed: PrecomputedCsvRow[],
  mediaMode: 'image' | 'video' = 'image',
  useOriginalNameColumn = false
): string {
  const rows: string[] = [];
  const pickName = (r: PrecomputedCsvRow) => (useOriginalNameColumn ? r.originalFname : r.fname);

  switch (platformId) {
    case 'adobe_stock': {
      rows.push(toCsvRow(['Filename', 'Title', 'Keywords', 'Category', 'Releases']));
      for (const r of precomputed) {
        const keywords = buildPlatformKeywordString(r, 'adobe_stock', mediaMode, 5, 49);
        rows.push(toCsvRow([pickName(r), r.title200, keywords, r.adobeCatId, '']));
      }
      break;
    }

    case 'shutterstock': {
      // Official Shutterstock CSV policy: Categories holds 1 or 2 comma-separated official names inside a single quoted cell;
      // Illustration marks raster illustrations/vectors/3D renders as "yes" and photos as "no".
      if (mediaMode === 'video') {
        rows.push(
          toCsvRow(['Filename', 'Description', 'Keywords', 'Categories', 'Editorial', 'Mature Content'])
        );
        for (const r of precomputed) {
          const keywords = buildPlatformKeywordString(r, 'shutterstock', mediaMode, 7, 50);
          rows.push(
            toCsvRow([pickName(r), r.shutterstockDesc200, keywords, r.shutterstockCatsCsv, 'no', 'no'])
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
          const keywords = buildPlatformKeywordString(r, 'shutterstock', mediaMode, 7, 50);
          rows.push(
            toCsvRow([
              pickName(r),
              r.shutterstockDesc200,
              keywords,
              r.shutterstockCatsCsv,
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
        const keywords = buildPlatformKeywordString(r, 'istock', mediaMode, 5, 50);
        rows.push(toCsvRow([pickName(r), '', r.title200, r.desc300, '', '', keywords, '']));
      }
      break;
    }

    case 'freepik': {
      // Freepik / Magnific Contributor: semicolon-delimited, lowercase `filename` header, <=100-char clean title, 5..50 keywords
      rows.push(toCsvRow(['filename', 'title', 'keywords', 'prompt', 'model'], ';'));
      for (const r of precomputed) {
        const keywords = buildPlatformKeywordString(r, 'freepik', mediaMode, 5, 50);
        rows.push(toCsvRow([pickName(r), r.freepikTitle100, keywords, '', ''], ';'));
      }
      break;
    }

    case 'vecteezy': {
      // Vecteezy requires lowercase license value: 'free', 'pro', or 'editorial'
      rows.push(toCsvRow(['Filename', 'Title', 'Description', 'Keywords', 'License']));
      for (const r of precomputed) {
        const keywords = buildPlatformKeywordString(r, 'vecteezy', mediaMode, 5, 50);
        rows.push(toCsvRow([pickName(r), r.title200, r.desc300, keywords, 'free']));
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
        const keywords = buildPlatformKeywordString(r, 'dreamstime', mediaMode, 7, 50);
        rows.push(
          toCsvRow([
            pickName(r),
            r.title180,
            r.desc300,
            '0',
            '0',
            '0',
            keywords,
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

    case 'getty_images': {
      // Getty Images ESP contributor CSV schema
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
        const keywords = buildPlatformKeywordString(r, 'getty_images', mediaMode, 5, 50);
        rows.push(toCsvRow([pickName(r), '', r.title200, r.desc300, '', '', keywords, '']));
      }
      break;
    }

    case 'miricanvas': {
      // MiriCanvas DesignHub: fileName WITHOUT extension, elementName <=100 chars, 1..25 keywords
      rows.push(toCsvRow(['fileName', 'elementName', 'keywords']));
      for (const r of precomputed) {
        const rawName = pickName(r);
        const dotIdx = rawName.lastIndexOf('.');
        const nameNoExt = dotIdx > 0 ? rawName.slice(0, dotIdx) : rawName;
        const elementName = truncateWordSafe(
          r.titleFull.replace(/[^\w\s-]+/g, ' ').replace(/\s+/g, ' ').trim(),
          100
        );
        const keywords = buildPlatformKeywordString(r, 'miricanvas', mediaMode, 1, 25);
        rows.push(toCsvRow([nameNoExt, elementName || r.freepikTitle100, keywords]));
      }
      break;
    }

    case 'canva': {
      // Canva Contributor CSV schema
      rows.push(toCsvRow(['filename', 'title', 'keywords', 'artist', 'locale', 'description']));
      for (const r of precomputed) {
        const keywords = buildPlatformKeywordString(r, 'canva', mediaMode, 5, 50);
        rows.push(toCsvRow([pickName(r), r.title200, keywords, '', 'en', r.desc300]));
      }
      break;
    }

    case 'rf123': {
      // 123RF contributor CSV schema
      rows.push(toCsvRow(['oldfilename', '123rf_filename', 'description', 'keywords', 'country']));
      for (const r of precomputed) {
        const keywords = buildPlatformKeywordString(r, 'rf123', mediaMode, 5, 50);
        rows.push(toCsvRow([pickName(r), '', r.desc300, keywords, '']));
      }
      break;
    }

    case 'depositphotos': {
      // Depositphotos contributor CSV schema (description <=250 chars, 1..2 official categories)
      rows.push(
        toCsvRow(['Filename', 'Title', 'Description', 'Keywords', 'Categories', 'Editorial'])
      );
      for (const r of precomputed) {
        const keywords = buildPlatformKeywordString(r, 'depositphotos', mediaMode, 5, 50);
        rows.push(
          toCsvRow([pickName(r), r.title200, r.desc250, keywords, r.shutterstockCatsCsv, 'no'])
        );
      }
      break;
    }

    case 'alamy': {
      // Alamy Image Manager CSV schema (first 10 keywords act as Supertags)
      rows.push(
        toCsvRow(['Filename', 'Caption', 'Keywords', 'Category', 'Date', 'Location', 'Editorial'])
      );
      for (const r of precomputed) {
        const keywords = buildPlatformKeywordString(r, 'alamy', mediaMode, 5, 50);
        rows.push(
          toCsvRow([pickName(r), r.desc300, keywords, r.rawCategory, '', '', 'no'])
        );
      }
      break;
    }

    case 'pngtree': {
      // Pngtree contributor CSV schema
      rows.push(toCsvRow(['Filename', 'Title', 'Description', 'Keywords', 'Category']));
      for (const r of precomputed) {
        const keywords = buildPlatformKeywordString(r, 'pngtree', mediaMode, 5, 50);
        rows.push(toCsvRow([pickName(r), r.title200, r.desc300, keywords, r.rawCategory]));
      }
      break;
    }

    case 'pikbest': {
      // Pikbest contributor CSV schema
      rows.push(toCsvRow(['Filename', 'Title', 'Description', 'Keywords', 'Category']));
      for (const r of precomputed) {
        const keywords = buildPlatformKeywordString(r, 'pikbest', mediaMode, 5, 50);
        rows.push(toCsvRow([pickName(r), r.title200, r.desc300, keywords, r.rawCategory]));
      }
      break;
    }

    case 'pond5': {
      // Pond5 official CSV schema (video & images): UTF-8, exact originalfilename (never clipid + filename),
      // 40-80 char title, up to 500 char description, 5-50 keywords (no alpha channel / chroma key unless
      // the file actually has transparency), editorial = "no" for non-editorial assets.
      rows.push(toCsvRow(['originalfilename', 'title', 'description', 'keywords', 'editorial']));
      for (const r of precomputed) {
        const keywords = buildPlatformKeywordString(r, 'pond5', mediaMode, 5, 50);
        const pond5Editorial = r.sourceItem.editorial ? 'yes' : 'no';
        rows.push(toCsvRow([pickName(r), r.title80, r.desc500, keywords, pond5Editorial]));
      }
      break;
    }

    case 'envato': {
      // Envato Elements / Market contributor CSV schema
      rows.push(toCsvRow(['Filename', 'Title', 'Description', 'Tags']));
      for (const r of precomputed) {
        const keywords = buildPlatformKeywordString(r, 'envato', mediaMode, 5, 50);
        rows.push(toCsvRow([pickName(r), r.title200, r.desc300, keywords]));
      }
      break;
    }

    case 'bigstock': {
      // Bigstock contributor CSV schema (description, up to 50 keywords, primary & secondary category)
      rows.push(toCsvRow(['Filename', 'Description', 'Keywords', 'Category']));
      for (const r of precomputed) {
        const keywords = buildPlatformKeywordString(r, 'bigstock', mediaMode, 5, 50);
        rows.push(toCsvRow([pickName(r), r.desc300, keywords, r.shutterstockCatsCsv]));
      }
      break;
    }

    case 'others':
    default: {
      if (mediaMode === 'video') {
        rows.push(
          toCsvRow([
            'Filename',
            'Title',
            'Description',
            'Keywords',
            'Content Type',
            'Category 1',
            'Category 2',
            'Editorial',
          ])
        );
        for (const r of precomputed) {
          const keywords = buildPlatformKeywordString(r, 'others', mediaMode, 5, 50);
          rows.push(
            toCsvRow([
              pickName(r),
              r.title200,
              r.desc300,
              keywords,
              r.finalContentType,
              r.rawCategory,
              r.rawCategory2,
              'no',
            ])
          );
        }
      } else {
        rows.push(
          toCsvRow([
            'Filename',
            'Title',
            'Description',
            'Keywords',
            'Image Type',
            'Category 1',
            'Category 2',
          ])
        );
        for (const r of precomputed) {
          const keywords = buildPlatformKeywordString(r, 'others', mediaMode, 5, 50);
          rows.push(
            toCsvRow([
              pickName(r),
              r.titleFull,
              r.descFull,
              keywords,
              r.finalContentType,
              r.rawCategory,
              r.rawCategory2,
            ])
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

export interface GeneratedZipPayload {
  filename: string;
  blob: Blob;
  partIndex: number;
}

export interface DownloadExportOptions {
  includeCsv?: boolean;
  includeEmbeddedMedia?: boolean;
  useOriginalFilenames?: boolean;
  includeOriginalFilenameCsvs?: boolean;
  onProgress?: (done: number, total: number, currentFilename: string) => void;
  onZipGenerated?: (payload: GeneratedZipPayload) => Promise<void> | void;
}

interface MediaExportTask {
  item: ExtractedMetadataItem;
  row: PrecomputedCsvRow;
  format: TargetFormat;
  mediaFilename: string;
}

const FORMAT_NAME_TOKENS = new Set([
  'jpeg',
  'jpg',
  'png',
  'webp',
  'gif',
  'bmp',
  'eps',
  'ai',
  'svg',
  'pdf',
  'psd',
  'psb',
  'tif',
  'tiff',
  'zip',
  'mp4',
  'mov',
  'webm',
  'm4v',
  'avi',
  'mkv',
  'original',
]);

function buildCleanCsvFilename(
  safeBase: string,
  suffix: string,
  fmt: TargetFormat,
  mediaMode: 'image' | 'video',
  isOriginalNames = false
): string {
  const formatToken =
    fmt === 'original' ? (mediaMode === 'image' ? 'jpeg' : 'original') : fmt.toLowerCase();

  // Strip redundant format tokens from folder prefix so names never duplicate (e.g. jpeg_adobe_stock_jpeg.csv)
  const rawBaseParts = safeBase
    .toLowerCase()
    .split(/[_-]+/)
    .filter(Boolean);
  const filteredBaseParts = rawBaseParts.filter(
    (part) => part !== formatToken && !FORMAT_NAME_TOKENS.has(part)
  );
  const basePrefix = filteredBaseParts.length > 0 ? filteredBaseParts.join('_') : '';

  const parts = [basePrefix, suffix.toLowerCase(), formatToken];
  if (isOriginalNames) parts.push('original_names');
  return `${parts.filter(Boolean).join('_')}.csv`;
}

const PLATFORM_FOLDER_NAMES: Record<StockPlatformId, string> = {
  adobe_stock: 'Adobe Stock',
  shutterstock: 'Shutterstock',
  istock: 'iStock',
  getty_images: 'Getty',
  freepik: 'Freepik',
  vecteezy: 'Vecteezy',
  dreamstime: 'Dreamstime',
  miricanvas: 'MiriCanvas',
  canva: 'Canva',
  rf123: '123RF',
  depositphotos: 'Depositphotos',
  alamy: 'Alamy',
  pngtree: 'Pngtree',
  pikbest: 'Pikbest',
  pond5: 'Pond5',
  envato: 'Envato',
  bigstock: 'Bigstock',
  others: 'Others',
};

function getPlatformFolderName(pid: StockPlatformId, info?: StockPlatformInfo): string {
  return PLATFORM_FOLDER_NAMES[pid] || info?.name?.split('/')[0].trim() || pid;
}

function buildUniqueMediaTasks(
  items: ExtractedMetadataItem[],
  uniqueFormats: TargetFormat[],
  mediaMode: 'image' | 'video',
  hasAnyStoredMedia: boolean,
  platformIds: StockPlatformId[],
  platformCatalog: StockPlatformInfo[],
  safeBase: string,
  useOriginalFilenames: boolean,
  includeOriginalFilenameCsvs: boolean,
  includeCsv = true
): {
  csvFiles: Array<{ filename: string; content: string; subfolder?: string }>;
  mediaTasks: MediaExportTask[];
} {
  const csvFiles: Array<{ filename: string; content: string; subfolder?: string }> = [];
  const mediaTasks: MediaExportTask[] = [];
  const writtenItemMediaPairs = new Set<string>();
  const writtenMediaNames = new Set<string>();
  const writtenCsvKeys = new Set<string>();
  const uniquePlatformIds = Array.from(new Set(platformIds));

  for (const fmt of uniqueFormats) {
    const precomputed = precomputeCsvRows(
      items,
      fmt,
      mediaMode,
      hasAnyStoredMedia && !useOriginalFilenames,
      useOriginalFilenames
    );

    if (includeCsv) {
      for (const pid of uniquePlatformIds) {
        const info = platformCatalog.find((p) => p.id === pid);
        const suffix = info?.fileSuffix ?? pid;
        const platformFolder = getPlatformFolderName(pid, info);
        const embeddedSubfolder = hasAnyStoredMedia
          ? `Embedded Csv & Media/${platformFolder}`
          : platformFolder;
        const filename = buildCleanCsvFilename(safeBase, suffix, fmt, mediaMode, false);
        const csvKey = `${embeddedSubfolder.toLowerCase()}::${filename.toLowerCase()}`;
        if (!writtenCsvKeys.has(csvKey)) {
          writtenCsvKeys.add(csvKey);
          const content = buildPlatformCsvFromPrecomputed(
            pid,
            precomputed,
            mediaMode,
            useOriginalFilenames
          );
          csvFiles.push({ filename, content, subfolder: embeddedSubfolder });
        }

        // When BOTH CSV and embedded EXIF media are included, group all original-filename
        // platform folders together inside "Original Csv/" at the ZIP root.
        if (includeOriginalFilenameCsvs && hasAnyStoredMedia) {
          const origSubfolder = `Original Csv/${platformFolder}`;
          const origFilename = buildCleanCsvFilename(safeBase, suffix, fmt, mediaMode, true);
          const origKey = `${origSubfolder.toLowerCase()}::${origFilename.toLowerCase()}`;
          if (!writtenCsvKeys.has(origKey)) {
            writtenCsvKeys.add(origKey);
            const origContent = buildPlatformCsvFromPrecomputed(pid, precomputed, mediaMode, true);
            csvFiles.push({
              filename: origFilename,
              content: origContent,
              subfolder: origSubfolder,
            });
          }
        }
      }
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
  if (!storedFile) {
    console.warn('EXIF embed skipped — source file not found in session or R2:', {
      storageId: task.item.mediaStorageId,
      filename: task.item.originalFilename,
    });
    return null;
  }

  try {
    return await embedMetadataIntoMediaFile(
      storedFile,
      {
        title: task.row.titleFull,
        description: task.row.descFull,
        tags: filterUniversalProhibitedTags(cleanKeywords(task.item.tags, 50, mediaMode), mediaMode),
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

  const wantsCsv = options?.includeCsv ?? true;
  const wantsEmbeddedMedia = options?.includeEmbeddedMedia ?? true;
  const hasAnyStoredMedia =
    wantsEmbeddedMedia && items.some((item) => Boolean(item.mediaStorageId));
  // When no embedded media files are being exported (CSV-only mode or expired raw media),
  // always use original uploaded filenames so CSVs never reference nonexistent renamed files.
  const useOriginalFilenames = !wantsEmbeddedMedia
    ? true
    : !hasAnyStoredMedia
      ? (options?.useOriginalFilenames ?? true)
      : (options?.useOriginalFilenames ?? false);
  const includeOriginalFilenameCsvs =
    wantsCsv && hasAnyStoredMedia && (options?.includeOriginalFilenameCsvs ?? true);

  // Single format + single platform + no embedded media -> direct standalone .csv download
  if (wantsCsv && !hasAnyStoredMedia && uniqueFormats.length === 1 && platformIds.length === 1) {
    const fmt = uniqueFormats[0];
    const pid = platformIds[0];
    const info = platformCatalog.find((p) => p.id === pid);
    const suffix = info?.fileSuffix ?? pid;
    const filename = buildCleanCsvFilename(safeBase, suffix, fmt, mediaMode, false);
    const precomputed = precomputeCsvRows(items, fmt, mediaMode, false, useOriginalFilenames);
    const content = buildPlatformCsvFromPrecomputed(
      pid,
      precomputed,
      mediaMode,
      useOriginalFilenames
    );
    const csvBlob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    triggerBlobDownload(filename, csvBlob);
    if (options?.onZipGenerated) {
      await options.onZipGenerated({ filename, blob: csvBlob, partIndex: 1 });
    }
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
    safeBase,
    useOriginalFilenames,
    includeOriginalFilenameCsvs,
    wantsCsv
  );

  // Place each platform's CSV formats in its own short folder directly at the ZIP root
  // (no extra wrapper folder) so "Extract Here" immediately reveals each platform folder.
  const zip = new JSZip();
  for (const csv of csvFiles) {
    if (csv.subfolder) {
      const sub = zip.folder(csv.subfolder) || zip;
      sub.file(csv.filename, csv.content);
    } else {
      zip.file(csv.filename, csv.content);
    }
  }

  let totalEmbedded = 0;
  let completedTasks = 0;
  const mediaFolder =
    mediaTasks.length > 0 ? zip.folder('Embedded Csv & Media') || zip : null;

  if (hasAnyStoredMedia) {
    const readmeLines = [
      'Fizain Metadata Export Guide',
      '============================',
      '',
      '- Embedded files and their matching CSVs are in "Embedded Csv & Media".',
      '  Each platform folder inside contains CSVs matching the embedded media filenames in that folder.',
      '',
      ...(includeOriginalFilenameCsvs
        ? [
            '- Original CSV files are in "Original Csv".',
            '  Each platform folder inside contains CSVs matching your original uploaded filenames.',
          ]
        : ['- No original-filename CSV folder was included for this export.']),
      '',
    ];
    zip.file('Read me.txt', readmeLines.join('\r\n'));
  }

  // Process media in bounded parallel waves so packaging stays fast without spiking memory
  const WAVE_SIZE = mediaMode === 'video' ? 6 : 20;
  for (let i = 0; i < mediaTasks.length; i += WAVE_SIZE) {
    const wave = mediaTasks.slice(i, i + WAVE_SIZE);
    const prepared = await Promise.all(
      wave.map(async (task) => ({
        task,
        blob: await prepareEmbeddedBlobSafe(task, mediaMode),
      }))
    );

    for (const { task, blob } of prepared) {
      if (blob && mediaFolder) {
        mediaFolder.file(task.mediaFilename, blob);
        totalEmbedded++;
      }

      completedTasks++;
      options?.onProgress?.(completedTasks, mediaTasks.length, task.mediaFilename);
    }
  }

  const zipFilename = hasAnyStoredMedia ? `${safeBase}.zip` : `${safeBase}_csv.zip`;
  options?.onProgress?.(mediaTasks.length, mediaTasks.length, `Building ${zipFilename}...`);
  const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
  triggerBlobDownload(zipFilename, zipBlob);
  if (options?.onZipGenerated) {
    await options.onZipGenerated({ filename: zipFilename, blob: zipBlob, partIndex: 1 });
  }

  return {
    mode: 'folder',
    downloadName: zipFilename,
    fileCount: csvFiles.length,
    formatCount: uniqueFormats.length,
    embeddedMediaCount: totalEmbedded,
    zipPartCount: 1,
  };
}
