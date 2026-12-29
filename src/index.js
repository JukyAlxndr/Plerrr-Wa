import { config } from './config/env.js';
import { appEvents, createLogger } from './utils/logger.js';
import { openDatabase } from './database/db.js';
import { createRepositories } from './database/repositories.js';
import { createExclusionManager } from './services/exclusionManager.js';
import { createTakeoverManager } from './services/takeoverManager.js';
import { createReplyRateLimiter } from './services/rateLimiter.js';
import { createAiEngine } from './services/aiEngine.js';
import { createNotificationService } from './services/notificationService.js';
import { createCommandHandler } from './services/commandHandler.js';
import { createAutoReplyHandler } from './services/autoReplyHandler.js';
import { createWhatsAppManager } from './whatsapp/connection.js';
import { createDashboardApp } from './dashboard/server.js';

function emitEvent(name, payload) {
  appEvents.emit(name, payload);
}

function buildDefaultSettings() {
  const ownerName = config.owner.name || 'Juky';
  return {
    aiEnabled: config.defaults.aiEnabled,
    replyGroups: config.defaults.replyGroups,
    takeoverMinutes: config.defaults.takeoverMinutes,
    urgentNotificationsEnabled: true,
    ownerNumber: config.owner.number || '',
    ownerName,
    assistantName: `AI Assistant-nya ${ownerName}`,
    tone: 'Santai, ramah, sopan, natural menggunakan bahasa Indonesia sehari-hari seperti obrolan WhatsApp biasa.',
    introTemplate: `Halo, gue AI Assistant-nya ${ownerName}. ${ownerName} lagi sibuk atau istirahat, ada yang mau disampaikan?`,
    statusMessage: `${ownerName} sedang sibuk atau istirahat`,
    ownerFacts: '',
    customInstructions: '',
    openaiModel: config.ai.model,
    aiProvider: config.ai.provider,
    aiModel: config.ai.model,
    temperature: 0.7,
    maxOutputTokens: 400,
    memoryMaxMessages: config.defaults.memoryMaxMessages,
    introGapHours: 12,
    replyDelayMs: 900,
    rateLimitPerContactPerMin: config.defaults.rateLimitPerContactPerMin,
    rateLimitGlobalPerMin: config.defaults.rateLimitGlobalPerMin,
    rateLimitCooldownMs: config.defaults.rateLimitCooldownMs,
  };
}

