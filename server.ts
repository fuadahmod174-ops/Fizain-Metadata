import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';

dotenv.config();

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

const PROVIDER_MODELS_LIST_ENDPOINTS: Record<string, string> = {
  groq: 'https://api.groq.com/openai/v1/models',
  mistral: 'https://api.mistral.ai/v1/models',
  together: 'https://api.together.xyz/v1/models',
  fireworks: 'https://api.fireworks.ai/inference/v1/models',
  openai: 'https://api.openai.com/v1/models',
};

const GEMINI_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
];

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

const SYSTEM_PROMPT = `You are an expert microstock SEO metadata specialist for Adobe Stock, Shutterstock, iStock, and Freepik.
Analyze the provided image and return strictly valid JSON with:
- "title": Clear, descriptive commercial stock title (50 to 150 characters, no special quotes or brand names).
- "description": Detailed, natural commercial description (1 to 2 sentences, 90 to 200 characters).
- "tags": Array of 30 to 45 highly relevant, single or two-word lowercase commercial stock keywords ordered by importance (no duplicates, no hashtags).
- "contentType": Exactly one of "Photo", "Illustration", "Vector", or "3D Render".
- "category": Best matching stock category from ["Abstract", "Animals", "Architecture", "Business", "Education", "Food & Drink", "Health", "Holidays", "Industrial", "Lifestyle", "Nature", "People", "Science", "Sports", "Technology", "Transport", "Travel", "Backgrounds"].

Return ONLY raw JSON without markdown fences.`;

interface ExtractedPayload {
  title: string;
  description: string;
  tags: string[];
  contentType: 'Photo' | 'Illustration' | 'Vector' | '3D Render';
  category: string;
  prompt?: string;
}

function normalizeMetadata(
  raw: unknown,
  isVectorTarget: boolean,
  isGenerativeAi = false
): ExtractedPayload {
  const obj = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;

  const rawTitle = typeof obj.title === 'string' ? obj.title.trim() : '';
  const rawDesc = typeof obj.description === 'string' ? obj.description.trim() : '';
  const rawPrompt = typeof obj.prompt === 'string' ? obj.prompt.trim() : '';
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
        .map((t) => t.replace(/^#+/, '').replace(/["'\n\r]/g, '').trim())
        .filter((t) => t.length >= 2 && t.length <= 40)
    )
  );

  if (isGenerativeAi) {
    for (const aiTag of ['ai generated', 'generative ai']) {
      if (!dedupedTags.includes(aiTag)) {
        dedupedTags.push(aiTag);
      }
    }
  }

  const finalTags = dedupedTags.slice(0, 48);

  const validTypes = ['Photo', 'Illustration', 'Vector', '3D Render'] as const;
  let contentType: ExtractedPayload['contentType'] = 'Photo';
  if (typeof obj.contentType === 'string') {
    const found = validTypes.find((v) => v.toLowerCase() === obj.contentType?.toString().toLowerCase());
    if (found) contentType = found;
  }
  if (isVectorTarget && contentType === 'Photo') {
    contentType = 'Vector';
  }

  const title = rawTitle.replace(/[\r\n]+/g, ' ').slice(0, 200);
  const description = (rawDesc || rawTitle).replace(/[\r\n]+/g, ' ').slice(0, 300);
  const category = typeof obj.category === 'string' && obj.category.trim() ? obj.category.trim() : 'Backgrounds';
  const prompt = isGenerativeAi
    ? (rawPrompt || description || title).replace(/[\r\n]+/g, ' ').slice(0, 300)
    : undefined;

  if (!title || finalTags.length < 3) {
    throw new Error('Incomplete metadata returned by model');
  }

  return {
    title,
    description,
    tags: finalTags,
    contentType,
    category,
    ...(prompt ? { prompt } : {}),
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
    `User-agent: *\nAllow: /\n\nSitemap: https://fizainmetadata.pages.dev/sitemap.xml\n`
  );
});

