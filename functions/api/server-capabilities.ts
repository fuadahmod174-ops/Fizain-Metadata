interface CfContext {
  request: Request;
  env: Record<string, string | undefined>;
}

export const onRequestGet = async (context: CfContext): Promise<Response> => {
  const hasServerGeminiKey = Boolean(
    context.env?.GEMINI_API_KEY && context.env.GEMINI_API_KEY.trim().length > 0
  );
  return Response.json({ hasServerGeminiKey });
};
