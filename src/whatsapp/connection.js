import fs from 'node:fs';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  generateMessageIDV2,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import qrcodeTerminal from 'qrcode-terminal';
import { canonicalizeJid, isLidJid, isPnJid, normalizePhoneNumber } from '../utils/phone.js';

const MAX_TRACKED_BOT_IDS = 1500;

/**
 * Manages the Baileys v7 WhatsApp Web socket connection, QR pairing,
 * LID <-> PN mapping persistence, exponential-backoff reconnects,
 * and race-free bot message ID tracking.
 */
export function createWhatsAppManager({ sessionDir, repos, logger, onMessage, emitEvent = null }) {
  let sock = null;
  let state = 'disconnected'; // disconnected | connecting | qr | open | logged_out | error
  let qrDataUrl = null;
  let lastDisconnectReason = null;
  let connectedAt = null;
  let reconnectAttempts = 0;
  let reconnectTimer = null;
  let isShuttingDown = false;
  let isStarting = false;

  // Ordered insertion Set of bot-sent WhatsApp message IDs to prevent self-takeover loops
  const sentByBotIds = new Set();

  function trackBotMessageId(id) {
    if (!id) return;
    sentByBotIds.add(id);
    if (sentByBotIds.size > MAX_TRACKED_BOT_IDS) {
      const first = sentByBotIds.values().next().value;
      if (first) sentByBotIds.delete(first);
    }
  }

  function isSentByBot(id) {
    return Boolean(id && sentByBotIds.has(id));
  }

  function getOwnPhoneNumber() {
    const rawId = sock?.user?.id;
    if (!rawId) return null;
    return normalizePhoneNumber(rawId);
  }

  function getOwnLid() {
    const rawLid = sock?.user?.lid;
    if (!rawLid) return null;
    return canonicalizeJid(rawLid);
  }

  function getOwnerTargetJid() {
    const ownPhone = getOwnPhoneNumber();
    if (ownPhone) return `${ownPhone}@s.whatsapp.net`;
    const ownLid = getOwnLid();
    if (ownLid) return ownLid;
    return null;
  }

  function getStatus() {
    return {
      state,
      connected: state === 'open',
      phoneNumber: getOwnPhoneNumber(),
      userName: sock?.user?.name || null,
      qrDataUrl,
      lastDisconnectReason,
      reconnectAttempts,
      connectedAt,
    };
  }

  function publishStatus() {
    emitEvent?.('wa_status', getStatus());
  }

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect(delayMs = null) {
    if (isShuttingDown) return;
    clearReconnectTimer();
    const backoffMs = delayMs ?? Math.min(30_000, 2000 * Math.pow(2, Math.min(reconnectAttempts, 4)));
    reconnectAttempts += 1;
    logger?.info('whatsapp', `Mencoba menghubungkan ulang WhatsApp dalam ${Math.round(backoffMs / 1000)} detik (percobaan #${reconnectAttempts})...`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      start().catch((err) => {
        logger?.error('whatsapp', `Gagal reconnect WhatsApp: ${err.message}`);
      });
    }, backoffMs);
  }

  function saveContactsMappings(contacts = []) {
    for (const c of contacts) {
      if (!c) continue;
      // Baileys v7 Contact structure: id may be LID with phoneNumber, or PN with lid
      const id = c.id ? canonicalizeJid(c.id) : null;
      const lidField = c.lid ? canonicalizeJid(c.lid) : null;
      const pnField = c.phoneNumber ? normalizePhoneNumber(c.phoneNumber) : null;

      if (id && isLidJid(id) && pnField) {
        repos.lidMappings.upsert(id, pnField);
      } else if (id && isPnJid(id) && lidField && isLidJid(lidField)) {
        const pn = normalizePhoneNumber(id);
        if (pn) repos.lidMappings.upsert(lidField, pn);
      }
    }
  }

  async function resolvePnForLid(lidJid) {
    const cleanLid = canonicalizeJid(lidJid);
    if (!cleanLid || !isLidJid(cleanLid)) return null;

    const cached = repos.lidMappings.getPhoneByLid(cleanLid);
    if (cached) return cached;

    try {
      const pn = await sock?.signalRepository?.lidMapping?.getPNForLID?.(cleanLid);
      if (pn) {
        const normalized = normalizePhoneNumber(pn);
        if (normalized) {
          repos.lidMappings.upsert(cleanLid, normalized);
          return normalized;
        }
      }
    } catch {
      // Ignore lookup miss
    }
    return null;
  }

  async function start() {
    if (isStarting || isShuttingDown) return;
    isStarting = true;
    clearReconnectTimer();

    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      state = 'connecting';
      lastDisconnectReason = null;
      publishStatus();

      const { state: authState, saveCreds } = await useMultiFileAuthState(sessionDir);
      const baileysLogger = logger.createBaileysLogger();

      let versionOption;
      try {
        const { version, isLatest } = await fetchLatestBaileysVersion();
        versionOption = version;
        logger?.debug('whatsapp', `Menggunakan WA Web v${version.join('.')} (latest: ${isLatest})`);
      } catch (err) {
        logger?.warn('whatsapp', `Tidak bisa cek versi WA Web terbaru (${err.message}), memakai default Baileys.`);
      }

      const socketConfig = {
        logger: baileysLogger,
        auth: {
          creds: authState.creds,
          keys: makeCacheableSignalKeyStore(authState.keys, baileysLogger),
        },
        browser: ['Juky AI Assistant', 'Chrome', '120.0.0'],
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        connectTimeoutMs: 30_000,
        keepAliveIntervalMs: 25_000,
      };
      if (versionOption) socketConfig.version = versionOption;

      // Clean up old socket listener if restarting
      if (sock) {
        try {
          sock.ev.removeAllListeners();
          sock.end(new Error('Reinitializing socket'));
        } catch {
          // Ignore close errors
        }
      }

      const newSock = makeWASocket(socketConfig);
      sock = newSock;

      newSock.ev.on('creds.update', async () => {
        try {
          await saveCreds();
        } catch (err) {
          logger?.error('whatsapp', `Gagal menyimpan kredensial WhatsApp: ${err.message}`);
        }
      });

      // Persist LID <-> PN mappings from Baileys v7 events
      newSock.ev.on('lid-mapping.update', (mapping) => {
        if (mapping?.lid && mapping?.pn) {
          const ok = repos.lidMappings.upsert(mapping.lid, mapping.pn);
          if (ok) {
            logger?.debug('whatsapp', `LID mapping tersimpan: ${mapping.lid} <-> ${mapping.pn}`);
          }
        }
      });

      newSock.ev.on('messaging-history.set', ({ contacts, lidPnMappings }) => {
        if (Array.isArray(lidPnMappings)) {
          for (const m of lidPnMappings) {
            if (m?.lid && m?.pn) repos.lidMappings.upsert(m.lid, m.pn);
          }
        }
        if (Array.isArray(contacts)) {
          saveContactsMappings(contacts);
        }
      });

      newSock.ev.on('contacts.upsert', (contacts) => saveContactsMappings(contacts));
      newSock.ev.on('contacts.update', (contacts) => saveContactsMappings(contacts));

      newSock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          state = 'qr';
          try {
            qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          } catch (err) {
            logger?.error('whatsapp', `Gagal membuat gambar QR untuk dashboard: ${err.message}`);
            qrDataUrl = null;
          }
          console.log('\n[Juky AI Assistant] Scan QR code WhatsApp di bawah ini (atau lewat Dashboard Web):\n');
          qrcodeTerminal.generate(qr, { small: true });
          logger?.info('whatsapp', 'QR Code baru tersedia. Silakan scan lewat WhatsApp > Perangkat Tertaut.');
          publishStatus();
        }

        if (connection === 'open') {
          state = 'open';
          qrDataUrl = null;
          reconnectAttempts = 0;
          lastDisconnectReason = null;
          connectedAt = new Date().toISOString();
          const phone = getOwnPhoneNumber();
          logger?.info('whatsapp', `WhatsApp berhasil terhubung! (${phone || newSock.user?.id || 'connected'})`);
          publishStatus();
        }

        if (connection === 'close') {
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const errMessage = lastDisconnect?.error?.message || 'Koneksi terputus';
          lastDisconnectReason = `${statusCode || 'unknown'}: ${errMessage}`;
          connectedAt = null;
          qrDataUrl = null;

          if (isShuttingDown) {
            state = 'disconnected';
            publishStatus();
            return;
          }

          if (statusCode === DisconnectReason.loggedOut) {
            state = 'logged_out';
            logger?.warn('whatsapp', 'Sesi WhatsApp logged out. Silakan reset sesi dan scan QR ulang dari dashboard.');
            publishStatus();
            return;
          }

          if (statusCode === DisconnectReason.restartRequired) {
            state = 'connecting';
            logger?.info('whatsapp', 'WhatsApp meminta restart koneksi setelah pairing. Menyambung ulang...');
            publishStatus();
            scheduleReconnect(1000);
            return;
          }

          if (statusCode === DisconnectReason.badSession) {
            state = 'error';
            logger?.error('whatsapp', 'Sesi WhatsApp rusak (badSession). Hapus/reset sesi dari dashboard lalu scan QR ulang.');
            publishStatus();
            return;
          }

          state = 'disconnected';
          logger?.warn('whatsapp', `Koneksi WhatsApp terputus (${lastDisconnectReason}).`);
          publishStatus();
          scheduleReconnect();
        }
      });

      newSock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (!Array.isArray(messages)) return;
        for (const m of messages) {
          try {
            await onMessage?.(m, type);
          } catch (err) {
            logger?.error('auto_reply', `Error tak terduga saat memproses pesan: ${err.message}`);
          }
        }
      });
    } catch (err) {
      state = 'error';
      lastDisconnectReason = err.message;
      logger?.error('whatsapp', `Gagal menginisialisasi Baileys: ${err.message}`);
      publishStatus();
      if (!isShuttingDown) {
        scheduleReconnect();
      }
    } finally {
      isStarting = false;
    }
  }

  async function sendText(jid, text) {
    if (!sock || state !== 'open') {
      throw new Error('WhatsApp belum terhubung.');
    }
    const cleanText = String(text ?? '').trim();
    if (!cleanText) {
      throw new Error('Isi pesan kosong.');
    }

    // Pre-generate and register message ID BEFORE sendMessage to eliminate upsert race conditions
    const messageId = generateMessageIDV2(sock.user?.id);
    trackBotMessageId(messageId);

    const sent = await sock.sendMessage(jid, { text: cleanText }, { messageId });
    const confirmedId = sent?.key?.id || messageId;
    trackBotMessageId(confirmedId);
    return { messageId: confirmedId, raw: sent };
  }

  async function sendTyping(jid, active = true) {
    if (!sock || state !== 'open') return;
    try {
      await sock.sendPresenceUpdate(active ? 'composing' : 'paused', jid);
    } catch {
      // Presence update is cosmetic; ignore failures
    }
  }

  async function reconnect() {
    clearReconnectTimer();
    reconnectAttempts = 0;
    isShuttingDown = false;
    await start();
  }

  async function logoutAndReset() {
    clearReconnectTimer();
    qrDataUrl = null;
    connectedAt = null;
    reconnectAttempts = 0;

    if (sock) {
      try {
        await sock.logout();
      } catch {
        // Ignore logout errors if already closed
      }
      try {
        sock.ev.removeAllListeners();
        sock.end(new Error('User logged out'));
      } catch {
        // Ignore close errors
      }
      sock = null;
    }

    // Remove saved session folder so a fresh QR can be generated
    try {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    } catch (err) {
      logger?.warn('whatsapp', `Gagal membersihkan folder session: ${err.message}`);
    }

    state = 'disconnected';
    lastDisconnectReason = 'Logged out by owner';
    logger?.info('whatsapp', 'Sesi WhatsApp di-logout & direset. Menyiapkan QR Code baru...');
    publishStatus();

    await start();
  }

  async function stop() {
    isShuttingDown = true;
    clearReconnectTimer();
    if (sock) {
      try {
        sock.ev.removeAllListeners();
        sock.end(new Error('Graceful shutdown'));
      } catch {
        // Ignore shutdown errors
      }
      sock = null;
    }
    state = 'disconnected';
  }

  return {
    start,
    stop,
    reconnect,
    logoutAndReset,
    sendText,
    sendTyping,
    isSentByBot,
    getStatus,
    getOwnPhoneNumber,
    getOwnLid,
    getOwnerTargetJid,
    resolvePnForLid,
  };
}