app.get('/sitemap.xml', (_req, res) => {
  res.type('application/xml').send(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>https://fizainmetadata.pages.dev/</loc>\n    <lastmod>2026-12-12</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>\n</urlset>\n`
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
      isGenerativeAi,
    } = req.body ?? {};

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({ error: 'Missing image payload', retryable: false });
    }

    const genAiMode = Boolean(isGenerativeAi);
    const isVectorTarget = ['eps', 'ai', 'svg', 'pdf'].includes(String(targetFormat || 'original'));
    const isPsdTarget = String(targetFormat || 'original') === 'psd';
    const userPrompt = `File: "${String(filename || 'image.jpg')}". ${
      isVectorTarget
        ? 'The contributor is exporting this asset as a vector file (EPS/AI/SVG/PDF). Include vector/illustration keywords where accurate.'
        : isPsdTarget
          ? 'The contributor is exporting this asset as a layered Photoshop PSD file/mockup. Include psd/template/mockup keywords where accurate.'
          : ''
    } ${
      genAiMode
        ? 'This is Generative AI content. Do NOT mention real camera models, brand names, or artist names. Include "ai generated" and "generative ai" in tags, and also include a clean "prompt" string (80-220 chars, descriptive text-to-image prompt without --ar/--v parameters) in the JSON.'
        : ''
    } Extract commercial stock title, description, 35+ tags, contentType, and category${genAiMode ? ', plus prompt' : ''} as JSON.`;

    if (providerId === 'gemini') {
      const effectiveKey =
        typeof apiKey === 'string' && apiKey.trim().length > 0 ? apiKey.trim() : process.env.GEMINI_API_KEY;

      if (!effectiveKey) {
        return res.status(400).json({ error: 'No Gemini API key provided', retryable: false });
      }

      const ai = new GoogleGenAI({
        apiKey: effectiveKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const preferred =
        modelId === 'gemini-4-hydrogen' || modelId === 'gemini-3.5-flash-lite'
          ? modelId
          : 'gemini-3.5-flash-lite';
      const candidates = Array.from(new Set([preferred, ...GEMINI_FALLBACK_MODELS]));

      let lastErr: unknown = null;
      for (const candidateModel of candidates) {
        try {
          const response = await ai.models.generateContent({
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
              systemInstruction: SYSTEM_PROMPT,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING, description: 'Commercial stock title (50-150 chars)' },
                  description: { type: Type.STRING, description: 'Detailed commercial stock description' },
                  tags: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: '30 to 45 relevant lowercase stock keywords',
                  },
                  contentType: {
                    type: Type.STRING,
                    description: 'One of Photo, Illustration, Vector, or 3D Render',
                  },
                  category: { type: Type.STRING, description: 'Primary stock category' },
                  ...(genAiMode
                    ? {
                        prompt: {
                          type: Type.STRING,
                          description: 'Clean descriptive text-to-image prompt (80-220 chars)',
                        },
                      }
                    : {}),
                },
                required: ['title', 'description', 'tags', 'contentType', 'category'],
              },
            },
          });

          const text = response.text ?? '';
          const parsed = extractJsonFromText(text);
          const normalized = normalizeMetadata(parsed, isVectorTarget, genAiMode);
          return res.json({ metadata: normalized, modelUsed: candidateModel });
        } catch (geminiErr: unknown) {
          lastErr = geminiErr;
          const msg = geminiErr instanceof Error ? geminiErr.message : String(geminiErr);
          if (!/\b404\b|not found/i.test(msg)) {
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

    const modelCandidates =
      providerId === 'openrouter' && resolvedModelName !== 'openrouter/free'
        ? [resolvedModelName, 'openrouter/free']
        : providerId === 'mistral' && resolvedModelName === 'pixtral-12b-2409'
          ? ['pixtral-12b-2409', 'pixtral-12b-latest', 'mistral-small-latest']
          : providerId === 'groq' &&
              resolvedModelName === 'meta-llama/llama-4-maverick-17b-128e-instruct'
            ? [resolvedModelName, 'meta-llama/llama-4-scout-17b-16e-instruct']
            : providerId === 'nvidia'
              ? Array.from(new Set([resolvedModelName, 'google/gemma-3-12b-it', 'nvidia/nemotron-3.5-super-vl-120b-a12b']))
              : providerId === 'huggingface'
                ? Array.from(new Set([resolvedModelName, 'Qwen/Qwen3.5-9B', 'google/gemma-4-31B-it']))
                : providerId === 'fireworks'
                  ? Array.from(new Set([resolvedModelName, 'accounts/fireworks/models/qwen3-vl-8b-instruct']))
                  : [resolvedModelName];

    const safeMime = typeof mimeType === 'string' && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
    let upstreamRes: Response | null = null;
    let errText = '';
    let usedModel = resolvedModelName;

    for (const candidate of modelCandidates) {
      usedModel = candidate;
      upstreamRes = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: candidate,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            {
              role: 'user',
              content: [
                { type: 'text', text: userPrompt },
                {
                  type: 'image_url',
                  image_url: {
                    url: `data:${safeMime};base64,${imageBase64}`,
                  },
                },
              ],
            },
          ],
          max_tokens: 1200,
          temperature: 0.2,
        }),
        signal: AbortSignal.timeout(30000),
      });

      if (upstreamRes.ok) break;
      errText = await upstreamRes.text().catch(() => '');
      if (upstreamRes.status !== 404 && upstreamRes.status !== 400 && upstreamRes.status !== 410) break;
    }

    if (!upstreamRes || !upstreamRes.ok) {
      const status = upstreamRes?.status || 500;
      const retryAfterMs = upstreamRes ? parseRetryAfterMs(upstreamRes.headers) : undefined;
      const isQuotaOrRate = status === 429 || status === 402 || /quota|rate|limit|exhausted|credit/i.test(errText);
      const isAuthErr = status === 401 || status === 403;
      return res.status(status).json({
        error: `Provider ${providerId} (${status}): ${errText.slice(0, 180) || upstreamRes?.statusText || 'Error'}`,
        retryable: status >= 500 || status === 429 || status === 408,
        rateLimited: isQuotaOrRate,
        authError: isAuthErr,
        retryAfterMs,
      });
    }

    const data = (await upstreamRes.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = extractMessageText(data?.choices?.[0]?.message?.content);
    if (!content.trim()) {
      return res.status(502).json({ error: 'Empty response from AI provider', retryable: true });
    }

    const parsed = extractJsonFromText(content);
    const normalized = normalizeMetadata(parsed, isVectorTarget, genAiMode);
    return res.json({ metadata: normalized, modelUsed: usedModel });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const statusMatch = message.match(/\b(400|401|402|403|404|429|500|502|503)\b/);
    const statusCode = statusMatch ? Number(statusMatch[1]) : 500;
    const rateLimited = statusCode === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(message);
    const authError = statusCode === 401 || statusCode === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(message);

    return res.status(statusCode >= 400 && statusCode < 600 ? statusCode : 500).json({
      error: message.slice(0, 240),
      retryable: !authError,
      rateLimited,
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
        modelId === 'gemini-4-hydrogen' || modelId === 'gemini-3.5-flash-lite'
          ? modelId
          : 'gemini-3.5-flash-lite';
      const candidates = Array.from(new Set([preferred, ...GEMINI_FALLBACK_MODELS]));
      let lastErr = 'Gemini API request failed';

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
          if (/\b429\b|RESOURCE_EXHAUSTED/i.test(msg)) {
            return res.json({ ok: true, model: candidate, rateLimited: true });
          }
          if (!/\b404\b|not found/i.test(msg)) {
            return res.status(401).json({ ok: false, error: msg.slice(0, 200) });
          }
        }
      }
      return res.status(404).json({ ok: false, error: lastErr.slice(0, 200) });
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
      return res.json({ ok: true, model: modelId || 'openrouter/free' });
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
      return res.json({ ok: true, model: resolveUpstreamModelName('huggingface', modelId) });
    }

    if (providerId === 'github') {
      const ghModel = resolveUpstreamModelName('github', modelId) || 'openai/gpt-4o-mini';
      const ghRes = await fetch('https://models.github.ai/inference/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${trimmedKey}`,
          ...UA_HEADER,
        },
        body: JSON.stringify({
          model: ghModel,
          messages: [{ role: 'user', content: 'Reply with OK' }],
          max_tokens: 10,
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (ghRes.ok || ghRes.status === 429) {
        return res.json({ ok: true, model: ghModel });
      }
      const raw = await ghRes.text().catch(() => '');
      const errMsg = extractErrorMessage(raw, ghRes.statusText);
      const hint =
        ghRes.status === 401 || ghRes.status === 403
          ? ' (Ensure your GitHub PAT has "Models: Read-only" permission)'
          : '';
      return res.status(ghRes.status).json({ ok: false, error: `${errMsg}${hint}` });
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

    const modelsEndpoint = PROVIDER_MODELS_LIST_ENDPOINTS[String(providerId)];
    if (modelsEndpoint) {
      const mRes = await fetch(modelsEndpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${trimmedKey}`,
          ...UA_HEADER,
        },
        signal: AbortSignal.timeout(15000),
      });
      if (mRes.status === 401 || mRes.status === 403) {
        const raw = await mRes.text().catch(() => '');
        return res.status(mRes.status).json({
          ok: false,
          error: extractErrorMessage(raw, `Invalid ${providerId} API key`),
        });
      }
      if (mRes.ok) {
        return res.json({ ok: true, model: resolvedModelName });
      }
    }

    const r = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${trimmedKey}`,
        ...UA_HEADER,
      },
      body: JSON.stringify({
        model: resolvedModelName,
        messages: [{ role: 'user', content: 'Reply with OK' }],
        max_tokens: 10,
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (r.ok || r.status === 429) {
      return res.json({ ok: true, model: resolvedModelName });
    }
    const txt = await r.text().catch(() => '');
    return res.status(r.status).json({
      ok: false,
      error: extractErrorMessage(txt, r.statusText),
    });
  } catch (err: unknown) {
    return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
