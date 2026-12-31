import express from 'express';
import http from 'http';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, LiveServerMessage, Modality, ThinkingLevel, Type } from '@google/genai';
import { WebSocketServer, type WebSocket } from 'ws';

dotenv.config();

const serverGeminiKey = process.env.GEMINI_API_KEY?.trim() || '';
const geminiClientCache = new Map<string, GoogleGenAI>();
function getCachedGeminiClient(apiKey: string): GoogleGenAI {
  let client = geminiClientCache.get(apiKey);
  if (!client) {
    if (geminiClientCache.size >= 50) {
      const oldestKey = geminiClientCache.keys().next().value;
      if (oldestKey) geminiClientCache.delete(oldestKey);
    }
    client = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    geminiClientCache.set(apiKey, client);
  }
  return client;
}

const ai = serverGeminiKey ? getCachedGeminiClient(serverGeminiKey) : null;

// Dedicated v1beta clients required for TTS speechConfig/speechMetadata and Live API BidiGenerateContent
const ttsAi = serverGeminiKey
  ? new GoogleGenAI({
      apiKey: serverGeminiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

const liveAi = serverGeminiKey
  ? new GoogleGenAI({
      apiKey: serverGeminiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

app.use(express.json({ limit: '25mb' }));

const PROVIDER_ENDPOINTS: Record<string, string> = {
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  mistral: 'https://api.mistral.ai/v1/chat/completions',
  github: 'https://models.github.ai/inference/chat/completions',
  sambanova: 'https://api.sambanova.ai/v1/chat/completions',
  nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
  together: 'https://api.together.xyz/v1/chat/completions',
  huggingface: 'https://router.huggingface.co/v1/chat/completions',
  fireworks: 'https://api.fireworks.ai/inference/v1/chat/completions',
  openai: 'https://api.openai.com/v1/chat/completions',
};

const GEMINI_FALLBACK_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-4-hydrogen',
];

const deadGeminiModels = new Map<string, number>();
const coolingGeminiKeyModels = new Map<string, number>();

function getGeminiKeyFingerprint(apiKey: string): string {
  return apiKey.slice(-10);
}

function getOrderedGeminiCandidates(preferred: string, apiKey: string): string[] {
  const now = Date.now();
  const base = Array.from(new Set([preferred, ...GEMINI_FALLBACK_MODELS]));
  const fp = getGeminiKeyFingerprint(apiKey);
  const alive = base.filter((m) => (deadGeminiModels.get(m) ?? 0) <= now);
  const pool = alive.length > 0 ? alive : base;
  const ready = pool.filter((m) => (coolingGeminiKeyModels.get(`${fp}:${m}`) ?? 0) <= now);
  return ready.length > 0 ? ready : pool;
}

function recordGeminiModelFailure(model: string, apiKey: string, errMsg: string): void {
  const now = Date.now();
  if (/\b404\b|not found|does not exist|unsupported model/i.test(errMsg)) {
    deadGeminiModels.set(model, now + 30 * 60 * 1000);
    return;
  }
  if (/\b429\b|RESOURCE_EXHAUSTED|\b503\b|overloaded|unavailable/i.test(errMsg)) {
    coolingGeminiKeyModels.set(`${getGeminiKeyFingerprint(apiKey)}:${model}`, now + 20_000);
  }
}

function withServerTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timeout (${Math.round(ms / 1000)}s)`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

const UA_HEADER = { 'User-Agent': 'FizainMetadata/1.0' };

function parseRetryAfterMs(headers: Headers): number | undefined {
  const raw = headers.get('retry-after');
  if (!raw) return undefined;
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(65000, Math.max(2000, Math.round(sec * 1000)));
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(65000, Math.max(2000, delta));
  }
  return undefined;
}

function resolveUpstreamModelName(providerId: string, modelId?: string, customModelName?: string): string {
  const id = String(modelId || '');
  if (
    providerId === 'groq' &&
    (id === 'meta-llama/llama-4-scout-17b-16e-instruct' ||
      id === 'meta-llama/llama-4-maverick-17b-128e-instruct')
  ) {
    return 'qwen/qwen3.8-27b';
  }
  if (providerId === 'openai' && id === 'openai-gpt-4o-mini') return 'gpt-4o-mini';
  if (providerId === 'github' && id === 'gpt-4o-mini') return 'openai/gpt-4o-mini';
  if (providerId === 'together' && id === 'Qwen/Qwen3.5-9B-together') return 'Qwen/Qwen3.5-9B';
  if (providerId === 'nvidia' && id === 'meta/llama-3.2-11b-vision-instruct') return 'google/gemma-3-12b-it';
  if (providerId === 'sambanova' && id === 'Llama-3.2-11B-Vision-Instruct') return 'gemma-4-31B-it';
  if (providerId === 'huggingface' && id === 'Qwen/Qwen2.5-VL-7B-Instruct') return 'Qwen/Qwen3.5-9B';
  if (providerId === 'fireworks' && id === 'accounts/fireworks/models/llama-v3p2-11b-vision-instruct') {
    return 'accounts/fireworks/models/qwen3-vl-30b-a3b-instruct';
  }
  if (providerId === 'custom' && customModelName) return String(customModelName).trim();
  return id;
}

function extractErrorMessage(rawText: string, fallbackStatus: string): string {
  try {
    const parsed = JSON.parse(rawText) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof parsed.error === 'object' && parsed.error?.message) {
      return parsed.error.message;
    }
    if (typeof parsed.error === 'string') return parsed.error;
    if (parsed.message) return parsed.message;
  } catch {
    // ignore non-json
  }
  return rawText.slice(0, 200) || fallbackStatus;
}

const SYSTEM_PROMPT = `You are an experienced human microstock contributor writing accurate, literal, buyer-ready SEO metadata for Adobe Stock, Shutterstock, iStock, Getty Images, Freepik / Magnific, Vecteezy, Dreamstime, MiriCanvas, Canva, 123RF, Depositphotos, Alamy, Pngtree, Pikbest, Pond5, Envato, and Bigstock.
CRITICAL VISUAL ACCURACY RULE: Base the title, description, and keywords STRICTLY on what is literally visible in the image pixels. Name the exact subject, visible text/words, symbols, shapes, objects, colors, style, and action. NEVER replace a specific visual with vague generic filler like "abstract glowing background" or "modern design". Ignore generic/numeric filenames.
Analyze the provided image and return strictly valid JSON with:
- "title": Exact, plain-spoken commercial stock title describing precisely what is shown (40 to 95 characters, clear subject phrase, no commas, semicolons, quotes, hashtags, brand names/trademarks, and NEVER mention AI, "AI generated", "generative", or AI generator names).
- "description": Humanized, factual description written like a real photographer or designer (1 to 2 short natural sentences, 80 to 190 characters). State clearly what is literally visible: main subject, visible words/symbols/shapes, action/pose, setting, lighting, color palette, and framing. STRICTLY AVOID robotic AI clichés such as "A stunning", "This image captures", "This photo shows", "depicting", "showcasing", "meticulously crafted", "vibrant and captivating", "seamlessly", "exuding", "breathtaking", "rich tapestry", "evokes a sense of", or "perfect for". NEVER mention AI, generation tools, brand names, or stock site names.
- "tags": Array of 30 to 45 highly relevant, single or two-word lowercase commercial stock keywords ordered by importance from most specific (exact subject, visible text/symbol/shape) to broader concepts (no duplicates, no hashtags; STRICTLY EXCLUDE trademarked brands, competitor stock sites like Shutterstock/Adobe/Getty/iStock/Freepik/Vecteezy/Dreamstime/MiriCanvas/Canva/123RF/Depositphotos/Alamy/Pngtree/Pikbest/Pond5/Envato/Bigstock, file formats like jpg/png/eps/svg/psd/pdf, camera brands/specs like Canon/Nikon/Sony/50mm/DSLR, promotional spam like free/royalty free/stock photo/download/watermark/best/high resolution/4k/8k, explicit/unsafe terms, AI tool names, and DO NOT add "alpha channel" or "chroma key" unless the image actually has transparency).
- "contentType": Accurate image type — exactly one of "Photo", "Illustration", "Vector", or "3D Render". Use "Photo" only for real photographs; use "Illustration", "Vector", or "3D Render" for artwork, drawings, icons, flat graphics, and rendered scenes.
- "category": Best primary stock category from ["Abstract", "Animals", "Architecture", "Business", "Education", "Food & Drink", "Health", "Holidays", "Industrial", "Lifestyle", "Nature", "People", "Science", "Sports", "Technology", "Transport", "Travel", "Backgrounds"].
- "category2": Best distinct secondary stock category from the same list (must be different from "category").

Return ONLY raw JSON without markdown fences.`;

const VIDEO_SYSTEM_PROMPT = `You are an experienced human microstock videographer writing accurate, literal, buyer-ready SEO metadata for Adobe Stock, Shutterstock, iStock, Getty Images, Pond5, Freepik / Magnific, Vecteezy, Dreamstime, MiriCanvas, Canva, 123RF, Depositphotos, Alamy, Pngtree, Pikbest, Envato, and Bigstock.
The provided image is a chronological storyboard of keyframes from a single stock video clip (for a 2x2 grid: read Top-Left = start, Top-Right = early-middle, Bottom-Left = late-middle, Bottom-Right = end; for a horizontal strip: read Left to Right).
CRITICAL VISUAL ACCURACY RULE: Carefully compare ALL frames in order to detect what happens, moves, transforms, reveals, or forms during the animation/video! For example, if a shockwave expands and creates a heart or "love" shape/word across the frames, your title MUST literally describe that exact action (e.g., "Shockwave Creating Glowing Heart Love Shape Animation"). NEVER output vague generic filler like "abstract glowing background" or "neon light waves" when a specific object, symbol, word, character, or effect is visible! Ignore generic/numeric filenames.
Analyze the subject, action, transformation, motion, camera angle/movement, lighting, and setting across the frames and return strictly valid JSON with:
- "title": Exact, plain-spoken stock footage title literally naming what happens and forms across the frames (40 to 95 characters, no commas, semicolons, quotes, hashtags, brand names/trademarks, and NEVER mention AI, "AI generated", or AI video tool names).
- "description": Humanized, factual footage description written like a real cinematographer (1 to 2 short natural sentences, 80 to 190 characters, explaining how the clip progresses from start to end, exact shapes/text/subjects formed, action, camera framing/movement, and scene). STRICTLY AVOID robotic AI clichés such as "A stunning", "This video captures", "showcasing", "depicting", "meticulously crafted", "seamlessly", "breathtaking", "vibrant and captivating", or "perfect for". NEVER mention AI, generation tools, brand names, or stock site names.
- "tags": Array of 30 to 45 highly relevant, single or two-word lowercase commercial stock video keywords ordered by importance (put the exact subject, effect, shape, word, and action first — e.g. shockwave, love, heart, pulse, animation, reveal — plus accurate cinematography terms like slow motion, aerial, timelapse, tracking shot, loop, motion graphics; no duplicates, no hashtags; STRICTLY EXCLUDE trademarked brands, competitor stock sites like Shutterstock/Adobe/Getty/iStock/Freepik/Vecteezy/Dreamstime/MiriCanvas/Canva/123RF/Depositphotos/Alamy/Pngtree/Pikbest/Pond5/Envato/Bigstock, file formats like mp4/mov/avi/mkv, camera brands/specs like Canon/Nikon/Sony/DJI/GoPro, promotional spam like free/royalty free/stock footage/download/watermark/best, explicit/unsafe terms, AI tool names, and DO NOT add "alpha channel" or "chroma key" unless the video actually has transparency/keying).
- "contentType": Exactly one of "Video", "Animation", or "3D Render".
- "category": Best primary stock category from ["Abstract", "Animals", "Architecture", "Business", "Education", "Food & Drink", "Health", "Holidays", "Industrial", "Lifestyle", "Nature", "People", "Science", "Sports", "Technology", "Transport", "Travel", "Backgrounds"].
- "category2": Best distinct secondary stock category from the same list (must be different from "category").

Return ONLY raw JSON without markdown fences.`;

interface ExtractedPayload {
  title: string;
  description: string;
  tags: string[];
  contentType: 'Photo' | 'Illustration' | 'Vector' | '3D Render' | 'Video' | 'Animation';
  category: string;
  category2?: string;
}

const AI_SIGNATURE_TEXT_REGEX =
  /\b(?:(?:generated|created|made|rendered)\s+(?:by|with|using)\s+(?:an?\s+)?(?:ai|artificial\s+intelligence|generative\s+ai)|ai[\s-]+(?:generated|assisted|created|rendered|made|enhanced)|generative[\s-]+ai|synthetic[\s-]+media|algorithmic[\s-]+media|c2pa|synthid|midjourney(?:\s+v?\d+(?:\.\d+)?)?|dall[\s-]?e(?:\s*\d+)?|stable[\s-]+diffusion(?:\s*(?:xl|sdxl|\d+(?:\.\d+)?))?|sdxl|comfyui|automatic1111|novelai|invokeai|fooocus|adobe\s+firefly|firefly\s+ai|openai\s+sora|sora\s+ai|runwayml|runway\s+gen[\s-]?\d+|runway\s+ai|kling\s+ai|pika\s+labs|luma\s+dream\s+machine|hailuo\s+ai|google\s+veo|imagen\s*\d+|ideogram|leonardo\s+ai)\b/gi;

const AI_TAG_FILTER_REGEX =
  /^(?:ai|ai\s+.*|.*\s+ai|generative(?:\s+.*)?|synthetic(?:\s+media)?|algorithmic\s+media|c2pa|synthid|midjourney|dall-?e|stable\s+diffusion|sdxl|comfyui|automatic1111|novelai|invokeai|fooocus|sora|runwayml|klingai|hailuo|ideogram|txt2img|img2img|text[\s-]+to[\s-]+(?:image|video))$/i;

function scrubAiText(input: string): string {
  return input
    .replace(AI_SIGNATURE_TEXT_REGEX, ' ')
    .replace(/\b(?:generative|ai)[\s-]+(art(?:work)?|illustration|image|images|photo(?:graphy)?|picture|portrait|render(?:ing)?|video|footage|clip|animation|design|visual)\b/gi, '$1')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/^[\s,.;:\-–—/|]+|[\s,;:\-–—/|]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function normalizeMetadata(
  raw: unknown,
  isVectorTarget: boolean,
  isVideoMedia = false
): ExtractedPayload {
  const obj = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;

  const rawTitle = typeof obj.title === 'string' ? scrubAiText(obj.title.trim()) : '';
  const rawDesc = typeof obj.description === 'string' ? scrubAiText(obj.description.trim()) : '';
  let rawTags: string[] = [];

  if (Array.isArray(obj.tags)) {
    rawTags = obj.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean);
  } else if (typeof obj.tags === 'string') {
    rawTags = obj.tags
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
  }

  const dedupedTags = Array.from(
    new Set(
      rawTags
        .map((t) => scrubAiText(t.replace(/^#+/, '').replace(/[,;"'\n\r]/g, '').trim()).toLowerCase())
        .filter((t) => t.length >= 2 && t.length <= 40 && !AI_TAG_FILTER_REGEX.test(t))
    )
  ).slice(0, 48);

  const validTypes = ['Photo', 'Illustration', 'Vector', '3D Render', 'Video', 'Animation'] as const;
  let contentType: ExtractedPayload['contentType'] = isVideoMedia ? 'Video' : 'Photo';
  if (typeof obj.contentType === 'string') {
    const found = validTypes.find((v) => v.toLowerCase() === obj.contentType?.toString().toLowerCase());
    if (found) contentType = found;
  }
  if (isVideoMedia) {
    if (contentType === 'Illustration' || contentType === 'Vector') {
      contentType = 'Animation';
    } else if (contentType === 'Photo') {
      contentType = 'Video';
    }
  } else if (isVectorTarget && contentType === 'Photo') {
    contentType = 'Vector';
  }

  const title = rawTitle.replace(/[\r\n]+/g, ' ').slice(0, 200);
  const description = (rawDesc || rawTitle).replace(/[\r\n]+/g, ' ').slice(0, 300);
  const category = typeof obj.category === 'string' && obj.category.trim() ? obj.category.trim() : 'Backgrounds';
  const rawCategory2 = typeof obj.category2 === 'string' ? obj.category2.trim() : '';
  const category2 =
    rawCategory2 && rawCategory2.toLowerCase() !== category.toLowerCase() ? rawCategory2 : undefined;

  if (!title || dedupedTags.length < 1) {
    throw new Error('Incomplete metadata returned by model');
  }

  return {
    title,
    description,
    tags: dedupedTags,
    contentType,
    category,
    ...(category2 ? { category2 } : {}),
  };
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('\n');
  }
  return '';
}

function extractJsonFromText(text: string): unknown {
  const withoutThink = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const cleaned = withoutThink || text.trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) {
      try {
        return JSON.parse(fenced[1].trim());
      } catch {
        // continue
      }
    }
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('Model response did not contain valid JSON');
  }
}

app.get('/robots.txt', (_req, res) => {
  res.type('text/plain').send(
    `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: https://fizainmetadata.pages.dev/sitemap.xml\n`
  );
});

