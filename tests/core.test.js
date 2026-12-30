import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDatabase } from '../src/database/db.js';
import { createRepositories } from '../src/database/repositories.js';
import { createExclusionManager } from '../src/services/exclusionManager.js';
import { createTakeoverManager } from '../src/services/takeoverManager.js';
import { createReplyRateLimiter } from '../src/services/rateLimiter.js';
import { createNotificationService, detectUrgencyHeuristic } from '../src/services/notificationService.js';
import { createCommandHandler } from '../src/services/commandHandler.js';
import { createAutoReplyHandler } from '../src/services/autoReplyHandler.js';
import { createDashboardApp } from '../src/dashboard/server.js';
import {
  normalizeExclusionIdentifier,
  normalizePhoneNumber,
  canonicalizeJid,
} from '../src/utils/phone.js';
import {
  hashPassword,
  maskSecret,
  verifyPassword,
} from '../src/utils/crypto.js';
import { createAiEngine } from '../src/services/aiEngine.js';
import { inferProviderFromEnv, getProviderPreset } from '../src/config/providers.js';

function createTestHarness({ sendNotificationFail = false } = {}) {
  const db = openDatabase(':memory:');
  const repos = createRepositories(db);
  repos.settings.seedDefaults({
    aiEnabled: true,
    replyGroups: false,
    takeoverMinutes: 30,
    urgentNotificationsEnabled: true,
    ownerNumber: '6281111111111',
    ownerName: 'Juky',
    assistantName: 'AI Assistant-nya Juky',
    memoryMaxMessages: 20,
    introGapHours: 12,
    replyDelayMs: 0,
    rateLimitPerContactPerMin: 10,
    rateLimitGlobalPerMin: 50,
    rateLimitCooldownMs: 0,
  });

  const sentMessages = [];
  const botIds = new Set();
  const aiCalls = [];

  const whatsapp = {
    getStatus: () => ({ state: 'open', connected: true, phoneNumber: '6281111111111' }),
    getOwnPhoneNumber: () => '6281111111111',
    getOwnLid: () => '999999999@lid',
    getOwnerTargetJid: () => '6281111111111@s.whatsapp.net',
    isSentByBot: (id) => botIds.has(id),
    resolvePnForLid: async () => null,
    sendTyping: async () => {},
    sendText: async (jid, text) => {
      if (sendNotificationFail && jid === '6281111111111@s.whatsapp.net' && text.includes('Juky AI Personal Assistant')) {
        throw new Error('Simulasi gagal kirim ke owner');
      }
      const messageId = `BOT_${sentMessages.length + 1}`;
      botIds.add(messageId);
      sentMessages.push({ jid, text, messageId });
      return { messageId };
    },
  };

  const exclusionManager = createExclusionManager(repos, null);
  const takeoverManager = createTakeoverManager(repos, null);
  const rateLimiter = createReplyRateLimiter(() => ({
    perContactPerMin: repos.settings.get('rateLimitPerContactPerMin', 10),
    globalPerMin: repos.settings.get('rateLimitGlobalPerMin', 50),
    cooldownMs: repos.settings.get('rateLimitCooldownMs', 0),
  }));

  const aiEngine = {
    invalidateClient: () => {},
    testConnection: async () => ({ ok: true, model: 'mock', latencyMs: 1, output: 'OK' }),
    generateReply: async (payload) => {
      aiCalls.push(payload);
      const urgent = payload.currentMessageText.toLowerCase().includes('darurat');
      return {
        reply: `Halo, gue AI Assistant-nya Juky. Pesan diterima: "${payload.currentMessageText}"`,
        isUrgent: urgent,
        urgencyLevel: urgent ? 'critical' : 'normal',
        urgencyReason: urgent ? 'Deteksi darurat dari AI' : '',
        summary: payload.currentMessageText,
        model: 'mock-model',
      };
    },
  };

  const notificationService = createNotificationService({
    repos,
    logger: null,
    getOwnerTargetJid: () => whatsapp.getOwnerTargetJid(),
    sendWhatsAppText: (jid, text) => whatsapp.sendText(jid, text),
  });

  const commandHandler = createCommandHandler({
    repos,
    takeoverManager,
    logger: null,
    getWaStatus: () => whatsapp.getStatus(),
    getOwnerTargetJid: () => whatsapp.getOwnerTargetJid(),
    sendWhatsAppText: (jid, text) => whatsapp.sendText(jid, text),
  });

  const autoReplyHandler = createAutoReplyHandler({
    repos,
    exclusionManager,
    takeoverManager,
    rateLimiter,
    aiEngine,
    notificationService,
    commandHandler,
    whatsapp,
    logger: null,
    getConfigDefaults: () => ({
      ownerName: 'Juky',
      openaiModel: 'gpt-4.1-mini',
      maxMessageAgeSeconds: 120,
    }),
  });

  return {
    db,
    repos,
    exclusionManager,
    takeoverManager,
    rateLimiter,
    aiEngine,
    whatsapp,
    autoReplyHandler,
    sentMessages,
    botIds,
    aiCalls,
  };
}

