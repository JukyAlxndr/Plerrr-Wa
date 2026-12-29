import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';
import { normalizePhoneNumber } from '../utils/phone.js';
import { maskSecret } from '../utils/crypto.js';
import { getProviderPreset, inferProviderFromEnv } from './providers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '../..');
export const ENV_PATH = path.join(ROOT_DIR, '.env');
export const ENV_EXAMPLE_PATH = path.join(ROOT_DIR, '.env.example');

// Load .env if present (never override explicit process.env vars)
if (fs.existsSync(ENV_PATH)) {
  dotenv.config({ path: ENV_PATH, quiet: true });
} else {
  dotenv.config({ quiet: true });
}

const boolFromEnv = (fallback) =>
  z
    .string()
    .optional()
    .transform((val) => {
      if (val === undefined || val === '') return fallback;
      return ['true', '1', 'yes', 'on'].includes(val.trim().toLowerCase());
    });

const intFromEnv = (fallback, min, max) =>
  z
    .string()
    .optional()
    .transform((val) => {
      if (val === undefined || val === '') return fallback;
      const parsed = Number.parseInt(val, 10);
      if (Number.isNaN(parsed)) return fallback;
      return Math.min(max, Math.max(min, parsed));
    });

const envSchema = z.object({
  PORT: intFromEnv(3000, 1, 65535),
  HOST: z.string().optional().transform((v) => (v && v.trim()) || '127.0.0.1'),
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .optional()
    .default('development'),

  DASHBOARD_USERNAME: z
    .string()
    .optional()
    .transform((v) => (v && v.trim()) || 'admin'),
  DASHBOARD_PASSWORD: z.string().optional().default(''),
  SESSION_COOKIE_NAME: z
    .string()
    .optional()
    .transform((v) => (v && v.trim()) || 'juky_assistant_sid'),
  COOKIE_SECURE: boolFromEnv(false),

  // Multi-provider AI config (supports Gemini, Groq, OpenRouter, Ollama, OpenAI, Custom)
  AI_PROVIDER: z.string().optional().transform((v) => (v ? v.trim().toLowerCase() : '')),
  AI_API_KEY: z.string().optional().default(''),
  AI_MODEL: z.string().optional().transform((v) => (v ? v.trim() : '')),
  AI_BASE_URL: z.string().optional().transform((v) => (v ? v.trim() : '')),
  AI_TIMEOUT_MS: z.string().optional().default(''),

  // Provider-specific keys (keeps keys separate so switching providers never mixes keys)
  GEMINI_API_KEY: z.string().optional().default(''),
  GROQ_API_KEY: z.string().optional().default(''),
  OPENROUTER_API_KEY: z.string().optional().default(''),
  OLLAMA_API_KEY: z.string().optional().default(''),

  // Legacy OpenAI env vars (kept for full backward compatibility)
  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_MODEL: z.string().optional().transform((v) => (v ? v.trim() : '')),
  OPENAI_BASE_URL: z.string().optional().transform((v) => (v ? v.trim() : '')),
  OPENAI_TIMEOUT_MS: intFromEnv(25000, 5000, 120000),

  OWNER_NAME: z
    .string()
    .optional()
    .transform((v) => (v && v.trim()) || 'Juky'),
  OWNER_NUMBER: z.string().optional().transform((v) => normalizePhoneNumber(v) || ''),

  DB_PATH: z
    .string()
    .optional()
    .transform((v) => (v && v.trim()) || './data/assistant.db'),
  WA_SESSION_DIR: z
    .string()
    .optional()
    .transform((v) => (v && v.trim()) || './data/wa_session'),
  LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal'])
    .optional()
    .default('info'),
  LOG_DIR: z
    .string()
    .optional()
    .transform((v) => (v && v.trim()) || './logs'),

  AI_ENABLED_DEFAULT: boolFromEnv(true),
  REPLY_GROUPS_DEFAULT: boolFromEnv(false),
  TAKEOVER_MINUTES_DEFAULT: intFromEnv(30, 1, 1440),
  MEMORY_MAX_MESSAGES_DEFAULT: intFromEnv(20, 4, 60),
  RATE_LIMIT_PER_CONTACT_PER_MIN: intFromEnv(4, 1, 30),
  RATE_LIMIT_GLOBAL_PER_MIN: intFromEnv(20, 2, 120),
  RATE_LIMIT_COOLDOWN_MS: intFromEnv(3000, 0, 60000),
  MAX_MESSAGE_AGE_SECONDS: intFromEnv(120, 15, 3600),
});

