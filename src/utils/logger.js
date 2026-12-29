import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import pino from 'pino';

export const appEvents = new EventEmitter();
appEvents.setMaxListeners(50);

/**
 * Creates the application logger backed by Pino (console + rotating-safe append file)
 * plus optional persistence into SQLite activity_logs and live SSE broadcast.
 */
export function createLogger({ logLevel = 'info', logDir = null, enableFile = true } = {}) {
  const streams = [{ stream: process.stdout }];

  if (enableFile && logDir) {
    try {
      fs.mkdirSync(logDir, { recursive: true });
      const logFile = path.join(logDir, 'assistant.log');
      const fileStream = fs.createWriteStream(logFile, { flags: 'a' });
      fileStream.on('error', () => {
        // Avoid crashing process on file log write failure
      });
      streams.push({ stream: fileStream });
    } catch {
      // Fallback to stdout only if directory cannot be created
    }
  }

  const baseLogger = pino(
    {
      level: logLevel,
      redact: {
        paths: [
          'apiKey',
          'OPENAI_API_KEY',
          'password',
          'DASHBOARD_PASSWORD',
          'authorization',
          'cookie',
          '*.apiKey',
          '*.password',
          '*.token',
        ],
        censor: '[REDACTED]',
      },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    pino.multistream(streams),
  );

  let activitySink = null;

  function recordActivity(level, category, message, metadata = null, contactId = null) {
    const entry = {
      level,
      category,
      message,
      contactId,
      metadata: metadata || null,
      createdAt: new Date().toISOString(),
    };

    const pinoMethod = typeof baseLogger[level] === 'function' ? level : 'info';
    if (metadata) {
      baseLogger[pinoMethod]({ category, contactId, ...metadata }, message);
    } else {
      baseLogger[pinoMethod]({ category, contactId }, message);
    }

    if (activitySink) {
      try {
        const saved = activitySink(entry);
        if (saved) {
          appEvents.emit('log', saved);
          return saved;
        }
      } catch {
        // Never break bot flow if activity log DB write fails
      }
    }

    appEvents.emit('log', entry);
    return entry;
  }

  return {
    pino: baseLogger,
    /** Creates a quiet child logger for Baileys internal transport noise */
    createBaileysLogger() {
      return baseLogger.child({ module: 'baileys' }, { level: 'warn' });
    },
    setActivitySink(fn) {
      activitySink = fn;
    },
    info(category, message, metadata, contactId) {
      return recordActivity('info', category, message, metadata, contactId);
    },
    warn(category, message, metadata, contactId) {
      return recordActivity('warn', category, message, metadata, contactId);
    },
    error(category, message, metadata, contactId) {
      return recordActivity('error', category, message, metadata, contactId);
    },
    debug(category, message, metadata, contactId) {
      baseLogger.debug({ category, contactId, ...(metadata || {}) }, message);
    },
  };
}