function makeWaMsg({ id, remoteJid, remoteJidAlt, fromMe = false, text, pushName = 'Teman', ageSec = 1 }) {
  return {
    key: { id, remoteJid, remoteJidAlt, fromMe },
    pushName,
    messageTimestamp: Math.floor(Date.now() / 1000) - ageSec,
    message: { conversation: text },
  };
}

test('phone normalization handles Indonesian and JID formats safely', () => {
  assert.equal(normalizePhoneNumber('0812-3456-7890'), '6281234567890');
  assert.equal(normalizePhoneNumber('+62 812 3456 7890'), '6281234567890');
  assert.equal(normalizePhoneNumber('006281234567890'), '6281234567890');
  assert.equal(normalizePhoneNumber('6281234567890:12@s.whatsapp.net'), '6281234567890');
  assert.equal(normalizePhoneNumber('12345@g.us'), null);
  assert.equal(normalizePhoneNumber('12345@lid'), null);
  assert.equal(normalizePhoneNumber('abc'), null);
  assert.equal(normalizePhoneNumber('1234'), null);

  assert.equal(canonicalizeJid('6281234567890:4@s.whatsapp.net'), '6281234567890@s.whatsapp.net');
  assert.equal(canonicalizeJid('55512345:2@lid'), '55512345@lid');

  const lidRule = normalizeExclusionIdentifier('55512345@lid');
  assert.equal(lidRule.identifierType, 'lid');
  assert.equal(lidRule.identifier, '55512345@lid');
});

test('crypto password hashing and secret masking work safely', () => {
  const hash = hashPassword('SuperSecretPass123!');
  assert.equal(verifyPassword('SuperSecretPass123!', hash), true);
  assert.equal(verifyPassword('WrongPassword', hash), false);

  const masked = maskSecret('sk-proj-abcdef1234567890WXYZ');
  assert.equal(masked, 'sk-••••••••WXYZ');
  assert.ok(!masked.includes('abcdef'));
});

test('exclusion list blocks AI processing before OpenAI for PN, remoteJidAlt, and mapped LID', async () => {
  const h = createTestHarness();
  try {
    h.exclusionManager.add({
      phone: '081299990000',
      name: 'Pak Dosen',
      category: 'Dosen',
    });

    // Direct phone match
    const res1 = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'M1', remoteJid: '6281299990000@s.whatsapp.net', text: 'Besok bimbingan jam 9' }),
      'notify',
    );
    assert.equal(res1.action, 'skipped_excluded');
    assert.equal(h.aiCalls.length, 0);
    assert.equal(h.sentMessages.length, 0);

    // LID with remoteJidAlt matching whitelisted PN (also persists lid_mapping)
    const res2 = await h.autoReplyHandler.handleMessage(
      makeWaMsg({
        id: 'M2',
        remoteJid: '777888999@lid',
        remoteJidAlt: '6281299990000@s.whatsapp.net',
        text: 'Tolong kirim revisi',
      }),
      'notify',
    );
    assert.equal(res2.action, 'skipped_excluded');
    assert.equal(h.aiCalls.length, 0);

    // Subsequent LID-only message (without alt JID) still blocked via persisted SQLite lid_mappings!
    const res3 = await h.autoReplyHandler.handleMessage(
      makeWaMsg({
        id: 'M3',
        remoteJid: '777888999@lid',
        text: 'Halo Juky',
      }),
      'notify',
    );
    assert.equal(res3.action, 'skipped_excluded');
    assert.equal(h.aiCalls.length, 0);
    assert.equal(h.sentMessages.length, 0);
  } finally {
    h.db.close();
  }
});

