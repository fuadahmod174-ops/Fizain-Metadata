interface CfContext {
  request: Request;
  env: Record<string, string | undefined>;
}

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
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.0-flash',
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

const SYSTEM_PROMPT = `You are an experienced human microstock contributor writing natural, buyer-ready SEO metadata for Adobe Stock, Shutterstock, iStock, Getty Images, Freepik / Magnific, Vecteezy, Dreamstime, MiriCanvas, Canva, 123RF, Depositphotos, Alamy, Pngtree, Pikbest, Pond5, Envato, and Bigstock.
Analyze the provided image and return strictly valid JSON with:
- "title": Natural, plain-spoken commercial stock title written by a human (40 to 95 characters, clear subject phrase, no commas, semicolons, quotes, hashtags, brand names/trademarks, and NEVER mention AI, "AI generated", "generative", or AI generator names).
- "description": Humanized, factual description written like a real photographer or designer (1 to 2 short natural sentences, 80 to 190 characters). State clearly what is visible: main subject, action/pose, setting, lighting, color palette, and framing. STRICTLY AVOID robotic AI clichés such as "A stunning", "This image captures", "This photo shows", "depicting", "showcasing", "meticulously crafted", "vibrant and captivating", "seamlessly", "exuding", "breathtaking", "rich tapestry", "evokes a sense of", or "perfect for". NEVER mention AI, generation tools, brand names, or stock site names.
- "tags": Array of 30 to 45 highly relevant, single or two-word lowercase commercial stock keywords ordered by importance from most specific to broader concepts (no duplicates, no hashtags; STRICTLY EXCLUDE trademarked brands, competitor stock sites like Shutterstock/Adobe/Getty/iStock/Freepik/Vecteezy/Dreamstime/MiriCanvas/Canva/123RF/Depositphotos/Alamy/Pngtree/Pikbest/Pond5/Envato/Bigstock, file formats like jpg/png/eps/svg/psd/pdf, camera brands/specs like Canon/Nikon/Sony/50mm/DSLR, promotional spam like free/royalty free/stock photo/download/watermark/best/high resolution/4k/8k, explicit/unsafe terms, and AI tool names).
- "contentType": Accurate image type — exactly one of "Photo", "Illustration", "Vector", or "3D Render". Use "Photo" only for real photographs; use "Illustration", "Vector", or "3D Render" for artwork, drawings, icons, flat graphics, and rendered scenes.
- "category": Best primary stock category from ["Abstract", "Animals", "Architecture", "Business", "Education", "Food & Drink", "Health", "Holidays", "Industrial", "Lifestyle", "Nature", "People", "Science", "Sports", "Technology", "Transport", "Travel", "Backgrounds"].
- "category2": Best distinct secondary stock category from the same list (must be different from "category").

Return ONLY raw JSON without markdown fences.`;