export function isPlaceholderValue(value) {
  if (!value || typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  const upper = trimmed.toUpperCase();
  return (
    upper.includes('REPLACE_WITH_') ||
    upper.includes('CHANGE_ME_') ||
    upper === 'YOUR_OPENAI_API_KEY' ||
    upper === 'YOUR_GEMINI_API_KEY' ||
    upper === 'YOUR_GROQ_API_KEY'
  );
}

function resolveProviderKey(parsed, providerId) {
  const preset = getProviderPreset(providerId);
  const specificRaw = String(parsed[preset.apiKeyEnv] || '').trim();
  if (!isPlaceholderValue(specificRaw)) return specificRaw;

  const genericRaw = String(parsed.AI_API_KEY || '').trim();
  if (!isPlaceholderValue(genericRaw)) return genericRaw;

  // Never accidentally send a legacy OpenAI sk-... key to Gemini/Groq/OpenRouter
  if (providerId === 'openai' || (providerId === 'custom' && !parsed.AI_PROVIDER)) {
    const legacyRaw = String(parsed.OPENAI_API_KEY || '').trim();
    if (!isPlaceholderValue(legacyRaw)) return legacyRaw;
  }

  return '';
}

function parseTimeoutMs(raw, fallback) {
  if (!raw) return fallback;
  const num = Number.parseInt(String(raw), 10);
  if (Number.isNaN(num)) return fallback;
  return Math.min(120000, Math.max(5000, num));
}

export function getProviderKeyStatus(providerId, envObj = process.env) {
  const parsed = envSchema.parse(envObj);
  const preset = getProviderPreset(providerId);
  const key = resolveProviderKey(parsed, providerId);
  return {
    configured: preset.requiresApiKey ? Boolean(key) : true,
    hasStoredKey: Boolean(key),
    maskedKey: key ? maskSecret(key) : '',
    requiresApiKey: preset.requiresApiKey,
  };
}

export function loadConfig() {
  const parsed = envSchema.parse(process.env);
  const provider = inferProviderFromEnv({
    explicitProvider: parsed.AI_PROVIDER,
    baseUrl: parsed.AI_BASE_URL || parsed.OPENAI_BASE_URL,
  });
  const preset = getProviderPreset(provider);
  const rawKey = resolveProviderKey(parsed, provider);
  const hasRealKey = Boolean(rawKey);

  const model =
    parsed.AI_MODEL ||
    (provider === 'openai' ? parsed.OPENAI_MODEL : '') ||
    preset.defaultModel ||
    'gemini-3.5-flash-lite';

  const baseUrl =
    parsed.AI_BASE_URL ||
    (provider === 'openai' ? parsed.OPENAI_BASE_URL : '') ||
    preset.baseUrl ||
    '';

  const timeoutMs = parseTimeoutMs(parsed.AI_TIMEOUT_MS, parsed.OPENAI_TIMEOUT_MS);

  const aiConfig = {
    provider,
    providerLabel: preset.label,
    apiMode: preset.apiMode,
    apiKey: rawKey,
    requiresApiKey: preset.requiresApiKey,
    configured: preset.requiresApiKey ? hasRealKey : true,
    hasStoredKey: hasRealKey,
    maskedKey: hasRealKey ? maskSecret(rawKey) : '',
    model,
    baseUrl,
    timeoutMs,
  };

  return {
    rootDir: ROOT_DIR,
    envPath: ENV_PATH,
    envExists: fs.existsSync(ENV_PATH),
    port: parsed.PORT,
    host: parsed.HOST,
    nodeEnv: parsed.NODE_ENV,

    auth: {
      username: parsed.DASHBOARD_USERNAME,
      password: parsed.DASHBOARD_PASSWORD,
      hasPassword: parsed.DASHBOARD_PASSWORD.trim().length > 0,
      isPlaceholderPassword: isPlaceholderValue(parsed.DASHBOARD_PASSWORD),
      cookieName: parsed.SESSION_COOKIE_NAME,
      cookieSecure: parsed.COOKIE_SECURE,
      sessionTtlHours: 24,
    },

    ai: aiConfig,
    // Kept as alias for backward compatibility
    openai: aiConfig,

    owner: {
      name: parsed.OWNER_NAME,
      number: parsed.OWNER_NUMBER,
    },

    paths: {
      dbPath: path.resolve(ROOT_DIR, parsed.DB_PATH),
      waSessionDir: path.resolve(ROOT_DIR, parsed.WA_SESSION_DIR),
      logDir: path.resolve(ROOT_DIR, parsed.LOG_DIR),
    },

    logLevel: parsed.LOG_LEVEL,

    defaults: {
      aiEnabled: parsed.AI_ENABLED_DEFAULT,
      replyGroups: parsed.REPLY_GROUPS_DEFAULT,
      takeoverMinutes: parsed.TAKEOVER_MINUTES_DEFAULT,
      memoryMaxMessages: parsed.MEMORY_MAX_MESSAGES_DEFAULT,
      rateLimitPerContactPerMin: parsed.RATE_LIMIT_PER_CONTACT_PER_MIN,
      rateLimitGlobalPerMin: parsed.RATE_LIMIT_GLOBAL_PER_MIN,
      rateLimitCooldownMs: parsed.RATE_LIMIT_COOLDOWN_MS,
      maxMessageAgeSeconds: parsed.MAX_MESSAGE_AGE_SECONDS,
    },
  };
}

export const config = loadConfig();

function formatEnvValue(val) {
  const str = String(val ?? '');
  if (str === '') return '';
  if (/[\s#'"`=]/.test(str)) {
    const escaped = str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  return str;
}

/**
 * Safely updates specific keys inside the project's .env file without
 * clobbering unrelated variables or comments. Uses atomic temp-file rename.
 */
export function updateEnvKeys(updates) {
  const allowedKeys = new Set([
    'AI_PROVIDER',
    'AI_API_KEY',
    'AI_MODEL',
    'AI_BASE_URL',
    'AI_TIMEOUT_MS',
    'GEMINI_API_KEY',
    'GROQ_API_KEY',
    'OPENROUTER_API_KEY',
    'OLLAMA_API_KEY',
    'OPENAI_API_KEY',
    'OPENAI_MODEL',
    'OPENAI_BASE_URL',
    'OPENAI_TIMEOUT_MS',
    'OWNER_NUMBER',
    'OWNER_NAME',
  ]);

  for (const key of Object.keys(updates)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Updating env key "${key}" is not allowed`);
    }
  }

  let content = '';
  if (fs.existsSync(ENV_PATH)) {
    content = fs.readFileSync(ENV_PATH, 'utf8');
  } else if (fs.existsSync(ENV_EXAMPLE_PATH)) {
    content = fs.readFileSync(ENV_EXAMPLE_PATH, 'utf8');
  }

  const lines = content.split(/\r?\n/);
  const updatedKeys = new Set();

  const nextLines = lines.map((line) => {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (!match) return line;
    const key = match[1];
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      updatedKeys.add(key);
      return `${key}=${formatEnvValue(updates[key])}`;
    }
    return line;
  });

  for (const [key, value] of Object.entries(updates)) {
    if (!updatedKeys.has(key)) {
      nextLines.push(`${key}=${formatEnvValue(value)}`);
    }
    process.env[key] = String(value ?? '');
  }

  const tempPath = `${ENV_PATH}.tmp.${process.pid}`;
  fs.writeFileSync(tempPath, `${nextLines.join('\n').replace(/\n+$/, '')}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  fs.renameSync(tempPath, ENV_PATH);

  // Refresh mutable config snapshots in memory
  const refreshed = loadConfig();
  config.envExists = refreshed.envExists;
  config.ai = refreshed.ai;
  config.openai = refreshed.ai;
  config.owner = refreshed.owner;
  return config;
}