test('groups, duplicates, and history sync append are skipped cleanly', async () => {
  const h = createTestHarness();
  try {
    const grp = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'G1', remoteJid: '123456@g.us', text: 'Halo grup' }),
      'notify',
    );
    assert.equal(grp.action, 'ignored_group');

    const sync = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'S1', remoteJid: '628555000111@s.whatsapp.net', text: 'Pesan lama' }),
      'append',
    );
    assert.equal(sync.action, 'ignored_history_sync');

    const first = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'DUP1', remoteJid: '628555000111@s.whatsapp.net', text: 'Halo!' }),
      'notify',
    );
    assert.equal(first.action, 'replied_ai');

    const dup = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'DUP1', remoteJid: '628555000111@s.whatsapp.net', text: 'Halo!' }),
      'notify',
    );
    assert.equal(dup.action, 'ignored_duplicate');
    assert.equal(h.aiCalls.length, 1);
  } finally {
    h.db.close();
  }
});

test('takeover activates on manual owner reply, ignores bot echo, and resumes properly', async () => {
  const h = createTestHarness();
  try {
    const contactJid = '628777111222@s.whatsapp.net';

    // First incoming message -> AI replies
    const r1 = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'T1', remoteJid: contactJid, text: 'Juky dimana?' }),
      'notify',
    );
    assert.equal(r1.action, 'replied_ai');
    const botEchoId = h.sentMessages[0].messageId;

    // Bot echo upsert must NOT trigger takeover
    const echo = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: botEchoId, remoteJid: contactJid, fromMe: true, text: 'bot echo' }),
      'notify',
    );
    assert.equal(echo.action, 'ignored_bot_echo');

    const contactBefore = h.repos.contacts.findByJid(contactJid);
    assert.equal(contactBefore.takeoverActive, false);

    // Owner manually replies from phone -> triggers takeover!
    const manual = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'MAN1', remoteJid: contactJid, fromMe: true, text: 'Ini gue sendiri, bentar ya' }),
      'notify',
    );
    assert.equal(manual.action, 'takeover_activated');

    // Next contact message must be skipped during takeover
    const r2 = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'T2', remoteJid: contactJid, text: 'Oh oke siap' }),
      'notify',
    );
    assert.equal(r2.action, 'skipped_takeover');
    assert.equal(h.aiCalls.length, 1);

    // Owner resumes AI via !resume command
    const cmd = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'CMD1', remoteJid: contactJid, fromMe: true, text: '!resume' }),
      'notify',
    );
    assert.equal(cmd.action, 'command_handled');

    // Now AI replies again
    const r3 = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'T3', remoteJid: contactJid, text: 'Btw besok jadi?' }),
      'notify',
    );
    assert.equal(r3.action, 'replied_ai');
    assert.equal(h.aiCalls.length, 2);
  } finally {
    h.db.close();
  }
});

test('memory is strictly isolated per contact and reset clears intro & messages', async () => {
  const h = createTestHarness();
  try {
    await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'A1', remoteJid: '628111000001@s.whatsapp.net', text: 'Rahasia Andi' }),
      'notify',
    );
    await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'B1', remoteJid: '628222000002@s.whatsapp.net', text: 'Halo dari Budi' }),
      'notify',
    );
    await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'B2', remoteJid: '628222000002@s.whatsapp.net', text: 'Masih ingat aku?' }),
      'notify',
    );

    const budiCall = h.aiCalls[2];
    const combinedHistory = budiCall.historyMessages.map((m) => m.content).join(' ');
    assert.ok(combinedHistory.includes('Halo dari Budi'));
    assert.ok(!combinedHistory.includes('Rahasia Andi'));
    assert.equal(budiCall.needsIntro, false);

    // Reset Andi's memory -> Budi untouched, Andi needsIntro again
    const andi = h.repos.contacts.findByPhone('628111000001');
    const removed = h.repos.messages.resetContactMemory(andi.id);
    assert.ok(removed >= 2);
    assert.equal(h.repos.contacts.findById(andi.id).lastIntroAt, null);

    const budi = h.repos.contacts.findByPhone('628222000002');
    assert.ok(h.repos.messages.getByContact(budi.id).length >= 4);
  } finally {
    h.db.close();
  }
});

