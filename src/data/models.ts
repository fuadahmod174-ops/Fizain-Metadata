export type ProviderId =
  | 'gemini'
  | 'groq'
  | 'openrouter'
  | 'mistral'
  | 'github'
  | 'sambanova'
  | 'nvidia'
  | 'together'
  | 'huggingface'
  | 'fireworks'
  | 'openai'
  | 'custom';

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
  isFreeTier: boolean;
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
    speedNote: 'Ultra-low latency (~120+ img/min)',
    apiKeyUrl: 'https://aistudio.google.com/apikey',
    apiKeyPlaceholder: 'AIzaSy...',
    keyHint: 'Create a free API key in Google AI Studio (starts with AIzaSy).',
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
    keyHint: 'Create a free API key in Google AI Studio (starts with AIzaSy).',
    isFreeTier: true,
  },
  {
    id: 'openrouter/free',
    providerId: 'openrouter',
    providerName: 'OpenRouter',
    modelName: 'Auto Free Vision Router (openrouter/free)',
    badge: '100% Free Auto-Router',
    speedNote: 'Automatically routes to live free vision models',
    apiKeyUrl: 'https://openrouter.ai/keys',
    apiKeyPlaceholder: 'sk-or-v1-...',
    keyHint: 'Create an OpenRouter key (sk-or-v1-...). Free router works without balance.',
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
    keyHint: 'Create an OpenRouter key (sk-or-v1-...).',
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
    keyHint: 'Create an OpenRouter key (sk-or-v1-...).',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'meta-llama/llama-4-scout-17b-16e-instruct',
    providerId: 'groq',
    providerName: 'Groq LPU',
    modelName: 'Llama 4 Scout 17B Vision',
    badge: 'Free Tier · LPU Speed',
    speedNote: 'Hardware-accelerated vision inference',
    apiKeyUrl: 'https://console.groq.com/keys',
    apiKeyPlaceholder: 'gsk_...',
    keyHint: 'Create a free Groq API key (starts with gsk_).',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'pixtral-12b-latest',
    providerId: 'mistral',
    providerName: 'Mistral AI',
    modelName: 'Pixtral 12B Vision',
    badge: 'Free Experiment Tier',
    speedNote: 'Direct Mistral multimodal API',
    apiKeyUrl: 'https://console.mistral.ai/api-keys/',
    apiKeyPlaceholder: 'Mistral API key...',
    keyHint: 'Mistral Experiment free tier requires phone verification in La Plateforme.',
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
    keyHint: 'Mistral Experiment free tier requires phone verification in La Plateforme.',
    endpoint: 'https://api.mistral.ai/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'openai/gpt-4o-mini',
    providerId: 'github',
    providerName: 'GitHub Models (OpenAI)',
    modelName: 'OpenAI GPT-4o Mini (Free)',
    badge: 'Free GitHub PAT',
    speedNote: 'Free OpenAI vision via GitHub Models',
    apiKeyUrl: 'https://github.com/settings/tokens?type=beta',
    apiKeyPlaceholder: 'github_pat_... or ghp_...',
    keyHint: 'Create a Fine-grained GitHub PAT with Account permission "Models: Read-only".',
    endpoint: 'https://models.github.ai/inference/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'gemma-4-31B-it',
    providerId: 'sambanova',
    providerName: 'SambaNova Cloud',
    modelName: 'Gemma 4 31B Vision',
    badge: 'Free Developer Tier',
    speedNote: 'Fast RDU cloud multimodal inference',
    apiKeyUrl: 'https://cloud.sambanova.ai/apis',
    apiKeyPlaceholder: 'SambaNova API key...',
    keyHint: 'Copy your API key from SambaNova Cloud.',
    endpoint: 'https://api.sambanova.ai/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'google/gemma-3-12b-it',
    providerId: 'nvidia',
    providerName: 'NVIDIA NIM',
    modelName: 'Gemma 3 12B Vision NIM',
    badge: 'Free Credits Tier',
    speedNote: 'NVIDIA hosted serverless vision',
    apiKeyUrl: 'https://build.nvidia.com/explore/discover',
    apiKeyPlaceholder: 'nvapi-...',
    keyHint: 'Generate a free NVIDIA NIM key (starts with nvapi-).',
    endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'Qwen/Qwen3.5-9B',
    providerId: 'huggingface',
    providerName: 'Hugging Face',
    modelName: 'Qwen 3.5 9B Vision',
    badge: 'Free Inference Router',
    speedNote: 'Open serverless Hugging Face vision',
    apiKeyUrl: 'https://huggingface.co/settings/tokens',
    apiKeyPlaceholder: 'hf_...',
    keyHint: 'Use a Hugging Face token (hf_...) with "Make calls to Inference Providers" permission.',
    endpoint: 'https://router.huggingface.co/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'Qwen/Qwen3.5-9B-together',
    providerId: 'together',
    providerName: 'Together AI',
    modelName: 'Qwen 3.5 9B Vision',
    badge: 'Serverless Vision',
    speedNote: 'Together serverless vision endpoint',
    apiKeyUrl: 'https://api.together.xyz/settings/api-keys',
    apiKeyPlaceholder: 'Together API key...',
    keyHint: 'Copy your API key from Together AI Settings.',
    endpoint: 'https://api.together.xyz/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'accounts/fireworks/models/qwen3-vl-30b-a3b-instruct',
    providerId: 'fireworks',
    providerName: 'Fireworks AI',
    modelName: 'Qwen3 VL 30B Vision',
    badge: 'Free Starter Credits',
    speedNote: 'Low-latency FireAttention VLM',
    apiKeyUrl: 'https://fireworks.ai/account/api-keys',
    apiKeyPlaceholder: 'fw_...',
    keyHint: 'Create an API key in Fireworks AI.',
    endpoint: 'https://api.fireworks.ai/inference/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'openai-gpt-4o-mini',
    providerId: 'openai',
    providerName: 'OpenAI Direct',
    modelName: 'GPT-4o Mini',
    badge: 'OpenAI API',
    speedNote: 'Direct OpenAI vision API',
    apiKeyUrl: 'https://platform.openai.com/api-keys',
    apiKeyPlaceholder: 'sk-proj-...',
    keyHint: 'Use a standard OpenAI API key (starts with sk-).',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    isFreeTier: true,
  },
  {
    id: 'custom-openai-compatible',
    providerId: 'custom',
    providerName: 'Custom OpenAI Endpoint',
    modelName: 'Custom Vision Model',
    badge: 'Any Free Endpoint',
    speedNote: 'Connect any OpenAI-compatible URL',
    apiKeyUrl: 'https://openrouter.ai/keys',
    apiKeyPlaceholder: 'Bearer token / API key...',
    endpoint: '',
    isFreeTier: true,
  },
];

export const getModelDef = (modelId: string): AIModelDefinition => {
  return AI_MODELS.find((m) => m.id === modelId) ?? AI_MODELS[0];
};
