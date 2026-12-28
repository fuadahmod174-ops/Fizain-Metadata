/**
 * Per-platform prohibited keyword filter for stock media marketplaces.
 *
 * Strips trademarks/brands, competitor stock agency names, file-format/camera-gear
 * spam, promotional/meta buzzwords, and unsafe/policy-violating keywords so generated
 * CSVs and embedded EXIF/IPTC/XMP tags comply with marketplace submission rules.
 */

export type StockPlatformKey =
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

const normalize = (value: string): string =>
  value
    .toLowerCase()
    .replace(/['’"`]+/g, '')
    .replace(/[-_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Terms rejected across virtually all stock marketplaces (trademarks, competitors,
 * promotional spam, watermark references, explicit/harmful content).
 */
const UNIVERSAL_PROHIBITED_EXACT = new Set<string>([
  // Competitor stock agencies & AI platforms
  'shutterstock',
  'adobe',
  'adobe stock',
  'adobestock',
  'getty',
  'getty images',
  'gettyimages',
  'istock',
  'istockphoto',
  'freepik',
  'magnific',
  'vecteezy',
  'dreamstime',
  '123rf',
  'pond5',
  'alamy',
  'depositphotos',
  'envato',
  'envato elements',
  'miricanvas',
  'pngtree',
  'pikbest',
  'bigstock',
  'bigstockphoto',
  'unsplash',
  'pexels',
  'pixabay',
  'canva',
  'midjourney',
  'dall e',
  'dalle',
  'stable diffusion',
  'leonardo ai',
  'firefly',
  'chatgpt',
  'openai',

  // Major trademarked brands / products / platforms
  'nike',
  'adidas',
  'puma',
  'reebok',
  'gucci',
  'louis vuitton',
  'chanel',
  'prada',
  'versace',
  'balenciaga',
  'rolex',
  'omega',
  'cartier',
  'zara',
  'supreme',
  'apple',
  'iphone',
  'ipad',
  'macbook',
  'imac',
  'airpods',
  'apple watch',
  'ios',
  'macos',
  'samsung',
  'galaxy',
  'google',
  'android',
  'pixel',
  'microsoft',
  'windows',
  'xbox',
  'playstation',
  'nintendo',
  'tesla',
  'ferrari',
  'lamborghini',
  'porsche',
  'bmw',
  'mercedes',
  'mercedes benz',
  'audi',
  'volkswagen',
  'toyota',
  'honda',
  'ford',
  'chevrolet',
  'harley davidson',
  'coca cola',
  'cocacola',
  'coke',
  'pepsi',
  'starbucks',
  'mcdonalds',
  'kfc',
  'burger king',
  'nestle',
  'disney',
  'pixar',
  'marvel',
  'dc comics',
  'batman',
  'superman',
  'spider man',
  'spiderman',
  'iron man',
  'harry potter',
  'star wars',
  'pokemon',
  'lego',
  'barbie',
  'netflix',
  'youtube',
  'instagram',
  'facebook',
  'meta',
  'tiktok',
  'twitter',
  'snapchat',
  'whatsapp',
  'linkedin',
  'pinterest',
  'amazon',
  'spotify',
  'uber',
  'airbnb',
  'visa',
  'mastercard',
  'paypal',
  'bitcoin logo',
  'photoshop',
  'illustrator',
  'premiere pro',
  'after effects',
  'lightroom',
  'figma',

  // Watermark / copyright / promotional spam
  'watermark',
  'watermarked',
  'no watermark',
  'copyright',
  'copyright free',
  'copyrighted',
  'royalty free',
  'royaltyfree',
  'free download',
  'download free',
  'free vector',
  'free photo',
  'free image',
  'free video',
  'free stock',
  'free',
  'for free',
  'cheap',
  'discount',
  'sale',
  'buy now',
  'best seller',
  'bestseller',
  'top rated',
  'click here',
  'stock photo',
  'stock image',
  'stock vector',
  'stock video',
  'stock footage',
  'stock illustration',
  'editorial only',
  'commercial use',
  'license',
  'licensed',
  'public domain',
  'creative commons',
  'cc0',
  'template download',
  'clipart free',
  'download',

  // Explicit / unsafe / hateful terms
  'nsfw',
  'nude',
  'nudity',
  'porn',
  'pornography',
  'xxx',
  'explicit',
  'erotic',
  'fetish',
  'gore',
  'bloodshed',
  'self harm',
  'suicide',
  'cocaine',
  'heroin',
  'meth',
  'nazi',
  'swastika',
  'terrorist',
  'terrorism',
  'hate speech',
]);

/**
 * File-format, technical export, and camera-brand/spec spam disallowed by
 * most stock agencies.
 */
const TECHNICAL_FORMAT_AND_GEAR_TERMS = new Set<string>([
  'jpg',
  'jpeg',
  'png',
  'svg',
  'eps',
  'ai file',
  'pdf',
  'psd',
  'tiff',
  'tif',
  'raw',
  'webp',
  'avif',
  'gif',
  'bmp',
  'cdr',
  'indd',
  'mp4',
  'mov',
  'avi',
  'mkv',
  'webm',
  'zip',
  'rar',
  'dpi',
  '300dpi',
  'cmyk',
  'rgb',
  'hdr',
  'iso',
  'canon',
  'nikon',
  'sony',
  'fujifilm',
  'leica',
  'panasonic',
  'lumix',
  'olympus',
  'pentax',
  'hasselblad',
  'gopro',
  'dji',
  'eos',
  'dslr',
  'mirrorless camera',
  '50mm',
  '35mm',
  '85mm',
  '24mm',
  '70 200mm',
  'f1 8',
  'f2 8',
  'shutter speed',
  'aperture',
  'focal length',
]);

/**
 * Quality / subjective filler / resolution buzzwords penalized by stock moderators.
 */
const RESOLUTION_AND_FILLER_TERMS = new Set<string>([
  'high resolution',
  'high res',
  'highres',
  'hi res',
  'high quality',
  'hq',
  'hd',
  'full hd',
  'fhd',
  'uhd',
  '4k',
  '8k',
  '1080p',
  '2k',
  'ultra hd',
  'best',
  'best quality',
  'amazing',
  'awesome',
  'stunning',
  'nice',
  'good',
  'great',
  'cool',
  'pretty',
  'gorgeous',
  'perfect',
  'super',
  'ultimate',
  'masterpiece',
  'trending',
  'viral',
  'popular',
  'new',
  'latest',
  'professional photo',
  'beautiful photo',
  'image',
  'photo',
  'picture',
  'pic',
  'img',
  'snapshot',
  'click',
]);

const PLATFORM_EXTRA_PROHIBITED: Record<StockPlatformKey, Set<string>> = {
  adobe_stock: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high res',
    'high quality',
    'best',
    'nice',
    'great',
    'amazing',
    'awesome',
    'masterpiece',
    'trending',
    'viral',
    'vector eps',
    'ai generated',
    'generative ai',
    'created with ai',
    'artificial intelligence generated',
    'made with ai',
  ]),
  shutterstock: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    ...RESOLUTION_AND_FILLER_TERMS,
    'photography',
    'photographs',
    'pictures',
    'images',
    'photos',
    'vector art free',
    'illustration image',
    'ai generated',
    'generative ai',
    'text to image',
    'prompt',
  ]),
  istock: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high quality',
    'royalty',
    'editorial',
    'premium',
    'exclusive',
    'best',
    'nice',
    'amazing',
    'awesome',
    'masterpiece',
    'image',
    'photo',
    'picture',
  ]),
  freepik: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high quality',
    'best',
    'nice',
    'amazing',
    'awesome',
    'masterpiece',
    'trending',
    'viral',
    'download now',
    'freebie',
    'freebies',
    'premium vector',
    'freepik vector',
  ]),
  vecteezy: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high quality',
    'best',
    'nice',
    'amazing',
    'awesome',
    'masterpiece',
    'trending',
    'freebie',
    'freebies',
    'pro license',
    'vecteezy pro',
  ]),
  dreamstime: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    ...RESOLUTION_AND_FILLER_TERMS,
    'stock',
    'editorial',
    'rf',
    'rm',
    'rights managed',
    'exclusive',
    'ai generated',
    'generative ai',
  ]),
  getty_images: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high quality',
    'royalty',
    'editorial',
    'premium',
    'exclusive',
    'best',
    'nice',
    'amazing',
    'awesome',
    'masterpiece',
    'image',
    'photo',
    'picture',
  ]),
  miricanvas: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high quality',
    'best',
    'nice',
    'amazing',
    'awesome',
    'masterpiece',
    'trending',
    'freebie',
    'freebies',
  ]),
  canva: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high quality',
    'best',
    'nice',
    'amazing',
    'awesome',
    'masterpiece',
    'trending',
    'freebie',
    'canva pro',
    'canva template',
  ]),
  rf123: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high quality',
    'best',
    'nice',
    'amazing',
    'awesome',
    'masterpiece',
    'trending',
    'rf',
    'stock',
  ]),
  depositphotos: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high quality',
    'best',
    'nice',
    'amazing',
    'awesome',
    'masterpiece',
    'trending',
    'editorial',
  ]),
  alamy: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    ...RESOLUTION_AND_FILLER_TERMS,
    'stock',
    'rights managed',
    'rm',
    'rf',
    'royalty',
  ]),
  pngtree: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high quality',
    'best',
    'nice',
    'amazing',
    'awesome',
    'masterpiece',
    'freebie',
    'freebies',
    'transparent png',
  ]),
  pikbest: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high quality',
    'best',
    'nice',
    'amazing',
    'awesome',
    'masterpiece',
    'freebie',
    'freebies',
  ]),
  pond5: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high quality',
    'best',
    'nice',
    'amazing',
    'awesome',
    'masterpiece',
    'trending',
    'editorial',
  ]),
  envato: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high quality',
    'best',
    'nice',
    'amazing',
    'awesome',
    'masterpiece',
    'trending',
    'envato market',
    'graphicriver',
    'videohive',
    'photodune',
  ]),
  bigstock: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    ...RESOLUTION_AND_FILLER_TERMS,
    'stock',
    'editorial',
  ]),
  others: new Set<string>([
    ...TECHNICAL_FORMAT_AND_GEAR_TERMS,
    'high resolution',
    'high quality',
    'best',
    'nice',
    'amazing',
    'awesome',
    'masterpiece',
    'trending',
    'freebie',
  ]),
};