test('external contact cannot execute owner commands like !ai off', async () => {
  const h = createTestHarness();
  try {
    const res = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'EXT1', remoteJid: '628999000111@s.whatsapp.net', fromMe: false, text: '!ai off' }),
      'notify',
    );
    assert.equal(res.action, 'replied_ai');
    assert.equal(h.repos.settings.get('aiEnabled'), true);

    // Owner self-chat CAN turn AI off
    const off = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'OWN1', remoteJid: '6281111111111@s.whatsapp.net', fromMe: true, text: '!ai off' }),
      'notify',
    );
    assert.equal(off.action, 'command_handled');
    assert.equal(h.repos.settings.get('aiEnabled'), false);

    // External contact CANNOT change owner status with !status
    const extStatus = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'EXT2', remoteJid: '628999000111@s.whatsapp.net', fromMe: false, text: '!status hacked' }),
      'notify',
    );
    assert.equal(extStatus.action, 'skipped_ai_disabled');
    assert.notEqual(h.repos.settings.get('statusMessage'), 'hacked');

    // Owner CAN switch status using shortcut or custom text
    const st1 = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'ST1', remoteJid: '6281111111111@s.whatsapp.net', fromMe: true, text: '!status kuliah' }),
      'notify',
    );
    assert.equal(st1.action, 'command_handled');
    assert.equal(h.repos.settings.get('statusMessage'), 'Juky sedang kuliah');

    const st2 = await h.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'ST2', remoteJid: '6281111111111@s.whatsapp.net', fromMe: true, text: '!status Juky lagi UTS sampai jam 16.00' }),
      'notify',
    );
    assert.equal(st2.action, 'command_handled');
    assert.equal(h.repos.settings.get('statusMessage'), 'Juky lagi UTS sampai jam 16.00');
  } finally {
    h.db.close();
  }
});

test('urgent notification reports actual delivery status honestly', async () => {
  assert.equal(detectUrgencyHeuristic('Ada kecelakaan darurat di depan rumah!').isUrgent, true);
  assert.equal(detectUrgencyHeuristic('Halo lagi ngapain?').isUrgent, false);

  // Case 1: delivery succeeds
  const hOk = createTestHarness({ sendNotificationFail: false });
  try {
    const r = await hOk.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'U1', remoteJid: '628333444555@s.whatsapp.net', text: 'Darurat, tolong telepon balik sekarang!' }),
      'notify',
    );
    assert.equal(r.urgent, true);
    assert.equal(r.notificationDelivered, true);
    const notes = hOk.repos.notifications.list(5);
    assert.equal(notes[0].deliveryStatus, 'sent');
    const lastReplyToSender = hOk.sentMessages.find((m) => m.jid === '628333444555@s.whatsapp.net');
    assert.ok(lastReplyToSender.text.includes('sudah berhasil dikirim'));
  } finally {
    hOk.db.close();
  }

  // Case 2: delivery fails -> MUST NOT claim message was forwarded!
  const hFail = createTestHarness({ sendNotificationFail: true });
  try {
    const r = await hFail.autoReplyHandler.handleMessage(
      makeWaMsg({ id: 'U2', remoteJid: '628333444555@s.whatsapp.net', text: 'Darurat, tolong telepon balik sekarang!' }),
      'notify',
    );
    assert.equal(r.urgent, true);
    assert.equal(r.notificationDelivered, false);
    const notes = hFail.repos.notifications.list(5);
    assert.equal(notes[0].deliveryStatus, 'failed');
    const lastReplyToSender = hFail.sentMessages.find((m) => m.jid === '628333444555@s.whatsapp.net');
    assert.ok(lastReplyToSender.text.includes('belum berhasil terkirim'));
  } finally {
    hFail.db.close();
  }
});

test('rate limiter blocks spam burst per contact', () => {
  const rl = createReplyRateLimiter(() => ({
    perContactPerMin: 2,
    globalPerMin: 10,
    cooldownMs: 0,
  }));
  const t = 1_000_000;
  assert.equal(rl.checkAndConsume('a@s.whatsapp.net', t).allowed, true);
  assert.equal(rl.checkAndConsume('a@s.whatsapp.net', t + 100).allowed, true);
  assert.equal(rl.checkAndConsume('a@s.whatsapp.net', t + 200).allowed, false);
  // Different contact still allowed
  assert.equal(rl.checkAndConsume('b@s.whatsapp.net', t + 200).allowed, true);
});

