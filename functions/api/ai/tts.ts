interface CfContext {
  request: Request;
  env: Record<string, string | undefined>;
}

const ALLOWED_DEEP_VOICES = new Set(['Charon', 'Fenrir', 'Orus', 'Puck', 'Kore', 'Zephyr']);

export async function onRequestPost(context: CfContext): Promise<Response> {
  try {
    const apiKey = context.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return Response.json(
        { error: 'Server Gemini API key is not configured for voice synthesis.' },
        { status: 503 }
      );
    }

    const body = (await context.request.json().catch(() => ({}))) as {
      text?: string;
      voiceName?: string;
      style?: string;
    };

    const cleanText = typeof body.text === 'string' ? body.text.trim().slice(0, 1200) : '';
    if (!cleanText) {
      return Response.json({ error: 'Missing text to speak.' }, { status: 400 });
    }

    const voiceName = ALLOWED_DEEP_VOICES.has(String(body.voiceName))
      ? String(body.voiceName)
      : 'Charon';
    const style =
      typeof body.style === 'string' && body.style.trim()
        ? body.style.trim().slice(0, 240)
        : 'Deep, calm, authoritative baritone narrator speaking clearly at a steady pace';

    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-lite-tts:generateContent?key=${encodeURIComponent(
        apiKey
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [{ text: `${style ? `[Style: ${style}] ` : ''}${cleanText}` }],
            },
          ],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        }),
      }
    );

    const payload = (await upstream.json().catch(() => ({}))) as {
      error?: { message?: string };
      candidates?: Array<{
        content?: { parts?: Array<{ inlineData?: { data?: string } }> };
      }>;
    };

    if (!upstream.ok) {
      return Response.json(
        { error: payload.error?.message || `TTS upstream error (${upstream.status})` },
        { status: upstream.status }
      );
    }

    const audioBase64 = payload.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!audioBase64) {
      return Response.json({ error: 'Gemini TTS returned no audio data.' }, { status: 502 });
    }

    return Response.json({
      audioBase64,
      mimeType: 'audio/wav',
      voiceName,
    });
  } catch (err: unknown) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
