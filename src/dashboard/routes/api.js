import { Router } from 'express';
import { z } from 'zod';
import { config, getProviderKeyStatus, isPlaceholderValue, updateEnvKeys } from '../../config/env.js';
import { AI_PROVIDER_IDS, getProviderPreset, listProviderPresets } from '../../config/providers.js';
import { appEvents } from '../../utils/logger.js';
import { normalizePhoneNumber } from '../../utils/phone.js';

const toggleAiSchema = z.object({
  enabled: z.boolean(),
});

const statusMessageSchema = z.object({
  statusMessage: z.string().trim().min(2).max(200),
});

const exclusionSchema = z.object({
  phone: z.string().min(4).max(80),
  name: z.string().min(1).max(100),
  category: z.string().min(1).max(50).optional().default('Penting'),
  notes: z.string().max(500).optional().default(''),
  isActive: z.boolean().optional().default(true),
});

const exclusionUpdateSchema = z.object({
  phone: z.string().min(4).max(80).optional(),
  name: z.string().min(1).max(100).optional(),
  category: z.string().min(1).max(50).optional(),
  notes: z.string().max(500).optional(),
  isActive: z.boolean().optional(),
});

const personalitySchema = z.object({
  ownerName: z.string().min(1).max(60),
  assistantName: z.string().min(1).max(80),
  tone: z.string().min(5).max(500),
  introTemplate: z.string().min(5).max(500),
  statusMessage: z.string().min(2).max(200),
  ownerFacts: z.string().max(3000).optional().default(''),
  customInstructions: z.string().max(3000).optional().default(''),
  memoryMaxMessages: z.coerce.number().int().min(4).max(60),
  introGapHours: z.coerce.number().int().min(1).max(168),
  replyDelayMs: z.coerce.number().int().min(0).max(4000),
  temperature: z.coerce.number().min(0).max(1.5),
  maxOutputTokens: z.coerce.number().int().min(120).max(1200),
});

const generalSettingsSchema = z.object({
  aiEnabled: z.boolean(),
  replyGroups: z.boolean(),
  takeoverMinutes: z.coerce.number().int().min(1).max(1440),
  urgentNotificationsEnabled: z.boolean(),
  ownerNumber: z.string().max(40).optional().default(''),
  rateLimitPerContactPerMin: z.coerce.number().int().min(1).max(30),
  rateLimitGlobalPerMin: z.coerce.number().int().min(2).max(120),
  rateLimitCooldownMs: z.coerce.number().int().min(0).max(60000),
});

const openAiSettingsSchema = z.object({
  provider: z.enum(AI_PROVIDER_IDS).optional(),
  apiKey: z.string().max(300).optional().default(''),
  model: z.string().min(1).max(120),
  baseUrl: z.string().max(300).optional().default(''),
  timeoutMs: z.coerce.number().int().min(5000).max(120000),
});

const takeoverSchema = z.object({
  durationMinutes: z.coerce.number().int().min(1).max(1440).optional(),
});

const contactPatchSchema = z.object({
  customName: z.string().max(100).optional().default(''),
});

