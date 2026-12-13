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

function resolveUpstreamModelName(providerId: string, modelId?: string, customModelName?: string): string {
  const id = String(modelId || '');
  if (providerId === 'groq' && (id === 'meta-llama/llama-4-scout-17b-16e-instruct' || id === 'meta-llama/llama-4-maverick-17b-128e-instruct')) {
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

function getCandidateModels(providerId: string, resolvedModelName: string): string[] {
  if (providerId === 'openai') {
    return Array.from(new Set([resolvedModelName, 'gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o']));
  }
  if (providerId === 'openrouter') {
    if (resolvedModelName === 'openrouter/free') {
      return [
        'google/gemma-4-26b-a4b-it:free',
        'google/gemma-4-31b-it:free',
        'nvidia/nemotron-3.5-super-vl:free',
        'meta/muse-ember-1.1:free',
        'openrouter/free',
      ];
    }
    return Array.from(
      new Set([
        resolvedModelName,
        'google/gemma-4-26b-a4b-it:free',
        'google/gemma-4-31b-it:free',
        'nvidia/nemotron-3.5-super-vl:free',
        'meta/muse-ember-1.1:free',
      ])
    );
  }
  if (providerId === 'mistral') {
    return Array.from(
      new Set([
        resolvedModelName,
        'pixtral-12b-latest',
        'mistral-small-latest',
        'mistral-medium-latest',
        'pixtral-12b-2409',
      ])
    );
  }
  if (providerId === 'groq') {
    return Array.from(
      new Set([
        resolvedModelName,
        'qwen/qwen3.8-27b',
        'meta-models/muse-spark-open',
      ])
    );
  }
  if (providerId === 'nvidia') {
    return Array.from(
      new Set([
        resolvedModelName,
        'google/gemma-3-12b-it',
        'google/gemma-3-4b-it',
        'nvidia/nemotron-3.5-super-vl-120b-a12b',
      ])
    );
  }
  if (providerId === 'huggingface') {
    return Array.from(
      new Set([
        resolvedModelName,
        'Qwen/Qwen3.5-9B',
        'google/gemma-4-26B-A4B-it',
        'google/gemma-4-31B-it',
        'Qwen/Qwen3-VL-8B-Instruct',
        'google/gemma-3-27b-it',
      ])
    );
  }
  if (providerId === 'fireworks') {
    return Array.from(
      new Set([
        resolvedModelName,
        'accounts/fireworks/models/qwen3-vl-235b-a22b-instruct',
        'accounts/fireworks/models/qwen3-vl-32b-instruct',
        'accounts/fireworks/models/qwen2p5-vl-32b-instruct',
        'accounts/fireworks/models/qwen3-vl-8b-instruct',
      ])
    );
  }
  return [resolvedModelName];
}

function extractErrorMessage(rawText: string, fallbackStatus: string): string {
  try {
    const parsed = JSON.parse(rawText) as {
      error?: { message?: string; code?: string } | string;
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
  return rawText.slice(0, 220) || fallbackStatus;
}

function isPermanentQuotaError(status: number, errMsg: string): boolean {
  if (status === 402) return true;
  return /insufficient_quota|exceeded your current quota|check your plan and billing|billing_hard_limit|credit balance|out of credits|payment required|spend limit|account.*deactivated/i.test(
    errMsg
  );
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
      signal: AbortSignal.timeout(15000),
    });

    if (res.ok) {
      return Response.json({ ok: true, model });
    }

    lastStatus = res.status;
    const raw = await res.text().catch(() => '');
    lastError = extractErrorMessage(raw, res.statusText || `HTTP ${res.status}`);

    const isInvalidKey =
      res.status === 401 ||
      (res.status === 403 && /API_KEY_INVALID|PERMISSION_DENIED/i.test(lastError));
    if (isInvalidKey) {
      break;
    }
    // For 404 or 429 (e.g. limit: 0 on preview model), try the next Gemini fallback model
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
        modelId === 'gemini-4-hydrogen' ||
        modelId === 'gemini-3.5-flash-lite' ||
        modelId === 'gemini-2.5-flash'
          ? modelId
          : 'gemini-3.5-flash-lite';

      return await testGeminiKey(effectiveKey, resolvedModel);
    }

    const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!trimmedKey) {
      return Response.json({ ok: false, error: 'Missing API key' }, { status: 400 });
    }

    // OpenRouter dedicated key check first (fast fail on bad keys)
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
        return Response.json(
          { ok: false, error: extractErrorMessage(raw, 'Invalid OpenRouter API key') },
          { status: keyCheck.status }
        );
      }
    }

    // Hugging Face token verification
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
        return Response.json(
          { ok: false, error: extractErrorMessage(raw, 'Invalid Hugging Face token') },
          { status: whoami.status }
        );
      }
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
    let candidates = getCandidateModels(String(providerId), resolvedModelName);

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

    // For Groq, discover live multimodal models from the user's account as fallback
    if (providerId === 'groq') {
      try {
        const mRes = await fetch('https://api.groq.com/openai/v1/models', {
          method: 'GET',
          headers: { Authorization: `Bearer ${trimmedKey}`, ...UA_HEADER },
          signal: AbortSignal.timeout(8000),
        });
        if (mRes.status === 401 || mRes.status === 403) {
          const raw = await mRes.text().catch(() => '');
          return Response.json(
            { ok: false, error: extractErrorMessage(raw, 'Invalid Groq API key') },
            { status: mRes.status }
          );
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
        // continue with static candidates
      }
    }

    let lastStatus = 500;
    let lastError = 'Connection test failed';

    // Run an actual tiny completion check so billing/quota/privacy errors are caught immediately
    for (const candidate of candidates) {
      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: candidate,
          messages: [{ role: 'user', content: 'Reply with OK' }],
          max_tokens: 5,
        }),
        signal: AbortSignal.timeout(15000),
      });

      const txt = await upstream.text().catch(() => '');
      if (upstream.ok) {
        try {
          const parsed = JSON.parse(txt) as { choices?: unknown[] };
          if (Array.isArray(parsed?.choices)) {
            return Response.json({ ok: true, model: candidate });
          }
        } catch {
          // Non-JSON 200 OK (e.g. text/plain "OK") is not a valid completion response
        }
        lastStatus = 502;
        lastError = `Provider returned an invalid non-JSON response (${txt.slice(0, 60) || 'empty'})`;
        break;
      }

      lastStatus = upstream.status;
      lastError = extractErrorMessage(txt, upstream.statusText || `HTTP ${upstream.status}`);

      if (providerId === 'openrouter' && /data policy|Free model publication/i.test(lastError)) {
        lastError =
          'OpenRouter privacy setting blocks free models: enable "Free model publication" in openrouter.ai/settings/privacy.';
        break;
      }
      if (isPermanentQuotaError(lastStatus, lastError) || lastStatus === 401) {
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

    return Response.json({ ok: false, error: lastError }, { status: lastStatus });
  } catch (err: unknown) {
    return Response.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
};