/**
 * Resolution tags allowed strictly on video submissions (never images) where
 * Shutterstock/Pond5/Adobe/etc. sometimes accept format descriptors, while still
 * keeping `image`/`photo` spam removed.
 */
const VIDEO_ALLOWED_RESOLUTION_TAGS = new Set<string>([
  '4k',
  'hd',
  'full hd',
  'uhd',
  '1080p',
  'slow motion',
]);

/**
 * Keywords that falsely imply transparency / compositing matte on opaque clips or images.
 * Stripped on Pond5 unless the file is actually detected to have an alpha/transparency channel.
 */
const TRANSPARENCY_DEPENDENT_KEYWORDS = new Set<string>([
  'alpha channel',
  'alpha transparency',
  'with alpha',
  'chroma key',
  'chromakey',
  'chroma keying',
]);

export const isTransparencyDependentKeyword = (tag: string): boolean => {
  const norm = normalize(tag);
  if (!norm) return false;
  if (TRANSPARENCY_DEPENDENT_KEYWORDS.has(norm)) return true;
  return /\b(?:alpha\s+channel|chroma\s*key(?:ing)?)\b/i.test(norm);
};

const SUBSTRING_TRADEMARK_PATTERNS: RegExp[] = [
  /\b(shutterstock|istock(?:photo)?|getty\s?images?|adobe\s?stock|freepik|vecteezy|dreamstime|123rf|pond5|alamy|depositphotos|envato|miricanvas|pngtree|pikbest|bigstock(?:photo)?|canva)\b/i,
  /\b(royalty[\s-]?free|copyright[\s-]?free|free\s+download|no\s+watermark|stock\s+(?:photo|image|vector|footage|video))\b/i,
  /\b(watermark(?:ed)?|midjourney|dall[\s-]?e|stable\s+diffusion|chatgpt|openai)\b/i,
  /\b(nsfw|porn(?:ography)?|xxx|erotic|fetish|swastika|nazi|terroris[mt])\b/i,
  /\b(i(?:phone|pad|mac)|macbook|airpods|photoshop|illustrator|lightroom|premiere\s+pro)\b/i,
];