function parseId(raw) {
  const num = Number.parseInt(String(raw), 10);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

function getSafeOpenAiInfo(repos) {
  const activeProvider = config.ai.provider || 'gemini';
  const preset = getProviderPreset(activeProvider);
  const providerKeyStatuses = {};
  for (const id of AI_PROVIDER_IDS) {
    providerKeyStatuses[id] = getProviderKeyStatus(id);
  }
  return {
    provider: activeProvider,
    providerLabel: preset.label,
    shortLabel: preset.shortLabel,
    apiMode: preset.apiMode,
    requiresApiKey: preset.requiresApiKey,
    configured: config.ai.configured,
    hasStoredKey: config.ai.hasStoredKey,
    maskedKey: config.ai.maskedKey,
    model: repos.settings.get('aiModel', repos.settings.get('openaiModel', config.ai.model)),
    baseUrl: config.ai.baseUrl || '',
    timeoutMs: config.ai.timeoutMs,
    providers: listProviderPresets(),
    providerKeyStatuses,
  };
}

function getAllSafeSettings(repos) {
  return {
    general: {
      aiEnabled: Boolean(repos.settings.get('aiEnabled', true)),
      replyGroups: Boolean(repos.settings.get('replyGroups', false)),
      takeoverMinutes: Number(repos.settings.get('takeoverMinutes', 30)),
      urgentNotificationsEnabled: Boolean(repos.settings.get('urgentNotificationsEnabled', true)),
      ownerNumber: repos.settings.get('ownerNumber', config.owner.number || ''),
      rateLimitPerContactPerMin: Number(repos.settings.get('rateLimitPerContactPerMin', config.defaults.rateLimitPerContactPerMin)),
      rateLimitGlobalPerMin: Number(repos.settings.get('rateLimitGlobalPerMin', config.defaults.rateLimitGlobalPerMin)),
      rateLimitCooldownMs: Number(repos.settings.get('rateLimitCooldownMs', config.defaults.rateLimitCooldownMs)),
    },
    personality: {
      ownerName: repos.settings.get('ownerName', config.owner.name || 'Juky'),
      assistantName: repos.settings.get('assistantName', `AI Assistant-nya ${config.owner.name || 'Juky'}`),
      tone: repos.settings.get('tone', ''),
      introTemplate: repos.settings.get('introTemplate', ''),
      statusMessage: repos.settings.get('statusMessage', ''),
      ownerFacts: repos.settings.get('ownerFacts', ''),
      customInstructions: repos.settings.get('customInstructions', ''),
      memoryMaxMessages: Number(repos.settings.get('memoryMaxMessages', 20)),
      introGapHours: Number(repos.settings.get('introGapHours', 12)),
      replyDelayMs: Number(repos.settings.get('replyDelayMs', 900)),
      temperature: Number(repos.settings.get('temperature', 0.7)),
      maxOutputTokens: Number(repos.settings.get('maxOutputTokens', 400)),
    },
    openai: getSafeOpenAiInfo(repos),
  };
}

export function createApiRouter({
  repos,
  exclusionManager,
  takeoverManager,
  aiEngine,
  whatsapp,
  logger,
  emitEvent,
}) {
  const router = Router();

  function enrichContact(contact) {
    if (!contact) return null;
    const match = repos.exclusions.findActiveMatch({
      phoneNumbers: contact.phoneNumber ? [contact.phoneNumber] : [],
      lids: contact.lid ? [contact.lid] : [],
      jids: [contact.canonicalJid],
    });
    return {
      ...contact,
      isExcluded: Boolean(match),
      exclusionRule: match ? { id: match.id, name: match.name, category: match.category } : null,
    };
  }

  // Real-time Server-Sent Events stream for dashboard updates
  router.get('/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (event, data) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent('connected', { ts: new Date().toISOString() });
    sendEvent('wa_status', whatsapp.getStatus());

    const handlers = {
      wa_status: (payload) => sendEvent('wa_status', payload),
      stats: (payload) => sendEvent('stats', payload),
      message: (payload) => sendEvent('message', payload),
      contact: (payload) => sendEvent('contact', enrichContact(payload)),
      log: (payload) => sendEvent('log', payload),
      notification: (payload) => sendEvent('notification', payload),
      settings: (payload) => sendEvent('settings', payload),
      memory_reset: (payload) => sendEvent('memory_reset', payload),
    };

    for (const [evt, fn] of Object.entries(handlers)) {
      appEvents.on(evt, fn);
    }

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(`: ping ${Date.now()}\n\n`);
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      for (const [evt, fn] of Object.entries(handlers)) {
        appEvents.off(evt, fn);
      }
    });
  });

  // Overview snapshot
  router.get('/overview', (req, res) => {
    const days = Math.min(30, Math.max(1, Number.parseInt(String(req.query.days || '7'), 10) || 7));
    res.json({
      wa: whatsapp.getStatus(),
      aiEnabled: Boolean(repos.settings.get('aiEnabled', true)),
      takeoverMinutes: takeoverManager.getDurationMinutes(),
      ownerName: repos.settings.get('ownerName', config.owner.name || 'Juky'),
      statusMessage: repos.settings.get('statusMessage', `${config.owner.name || 'Juky'} sedang sibuk`),
      stats: repos.stats.getSummary(days),
      openai: getSafeOpenAiInfo(repos),
      recentNotifications: repos.notifications.list(8),
      recentLogs: repos.activityLogs.list({ limit: 15 }),
      activeTakeovers: repos.contacts.list({ filter: 'takeover', limit: 20 }).map(enrichContact),
    });
  });

  // WhatsApp connection controls
  router.get('/whatsapp/status', (req, res) => {
    res.json(whatsapp.getStatus());
  });

  router.post('/whatsapp/reconnect', async (req, res, next) => {
    try {
      await whatsapp.reconnect();
      res.json({ ok: true, status: whatsapp.getStatus() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/whatsapp/logout', async (req, res, next) => {
    try {
      await whatsapp.logoutAndReset();
      res.json({ ok: true, status: whatsapp.getStatus() });
    } catch (err) {
      next(err);
    }
  });

  // Global AI ON/OFF toggle
  router.post('/ai/toggle', (req, res) => {
    const parsed = toggleAiSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Parameter enabled (boolean) wajib diisi.' });
    }
    repos.settings.set('aiEnabled', parsed.data.enabled);
    logger?.info(
      'settings',
      `AI Auto-Reply ${parsed.data.enabled ? 'diaktifkan' : 'dinonaktifkan'} melalui dashboard.`,
    );
    emitEvent('settings', { aiEnabled: parsed.data.enabled });
    res.json({ aiEnabled: parsed.data.enabled });
  });

  // Contacts & Conversations
  router.get('/contacts', (req, res) => {
    const search = String(req.query.search || '');
    const filter = String(req.query.filter || 'all');
    const limit = Number.parseInt(String(req.query.limit || '200'), 10) || 200;
    const offset = Number.parseInt(String(req.query.offset || '0'), 10) || 0;

    let contacts = repos.contacts.list({ search, filter, limit, offset }).map(enrichContact);
    if (filter === 'excluded') {
      contacts = contacts.filter((c) => c.isExcluded);
    }
    res.json({ contacts, total: repos.contacts.count() });
  });

  router.patch('/contacts/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID kontak tidak valid.' });
    const parsed = contactPatchSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Data nama kontak tidak valid.' });

    const updated = repos.contacts.updateCustomName(id, parsed.data.customName);
    if (!updated) return res.status(404).json({ error: 'Kontak tidak ditemukan.' });
    const enriched = enrichContact(updated);
    emitEvent('contact', enriched);
    res.json({ contact: enriched });
  });

  router.get('/contacts/:id/messages', (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID kontak tidak valid.' });
    const contact = repos.contacts.findById(id);
    if (!contact) return res.status(404).json({ error: 'Kontak tidak ditemukan.' });

    const limit = Number.parseInt(String(req.query.limit || '150'), 10) || 150;
    const messages = repos.messages.getByContact(id, limit);
    res.json({ contact: enrichContact(contact), messages });
  });

  router.post('/contacts/:id/takeover', (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID kontak tidak valid.' });
    const parsed = takeoverSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'Durasi takeover tidak valid (1–1440 menit).' });

    const updated = takeoverManager.start(id, {
      durationMinutes: parsed.data.durationMinutes || null,
      reason: 'dashboard_manual',
    });
    if (!updated) return res.status(404).json({ error: 'Kontak tidak ditemukan.' });
    emitEvent('stats', repos.stats.getSummary(7));
    res.json({ contact: enrichContact(updated) });
  });

  router.post('/contacts/:id/resume', (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID kontak tidak valid.' });

    const updated = takeoverManager.resume(id, 'dashboard_resume');
    if (!updated) return res.status(404).json({ error: 'Kontak tidak ditemukan.' });
    emitEvent('stats', repos.stats.getSummary(7));
    res.json({ contact: enrichContact(updated) });
  });

  router.post('/contacts/:id/reset-memory', (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID kontak tidak valid.' });
    const contact = repos.contacts.findById(id);
    if (!contact) return res.status(404).json({ error: 'Kontak tidak ditemukan.' });

    const removed = repos.messages.resetContactMemory(id);
    logger?.info('memory', `Memory percakapan ${contact.displayName} direset dari dashboard (${removed} pesan dihapus).`, {}, id);
    emitEvent('memory_reset', { contactId: id, removed });
    res.json({ ok: true, removed });
  });

  router.post('/memory/reset-all', (req, res) => {
    if (req.body?.confirm !== 'RESET') {
      return res.status(400).json({ error: 'Konfirmasi wajib dikirim dengan confirm: "RESET".' });
    }
    const removed = repos.messages.resetAllMemory();
    logger?.warn('memory', `Seluruh riwayat percakapan (${removed} pesan) direset dari dashboard.`);
    emitEvent('memory_reset', { contactId: null, removed });
    res.json({ ok: true, removed });
  });

  // Exclusion / Whitelist CRUD
  router.get('/exclusions', (req, res) => {
    res.json({ exclusions: exclusionManager.list() });
  });

  router.post('/exclusions', (req, res) => {
    const parsed = exclusionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Isi nomor WhatsApp/LID dan nama kontak dengan benar.' });
    }
    const created = exclusionManager.add(parsed.data);
    emitEvent('stats', repos.stats.getSummary(7));
    res.status(201).json({ exclusion: created });
  });

  router.put('/exclusions/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID pengecualian tidak valid.' });
    const parsed = exclusionUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Data pembaruan pengecualian tidak valid.' });
    }
    const updated = exclusionManager.update(id, parsed.data);
    emitEvent('stats', repos.stats.getSummary(7));
    res.json({ exclusion: updated });
  });

  router.delete('/exclusions/:id', (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID pengecualian tidak valid.' });
    const deleted = exclusionManager.remove(id);
    emitEvent('stats', repos.stats.getSummary(7));
    res.json({ ok: true, deleted });
  });

  router.post('/exclusions/check', (req, res) => {
    const phone = String(req.body?.phone || '').trim();
    if (!phone) return res.status(400).json({ error: 'Masukkan nomor atau LID untuk dicek.' });
    res.json(exclusionManager.isNumberExcludedSync(phone));
  });

  // Notifications
  router.get('/notifications', (req, res) => {
    const limit = Number.parseInt(String(req.query.limit || '100'), 10) || 100;
    res.json({ notifications: repos.notifications.list(limit) });
  });

  // Settings
  router.get('/settings', (req, res) => {
    res.json(getAllSafeSettings(repos));
  });

  // Quick 1-click owner status update (also synced live via SSE)
  router.put('/settings/status', (req, res) => {
    const parsed = statusMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Status pemilik harus berisi 2–200 karakter.' });
    }
    const statusMessage = parsed.data.statusMessage;
    const ownerName = repos.settings.get('ownerName', config.owner.name || 'Juky');
    repos.settings.set('statusMessage', statusMessage);
    logger?.info('settings', `Status pemilik diperbarui menjadi: "${statusMessage}".`);
    emitEvent('settings', { statusMessage, ownerName });
    res.json({ ok: true, statusMessage, ownerName });
  });

  router.put('/settings/personality', (req, res) => {
    const parsed = personalitySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Beberapa field pengaturan kepribadian AI tidak valid.' });
    }
    const data = parsed.data;
    repos.settings.setMany({
      ownerName: data.ownerName.trim(),
      assistantName: data.assistantName.trim(),
      tone: data.tone.trim(),
      introTemplate: data.introTemplate.trim(),
      statusMessage: data.statusMessage.trim(),
      ownerFacts: data.ownerFacts.trim(),
      customInstructions: data.customInstructions.trim(),
      memoryMaxMessages: data.memoryMaxMessages,
      introGapHours: data.introGapHours,
      replyDelayMs: data.replyDelayMs,
      temperature: data.temperature,
      maxOutputTokens: data.maxOutputTokens,
    });
    logger?.info('settings', 'Pengaturan kepribadian AI diperbarui dari dashboard.');
    emitEvent('settings', getAllSafeSettings(repos));
    res.json(getAllSafeSettings(repos));
  });

  router.put('/settings/general', (req, res) => {
    const parsed = generalSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Pengaturan umum/takeover/rate-limit tidak valid.' });
    }
    const data = parsed.data;
    let normalizedOwner = '';
    if (data.ownerNumber && data.ownerNumber.trim()) {
      normalizedOwner = normalizePhoneNumber(data.ownerNumber);
      if (!normalizedOwner) {
        return res.status(400).json({ error: 'Nomor WhatsApp pemilik (OWNER_NUMBER) tidak valid.' });
      }
    }

    repos.settings.setMany({
      aiEnabled: data.aiEnabled,
      replyGroups: data.replyGroups,
      takeoverMinutes: data.takeoverMinutes,
      urgentNotificationsEnabled: data.urgentNotificationsEnabled,
      ownerNumber: normalizedOwner,
      rateLimitPerContactPerMin: data.rateLimitPerContactPerMin,
      rateLimitGlobalPerMin: data.rateLimitGlobalPerMin,
      rateLimitCooldownMs: data.rateLimitCooldownMs,
    });
    logger?.info('settings', 'Pengaturan umum, takeover, & rate limit diperbarui dari dashboard.');
    emitEvent('settings', getAllSafeSettings(repos));
    res.json(getAllSafeSettings(repos));
  });

  router.put('/settings/openai', (req, res, next) => {
    try {
      const parsed = openAiSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Pengaturan provider AI tidak valid.' });
      }
      const data = parsed.data;
      const providerId = data.provider || config.ai.provider || 'gemini';
      const preset = getProviderPreset(providerId);
      const effectiveBaseUrl = (data.baseUrl || '').trim() || preset.baseUrl || '';

      if (effectiveBaseUrl) {
        try {
          const parsedUrl = new URL(effectiveBaseUrl);
          if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
            return res.status(400).json({ error: 'Base URL harus menggunakan http:// atau https://.' });
          }
        } catch {
          return res.status(400).json({ error: 'Format Base URL tidak valid.' });
        }
      } else if (providerId === 'custom') {
        return res.status(400).json({ error: 'Base URL wajib diisi untuk provider Custom.' });
      }

      const envUpdates = {
        AI_PROVIDER: providerId,
        AI_MODEL: data.model.trim(),
        AI_BASE_URL: effectiveBaseUrl,
        AI_TIMEOUT_MS: String(data.timeoutMs),
      };

      const incomingKey = (data.apiKey || '').trim();
      if (incomingKey) {
        if (isPlaceholderValue(incomingKey) || incomingKey.length < 8) {
          return res.status(400).json({ error: 'API key terlihat tidak valid atau masih berupa placeholder.' });
        }
        envUpdates[preset.apiKeyEnv] = incomingKey;
      }

      updateEnvKeys(envUpdates);
      repos.settings.setMany({
        aiProvider: providerId,
        aiModel: data.model.trim(),
        openaiModel: data.model.trim(),
      });
      aiEngine.invalidateClient();

      logger?.info(
        'settings',
        `Pengaturan AI diperbarui (provider: ${preset.shortLabel}, model: ${data.model.trim()}${incomingKey ? `, key disimpan ke ${preset.apiKeyEnv}` : ''}).`,
      );
      res.json({ ok: true, openai: getSafeOpenAiInfo(repos) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/settings/openai/test', async (req, res) => {
    try {
      const modelOverride = req.body?.model ? String(req.body.model).trim() : null;
      const result = await aiEngine.testConnection(modelOverride);
      logger?.info('ai', `Tes koneksi ${config.ai.providerLabel} berhasil (${result.model}, ${result.latencyMs}ms).`);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger?.warn('ai', `Tes koneksi ${config.ai.providerLabel} gagal: ${msg}`);
      res.status(400).json({ ok: false, error: msg });
    }
  });

  // Activity logs
  router.get('/logs', (req, res) => {
    const level = String(req.query.level || '');
    const category = String(req.query.category || '');
    const search = String(req.query.search || '');
    const limit = Number.parseInt(String(req.query.limit || '150'), 10) || 150;
    res.json({ logs: repos.activityLogs.list({ level, category, search, limit }) });
  });

  router.delete('/logs', (req, res) => {
    repos.activityLogs.clear();
    logger?.info('system', 'Log aktivitas dibersihkan oleh owner.');
    res.json({ ok: true });
  });

  return router;
}