app.get('/sitemap.xml', (_req, res) => {
  res.type('application/xml').send(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>https://fizainmetadata.pages.dev/</loc>\n    <lastmod>2026-12-20</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>\n</urlset>\n`
  );
});

app.get('/api/server-capabilities', (_req, res) => {
  res.json({
    hasServerGeminiKey: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0),
  });
});

app.post('/api/extract', async (req, res) => {
  try {
    const {
      providerId,
      modelId,
      apiKey,
      customBaseUrl,
      customModelName,
      imageBase64,
      mimeType,
      filename,
      targetFormat,
      mediaType,
      videoDurationSec,
      videoDimensions,
    } = req.body ?? {};

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({ error: 'Missing image payload', retryable: false });
    }

    const isVideoMedia = mediaType === 'video';
    const isVectorTarget = !isVideoMedia && ['eps', 'ai', 'svg', 'pdf'].includes(String(targetFormat || 'original'));
    const isPsdTarget = !isVideoMedia && String(targetFormat || 'original') === 'psd';
    const activeSystemPrompt = isVideoMedia ? VIDEO_SYSTEM_PROMPT : SYSTEM_PROMPT;
    const videoNotes: string[] = [];
    if (isVideoMedia) {
      if (typeof videoDurationSec === 'number' && videoDurationSec > 0) {
        videoNotes.push(`Clip duration: ${videoDurationSec}s.`);
      }
      if (typeof videoDimensions === 'string' && videoDimensions.trim()) {
        const [wStr, hStr] = videoDimensions.trim().split('x');
        const w = Number(wStr);
        const h = Number(hStr);
        const resTag =
          Number.isFinite(w) && Number.isFinite(h)
            ? w >= 3840 || h >= 3840
              ? ' (4K UHD)'
              : w >= 1920 || h >= 1920
                ? ' (Full HD)'
                : ''
            : '';
        const orientTag =
          Number.isFinite(w) && Number.isFinite(h) && h > w ? ' Vertical portrait orientation.' : '';
        videoNotes.push(`Resolution: ${videoDimensions.trim()}${resTag}.${orientTag}`);
      }
      if (String(targetFormat || '') === 'zip') {
        videoNotes.push('The contributor is exporting this as a motion graphics/video template ZIP package.');
      }
    }
    const safeFilenameHint =
      scrubAiText(String(filename || (isVideoMedia ? 'clip.mp4' : 'image.jpg')).replace(/[_]+/g, ' ')) ||
      (isVideoMedia ? 'clip.mp4' : 'image.jpg');
    const userPrompt = isVideoMedia
      ? `Analyze the video storyboard frames chronologically (2x2 grid: top-left=start, top-right=early-mid, bottom-left=late-mid, bottom-right=end). Describe the exact subject, visible shapes/text/symbols, and what transforms or forms across the frames — do NOT use vague filler. Filename (secondary hint only — ignore if generic/numeric): "${safeFilenameHint}". ${videoNotes.join(' ')} Return commercial stock footage title, description, 35+ tags, contentType, and category as JSON without mentioning AI.`
      : `Describe literally what is visible in the image pixels (exact subject, shapes, symbols, text, action, colors, style) — do NOT use vague filler. Filename (secondary hint only — ignore if generic/numeric): "${safeFilenameHint}". ${
          isVectorTarget
            ? 'The contributor is exporting this asset as a vector file (EPS/AI/SVG/PDF). Include vector/illustration keywords where accurate.'
            : isPsdTarget
              ? 'The contributor is exporting this asset as a layered Photoshop PSD file/mockup. Include psd/template/mockup keywords where accurate.'
              : ''
        } Return commercial stock title, description, 35+ tags, contentType, and category as JSON without mentioning AI.`;

    if (providerId === 'gemini') {
      const effectiveKey =
        typeof apiKey === 'string' && apiKey.trim().length > 0 ? apiKey.trim() : process.env.GEMINI_API_KEY;

      if (!effectiveKey) {
        return res.status(400).json({ error: 'No Gemini API key provided', retryable: false });
      }

      const ai = getCachedGeminiClient(effectiveKey);

      const preferred =
        modelId === 'gemini-4-hydrogen' ||
        modelId === 'gemini-3.5-flash-lite' ||
        modelId === 'gemini-3.1-flash-lite' ||
        modelId === 'gemini-3.5-flash'
          ? modelId
          : 'gemini-3.1-flash-lite';
      const candidates = getOrderedGeminiCandidates(preferred, effectiveKey);

      let lastErr: unknown = null;
      for (const candidateModel of candidates) {
        try {
          const response = await withServerTimeout(
            ai.models.generateContent({
              model: candidateModel,
              contents: {
                parts: [
                  {
                    inlineData: {
                      mimeType: typeof mimeType === 'string' && mimeType.startsWith('image/') ? mimeType : 'image/jpeg',
                      data: imageBase64,
                    },
                  },
                  { text: userPrompt },
                ],
              },
              config: {
                systemInstruction: activeSystemPrompt,
                responseMimeType: 'application/json',
                maxOutputTokens: 560,
                temperature: 0.15,
                ...(candidateModel.startsWith('gemini-2.5-')
                  ? { thinkingConfig: { thinkingBudget: 0 } }
                  : candidateModel === 'gemini-4-hydrogen' || candidateModel === 'gemini-3.5-flash'
                    ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                    : {}),
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING, description: 'Commercial stock title (40-90 chars)' },
                    description: { type: Type.STRING, description: 'Concise factual stock description' },
                    tags: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description: '30 relevant lowercase stock keywords',
                    },
                    contentType: {
                      type: Type.STRING,
                      description: isVideoMedia
                        ? 'One of Video, Animation, or 3D Render'
                        : 'One of Photo, Illustration, Vector, or 3D Render',
                    },
                    category: { type: Type.STRING, description: 'Primary stock category' },
                    category2: { type: Type.STRING, description: 'Distinct secondary stock category' },
                  },
                  required: ['title', 'description', 'tags', 'contentType', 'category'],
                },
              },
            }),
            16000,
            candidateModel
          );

          const text = response.text ?? '';
          const parsed = extractJsonFromText(text);
          const normalized = normalizeMetadata(parsed, isVectorTarget, isVideoMedia);
          return res.json({ metadata: normalized, modelUsed: candidateModel });
        } catch (geminiErr: unknown) {
          lastErr = geminiErr;
          const msg = geminiErr instanceof Error ? geminiErr.message : String(geminiErr);
          const isInvalidKey =
            /\b401\b|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg);
          if (isInvalidKey) {
            throw geminiErr;
          }
          recordGeminiModelFailure(candidateModel, effectiveKey, msg);
          if (!/\b404\b|not found|\b429\b|RESOURCE_EXHAUSTED|\b500\b|\b502\b|\b503\b|timeout/i.test(msg)) {
            throw geminiErr;
          }
        }
      }
      throw lastErr;
    }

    // OpenAI-compatible vision providers
    const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!trimmedKey) {
      return res.status(400).json({ error: `Missing API key for ${providerId}`, retryable: false });
    }

    let endpoint = PROVIDER_ENDPOINTS[String(providerId)];
    if (providerId === 'custom') {
      if (!customBaseUrl || typeof customBaseUrl !== 'string') {
        return res.status(400).json({ error: 'Custom endpoint URL is required', retryable: false });
      }
      const cleanBase = customBaseUrl.trim().replace(/\/+$/, '');
      endpoint = cleanBase.endsWith('/chat/completions') ? cleanBase : `${cleanBase}/chat/completions`;
    }

    if (!endpoint) {
      return res.status(400).json({ error: `Unsupported provider: ${providerId}`, retryable: false });
    }

    const resolvedModelName = resolveUpstreamModelName(
      String(providerId),
      modelId,
      customModelName
    );

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${trimmedKey}`,
      ...UA_HEADER,
    };

    if (providerId === 'openrouter') {
      headers['HTTP-Referer'] = process.env.APP_URL || 'https://fizainmetadata.pages.dev';
      headers['X-Title'] = 'Fizain Metadata';
    } else if (providerId === 'github') {
      headers['Accept'] = 'application/vnd.github+json';
    }

    let modelCandidates =
      providerId === 'openai'
        ? Array.from(new Set([resolvedModelName, 'gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o']))
        : providerId === 'openrouter'
          ? resolvedModelName === 'openrouter/free'
            ? [
                'google/gemma-4-26b-a4b-it:free',
                'google/gemma-4-31b-it:free',
                'nvidia/nemotron-3.5-super-vl:free',
                'meta/muse-ember-1.1:free',
                'openrouter/free',
              ]
            : Array.from(
                new Set([
                  resolvedModelName,
                  'google/gemma-4-26b-a4b-it:free',
                  'google/gemma-4-31b-it:free',
                  'nvidia/nemotron-3.5-super-vl:free',
                  'meta/muse-ember-1.1:free',
                ])
              )
          : providerId === 'mistral'
            ? Array.from(
                new Set([
                  resolvedModelName,
                  'pixtral-12b-latest',
                  'mistral-small-latest',
                  'mistral-medium-latest',
                  'pixtral-12b-2409',
                ])
              )
            : providerId === 'groq'
              ? Array.from(
                  new Set([
                    resolvedModelName,
                    'qwen/qwen3.8-27b',
                    'meta-models/muse-spark-open',
                  ])
                )
              : providerId === 'nvidia'
                ? Array.from(
                    new Set([
                      resolvedModelName,
                      'google/gemma-3-12b-it',
                      'google/gemma-3-4b-it',
                      'nvidia/nemotron-3.5-super-vl-120b-a12b',
                    ])
                  )
                : providerId === 'huggingface'
                  ? Array.from(
                      new Set([
                        resolvedModelName,
                        'Qwen/Qwen3.5-9B',
                        'google/gemma-4-26B-A4B-it',
                        'google/gemma-4-31B-it',
                        'Qwen/Qwen3-VL-8B-Instruct',
                        'google/gemma-3-27b-it',
                      ])
                    )
                  : providerId === 'fireworks'
                    ? Array.from(
                        new Set([
                          resolvedModelName,
                          'accounts/fireworks/models/qwen3-vl-235b-a22b-instruct',
                          'accounts/fireworks/models/qwen3-vl-32b-instruct',
                          'accounts/fireworks/models/qwen2p5-vl-32b-instruct',
                          'accounts/fireworks/models/qwen3-vl-8b-instruct',
                        ])
                      )
                    : [resolvedModelName];

    const safeMime = typeof mimeType === 'string' && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
    const supportsJsonMode = ['openai', 'groq', 'mistral', 'github', 'openrouter'].includes(
      String(providerId)
    );

    const buildChatBody = (
      candidate: string,
      includeOptionalFlags: boolean,
      mergeSystemIntoUser = false
    ) => {
      const imageUrlObj: { url: string; detail?: 'auto' | 'low' | 'high' } = {
        url: `data:${safeMime};base64,${imageBase64}`,
      };
      if (providerId === 'openai') {
        imageUrlObj.detail = 'auto';
      }
      const messages = mergeSystemIntoUser
        ? [
            {
              role: 'user',
              content: [
                { type: 'text', text: `${activeSystemPrompt}\n\n${userPrompt}` },
                { type: 'image_url', image_url: imageUrlObj },
              ],
            },
          ]
        : [
            { role: 'system', content: activeSystemPrompt },
            {
              role: 'user',
              content: [
                { type: 'text', text: userPrompt },
                { type: 'image_url', image_url: imageUrlObj },
              ],
            },
          ];

      const payload: Record<string, unknown> = {
        model: candidate,
        messages,
        max_tokens: 700,
        temperature: 0.2,
      };
      if (includeOptionalFlags) {
        if (supportsJsonMode) {
          payload.response_format = { type: 'json_object' };
        }
        if (providerId === 'openrouter') {
          payload.reasoning = { enabled: false };
        }
        if (providerId === 'groq' && candidate.includes('qwen')) {
          payload.reasoning_effort = 'none';
        }
      }
      return payload;
    };

    let upstreamRes: Response | null = null;
    let errText = '';
    let usedModel = resolvedModelName;
    let groqDiscovered = false;

    for (let idx = 0; idx < modelCandidates.length; idx++) {
      const candidate = modelCandidates[idx];
      usedModel = candidate;
      upstreamRes = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildChatBody(candidate, true, false)),
        signal: AbortSignal.timeout(18000),
      });

      if (!upstreamRes.ok && upstreamRes.status === 400) {
        const firstErr = await upstreamRes.text().catch(() => '');
        const mergeSys = /system/i.test(firstErr);
        upstreamRes = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(buildChatBody(candidate, false, mergeSys)),
          signal: AbortSignal.timeout(18000),
        });
        if (!upstreamRes.ok) {
          errText = await upstreamRes.text().catch(() => '');
        }
      }

      if (upstreamRes.ok) break;
      if (!errText) {
        errText = await upstreamRes.text().catch(() => '');
      }
      const isBillingOrQuotaStop =
        upstreamRes.status === 402 ||
        upstreamRes.status === 401 ||
        /insufficient_quota|exceeded your current quota|billing_hard_limit|credit balance|out of credits/i.test(
          errText
        );
      if (isBillingOrQuotaStop) break;

      if (
        providerId === 'groq' &&
        !groqDiscovered &&
        (upstreamRes.status === 404 || /does not exist|model_not_found|decommissioned/i.test(errText))
      ) {
        groqDiscovered = true;
        try {
          const mRes = await fetch('https://api.groq.com/openai/v1/models', {
            method: 'GET',
            headers: { Authorization: `Bearer ${trimmedKey}`, ...UA_HEADER },
            signal: AbortSignal.timeout(6000),
          });
          if (mRes.ok) {
            const mJson = (await mRes.json().catch(() => ({}))) as {
              data?: Array<{ id?: string; active?: boolean }>;
            };
            const liveIds = (mJson.data || [])
              .filter((m) => m.id && m.active !== false)
              .map((m) => String(m.id));
            const discovered = liveIds.filter(
              (id) =>
                /qwen3\.8|qwen.*vl|vision|pixtral|gemma-4|muse-spark/i.test(id) &&
                !modelCandidates.includes(id)
            );
            if (discovered.length > 0) {
              modelCandidates = [...modelCandidates, ...discovered];
            }
          }
        } catch {
          // continue
        }
      }

      if (
        upstreamRes.status !== 404 &&
        upstreamRes.status !== 400 &&
        upstreamRes.status !== 410 &&
        upstreamRes.status !== 429 &&
        upstreamRes.status !== 502 &&
        upstreamRes.status !== 503
      ) {
        break;
      }
      errText = '';
    }

    if (!upstreamRes || !upstreamRes.ok) {
      const status = upstreamRes?.status || 500;
      const retryAfterMs = upstreamRes ? parseRetryAfterMs(upstreamRes.headers) : undefined;
      const isPermanentBillingOrQuota =
        status === 402 ||
        /insufficient_quota|exceeded your current quota|check your plan and billing|billing_hard_limit|credit balance|out of credits|payment required|spend limit/i.test(
          errText
        );
      const isRateLimited =
        !isPermanentBillingOrQuota &&
        (status === 429 ||
          /rate.?limit|too many requests|tokens per min|requests per min|RPM|TPM/i.test(errText));
      const isAuthErr = status === 401 || status === 403;
      return res.status(status).json({
        error: `Provider ${providerId} (${status}): ${errText.slice(0, 200) || upstreamRes?.statusText || 'Error'}`,
        retryable: !isAuthErr && !isPermanentBillingOrQuota && (status >= 500 || isRateLimited || status === 408),
        rateLimited: isRateLimited,
        quotaExhausted: isPermanentBillingOrQuota,
        authError: isAuthErr,
        retryAfterMs,
      });
    }

    const rawBody = await upstreamRes.text().catch(() => '');
    let data: { choices?: Array<{ message?: { content?: unknown } }> } | null = null;
    try {
      data = JSON.parse(rawBody) as { choices?: Array<{ message?: { content?: unknown } }> };
    } catch {
      return res.status(502).json({
        error: `Unexpected non-JSON response from ${providerId}: ${rawBody.slice(0, 120)}`,
        retryable: true,
      });
    }
    const content = extractMessageText(data?.choices?.[0]?.message?.content);
    if (!content.trim()) {
      return res.status(502).json({ error: 'Empty response from AI provider', retryable: true });
    }

    const parsed = extractJsonFromText(content);
    const normalized = normalizeMetadata(parsed, isVectorTarget, isVideoMedia);
    return res.json({ metadata: normalized, modelUsed: usedModel });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const statusMatch = message.match(/\b(400|401|402|403|404|429|500|502|503)\b/);
    const statusCode = statusMatch ? Number(statusMatch[1]) : 500;
    const rateLimited =
      !(/billing|spending cap|insufficient_quota|credit balance|out of credits/i.test(message)) &&
      (statusCode === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(message));
    const quotaExhausted =
      statusCode === 402 ||
      /billing|spending cap|insufficient_quota|credit balance|out of credits/i.test(message);
    const authError = statusCode === 401 || statusCode === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(message);

    return res.status(statusCode >= 400 && statusCode < 600 ? statusCode : 500).json({
      error: message.slice(0, 240),
      retryable: !authError && !quotaExhausted,
      rateLimited,
      quotaExhausted,
      authError,
    });
  }
});

const BATCH_SYSTEM_PROMPT = `Write accurate, literal, buyer-ready commercial microstock SEO metadata for Adobe Stock, Shutterstock, iStock, Getty, Freepik, Vecteezy, Dreamstime, Canva, 123RF, Depositphotos, Alamy, and Envato.
You receive numbered images (Index 0, Index 1, ...). Inspect EVERY image independently and strictly match its actual visible pixels — name the exact subject, visible shapes, symbols, text, action, and effects (NEVER use vague generic filler like "abstract glowing background", and NEVER mix up titles between different indices). Ignore generic/numeric filenames.
Return ONLY valid JSON:
{"items":[{"index":0,"title":"Exact literal title 40-85 chars naming what is actually shown, no commas/brands/AI terms","description":"Short factual sentence 70-130 chars stating visible subject, shapes, text, and action","tags":["28 to 32 crisp lowercase keywords ordered from most specific visible subject to broader terms"],"contentType":"Photo|Illustration|Vector|3D Render","category":"Abstract|Animals|Architecture|Business|Education|Food & Drink|Health|Holidays|Industrial|Lifestyle|Nature|People|Science|Sports|Technology|Transport|Travel|Backgrounds","category2":"Distinct secondary category"}]}
No brands, site names, file extensions, camera specs, spam (free/download/4k/8k/watermark), AI terms, or "alpha channel"/"chroma key" unless actually transparent. Copy each image's exact "index" integer.`;

