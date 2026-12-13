export type ProviderId =
  | 'gemini'
  | 'groq'
  | 'openrouter'
  | 'mistral'
  | 'nvidia'
  | 'huggingface';

export const FREE_PROVIDER_IDS = new Set<string>([
  'gemini',
  'groq',
  'openrouter',
  'mistral',
  'nvidia',
  'huggingface',
]);

export interface AIModelDefinition {
  id: string;
  providerId: ProviderId;
  providerName: string;
  modelName: string;
  badge: string;
  speedNote: string;
  apiKeyUrl: string;
  apiKeyPlaceholder: string;
  keyHint?: string;
  endpoint?: string;
  isDefault?: boolean;
  isFreeTier: true;
}

export interface ConnectedKey {
  id: string;
  providerId: ProviderId;
  modelId: string;
  label: string;
  apiKey: string;
  customBaseUrl?: string;
  customModelName?: string;
  enabled: boolean;
  status: 'ready' | 'cooldown' | 'exhausted' | 'error';
  cooldownUntil?: number;
  requestsSucceeded: number;
  avgLatencyMs?: number;
  lastError?: string;
}

export const AI_MODELS: AIModelDefinition[] = [
  {
    id: 'gemini-3.5-flash-lite',
    providerId: 'gemini',
    providerName: 'Google Gemini',
    modelName: 'Gemini 3.5 Flash Lite',
    badge: 'Default · Fastest Free',
    speedNote: 'Free AI Studio key · no card required',
    apiKeyUrl: 'https://aistudio.google.com/apikey',
    apiKeyPlaceholder: 'AIzaSy...',
    keyHint: '100% Free (no card needed). Create a key in Google AI Studio (starts with AIzaSy).',
    isDefault: true,
    isFreeTier: true,
  },
  {
    id: 'gemini-4-hydrogen',
    providerId: 'gemini',
    providerName: 'Google Gemini',
    modelName: 'Gemini 4 Hydrogen',
    badge: 'Free Tier · High Accuracy',
    speedNote: 'Rich commercial tags & descriptions',
    apiKeyUrl: 'https://aistudio.google.com/apikey',
    apiKeyPlaceholder: 'AIzaSy...',
    keyHint: '100% Free (no card needed). Create a key in Google AI Studio (starts with AIzaSy).',
    isFreeTier: true,
  },
  {
    id: 'gemini-2.5-flash',
    providerId: 'gemini',
    providerName: 'Google Gemini',
    modelName: 'Gemini 2.5 Flash',
    badge: 'Free Tier · Reliable Vision',
    speedNote: 'Stable free-tier multimodal model',
    apiKeyUrl: 'https://aistudio.google.com/apikey',
    apiKeyPlaceholder: 'AIzaSy...',
    keyHint: '100% Free (no card needed). Create a key in Google AI Studio (starts with AIzaSy).',
    isFreeTier: true,
  },
  {
    id: 'openrouter/free',
    providerId: 'openrouter',
    providerName: 'OpenRouter',
    modelName: 'Auto Free Vision Router (openrouter/free)',
    badge: '100% Free Auto-Router',
    speedNote: 'Automatically routes across live free vision models',
    apiKeyUrl: 'https://openrouter.ai/keys',
    apiKeyPlaceholder: 'sk-or-v1-...',
    keyHint:
      '100% Free (no balance needed). Enable "Free model publication" in openrouter.ai/settings/privacy.',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'google/gemma-4-26b-a4b-it:free',
    providerId: 'openrouter',
    providerName: 'OpenRouter',
    modelName: 'Gemma 4 26B Fast Vision (:free)',
    badge: '100% Free Route',
    speedNote: 'Fast MoE multimodal stock tagging',
    apiKeyUrl: 'https://openrouter.ai/keys',
    apiKeyPlaceholder: 'sk-or-v1-...',
    keyHint:
      '100% Free (no balance needed). Enable "Free model publication" in openrouter.ai/settings/privacy.',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'google/gemma-4-31b-it:free',
    providerId: 'openrouter',
    providerName: 'OpenRouter',
    modelName: 'Gemma 4 31B Vision (:free)',
    badge: '100% Free Route',
    speedNote: 'High-accuracy multimodal stock tagging',
    apiKeyUrl: 'https://openrouter.ai/keys',
    apiKeyPlaceholder: 'sk-or-v1-...',
    keyHint:
      '100% Free (no balance needed). Enable "Free model publication" in openrouter.ai/settings/privacy.',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'nvidia/nemotron-3.5-super-vl:free',
    providerId: 'openrouter',
    providerName: 'OpenRouter',
    modelName: 'Nemotron 3.5 VL (:free)',
    badge: '100% Free Route',
    speedNote: 'Strong OCR & commercial subject detection',
    apiKeyUrl: 'https://openrouter.ai/keys',
    apiKeyPlaceholder: 'sk-or-v1-...',
    keyHint:
      '100% Free (no balance needed). Enable "Free model publication" in openrouter.ai/settings/privacy.',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'meta-llama/llama-4-scout-17b-16e-instruct',
    providerId: 'groq',
    providerName: 'Groq LPU',
    modelName: 'Llama 4 Scout 17B Vision',
    badge: 'Free Tier · LPU Speed',
    speedNote: 'Free tier, no credit card needed',
    apiKeyUrl: 'https://console.groq.com/keys',
    apiKeyPlaceholder: 'gsk_...',
    keyHint: '100% Free Tier (no card needed). Create a Groq API key (starts with gsk_).',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'pixtral-12b-latest',
    providerId: 'mistral',
    providerName: 'Mistral AI',
    modelName: 'Pixtral 12B Vision',
    badge: 'Free Experiment Tier',
    speedNote: 'Free direct Mistral multimodal API',
    apiKeyUrl: 'https://console.mistral.ai/api-keys/',
    apiKeyPlaceholder: 'Mistral API key...',
    keyHint: 'Free Experiment tier (no card needed, phone verification required in La Plateforme).',
    endpoint: 'https://api.mistral.ai/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'mistral-small-latest',
    providerId: 'mistral',
    providerName: 'Mistral AI',
    modelName: 'Mistral Small Vision',
    badge: 'Free Experiment Tier',
    speedNote: 'Low-latency batch tagging',
    apiKeyUrl: 'https://console.mistral.ai/api-keys/',
    apiKeyPlaceholder: 'Mistral API key...',
    keyHint: 'Free Experiment tier (no card needed, phone verification required in La Plateforme).',
    endpoint: 'https://api.mistral.ai/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'google/gemma-3-12b-it',
    providerId: 'nvidia',
    providerName: 'NVIDIA NIM',
    modelName: 'Gemma 3 12B Vision NIM',
    badge: 'Free Developer Credits',
    speedNote: 'NVIDIA hosted serverless vision',
    apiKeyUrl: 'https://build.nvidia.com/explore/discover',
    apiKeyPlaceholder: 'nvapi-...',
    keyHint: 'Free developer credits (no card needed). Generate an NVIDIA NIM key (starts with nvapi-).',
    endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'Qwen/Qwen3.5-9B',
    providerId: 'huggingface',
    providerName: 'Hugging Face',
    modelName: 'Qwen 3.5 9B Vision',
    badge: 'Free Monthly Credits',
    speedNote: 'Free serverless Hugging Face vision',
    apiKeyUrl: 'https://huggingface.co/settings/tokens',
    apiKeyPlaceholder: 'hf_...',
    keyHint:
      'Free monthly inference credits (no card). Enable "Make calls to Inference Providers" on your hf_ token.',
    endpoint: 'https://router.huggingface.co/v1/chat/completions',
    isFreeTier: true,
  },
];

export const getModelDef = (modelId: string): AIModelDefinition => {
  return AI_MODELS.find((m) => m.id === modelId) ?? AI_MODELS[0];
};
