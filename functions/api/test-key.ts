interface CfContext {
  request: Request;
  env: Record<string, string | undefined>;
}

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

const GEMINI_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
];

async function testGeminiKey(apiKey: string, requestedModel: string): Promise<Response> {
  const candidates = Array.from(new Set([requestedModel, ...GEMINI_FALLBACK_MODELS]));
  let lastStatus = 500;
  let lastError = 'Gemini API request failed';

  for (const model of candidates) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: 'Reply with OK' }] }],
      }),
    });

    if (res.ok) {
      return Response.json({ ok: true, model });
    }

    lastStatus = res.status;
    const errBody = (await res.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    lastError = errBody?.error?.message || res.statusText || `HTTP ${res.status}`;

    // Only try fallback model names if this model ID was not found (404)
    if (res.status !== 404) {
      break;
    }
  }

  return Response.json({ ok: false, error: lastError }, { status: lastStatus });
}

export const onRequestPost = async (context: CfContext): Promise<Response> => {
  try {
    const body = (await context.request.json().catch(() => ({}))) as {
      providerId?: string;
      modelId?: string;
      apiKey?: string;
      customBaseUrl?: string;
      customModelName?: string;
    };

    const { providerId, modelId, apiKey, customBaseUrl, customModelName } = body;

    if (providerId === 'gemini') {
      const effectiveKey =
        typeof apiKey === 'string' && apiKey.trim().length > 0
          ? apiKey.trim()
          : context.env?.GEMINI_API_KEY?.trim() || '';

      if (!effectiveKey) {
        return Response.json({ ok: false, error: 'Missing Gemini API key' }, { status: 400 });
      }

      const resolvedModel =
        modelId === 'gemini-4-hydrogen' || modelId === 'gemini-3.5-flash-lite'
          ? modelId
          : 'gemini-3.5-flash-lite';

      return await testGeminiKey(effectiveKey, resolvedModel);
    }

    const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!trimmedKey) {
      return Response.json({ ok: false, error: 'Missing API key' }, { status: 400 });
    }

    let endpoint = PROVIDER_ENDPOINTS[String(providerId)];
    if (providerId === 'custom' && customBaseUrl) {
      const cleanBase = String(customBaseUrl).trim().replace(/\/+$/, '');
      endpoint = cleanBase.endsWith('/chat/completions')
        ? cleanBase
        : `${cleanBase}/chat/completions`;
    }

    if (!endpoint) {
      return Response.json({ ok: false, error: 'Unsupported provider' }, { status: 400 });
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
      headers['HTTP-Referer'] = 'https://fizainmetadata.pages.dev';
      headers['X-Title'] = 'Fizain Metadata';
    }

    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: resolvedModelName,
        messages: [{ role: 'user', content: 'Reply with OK' }],
        max_tokens: 10,
      }),
    });

    if (!upstream.ok) {
      const txt = await upstream.text().catch(() => '');
      return Response.json(
        { ok: false, error: txt.slice(0, 200) || upstream.statusText },
        { status: upstream.status }
      );
    }

    return Response.json({ ok: true, model: resolvedModelName });
  } catch (err: unknown) {
    return Response.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
};
