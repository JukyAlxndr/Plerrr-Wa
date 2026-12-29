/**
 * Supported AI providers and presets.
 * Uses the official `openai` SDK with automatic routing:
 *  - `openai` uses Responses API (`client.responses.create`).
 *  - Free/compatible providers (Gemini, Groq, OpenRouter, Ollama, Custom)
 *    use Chat Completions API (`client.chat.completions.create`).
 */
export const AI_PROVIDERS = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini (Gratis)',
    shortLabel: 'Gemini',
    apiMode: 'chat_completions',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    defaultModel: 'gemini-3.5-flash-lite',
    models: [
      'gemini-3.5-flash-lite',
      'gemini-3.6-flash',
      'gemini-3.8-flash',
      'gemini-4-hydrogen',
    ],
    apiKeyEnv: 'GEMINI_API_KEY',
    requiresApiKey: true,
    isFreeTier: true,
    keyUrl: 'https://aistudio.google.com/apikey',
    keyPlaceholder: 'Tempel Gemini API key (AIza...)',
    note: 'Gratis lewat Google AI Studio tanpa kartu kredit untuk prototyping/chat pribadi.',
  },
  groq: {
    id: 'groq',
    label: 'Groq Cloud (Gratis)',
    shortLabel: 'Groq',
    apiMode: 'chat_completions',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'openai/gpt-oss-120b',
    models: [
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
      'qwen/qwen3.8-27b',
    ],
    apiKeyEnv: 'GROQ_API_KEY',
    requiresApiKey: true,
    isFreeTier: true,
    keyUrl: 'https://console.groq.com/keys',
    keyPlaceholder: 'Tempel Groq API key (gsk_...)',
    note: 'Super cepat & gratis lewat Groq Console (batas free tier sekitar 100 req/hari/model).',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter (Model :free)',
    shortLabel: 'OpenRouter',
    apiMode: 'chat_completions',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openrouter/free',
    models: [
      'openrouter/free',
      'google/gemma-3-27b-it:free',
      'meta-llama/llama-3.3-70b-instruct:free',
    ],
    apiKeyEnv: 'OPENROUTER_API_KEY',
    requiresApiKey: true,
    isFreeTier: true,
    keyUrl: 'https://openrouter.ai/keys',
    keyPlaceholder: 'Tempel OpenRouter API key (sk-or-...)',
    note: 'Banyak pilihan model gratis dengan akhiran :free atau openrouter/free.',
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama Lokal (Gratis Offline)',
    shortLabel: 'Ollama',
    apiMode: 'chat_completions',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'llama3.2',
    models: ['llama3.2', 'qwen2.5:7b', 'gemma3:4b'],
    apiKeyEnv: 'OLLAMA_API_KEY',
    requiresApiKey: false,
    isFreeTier: true,
    keyUrl: 'https://ollama.com/download',
    keyPlaceholder: 'Opsional (tidak perlu API key untuk Ollama lokal)',
    note: 'Berjalan 100% gratis di PC Anda tanpa kuota, membutuhkan aplikasi Ollama aktif.',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI Platform (Berbayar)',
    shortLabel: 'OpenAI',
    apiMode: 'responses',
    baseUrl: '',
    defaultModel: 'gpt-4.1-mini',
    models: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini', 'gpt-4o', 'gpt-5-mini'],
    apiKeyEnv: 'OPENAI_API_KEY',
    requiresApiKey: true,
    isFreeTier: false,
    keyUrl: 'https://platform.openai.com/api-keys',
    keyPlaceholder: 'Tempel OpenAI API key (sk-...)',
    note: 'Menggunakan OpenAI Responses API (memerlukan saldo kredit aktif di OpenAI Platform).',
  },
  custom: {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    shortLabel: 'Custom',
    apiMode: 'chat_completions',
    baseUrl: '',
    defaultModel: '',
    models: [],
    apiKeyEnv: 'AI_API_KEY',
    requiresApiKey: false,
    isFreeTier: false,
    keyUrl: '',
    keyPlaceholder: 'API key (kosongkan jika endpoint lokal tidak butuh key)',
    note: 'Untuk endpoint OpenAI-compatible lain (LM Studio, vLLM, DeepSeek, dll).',
  },
};

export const AI_PROVIDER_IDS = Object.keys(AI_PROVIDERS);

export function getProviderPreset(providerId) {
  return AI_PROVIDERS[providerId] || AI_PROVIDERS.gemini;
}

export function isValidProviderId(providerId) {
  return Object.prototype.hasOwnProperty.call(AI_PROVIDERS, providerId);
}

/**
 * Infers provider from baseUrl when AI_PROVIDER is not explicitly configured.
 */
export function inferProviderFromEnv({ explicitProvider, baseUrl }) {
  if (explicitProvider && isValidProviderId(explicitProvider)) {
    return explicitProvider;
  }
  const lowerUrl = String(baseUrl || '').toLowerCase();
  if (lowerUrl.includes('generativelanguage.googleapis.com')) return 'gemini';
  if (lowerUrl.includes('api.groq.com')) return 'groq';
  if (lowerUrl.includes('openrouter.ai')) return 'openrouter';
  if (lowerUrl.includes('11434')) return 'ollama';
  if (lowerUrl) return 'custom';
  return 'openai';
}

export function listProviderPresets() {
  return Object.values(AI_PROVIDERS).map((p) => ({
    id: p.id,
    label: p.label,
    shortLabel: p.shortLabel,
    apiMode: p.apiMode,
    baseUrl: p.baseUrl,
    defaultModel: p.defaultModel,
    models: p.models,
    requiresApiKey: p.requiresApiKey,
    isFreeTier: p.isFreeTier,
    keyUrl: p.keyUrl,
    keyPlaceholder: p.keyPlaceholder,
    note: p.note,
  }));
}