app.post('/api/extract-batch', async (req, res) => {
  try {
    const {
      providerId,
      modelId,
      apiKey,
      customModelName,
      items,
      targetFormat,
    } = req.body ?? {};

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Missing batch items payload', retryable: false });
    }

    const batchItems = items.slice(0, 40).filter(
      (it: unknown): it is { index: number; imageBase64: string; mimeType?: string; filename?: string } =>
        Boolean(
          it &&
            typeof it === 'object' &&
            typeof (it as { imageBase64?: unknown }).imageBase64 === 'string' &&
            (it as { imageBase64: string }).imageBase64.length > 0 &&
            typeof (it as { index?: unknown }).index === 'number'
        )
    );

    if (batchItems.length === 0) {
      return res.status(400).json({ error: 'No valid images in batch', retryable: false });
    }

    const isVectorTarget = ['eps', 'ai', 'svg', 'pdf'].includes(String(targetFormat || 'original'));
    const isPsdTarget = String(targetFormat || 'original') === 'psd';
    const formatNote = isVectorTarget
      ? ' Assets are vector files (EPS/AI/SVG/PDF); include vector/illustration keywords where accurate.'
      : isPsdTarget
        ? ' Assets are PSD files/mockups; include psd/template/mockup keywords where accurate.'
        : '';

    const normalizeBatchOutput = (
      parsed: unknown,
      subItems: typeof batchItems
    ): Array<{ index: number; metadata: ExtractedPayload }> => {
      const root = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<string, unknown>;
      const rawArr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(root.items)
          ? root.items
          : Array.isArray(root.results)
            ? root.results
            : [];
      const validIndices = new Set(subItems.map((b) => b.index));
      const seen = new Set<number>();
      const out: Array<{ index: number; metadata: ExtractedPayload }> = [];

      for (let i = 0; i < rawArr.length; i++) {
        const entry = rawArr[i] as Record<string, unknown>;
        if (!entry || typeof entry !== 'object') continue;
        const rawIndex = entry.index;
        const parsedIdx =
          typeof rawIndex === 'number'
            ? rawIndex
            : typeof rawIndex === 'string' && rawIndex.trim() !== '' && Number.isFinite(Number(rawIndex))
              ? Number(rawIndex)
              : undefined;
        const resolvedIdx =
          parsedIdx !== undefined && validIndices.has(parsedIdx)
            ? parsedIdx
            : parsedIdx === undefined && rawArr.length === subItems.length
              ? subItems[i]?.index
              : undefined;
        if (resolvedIdx === undefined || seen.has(resolvedIdx)) continue;
        try {
          const normalized = normalizeMetadata(entry, isVectorTarget, false);
          seen.add(resolvedIdx);
          out.push({ index: resolvedIdx, metadata: normalized });
        } catch {
          // leave missing so client retries just that item
        }
      }
      return out;
    };

    const chunkItems = (list: typeof batchItems, size: number): Array<typeof batchItems> => {
      const chunks: Array<typeof batchItems> = [];
      for (let i = 0; i < list.length; i += size) {
        chunks.push(list.slice(i, i + size));
      }
      return chunks;
    };

    if (providerId === 'gemini') {
      const effectiveKey =
        typeof apiKey === 'string' && apiKey.trim().length > 0 ? apiKey.trim() : process.env.GEMINI_API_KEY;
      if (!effectiveKey) {
        return res.status(400).json({ error: 'No Gemini API key provided', retryable: false });
      }
      const aiClient = getCachedGeminiClient(effectiveKey);
      const preferred =
        modelId === 'gemini-4-hydrogen' ||
        modelId === 'gemini-3.5-flash-lite' ||
        modelId === 'gemini-3.1-flash-lite' ||
        modelId === 'gemini-3.5-flash'
          ? modelId
          : 'gemini-3.1-flash-lite';
      const fastPeers = ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'];

      const runGeminiSubBatch = async (
        subItems: typeof batchItems,
        sbIdx: number
      ): Promise<{ results: Array<{ index: number; metadata: ExtractedPayload }>; modelUsed: string }> => {
        const startModel =
          fastPeers.includes(preferred) ? fastPeers[sbIdx % fastPeers.length] : preferred;
        const candidates = getOrderedGeminiCandidates(startModel, effectiveKey);
        const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
          {
            text: `Analyze these ${subItems.length} stock images independently.${formatNote} Return JSON {"items":[...]} with every index.`,
          },
        ];
        for (const b of subItems) {
          const safeName = scrubAiText(String(b.filename || 'image.jpg').replace(/[_]+/g, ' ')) || 'image.jpg';
          parts.push({ text: `Index ${b.index}: "${safeName}"` });
          parts.push({
            inlineData: {
              mimeType: typeof b.mimeType === 'string' && b.mimeType.startsWith('image/') ? b.mimeType : 'image/jpeg',
              data: b.imageBase64,
            },
          });
        }

        let lastErr: unknown = null;
        for (const candidateModel of candidates) {
          try {
            const response = await withServerTimeout(
              aiClient.models.generateContent({
                model: candidateModel,
                contents: { parts },
                config: {
                  systemInstruction: BATCH_SYSTEM_PROMPT,
                  responseMimeType: 'application/json',
                  maxOutputTokens: Math.min(8192, 420 * subItems.length),
                  temperature: 0.15,
                  ...(candidateModel.startsWith('gemini-2.5-')
                    ? { thinkingConfig: { thinkingBudget: 0 } }
                    : candidateModel === 'gemini-4-hydrogen' || candidateModel === 'gemini-3.5-flash'
                      ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                      : {}),
                  responseSchema: {
                    type: Type.OBJECT,
                    properties: {
                      items: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            index: { type: Type.INTEGER },
                            title: { type: Type.STRING },
                            description: { type: Type.STRING },
                            tags: { type: Type.ARRAY, items: { type: Type.STRING } },
                            contentType: { type: Type.STRING },
                            category: { type: Type.STRING },
                            category2: { type: Type.STRING },
                          },
                          required: ['index', 'title', 'description', 'tags', 'contentType', 'category'],
                        },
                      },
                    },
                    required: ['items'],
                  },
                },
              }),
              20000,
              candidateModel
            );

            const text = response.text ?? '';
            const parsed = extractJsonFromText(text);
            const results = normalizeBatchOutput(parsed, subItems);
            if (results.length === 0) {
              throw new Error('Batch model returned no valid items');
            }
            return { results, modelUsed: candidateModel };
          } catch (geminiErr: unknown) {
            lastErr = geminiErr;
            const msg = geminiErr instanceof Error ? geminiErr.message : String(geminiErr);
            if (/\b401\b|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) {
              throw geminiErr;
            }
            recordGeminiModelFailure(candidateModel, effectiveKey, msg);
            if (!/\b404\b|not found|\b429\b|RESOURCE_EXHAUSTED|\b500\b|\b502\b|\b503\b|timeout/i.test(msg)) {
              throw geminiErr;
            }
          }
        }
        throw lastErr;
      };

      // Fan out super-batches into parallel 10-image Gemini calls alternating across fast Flash Lite buckets
      // to double effective rate-limit capacity on single/low API keys with zero errors
      const subBatches = chunkItems(batchItems, 10);
      const settled = await Promise.allSettled(subBatches.map((sb, sbIdx) => runGeminiSubBatch(sb, sbIdx)));
      const merged: Array<{ index: number; metadata: ExtractedPayload }> = [];
      let usedModel = preferred;
      let firstErr: unknown = null;

      for (const s of settled) {
        if (s.status === 'fulfilled') {
          merged.push(...s.value.results);
          usedModel = s.value.modelUsed;
        } else if (!firstErr) {
          firstErr = s.reason;
        }
      }

      if (merged.length === 0) {
        throw firstErr || new Error('Batch model returned no valid items');
      }
      return res.json({ results: merged, modelUsed: usedModel });
    }

    // OpenAI-compatible multi-image batch request (with server-side parallel fan-out of 6-image sub-batches)
    const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!trimmedKey) {
      return res.status(400).json({ error: `Missing API key for ${providerId}`, retryable: false });
    }
    const endpoint = PROVIDER_ENDPOINTS[String(providerId)];
    if (!endpoint) {
      return res.status(400).json({ error: `Batch mode unsupported for provider: ${providerId}`, retryable: false });
    }

    const resolvedModelName = resolveUpstreamModelName(String(providerId), modelId, customModelName);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${trimmedKey}`,
      ...UA_HEADER,
    };
    if (providerId === 'openrouter') {
      headers['HTTP-Referer'] = process.env.APP_URL || 'https://fizainmetadata.pages.dev';
      headers['X-Title'] = 'Fizain Metadata';
    } else if (providerId === 'github') {
      headers['Accept'] = 'application/vnd.github+json';
    }

    const runOpenAiSubBatch = async (
      subItems: typeof batchItems
    ): Promise<{ results: Array<{ index: number; metadata: ExtractedPayload }>; modelUsed: string }> => {
      const userContent: Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string; detail?: 'auto' } }
      > = [
        {
          type: 'text',
          text: `Analyze these ${subItems.length} stock images independently. Describe the exact visible subject, shapes, words/text, symbols, and action in each image—never use generic filler.${formatNote} Return {"items": [...]} with every exact index.`,
        },
      ];
      for (const b of subItems) {
        const safeName = scrubAiText(String(b.filename || 'image.jpg').replace(/[_]+/g, ' ')) || 'image.jpg';
        const safeMime = typeof b.mimeType === 'string' && b.mimeType.startsWith('image/') ? b.mimeType : 'image/jpeg';
        userContent.push({ type: 'text', text: `Index ${b.index} — filename hint (secondary only): "${safeName}"` });
        userContent.push({
          type: 'image_url',
          image_url: {
            url: `data:${safeMime};base64,${b.imageBase64}`,
            ...(providerId === 'openai' ? { detail: 'auto' as const } : {}),
          },
        });
      }

      const payload: Record<string, unknown> = {
        model: resolvedModelName,
        messages: [
          { role: 'system', content: BATCH_SYSTEM_PROMPT },
          { role: 'user', content: userContent },
        ],
        max_tokens: Math.min(8192, 420 * subItems.length),
        temperature: 0.15,
      };
      if (['openai', 'groq', 'mistral', 'github', 'openrouter'].includes(String(providerId))) {
        payload.response_format = { type: 'json_object' };
      }
      if (providerId === 'openrouter') {
        payload.reasoning = { enabled: false };
      }
      if (providerId === 'groq' && resolvedModelName.includes('qwen')) {
        payload.reasoning_effort = 'none';
      }

      const upstreamRes = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20000),
      });

      if (!upstreamRes.ok) {
        const errText = await upstreamRes.text().catch(() => '');
        const status = upstreamRes.status;
        const retryAfterMs = parseRetryAfterMs(upstreamRes.headers);
        const errObj = Object.assign(
          new Error(`Provider ${providerId} (${status}): ${errText.slice(0, 180)}`),
          { status, errText, retryAfterMs }
        );
        throw errObj;
      }

      const rawBody = await upstreamRes.text().catch(() => '');
      const data = JSON.parse(rawBody) as { choices?: Array<{ message?: { content?: unknown } }> };
      const content = extractMessageText(data?.choices?.[0]?.message?.content);
      const parsed = extractJsonFromText(content);
      const results = normalizeBatchOutput(parsed, subItems);
      if (results.length === 0) {
        throw Object.assign(new Error('Batch returned no valid items'), { status: 502, errText: '' });
      }
      return { results, modelUsed: resolvedModelName };
    };

    const openAiSubBatches = chunkItems(batchItems, 6);
    const settled = await Promise.allSettled(openAiSubBatches.map((sb) => runOpenAiSubBatch(sb)));
    const merged: Array<{ index: number; metadata: ExtractedPayload }> = [];
    let firstErr: (Error & { status?: number; errText?: string; retryAfterMs?: number }) | null = null;

    for (const s of settled) {
      if (s.status === 'fulfilled') {
        merged.push(...s.value.results);
      } else if (!firstErr) {
        firstErr = s.reason as Error & { status?: number; errText?: string; retryAfterMs?: number };
      }
    }

    if (merged.length === 0) {
      const status = firstErr?.status || 502;
      const errText = firstErr?.errText || firstErr?.message || '';
      const isPermanentBillingOrQuota =
        status === 402 ||
        /insufficient_quota|exceeded your current quota|check your plan and billing|credit balance|out of credits/i.test(
          errText
        );
      const isRateLimited =
        !isPermanentBillingOrQuota &&
        (status === 429 || /rate.?limit|too many requests|RPM|TPM/i.test(errText));
      const isAuthErr = status === 401 || status === 403;
      return res.status(status).json({
        error: firstErr?.message || `Provider ${providerId} (${status})`,
        retryable: !isAuthErr && !isPermanentBillingOrQuota,
        rateLimited: isRateLimited,
        quotaExhausted: isPermanentBillingOrQuota,
        authError: isAuthErr,
        retryAfterMs: firstErr?.retryAfterMs,
      });
    }
    return res.json({ results: merged, modelUsed: resolvedModelName });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const statusMatch = message.match(/\b(400|401|402|403|404|429|500|502|503)\b/);
    const statusCode = statusMatch ? Number(statusMatch[1]) : 500;
    const rateLimited =
      !(/billing|spending cap|insufficient_quota|credit balance|out of credits/i.test(message)) &&
      (statusCode === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(message));
    const quotaExhausted =
      statusCode === 402 ||
      /billing|spending cap|insufficient_quota|credit balance|out of credits/i.test(message);
    const authError = statusCode === 401 || statusCode === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(message);

    return res.status(statusCode >= 400 && statusCode < 600 ? statusCode : 500).json({
      error: message.slice(0, 240),
      retryable: !authError && !quotaExhausted,
      rateLimited,
      quotaExhausted,
      authError,
    });
  }
});

app.post('/api/test-key', async (req, res) => {
  try {
    const { providerId, modelId, apiKey, customBaseUrl, customModelName } = req.body ?? {};
    if (providerId === 'gemini') {
      const effectiveKey =
        typeof apiKey === 'string' && apiKey.trim().length > 0 ? apiKey.trim() : process.env.GEMINI_API_KEY;
      if (!effectiveKey) {
        return res.status(400).json({ ok: false, error: 'Missing Gemini API key' });
      }
      const ai = new GoogleGenAI({
        apiKey: effectiveKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const preferred =
        modelId === 'gemini-4-hydrogen' ||
        modelId === 'gemini-3.5-flash-lite' ||
        modelId === 'gemini-2.5-flash'
          ? modelId
          : 'gemini-3.5-flash-lite';
      const candidates = Array.from(new Set([preferred, ...GEMINI_FALLBACK_MODELS]));
      let lastErr = 'Gemini API request failed';
      let lastStatus = 500;

      for (const candidate of candidates) {
        try {
          const r = await ai.models.generateContent({
            model: candidate,
            contents: 'Reply with OK',
          });
          return res.json({ ok: Boolean(r.text), model: candidate });
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          lastErr = msg;
          if (/\b401\b|\b403\b|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) {
            lastStatus = 401;
            break;
          }
          if (/\b429\b|RESOURCE_EXHAUSTED/i.test(msg)) {
            lastStatus = 429;
            continue;
          }
          if (/\b404\b|not found/i.test(msg)) {
            lastStatus = 404;
            continue;
          }
          lastStatus = 400;
          break;
        }
      }
      return res.status(lastStatus).json({ ok: false, error: lastErr.slice(0, 220) });
    }

    const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!trimmedKey) {
      return res.status(400).json({ ok: false, error: 'Missing API key' });
    }

    if (providerId === 'openrouter') {
      const keyCheck = await fetch('https://openrouter.ai/api/v1/auth/key', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${trimmedKey}`,
          ...UA_HEADER,
        },
        signal: AbortSignal.timeout(15000),
      });
      if (!keyCheck.ok) {
        const raw = await keyCheck.text().catch(() => '');
        return res.status(keyCheck.status).json({
          ok: false,
          error: extractErrorMessage(raw, 'Invalid OpenRouter API key'),
        });
      }
    }

    if (providerId === 'huggingface') {
      const whoami = await fetch('https://huggingface.co/api/whoami-v2', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${trimmedKey}`,
          ...UA_HEADER,
        },
        signal: AbortSignal.timeout(15000),
      });
      if (!whoami.ok) {
        const raw = await whoami.text().catch(() => '');
        return res.status(whoami.status).json({
          ok: false,
          error: extractErrorMessage(raw, 'Invalid Hugging Face token'),
        });
      }
    }

    let endpoint = PROVIDER_ENDPOINTS[String(providerId)];
    if (providerId === 'custom' && customBaseUrl) {
      const cleanBase = String(customBaseUrl).trim().replace(/\/+$/, '');
      endpoint = cleanBase.endsWith('/chat/completions') ? cleanBase : `${cleanBase}/chat/completions`;
    }
    if (!endpoint) {
      return res.status(400).json({ ok: false, error: 'Unsupported provider' });
    }

    const resolvedModelName = resolveUpstreamModelName(
      String(providerId),
      modelId,
      customModelName
    );
    let candidates =
      providerId === 'openai'
        ? Array.from(new Set([resolvedModelName, 'gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o']))
        : providerId === 'openrouter'
          ? resolvedModelName === 'openrouter/free'
            ? [
                'google/gemma-4-26b-a4b-it:free',
                'google/gemma-4-31b-it:free',
                'nvidia/nemotron-3.5-super-vl:free',
                'meta/muse-ember-1.1:free',
                'openrouter/free',
              ]
            : Array.from(
                new Set([
                  resolvedModelName,
                  'google/gemma-4-26b-a4b-it:free',
                  'google/gemma-4-31b-it:free',
                  'nvidia/nemotron-3.5-super-vl:free',
                  'meta/muse-ember-1.1:free',
                ])
              )
          : providerId === 'groq'
            ? Array.from(
                new Set([
                  resolvedModelName,
                  'qwen/qwen3.8-27b',
                  'meta-models/muse-spark-open',
                ])
              )
            : providerId === 'mistral'
              ? Array.from(
                  new Set([
                    resolvedModelName,
                    'pixtral-12b-latest',
                    'mistral-small-latest',
                    'mistral-medium-latest',
                    'pixtral-12b-2409',
                  ])
                )
              : providerId === 'nvidia'
                ? Array.from(
                    new Set([
                      resolvedModelName,
                      'google/gemma-3-12b-it',
                      'google/gemma-3-4b-it',
                      'nvidia/nemotron-3.5-super-vl-120b-a12b',
                    ])
                  )
                : providerId === 'huggingface'
                  ? Array.from(
                      new Set([
                        resolvedModelName,
                        'Qwen/Qwen3.5-9B',
                        'google/gemma-4-26B-A4B-it',
                        'google/gemma-4-31B-it',
                        'Qwen/Qwen3-VL-8B-Instruct',
                        'google/gemma-3-27b-it',
                      ])
                    )
                  : providerId === 'fireworks'
                    ? Array.from(
                        new Set([
                          resolvedModelName,
                          'accounts/fireworks/models/qwen3-vl-235b-a22b-instruct',
                          'accounts/fireworks/models/qwen3-vl-32b-instruct',
                          'accounts/fireworks/models/qwen2p5-vl-32b-instruct',
                          'accounts/fireworks/models/qwen3-vl-8b-instruct',
                        ])
                      )
                    : [resolvedModelName];

    const reqHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${trimmedKey}`,
      ...UA_HEADER,
    };
    if (providerId === 'openrouter') {
      reqHeaders['HTTP-Referer'] = process.env.APP_URL || 'https://fizainmetadata.pages.dev';
      reqHeaders['X-Title'] = 'Fizain Metadata';
    } else if (providerId === 'github') {
      reqHeaders['Accept'] = 'application/vnd.github+json';
    }

    if (providerId === 'groq') {
      try {
        const mRes = await fetch('https://api.groq.com/openai/v1/models', {
          method: 'GET',
          headers: { Authorization: `Bearer ${trimmedKey}`, ...UA_HEADER },
          signal: AbortSignal.timeout(8000),
        });
        if (mRes.status === 401 || mRes.status === 403) {
          const raw = await mRes.text().catch(() => '');
          return res.status(mRes.status).json({
            ok: false,
            error: extractErrorMessage(raw, 'Invalid Groq API key'),
          });
        }
        if (mRes.ok) {
          const mJson = (await mRes.json().catch(() => ({}))) as {
            data?: Array<{ id?: string; active?: boolean }>;
          };
          const liveIds = (mJson.data || [])
            .filter((m) => m.id && m.active !== false)
            .map((m) => String(m.id));
          const liveSet = new Set(liveIds);
          const filtered = candidates.filter((c) => liveSet.has(c));
          const discoveredVision = liveIds.filter((id) =>
            /qwen3\.8|qwen.*vl|vision|pixtral|gemma-4|muse-spark/i.test(id)
          );
          candidates = Array.from(new Set([...filtered, ...discoveredVision, ...candidates]));
        }
      } catch {
        // continue
      }
    }

    let lastStatus = 500;
    let lastError = 'Connection test failed';

    for (const candidate of candidates) {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: reqHeaders,
        body: JSON.stringify({
          model: candidate,
          messages: [{ role: 'user', content: 'Reply with OK' }],
          max_tokens: 5,
        }),
        signal: AbortSignal.timeout(15000),
      });

      const txt = await r.text().catch(() => '');
      if (r.ok) {
        try {
          const parsed = JSON.parse(txt) as { choices?: unknown[] };
          if (Array.isArray(parsed?.choices)) {
            return res.json({ ok: true, model: candidate });
          }
        } catch {
          // non-JSON 200 OK is not valid completion output
        }
        lastStatus = 502;
        lastError = `Provider returned an invalid non-JSON response (${txt.slice(0, 60) || 'empty'})`;
        break;
      }

      lastStatus = r.status;
      lastError = extractErrorMessage(txt, r.statusText || `HTTP ${r.status}`);
      if (providerId === 'openrouter' && /data policy|Free model publication/i.test(lastError)) {
        lastError =
          'OpenRouter privacy setting blocks free models: enable "Free model publication" in openrouter.ai/settings/privacy.';
        break;
      }
      if (
        lastStatus === 401 ||
        lastStatus === 402 ||
        /insufficient_quota|exceeded your current quota|billing_hard_limit|credit balance|out of credits/i.test(
          lastError
        )
      ) {
        break;
      }
      if (providerId === 'github' && (lastStatus === 401 || lastStatus === 403)) {
        lastError = `${lastError} (Ensure your GitHub PAT has "Models: Read-only" permission)`;
        break;
      }
      if (providerId === 'huggingface' && (lastStatus === 401 || lastStatus === 403)) {
        lastError = `${lastError} (Enable "Make calls to Inference Providers" permission on your HF token)`;
        break;
      }
    }

    return res.status(lastStatus).json({ ok: false, error: lastError });
  } catch (err: unknown) {
    return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

const ALLOWED_DEEP_VOICES = new Set(['Charon', 'Fenrir', 'Orus', 'Puck', 'Kore', 'Zephyr']);

app.post('/api/ai/tts', async (req, res) => {
  try {
    if (!ttsAi) {
      return res.status(503).json({
        error: 'Server Gemini API key is not configured for voice synthesis.',
      });
    }
    const { text, voiceName = 'Charon', style } = (req.body ?? {}) as {
      text?: string;
      voiceName?: string;
      style?: string;
    };
    const cleanText = typeof text === 'string' ? text.trim().slice(0, 1200) : '';
    if (!cleanText) {
      return res.status(400).json({ error: 'Missing text to speak.' });
    }
    const safeVoice = ALLOWED_DEEP_VOICES.has(String(voiceName)) ? String(voiceName) : 'Charon';
    const safeStyle =
      typeof style === 'string' && style.trim()
        ? style.trim().slice(0, 240)
        : 'Deep, calm, authoritative baritone narrator speaking clearly at a steady pace';

    const response = await ttsAi.models.generateContent({
      model: 'gemini-3.8-flash-lite-tts',
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: cleanText,
              speechMetadata: { style: safeStyle },
            } as unknown as { text: string },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: safeVoice },
          },
        },
      },
    });

    const audioBase64 = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!audioBase64) {
      return res.status(502).json({ error: 'Gemini TTS returned no audio data.' });
    }
    return res.json({
      audioBase64,
      mimeType: 'audio/wav',
      voiceName: safeVoice,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ error: message.slice(0, 240) });
  }
});