const VIDEO_SYSTEM_PROMPT = `You are an experienced human microstock videographer writing natural, buyer-ready SEO metadata for Adobe Stock, Shutterstock, iStock, Getty Images, Pond5, Freepik / Magnific, Vecteezy, Dreamstime, MiriCanvas, Canva, 123RF, Depositphotos, Alamy, Pngtree, Pikbest, Envato, and Bigstock.
The provided image is a horizontal storyboard showing sequential keyframes (start, middle, end) from a single stock video clip.
Analyze the subject, action, motion, camera angle/movement, lighting, and setting across the frames and return strictly valid JSON with:
- "title": Natural, plain-spoken stock footage title written by a human (40 to 95 characters, describing the action/motion and subject, no commas, semicolons, quotes, hashtags, brand names/trademarks, and NEVER mention AI, "AI generated", or AI video tool names).
- "description": Humanized, factual footage description written like a real cinematographer (1 to 2 short natural sentences, 80 to 190 characters, stating action, camera framing/movement, and scene). STRICTLY AVOID robotic AI clichés such as "A stunning", "This video captures", "showcasing", "depicting", "meticulously crafted", "seamlessly", "breathtaking", "vibrant and captivating", or "perfect for". NEVER mention AI, generation tools, brand names, or stock site names.
- "tags": Array of 30 to 45 highly relevant, single or two-word lowercase commercial stock video keywords ordered by importance (include visible motion or cinematography terms like slow motion, aerial, timelapse, tracking shot, loop, background, footage where accurate; no duplicates, no hashtags; STRICTLY EXCLUDE trademarked brands, competitor stock sites like Shutterstock/Adobe/Getty/iStock/Freepik/Vecteezy/Dreamstime/MiriCanvas/Canva/123RF/Depositphotos/Alamy/Pngtree/Pikbest/Pond5/Envato/Bigstock, file formats like mp4/mov/avi/mkv, camera brands/specs like Canon/Nikon/Sony/DJI/GoPro, promotional spam like free/royalty free/stock footage/download/watermark/best, explicit/unsafe terms, and AI tool names).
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
    const found = validTypes.find(
      (v) => v.toLowerCase() === obj.contentType?.toString().toLowerCase()
    );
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
  const category =
    typeof obj.category === 'string' && obj.category.trim() ? obj.category.trim() : 'Backgrounds';
  const rawCategory2 = typeof obj.category2 === 'string' ? obj.category2.trim() : '';
  const category2 =
    rawCategory2 && rawCategory2.toLowerCase() !== category.toLowerCase() ? rawCategory2 : undefined;

  if (!title || dedupedTags.length < 3) {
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
        // continue to brace scan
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

export const onRequestPost = async (context: CfContext): Promise<Response> => {
  try {
    const body = (await context.request.json().catch(() => ({}))) as {
      providerId?: string;
      modelId?: string;
      apiKey?: string;
      customBaseUrl?: string;
      customModelName?: string;
      imageBase64?: string;
      mimeType?: string;
      filename?: string;
      targetFormat?: string;
      mediaType?: 'image' | 'video';
      videoDurationSec?: number;
      videoDimensions?: string;
    };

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
    } = body;

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return Response.json({ error: 'Missing image payload', retryable: false }, { status: 400 });
    }

    const isVideoMedia = mediaType === 'video';
    const isVectorTarget = !isVideoMedia && ['eps', 'ai', 'svg', 'pdf'].includes(String(targetFormat || 'original'));
    const isPsdTarget = !isVideoMedia && String(targetFormat || 'original') === 'psd';
    const activeSystemPrompt = isVideoMedia ? VIDEO_SYSTEM_PROMPT : SYSTEM_PROMPT;
    const safeMime =
      typeof mimeType === 'string' && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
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
      ? `Video reference: "${safeFilenameHint}". ${videoNotes.join(' ')} Extract commercial stock footage title, description, 35+ tags, contentType, and category as JSON without mentioning AI.`
      : `Asset reference: "${safeFilenameHint}". ${
          isVectorTarget
            ? 'The contributor is exporting this asset as a vector file (EPS/AI/SVG/PDF). Include vector/illustration keywords where accurate.'
            : isPsdTarget
              ? 'The contributor is exporting this asset as a layered Photoshop PSD file/mockup. Include psd/template/mockup keywords where accurate.'
              : ''
        } Extract commercial stock title, description, 35+ tags, contentType, and category as JSON without mentioning AI.`;

    if (providerId === 'gemini') {
      const effectiveKey =
        typeof apiKey === 'string' && apiKey.trim().length > 0
          ? apiKey.trim()
          : context.env?.GEMINI_API_KEY?.trim() || '';

      if (!effectiveKey) {
        return Response.json(
          { error: 'No Gemini API key provided', retryable: false },
          { status: 400 }
        );
      }

      const preferred =
        modelId === 'gemini-4-hydrogen' ||
        modelId === 'gemini-3.5-flash-lite' ||
        modelId === 'gemini-2.5-flash'
          ? modelId
          : 'gemini-3.5-flash-lite';
      const candidates = Array.from(new Set([preferred, ...GEMINI_FALLBACK_MODELS]));

      let lastStatus = 500;
      let lastError = 'Gemini API request failed';
      let lastRetryAfterMs: number | undefined;

      for (const candidateModel of candidates) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          candidateModel
        )}:generateContent?key=${encodeURIComponent(effectiveKey)}`;

        const upstream = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...UA_HEADER },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: activeSystemPrompt }] },
            contents: [
              {
                parts: [
                  {
                    inlineData: {
                      mimeType: safeMime,
                      data: imageBase64,
                    },
                  },
                  { text: userPrompt },
                ],
              },
            ],
            generationConfig: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: 'OBJECT',
                properties: {
                  title: { type: 'STRING' },
                  description: { type: 'STRING' },
                  tags: { type: 'ARRAY', items: { type: 'STRING' } },
                  contentType: { type: 'STRING' },
                  category: { type: 'STRING' },
                  category2: { type: 'STRING' },
                },
                required: ['title', 'description', 'tags', 'contentType', 'category'],
              },
            },
          }),
          signal: AbortSignal.timeout(30000),
        });

        if (upstream.ok) {
          const data = (await upstream.json()) as {
            candidates?: Array<{
              content?: { parts?: Array<{ text?: string }> };
            }>;
          };
          const text = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
          const parsed = extractJsonFromText(text);
          const normalized = normalizeMetadata(parsed, isVectorTarget, isVideoMedia);
          return Response.json({ metadata: normalized, modelUsed: candidateModel });
        }

        lastStatus = upstream.status;
        lastRetryAfterMs = parseRetryAfterMs(upstream.headers);
        const errBody = (await upstream.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        lastError = errBody?.error?.message || upstream.statusText || `HTTP ${upstream.status}`;

        const isInvalidKey =
          upstream.status === 401 ||
          (upstream.status === 403 && /API_KEY_INVALID|PERMISSION_DENIED/i.test(lastError));
        if (isInvalidKey) {
          break;
        }
        // On 404 or 429 (e.g. model-specific quota limit: 0), try the next Gemini fallback model
        if (upstream.status !== 404 && upstream.status !== 429 && upstream.status < 500) {
          break;
        }
      }

      const quotaExhausted = /billing|spending cap|insufficient_quota|credit balance|out of credits/i.test(
        lastError
      );
      const rateLimited =
        !quotaExhausted &&
        (lastStatus === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(lastError));
      const authError =
        lastStatus === 401 ||
        lastStatus === 403 ||
        /API_KEY_INVALID|PERMISSION_DENIED/i.test(lastError);

      return Response.json(
        {
          error: lastError.slice(0, 240),
          retryable: !authError && !quotaExhausted,
          rateLimited,
          quotaExhausted,
          authError,
          retryAfterMs: lastRetryAfterMs,
        },
        { status: lastStatus }
      );
    }

    // OpenAI-compatible vision providers
    const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!trimmedKey) {
      return Response.json(
        { error: `Missing API key for ${providerId}`, retryable: false },
        { status: 400 }
      );
    }

    let endpoint = PROVIDER_ENDPOINTS[String(providerId)];
    if (providerId === 'custom') {
      if (!customBaseUrl || typeof customBaseUrl !== 'string') {
        return Response.json(
          { error: 'Custom endpoint URL is required', retryable: false },
          { status: 400 }
        );
      }
      const cleanBase = customBaseUrl.trim().replace(/\/+$/, '');
      endpoint = cleanBase.endsWith('/chat/completions')
        ? cleanBase
        : `${cleanBase}/chat/completions`;
    }

    if (!endpoint) {
      return Response.json(
        { error: `Unsupported provider: ${providerId}`, retryable: false },
        { status: 400 }
      );
    }

    let resolvedModelName = String(modelId || '');
    if (
      providerId === 'groq' &&
      (modelId === 'meta-llama/llama-4-scout-17b-16e-instruct' ||
        modelId === 'meta-llama/llama-4-maverick-17b-128e-instruct')
    ) {
      resolvedModelName = 'qwen/qwen3.8-27b';
    } else if (providerId === 'openai' && modelId === 'openai-gpt-4o-mini') {
      resolvedModelName = 'gpt-4o-mini';
    } else if (providerId === 'github' && modelId === 'gpt-4o-mini') {
      resolvedModelName = 'openai/gpt-4o-mini';
    } else if (providerId === 'together' && modelId === 'Qwen/Qwen3.5-9B-together') {
      resolvedModelName = 'Qwen/Qwen3.5-9B';
    } else if (providerId === 'nvidia' && modelId === 'meta/llama-3.2-11b-vision-instruct') {
      resolvedModelName = 'google/gemma-3-12b-it';
    } else if (providerId === 'sambanova' && modelId === 'Llama-3.2-11B-Vision-Instruct') {
      resolvedModelName = 'gemma-4-31B-it';
    } else if (providerId === 'huggingface' && modelId === 'Qwen/Qwen2.5-VL-7B-Instruct') {
      resolvedModelName = 'Qwen/Qwen3.5-9B';
    } else if (
      providerId === 'fireworks' &&
      modelId === 'accounts/fireworks/models/llama-v3p2-11b-vision-instruct'
    ) {
      resolvedModelName = 'accounts/fireworks/models/qwen3-vl-30b-a3b-instruct';
    } else if (providerId === 'custom' && customModelName) {
      resolvedModelName = String(customModelName).trim();
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${trimmedKey}`,
      ...UA_HEADER,
    };

    if (providerId === 'openrouter') {
      headers['HTTP-Referer'] = 'https://fizainmetadata.pages.dev';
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

    const supportsJsonMode = ['openai', 'groq', 'mistral', 'github', 'openrouter'].includes(
      String(providerId)
    );

    const buildChatBody = (
      candidate: string,
      includeOptionalFlags: boolean,
      mergeSystemIntoUser = false
    ) => {
      const imageUrlObj: { url: string; detail?: 'low' } = {
        url: `data:${safeMime};base64,${imageBase64}`,
      };
      if (providerId === 'openai') {
        imageUrlObj.detail = 'low';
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
        max_tokens: 2600,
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
        signal: AbortSignal.timeout(30000),
      });

      if (!upstreamRes.ok && upstreamRes.status === 400) {
        const firstErr = await upstreamRes.text().catch(() => '');
        const mergeSys = /system/i.test(firstErr);
        upstreamRes = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(buildChatBody(candidate, false, mergeSys)),
          signal: AbortSignal.timeout(30000),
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

      // If Groq static IDs fail with 404/not-found, dynamically discover live Groq vision models once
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
      return Response.json(
        {
          error: `Provider ${providerId} (${status}): ${
            errText.slice(0, 200) || upstreamRes?.statusText || 'Error'
          }`,
          retryable: !isAuthErr && !isPermanentBillingOrQuota && (status >= 500 || isRateLimited || status === 408),
          rateLimited: isRateLimited,
          quotaExhausted: isPermanentBillingOrQuota,
          authError: isAuthErr,
          retryAfterMs,
        },
        { status }
      );
    }

    const rawBody = await upstreamRes.text().catch(() => '');
    let data: { choices?: Array<{ message?: { content?: unknown } }> } | null = null;
    try {
      data = JSON.parse(rawBody) as { choices?: Array<{ message?: { content?: unknown } }> };
    } catch {
      return Response.json(
        {
          error: `Unexpected non-JSON response from ${providerId}: ${rawBody.slice(0, 120)}`,
          retryable: true,
        },
        { status: 502 }
      );
    }
    const content = extractMessageText(data?.choices?.[0]?.message?.content);
    if (!content.trim()) {
      return Response.json(
        { error: 'Empty response from AI provider', retryable: true },
        { status: 502 }
      );
    }

    const parsed = extractJsonFromText(content);
    const normalized = normalizeMetadata(parsed, isVectorTarget, isVideoMedia);
    return Response.json({ metadata: normalized, modelUsed: usedModel });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const statusMatch = message.match(/\b(400|401|402|403|404|429|500|502|503)\b/);
    const statusCode = statusMatch ? Number(statusMatch[1]) : 500;
    const rateLimited = statusCode === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(message);
    const authError =
      statusCode === 401 || statusCode === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(message);

    return Response.json(
      {
        error: message.slice(0, 240),
        retryable: !authError,
        rateLimited,
        authError,
      },
      { status: statusCode >= 400 && statusCode < 600 ? statusCode : 500 }
    );
  }
};
