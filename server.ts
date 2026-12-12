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

app.use(express.json({ limit: '10mb' }));

const PROVIDER_ENDPOINTS: Record<string, string> = {
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  mistral: 'https://api.mistral.ai/v1/chat/completions',
  github: 'https://models.inference.ai.azure.com/chat/completions',
  sambanova: 'https://api.sambanova.ai/v1/chat/completions',
  nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
  together: 'https://api.together.xyz/v1/chat/completions',
  huggingface: 'https://router.huggingface.co/v1/chat/completions',
  fireworks: 'https://api.fireworks.ai/inference/v1/chat/completions',
  openai: 'https://api.openai.com/v1/chat/completions',
};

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
}

function normalizeMetadata(raw: unknown, isVectorTarget: boolean): ExtractedPayload {
  const obj = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;

  const rawTitle = typeof obj.title === 'string' ? obj.title.trim() : '';
  const rawDesc = typeof obj.description === 'string' ? obj.description.trim() : '';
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
  ).slice(0, 48);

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

  if (!title || dedupedTags.length < 3) {
    throw new Error('Incomplete metadata returned by model');
  }

  return {
    title,
    description,
    tags: dedupedTags,
    contentType,
    category,
  };
}

function extractJsonFromText(text: string): unknown {
  const cleaned = text.trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) {
      return JSON.parse(fenced[1].trim());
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
    } = req.body ?? {};

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({ error: 'Missing image payload', retryable: false });
    }

    const isVectorTarget = ['eps', 'ai', 'svg', 'pdf'].includes(String(targetFormat || 'original'));
    const userPrompt = `File: "${String(filename || 'image.jpg')}". ${
      isVectorTarget
        ? 'The contributor is exporting this asset as a vector file (EPS/AI/SVG). Include vector/illustration keywords where accurate.'
        : ''
    } Extract commercial stock title, description, 35+ tags, contentType, and category as JSON.`;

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

      const resolvedModel =
        modelId === 'gemini-4-hydrogen' || modelId === 'gemini-3.5-flash-lite'
          ? modelId
          : 'gemini-3.5-flash-lite';

      const response = await ai.models.generateContent({
        model: resolvedModel,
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
            },
            required: ['title', 'description', 'tags', 'contentType', 'category'],
          },
        },
      });

      const text = response.text ?? '';
      const parsed = extractJsonFromText(text);
      const normalized = normalizeMetadata(parsed, isVectorTarget);
      return res.json({ metadata: normalized, modelUsed: resolvedModel });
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

    let resolvedModelName = String(modelId || '');
    if (providerId === 'openai' && modelId === 'openai-gpt-4o-mini') {
      resolvedModelName = 'gpt-4o-mini';
    } else if (providerId === 'custom' && customModelName) {
      resolvedModelName = String(customModelName).trim();
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${trimmedKey}`,
    };

    if (providerId === 'openrouter') {
      headers['HTTP-Referer'] = process.env.APP_URL || 'https://fizainmetadata.pages.dev';
      headers['X-Title'] = 'Fizain Metadata';
    }

    const safeMime = typeof mimeType === 'string' && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
    const upstreamRes = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: resolvedModelName,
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
        max_tokens: 700,
        temperature: 0.2,
      }),
      signal: AbortSignal.timeout(25000),
    });

    if (!upstreamRes.ok) {
      const errText = await upstreamRes.text().catch(() => '');
      const status = upstreamRes.status;
      const isQuotaOrRate = status === 429 || status === 402 || /quota|rate|limit|exhausted|credit/i.test(errText);
      const isAuthErr = status === 401 || status === 403;
      return res.status(status).json({
        error: `Provider ${providerId} (${status}): ${errText.slice(0, 180) || upstreamRes.statusText}`,
        retryable: status >= 500 || status === 429 || status === 408,
        rateLimited: isQuotaOrRate,
        authError: isAuthErr,
      });
    }

    const data = (await upstreamRes.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data?.choices?.[0]?.message?.content ?? '';
    if (!content) {
      return res.status(502).json({ error: 'Empty response from AI provider', retryable: true });
    }

    const parsed = extractJsonFromText(content);
    const normalized = normalizeMetadata(parsed, isVectorTarget);
    return res.json({ metadata: normalized, modelUsed: resolvedModelName });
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
      const resolvedModel =
        modelId === 'gemini-4-hydrogen' || modelId === 'gemini-3.5-flash-lite'
          ? modelId
          : 'gemini-3.5-flash-lite';
      const r = await ai.models.generateContent({
        model: resolvedModel,
        contents: 'Reply with OK',
      });
      return res.json({ ok: Boolean(r.text), model: resolvedModel });
    }

    const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!trimmedKey) {
      return res.status(400).json({ ok: false, error: 'Missing API key' });
    }
    let endpoint = PROVIDER_ENDPOINTS[String(providerId)];
    if (providerId === 'custom' && customBaseUrl) {
      const cleanBase = String(customBaseUrl).trim().replace(/\/+$/, '');
      endpoint = cleanBase.endsWith('/chat/completions') ? cleanBase : `${cleanBase}/chat/completions`;
    }
    if (!endpoint) {
      return res.status(400).json({ ok: false, error: 'Unsupported provider' });
    }

    let resolvedModelName = String(modelId || '');
    if (providerId === 'openai' && modelId === 'openai-gpt-4o-mini') {
      resolvedModelName = 'gpt-4o-mini';
    } else if (providerId === 'custom' && customModelName) {
      resolvedModelName = String(customModelName).trim();
    }

    const r = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${trimmedKey}`,
      },
      body: JSON.stringify({
        model: resolvedModelName,
        messages: [{ role: 'user', content: 'Reply with OK' }],
        max_tokens: 10,
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      return res.status(r.status).json({ ok: false, error: txt.slice(0, 180) || r.statusText });
    }
    return res.json({ ok: true, model: resolvedModelName });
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
