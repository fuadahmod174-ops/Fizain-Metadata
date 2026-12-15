interface CfContext {
  request: Request;
  env: Record<string, string | undefined>;
}

export async function onRequestPost(context: CfContext): Promise<Response> {
  try {
    const apiKey = context.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return Response.json({ error: 'Server Gemini API key is not configured.' }, { status: 503 });
    }

    const body = (await context.request.json().catch(() => ({}))) as {
      audioBase64?: string;
      mimeType?: string;
      prompt?: string;
    };

    if (!body.audioBase64 || typeof body.audioBase64 !== 'string') {
      return Response.json({ error: 'Missing base64 audio payload.' }, { status: 400 });
    }

    const instruction =
      typeof body.prompt === 'string' && body.prompt.trim()
        ? body.prompt.trim().slice(0, 300)
        : 'Transcribe this audio clearly and accurately. Return only the spoken transcript.';

    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-transcribe:generateContent?key=${encodeURIComponent(
        apiKey
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: typeof body.mimeType === 'string' ? body.mimeType : 'audio/mp3',
                    data: body.audioBase64,
                  },
                },
                { text: instruction },
              ],
            },
          ],
        }),
      }
    );

    const payload = (await upstream.json().catch(() => ({}))) as {
      error?: { message?: string };
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };

    if (!upstream.ok) {
      return Response.json(
        { error: payload.error?.message || `Transcribe upstream error (${upstream.status})` },
        { status: upstream.status }
      );
    }

    const transcript =
      payload.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || '')
        .join('\n')
        .trim() || '';

    return Response.json({ transcript, modelUsed: 'gemini-3.5-transcribe' });
  } catch (err: unknown) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