const PURE_TECHNICAL_REGEX = /^\d+(?:mm|dpi|px|mp|fps|k|p)$/i;

/**
 * Returns true if the tag is universally prohibited across all stock platforms.
 */
export const isUniversalProhibitedTag = (
  tag: string,
  mediaMode: 'image' | 'video' = 'image'
): boolean => {
  const norm = normalize(tag);
  if (!norm) return true;
  if (UNIVERSAL_PROHIBITED_EXACT.has(norm)) return true;
  if (SUBSTRING_TRADEMARK_PATTERNS.some((rx) => rx.test(norm))) return true;
  if (PURE_TECHNICAL_REGEX.test(norm)) {
    if (mediaMode === 'video' && VIDEO_ALLOWED_RESOLUTION_TAGS.has(norm)) {
      return false;
    }
    return true;
  }
  return false;
};

/**
 * Returns true if the tag is prohibited on the given stock marketplace.
 */
export const isProhibitedKeywordForPlatform = (
  tag: string,
  platform: StockPlatformKey,
  mediaMode: 'image' | 'video' = 'image'
): boolean => {
  const norm = normalize(tag);
  if (!norm) return true;

  if (isUniversalProhibitedTag(norm, mediaMode)) return true;

  // Keep allowed video resolution tags on video mode only.
  if (mediaMode === 'video' && VIDEO_ALLOWED_RESOLUTION_TAGS.has(norm)) {
    return false;
  }

  const platformSet = PLATFORM_EXTRA_PROHIBITED[platform];
  if (platformSet && platformSet.has(norm)) {
    return true;
  }

  // On image submissions, disallow standalone camera-spec patterns like "f/2.8" or "1/250s"
  if (/^f\s?\/?\s?\d(?:\.\d)?$/i.test(norm) || /^\d+\/\d+s?$/i.test(norm)) {
    return true;
  }

  return false;
};

/**
 * Filters a list of keywords for universal stock safety (used for EXIF embedding
 * and base precomputation).
 */
export const filterUniversalProhibitedTags = (
  tags: string[],
  mediaMode: 'image' | 'video' = 'image'
): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const cleaned = raw.trim().replace(/^#+/, '').replace(/\s+/g, ' ');
    const norm = normalize(cleaned);
    if (!norm || seen.has(norm)) continue;
    if (isUniversalProhibitedTag(norm, mediaMode)) continue;
    seen.add(norm);
    out.push(cleaned);
  }
  return out;
};

/**
 * Filters a list of keywords according to a specific stock marketplace's rules.
 * Deduplicates case-insensitively and preserves order.
 */
export const filterProhibitedKeywordsForPlatform = (
  tags: string[],
  platform: StockPlatformKey,
  mediaMode: 'image' | 'video' = 'image'
): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const cleaned = raw.trim().replace(/^#+/, '').replace(/\s+/g, ' ');
    const norm = normalize(cleaned);
    if (!norm || seen.has(norm)) continue;
    if (isProhibitedKeywordForPlatform(norm, platform, mediaMode)) continue;
    seen.add(norm);
    out.push(cleaned);
  }
  return out;
};