async function main() {
  const logger = createLogger({
    logLevel: config.logLevel,
    logDir: config.paths.logDir,
    enableFile: true,
  });

  if (!config.envExists) {
    logger.warn('config', 'File .env belum ditemukan. Salin .env.example menjadi .env dan atur DASHBOARD_PASSWORD serta OPENAI_API_KEY.');
  }
  if (!config.auth.hasPassword || config.auth.isPlaceholderPassword) {
    logger.warn('security', 'DASHBOARD_PASSWORD belum diatur dengan aman di .env. Segera ganti placeholder sebelum menggunakan dashboard.');
  }
  if (!config.ai.configured) {
    logger.warn('ai', `API key untuk ${config.ai.providerLabel} belum diisi. Bot tetap berjalan dan dashboard aktif, tetapi auto-reply AI akan gagal sampai API key diatur.`);
  }

  // 1. Database & repositories
  const db = openDatabase(config.paths.dbPath);
  const repos = createRepositories(db);
  repos.settings.seedDefaults(buildDefaultSettings());
  repos.processedMessages.pruneOlderThan(7);
  repos.sessions.pruneExpired();
  repos.activityLogs.pruneOlderThan(30);

  // Wire logger sink into SQLite activity_logs
  logger.setActivitySink((entry) => repos.activityLogs.add(entry));

  // 2. Core domain services
  const exclusionManager = createExclusionManager(repos, logger);
  const takeoverManager = createTakeoverManager(repos, logger, emitEvent);
  const rateLimiter = createReplyRateLimiter(() => ({
    perContactPerMin: repos.settings.get('rateLimitPerContactPerMin', config.defaults.rateLimitPerContactPerMin),
    globalPerMin: repos.settings.get('rateLimitGlobalPerMin', config.defaults.rateLimitGlobalPerMin),
    cooldownMs: repos.settings.get('rateLimitCooldownMs', config.defaults.rateLimitCooldownMs),
  }));
  const aiEngine = createAiEngine({
    getConfig: () => config.ai,
    logger,
  });

  // Late-bound whatsapp reference for services created before socket initialization
  let whatsappRef = null;

  const notificationService = createNotificationService({
    repos,
    logger,
    getOwnerTargetJid: () => whatsappRef?.getOwnerTargetJid(),
    sendWhatsAppText: (jid, text) => whatsappRef.sendText(jid, text),
    emitEvent,
  });

  const commandHandler = createCommandHandler({
    repos,
    takeoverManager,
    logger,
    getWaStatus: () => whatsappRef?.getStatus(),
    getOwnerTargetJid: () => whatsappRef?.getOwnerTargetJid(),
    sendWhatsAppText: (jid, text) => whatsappRef.sendText(jid, text),
    emitEvent,
  });

  const whatsapp = createWhatsAppManager({
    sessionDir: config.paths.waSessionDir,
    repos,
    logger,
    emitEvent,
    onMessage: (msg, type) => autoReplyHandler.handleMessage(msg, type),
  });
  whatsappRef = whatsapp;

  const autoReplyHandler = createAutoReplyHandler({
    repos,
    exclusionManager,
    takeoverManager,
    rateLimiter,
    aiEngine,
    notificationService,
    commandHandler,
    whatsapp,
    logger,
    getConfigDefaults: () => ({
      ownerName: config.owner.name,
      openaiModel: config.ai.model,
      maxMessageAgeSeconds: config.defaults.maxMessageAgeSeconds,
    }),
    emitEvent,
  });

  // 3. Express dashboard server
  const app = createDashboardApp({
    rootDir: config.rootDir,
    authConfig: config.auth,
    repos,
    exclusionManager,
    takeoverManager,
    aiEngine,
    whatsapp,
    logger,
    emitEvent,
  });

  const server = app.listen(config.port, config.host, () => {
    const url = `http://${config.host}:${config.port}`;
    logger.info('system', `Juky AI Personal Assistant dashboard berjalan di ${url}`);
    console.log('\n======================================================');
    console.log('  Juky AI Personal Assistant');
    console.log(`  Dashboard Web : ${url}`);
    console.log(`  Username      : ${config.auth.username}`);
    console.log(`  AI Provider   : ${config.ai.providerLabel} (${config.ai.apiMode})`);
    console.log(`  AI Model      : ${repos.settings.get('aiModel', repos.settings.get('openaiModel', config.ai.model))}`);
    console.log(`  API Key       : ${config.ai.requiresApiKey ? (config.ai.configured ? 'Terkonfigurasi' : 'BELUM DIATUR') : 'Tidak diperlukan (lokal)'}`);
    console.log('======================================================\n');
  });

  server.on('error', (err) => {
    logger.error('dashboard', `Server dashboard gagal berjalan: ${err.message}`);
    process.exit(1);
  });

  // 4. Periodic maintenance (prune stale dedup IDs & expired sessions every 6 hours)
  const maintenanceTimer = setInterval(() => {
    try {
      repos.processedMessages.pruneOlderThan(7);
      repos.sessions.pruneExpired();
      repos.activityLogs.pruneOlderThan(30);
    } catch (err) {
      logger.warn('system', `Maintenance SQLite gagal: ${err.message}`);
    }
  }, 6 * 3600 * 1000);
  maintenanceTimer.unref?.();

  // 5. Start WhatsApp connection
  await whatsapp.start();

  // 6. Graceful shutdown
  let closing = false;
  async function shutdown(signal) {
    if (closing) return;
    closing = true;
    logger.info('system', `Menerima sinyal ${signal}, menutup aplikasi secara aman...`);
    clearInterval(maintenanceTimer);
    await whatsapp.stop();
    await new Promise((resolve) => server.close(() => resolve()));
    try {
      db.close();
    } catch {
      // Ignore close errors
    }
    process.exit(0);
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error('system', `Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`);
  });
  process.on('uncaughtException', (err) => {
    logger.error('system', `Uncaught exception: ${err.message}`);
  });
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