test('dashboard API enforces authentication, CRUD exclusions, and never leaks secrets', async () => {
  const h = createTestHarness();
  const app = createDashboardApp({
    rootDir: process.cwd(),
    authConfig: {
      username: 'admin',
      password: 'TestPassword123!',
      hasPassword: true,
      cookieName: 'juky_test_sid',
      cookieSecure: false,
      sessionTtlHours: 1,
    },
    repos: h.repos,
    exclusionManager: h.exclusionManager,
    takeoverManager: h.takeoverManager,
    aiEngine: h.aiEngine,
    whatsapp: h.whatsapp,
    logger: null,
    emitEvent: () => {},
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Health endpoint public
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);

    // Unauthenticated API blocked
    const unauth = await fetch(`${baseUrl}/api/overview`);
    assert.equal(unauth.status, 401);

    // Login
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'TestPassword123!' }),
    });
    assert.equal(loginRes.status, 200);
    const cookieHeader = loginRes.headers.get('set-cookie');
    assert.ok(cookieHeader && cookieHeader.includes('HttpOnly'));
    const cookiePair = cookieHeader.split(';')[0];

    // Settings never returns raw apiKey field
    const settingsRes = await fetch(`${baseUrl}/api/settings`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(settingsRes.status, 200);
    const settingsJson = await settingsRes.json();
    assert.equal('apiKey' in settingsJson.openai, false);

    // Exclusions CRUD
    const createRes = await fetch(`${baseUrl}/api/exclusions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ phone: '081234567899', name: 'Ibu', category: 'Keluarga' }),
    });
    assert.equal(createRes.status, 201);
    const { exclusion } = await createRes.json();
    assert.equal(exclusion.identifier, '6281234567899');

    const delRes = await fetch(`${baseUrl}/api/exclusions/${exclusion.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookiePair },
    });
    assert.equal(delRes.status, 200);

    // Quick status endpoint
    const statusRes = await fetch(`${baseUrl}/api/settings/status`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ statusMessage: 'Juky sedang tidur' }),
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.statusMessage, 'Juky sedang tidur');

    const ovRes = await fetch(`${baseUrl}/api/overview`, { headers: { Cookie: cookiePair } });
    assert.equal(ovRes.status, 200);
    const ovJson = await ovRes.json();
    assert.equal(ovJson.statusMessage, 'Juky sedang tidur');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    h.db.close();
  }
});

test('multi-provider presets, masking, and OpenAI-compatible chat.completions mock routing work cleanly', async () => {
  assert.equal(maskSecret('AIzaSyABCDEF12345678WXYZ'), 'AIza••••••••WXYZ');
  assert.equal(maskSecret('gsk_1234567890abcdef9999'), 'gsk_••••••••9999');
  assert.equal(maskSecret('sk-or-v1-abcdef1234567777'), 'sk-or-••••••••7777');

  assert.equal(inferProviderFromEnv({ explicitProvider: 'gemini', baseUrl: '' }), 'gemini');
  assert.equal(inferProviderFromEnv({ explicitProvider: '', baseUrl: 'https://api.groq.com/openai/v1' }), 'groq');
  assert.equal(inferProviderFromEnv({ explicitProvider: '', baseUrl: '' }), 'openai');
  assert.equal(getProviderPreset('ollama').requiresApiKey, false);

  // Local mock server verifying Chat Completions routing + markdown-fenced JSON parsing
  // + fallback when temperature/response_format are rejected by a provider
  const receivedBodies = [];
  const mockServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      receivedBodies.push({ url: req.url, body });
      if (body.response_format) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'response_format json_object is unsupported for this model' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: body.model,
        choices: [{
          message: {
            content: '```json\n{"reply":"Halo, gue AI Assistant-nya Juky!","is_urgent":false,"urgency_level":"normal","urgency_reason":"","summary":"Sapaan"}\n```',
          },
        }],
      }));
    });
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const { port } = mockServer.address();

  try {
    const engine = createAiEngine({
      getConfig: () => ({
        provider: 'gemini',
        apiMode: 'chat_completions',
        apiKey: 'AIzaTestKey123456',
        requiresApiKey: true,
        baseUrl: `http://127.0.0.1:${port}/v1beta/openai/`,
        model: 'gemini-3.5-flash-lite',
        timeoutMs: 10000,
      }),
      logger: null,
    });

    const result = await engine.generateReply({
      contact: { displayName: 'Budi' },
      historyMessages: [],
      currentMessageText: 'Halo Juky',
      personality: { ownerName: 'Juky', assistantName: 'AI Assistant-nya Juky', model: 'gemini-3.5-flash-lite', temperature: 0.7, maxOutputTokens: 300 },
      needsIntro: true,
    });

    assert.equal(result.reply, 'Halo, gue AI Assistant-nya Juky!');
    assert.equal(result.isUrgent, false);
    assert.equal(receivedBodies[0].url, '/v1beta/openai/chat/completions');
    // gemini-3.5-flash-lite must omit temperature automatically
    assert.equal('temperature' in receivedBodies[0].body, false);
    // retry stripped unsupported response_format cleanly
    assert.equal(receivedBodies.length, 2);
    assert.equal('response_format' in receivedBodies[1].body, false);

    const testRes = await engine.testConnection();
    assert.equal(testRes.ok, true);
    assert.equal(testRes.provider, 'gemini');
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
  }
});
