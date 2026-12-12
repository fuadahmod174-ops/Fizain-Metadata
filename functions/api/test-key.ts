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
      headers: { 'Content-Type': 'application/json', ...UA_HEADER },
      body: JSON.stringify({
        contents: [{ parts: [{ text: 'Reply with OK' }] }],
      }),
    });

    if (res.ok) {
      return Response.json({ ok: true, model });
    }

    lastStatus = res.status;
    const raw = await res.text().catch(() => '');
    lastError = extractErrorMessage(raw, res.statusText || `HTTP ${res.status}`);

    if (res.status === 429) {
      return Response.json({ ok: true, model, rateLimited: true });
    }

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

    // OpenRouter dedicated key verification endpoint (avoids false failures when a specific :free slug is busy)
    if (providerId === 'openrouter') {
      const keyCheck = await fetch('https://openrouter.ai/api/v1/auth/key', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${trimmedKey}`,
          ...UA_HEADER,
        },
      });
      if (!keyCheck.ok) {
        const raw = await keyCheck.text().catch(() => '');
        return Response.json(
          { ok: false, error: extractErrorMessage(raw, 'Invalid OpenRouter API key') },
          { status: keyCheck.status }
        );
      }
      return Response.json({ ok: true, model: modelId || 'openrouter/free' });
    }

    // Hugging Face dedicated token verification endpoint
    if (providerId === 'huggingface') {
      const whoami = await fetch('https://huggingface.co/api/whoami-v2', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${trimmedKey}`,
          ...UA_HEADER,
        },
      });
      if (!whoami.ok) {
        const raw = await whoami.text().catch(() => '');
        return Response.json(
          { ok: false, error: extractErrorMessage(raw, 'Invalid Hugging Face token') },
          { status: whoami.status }
        );
      }
      return Response.json({
        ok: true,
        model: resolveUpstreamModelName('huggingface', modelId),
      });
    }

    // GitHub Models verification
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
      });

      if (ghRes.ok || ghRes.status === 429) {
        return Response.json({ ok: true, model: ghModel });
      }

      const raw = await ghRes.text().catch(() => '');
      const errMsg = extractErrorMessage(raw, ghRes.statusText);
      const hint =
        ghRes.status === 401 || ghRes.status === 403
          ? ' (Ensure your GitHub PAT has "Models: Read-only" permission)'
          : '';
      return Response.json({ ok: false, error: `${errMsg}${hint}` }, { status: ghRes.status });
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

    const resolvedModelName = resolveUpstreamModelName(
      String(providerId),
      modelId,
      customModelName
    );

    // Step 1: Verify key against auth-gated /models endpoint where supported
    const modelsEndpoint = PROVIDER_MODELS_LIST_ENDPOINTS[String(providerId)];
    if (modelsEndpoint) {
      const mRes = await fetch(modelsEndpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${trimmedKey}`,
          ...UA_HEADER,
        },
      });
      if (mRes.status === 401 || mRes.status === 403) {
        const raw = await mRes.text().catch(() => '');
        return Response.json(
          { ok: false, error: extractErrorMessage(raw, `Invalid ${providerId} API key`) },
          { status: mRes.status }
        );
      }
      if (mRes.ok) {
        return Response.json({ ok: true, model: resolvedModelName });
      }
    }

    // Step 2: Direct chat completion verification (for custom or providers without /models)
    const upstream = await fetch(endpoint, {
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
    });

    if (upstream.ok || upstream.status === 429) {
      return Response.json({ ok: true, model: resolvedModelName });
    }

    const txt = await upstream.text().catch(() => '');
    return Response.json(
      { ok: false, error: extractErrorMessage(txt, upstream.statusText) },
      { status: upstream.status }
    );
  } catch (err: unknown) {
    return Response.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
};
