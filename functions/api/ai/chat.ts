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
      message?: string;
      history?: Array<{ role: 'user' | 'model'; text: string }>;
      model?: string;
      systemInstruction?: string;
      workspaceContext?: string;
    };

    const userText = typeof body.message === 'string' ? body.message.trim() : '';
    if (!userText) {
      return Response.json({ error: 'Message cannot be empty.' }, { status: 400 });
    }

    const selectedModel =
      body.model === 'gemini-3.5-flash-lite' ? 'gemini-3.5-flash-lite' : 'gemini-4-hydrogen';

    const sanitizedHistory = Array.isArray(body.history)
      ? body.history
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
      typeof body.systemInstruction === 'string' && body.systemInstruction.trim()
        ? body.systemInstruction.trim().slice(0, 2000)
        : 'You are the Fizain Metadata AI Specialist. Help stock contributors with SEO titles, keywords, category rules, AI-signature removal, 5-star EXIF embedding, and batch troubleshooting cleanly and concisely.';

    const fullInstruction =
      typeof body.workspaceContext === 'string' && body.workspaceContext.trim()
        ? `${baseInstruction}\n\nCurrent live workspace status:\n${body.workspaceContext.trim().slice(0, 1200)}`
        : baseInstruction;

    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${selectedModel}:generateContent?key=${encodeURIComponent(
        apiKey
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: fullInstruction }] },
          contents: [
            ...sanitizedHistory,
            { role: 'user', parts: [{ text: userText.slice(0, 6000) }] },
          ],
          ...(selectedModel === 'gemini-4-hydrogen'
            ? { generationConfig: { thinkingConfig: { thinkingLevel: 'LOW' } } }
            : {}),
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
        { error: payload.error?.message || `Chat upstream error (${upstream.status})` },
        { status: upstream.status }
      );
    }

    const reply =
      payload.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || '')
        .join('\n')
        .trim() || 'I could not generate a response for that prompt.';

    return Response.json({ reply, modelUsed: selectedModel });
  } catch (err: unknown) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