app.post('/api/ai/chat', async (req, res) => {
  try {
    if (!ai) {
      return res.status(503).json({ error: 'Server Gemini API key is not configured.' });
    }
    const {
      message,
      history = [],
      model = 'gemini-4-hydrogen',
      systemInstruction,
      workspaceContext,
    } = (req.body ?? {}) as {
      message?: string;
      history?: Array<{ role: 'user' | 'model'; text: string }>;
      model?: string;
      systemInstruction?: string;
      workspaceContext?: string;
    };

    const userText = typeof message === 'string' ? message.trim() : '';
    if (!userText) {
      return res.status(400).json({ error: 'Message cannot be empty.' });
    }

    const selectedModel =
      model === 'gemini-3.5-flash-lite' ? 'gemini-3.5-flash-lite' : 'gemini-4-hydrogen';

    const sanitizedHistory = Array.isArray(history)
      ? history
          .filter(
            (item) =>
              item &&
              (item.role === 'user' || item.role === 'model') &&
              typeof item.text === 'string' &&
              item.text.trim().length > 0
          )
          .slice(-24)
          .map((item) => ({
            role: item.role,
            parts: [{ text: item.text.trim().slice(0, 4000) }],
          }))
      : [];

    const baseInstruction =
      typeof systemInstruction === 'string' && systemInstruction.trim()
        ? systemInstruction.trim().slice(0, 2000)
        : 'You are the Fizain Metadata AI Specialist. Help stock contributors with SEO titles, keywords, category rules, AI-signature removal, 5-star EXIF embedding, and batch troubleshooting cleanly and concisely.';

    const fullInstruction =
      typeof workspaceContext === 'string' && workspaceContext.trim()
        ? `${baseInstruction}\n\nCurrent live workspace status:\n${workspaceContext.trim().slice(0, 1200)}`
        : baseInstruction;

    const chat = ai.chats.create({
      model: selectedModel,
      history: sanitizedHistory,
      config: {
        systemInstruction: fullInstruction,
        ...(selectedModel === 'gemini-4-hydrogen'
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
      },
    });

    const response = await chat.sendMessage({ message: userText.slice(0, 6000) });
    return res.json({
      reply: response.text || 'I could not generate a response for that prompt.',
      modelUsed: selectedModel,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ error: message.slice(0, 240) });
  }
});

app.post('/api/ai/transcribe', async (req, res) => {
  try {
    if (!ai) {
      return res.status(503).json({ error: 'Server Gemini API key is not configured.' });
    }
    const { audioBase64, mimeType = 'audio/mp3', prompt } = (req.body ?? {}) as {
      audioBase64?: string;
      mimeType?: string;
      prompt?: string;
    };
    if (!audioBase64 || typeof audioBase64 !== 'string') {
      return res.status(400).json({ error: 'Missing base64 audio payload.' });
    }
    const instruction =
      typeof prompt === 'string' && prompt.trim()
        ? prompt.trim().slice(0, 300)
        : 'Transcribe this audio clearly and accurately. Return only the spoken transcript.';

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-transcribe',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: typeof mimeType === 'string' ? mimeType : 'audio/mp3',
              data: audioBase64,
            },
          },
          { text: instruction },
        ],
      },
    });

    return res.json({
      transcript: response.text || '',
      modelUsed: 'gemini-3.5-transcribe',
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ error: message.slice(0, 240) });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  const liveVoiceWss = new WebSocketServer({ noServer: true });
  const transcribeLiveWss = new WebSocketServer({ noServer: true });

  const safeWsSend = (ws: WebSocket, payload: unknown) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  liveVoiceWss.on('connection', async (clientWs, req) => {
    if (!liveAi) {
      safeWsSend(clientWs, { error: 'Server Gemini API key is not configured for Live API.' });
      clientWs.close();
      return;
    }

    const reqUrl = new URL(req.url || '/ws/live-voice', 'http://localhost');
    const requestedVoice = reqUrl.searchParams.get('voice') || 'Charon';
    const voiceName = ALLOWED_DEEP_VOICES.has(requestedVoice) ? requestedVoice : 'Charon';
    const initialContext = reqUrl.searchParams.get('context') || '';

    let session: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    try {
      session = await liveAi.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName } },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction:
            `You are the Fizain Metadata Live AI Guide speaking with a calm, deep, reassuring studio voice. ` +
            `Explain clearly how the app analyzes media frames, removes AI signatures, embeds 5-star EXIF metadata, ` +
            `auto-retries until every file finishes, and builds stock CSVs in one folder. Keep spoken replies concise and helpful.` +
            (initialContext ? `\nLive workspace status: ${initialContext.slice(0, 800)}` : ''),
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              safeWsSend(clientWs, { inputTranscript: content.inputTranscription.text });
            }
            if (content?.outputTranscription?.text) {
              safeWsSend(clientWs, { outputTranscript: content.outputTranscription.text });
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                safeWsSend(clientWs, { audio: part.inlineData.data });
              }
            }
            if (content?.interrupted) {
              safeWsSend(clientWs, { interrupted: true });
            }
            if (content?.turnComplete) {
              safeWsSend(clientWs, { turnComplete: true });
            }
          },
          onerror: (err: unknown) => {
            const msg = err instanceof Error ? err.message : 'Live voice session error';
            safeWsSend(clientWs, { error: msg });
          },
          onclose: () => {
            safeWsSend(clientWs, { closed: true });
          },
        },
      });
      safeWsSend(clientWs, { ready: true, voiceName });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      safeWsSend(clientWs, { error: msg.slice(0, 240) });
      clientWs.close();
      return;
    }

    clientWs.on('message', (raw) => {
      if (!session) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          audio?: string;
          text?: string;
          context?: string;
        };
        if (msg.audio) {
          session.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
        }
        if (msg.text) {
          session.sendRealtimeInput({ text: msg.text });
        }
        if (msg.context) {
          session.sendContextUpdate({
            systemInstruction:
              `You are the Fizain Metadata Live AI Guide speaking with a calm, deep, reassuring studio voice. ` +
              `Live workspace status: ${msg.context.slice(0, 800)}`,
          });
        }
      } catch {
        // ignore malformed frames
      }
    });

    clientWs.on('close', () => {
      try {
        session?.close();
      } catch {
        // ignore close errors
      }
      session = null;
    });
  });

  transcribeLiveWss.on('connection', async (clientWs) => {
    if (!liveAi) {
      safeWsSend(clientWs, { error: 'Server Gemini API key is not configured for Live Transcription.' });
      clientWs.close();
      return;
    }

    let session: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    try {
      session = await liveAi.live.connect({
        model: 'gemini-3.5-transcribe-live',
        config: {
          responseModalities: [Modality.TEXT],
          inputAudioTranscription: {
            languageCodes: [],
          },
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (content?.interimInputTranscription?.text) {
              safeWsSend(clientWs, {
                interimTranscript: content.interimInputTranscription.text,
              });
            }
            if (content?.inputTranscription?.text) {
              safeWsSend(clientWs, {
                transcript: content.inputTranscription.text,
              });
            }
          },
          onerror: (err: unknown) => {
            const msg = err instanceof Error ? err.message : 'Live transcription error';
            safeWsSend(clientWs, { error: msg });
          },
          onclose: () => {
            safeWsSend(clientWs, { closed: true });
          },
        },
      });
      safeWsSend(clientWs, { ready: true });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      safeWsSend(clientWs, { error: msg.slice(0, 240) });
      clientWs.close();
      return;
    }

    clientWs.on('message', (raw) => {
      if (!session) return;
      try {
        const msg = JSON.parse(raw.toString()) as { audio?: string };
        if (msg.audio) {
          session.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
        }
      } catch {
        // ignore malformed frames
      }
    });

    clientWs.on('close', () => {
      try {
        session?.close();
      } catch {
        // ignore close errors
      }
      session = null;
    });
  });

  httpServer.on('upgrade', (request, socket, head) => {
    const pathname = new URL(request.url || '/', 'http://localhost').pathname;
    if (pathname === '/ws/live-voice') {
      liveVoiceWss.handleUpgrade(request, socket, head, (ws) => {
        liveVoiceWss.emit('connection', ws, request);
      });
    } else if (pathname === '/ws/transcribe-live') {
      transcribeLiveWss.handleUpgrade(request, socket, head, (ws) => {
        transcribeLiveWss.emit('connection', ws, request);
      });
    }
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
