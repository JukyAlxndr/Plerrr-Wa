import {
  canonicalizeJid,
  isBroadcastOrStatusJid,
  isGroupJid,
  isLidJid,
  isNewsletterJid,
  isPnJid,
  normalizePhoneNumber,
} from '../utils/phone.js';

/**
 * Unwraps ephemeral/view-once wrappers and extracts readable text from a Baileys WAMessage.
 */
export function extractMessageContent(rawMessage) {
  if (!rawMessage) return { text: '', messageType: 'unknown', isMediaOnly: false };

  let content = rawMessage;
  // Unwrap nested wrappers up to 4 levels deep
  for (let i = 0; i < 4; i += 1) {
    if (content.ephemeralMessage?.message) {
      content = content.ephemeralMessage.message;
    } else if (content.viewOnceMessage?.message) {
      content = content.viewOnceMessage.message;
    } else if (content.viewOnceMessageV2?.message) {
      content = content.viewOnceMessageV2.message;
    } else if (content.viewOnceMessageV2Extension?.message) {
      content = content.viewOnceMessageV2Extension.message;
    } else if (content.documentWithCaptionMessage?.message) {
      content = content.documentWithCaptionMessage.message;
    } else {
      break;
    }
  }

  if (typeof content.conversation === 'string' && content.conversation.trim()) {
    return { text: content.conversation.trim(), messageType: 'text', isMediaOnly: false };
  }
  if (typeof content.extendedTextMessage?.text === 'string' && content.extendedTextMessage.text.trim()) {
    return { text: content.extendedTextMessage.text.trim(), messageType: 'text', isMediaOnly: false };
  }
  if (content.imageMessage) {
    const cap = (content.imageMessage.caption || '').trim();
    return { text: cap, messageType: 'image', isMediaOnly: !cap };
  }
  if (content.videoMessage) {
    const cap = (content.videoMessage.caption || '').trim();
    return { text: cap, messageType: 'video', isMediaOnly: !cap };
  }
  if (content.documentMessage) {
    const cap = (content.documentMessage.caption || '').trim();
    return { text: cap, messageType: 'document', isMediaOnly: !cap };
  }
  if (content.audioMessage) {
    return { text: '', messageType: content.audioMessage.ptt ? 'voice_note' : 'audio', isMediaOnly: true };
  }
  if (content.stickerMessage) {
    return { text: '', messageType: 'sticker', isMediaOnly: true };
  }
  if (content.locationMessage || content.liveLocationMessage) {
    return { text: '', messageType: 'location', isMediaOnly: true };
  }
  if (content.contactMessage || content.contactsArrayMessage) {
    return { text: '', messageType: 'contact', isMediaOnly: true };
  }
  // Ignore protocol/reaction/key distribution messages silently
  if (
    content.protocolMessage ||
    content.senderKeyDistributionMessage ||
    content.reactionMessage ||
    content.pollUpdateMessage ||
    content.keepInChatMessage
  ) {
    return { text: '', messageType: 'ignore', isMediaOnly: false };
  }

  return { text: '', messageType: 'other', isMediaOnly: false };
}

function getMessageTimestampMs(msg) {
  const rawTs = msg?.messageTimestamp;
  if (rawTs === undefined || rawTs === null) return Date.now();
  const num = typeof rawTs === 'object' && typeof rawTs.toNumber === 'function'
    ? rawTs.toNumber()
    : Number(rawTs);
  if (!Number.isFinite(num) || num <= 0) return Date.now();
  return num > 1e12 ? num : num * 1000;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Orchestrates the complete WhatsApp message handling pipeline:
 * Dedup -> Self-bot guard -> Group/Status guard -> Owner command -> Manual takeover
 * -> Contact upsert -> EXCLUSION CHECK (BEFORE AI!) -> Global AI toggle
 * -> Takeover active check -> Rate limit -> AI engine -> Re-check race guard
 * -> Urgent notification -> Truthful send -> Memory & Stats update.
 */
export function createAutoReplyHandler({
  repos,
  exclusionManager,
  takeoverManager,
  rateLimiter,
  aiEngine,
  notificationService,
  commandHandler,
  whatsapp,
  logger,
  getConfigDefaults,
  emitEvent = null,
}) {
  function syncLidMappingFromKey(remoteJid, remoteJidAlt) {
    if (!remoteJid || !remoteJidAlt) return;
    const cleanA = canonicalizeJid(remoteJid);
    const cleanB = canonicalizeJid(remoteJidAlt);
    if (!cleanA || !cleanB) return;

    if (isLidJid(cleanA) && isPnJid(cleanB)) {
      const pn = normalizePhoneNumber(cleanB);
      if (pn) repos.lidMappings.upsert(cleanA, pn);
    } else if (isPnJid(cleanA) && isLidJid(cleanB)) {
      const pn = normalizePhoneNumber(cleanA);
      if (pn) repos.lidMappings.upsert(cleanB, pn);
    }
  }

  function isSelfChatJid(remoteJid, remoteJidAlt) {
    const ownPn = whatsapp.getOwnPhoneNumber?.();
    const ownLid = whatsapp.getOwnLid?.();
    const cleanRemote = canonicalizeJid(remoteJid);
    const cleanAlt = canonicalizeJid(remoteJidAlt);

    if (ownPn) {
      if (cleanRemote && isPnJid(cleanRemote) && normalizePhoneNumber(cleanRemote) === ownPn) return true;
      if (cleanAlt && isPnJid(cleanAlt) && normalizePhoneNumber(cleanAlt) === ownPn) return true;
    }
    if (ownLid) {
      if (cleanRemote && cleanRemote === ownLid) return true;
      if (cleanAlt && cleanAlt === ownLid) return true;
    }
    return false;
  }

  function needsIntroduction(contact) {
    if (!contact.lastIntroAt) return true;
    const gapHours = Math.max(1, Number(repos.settings.get('introGapHours', 12)) || 12);
    const lastMs = Date.parse(contact.lastIntroAt);
    if (!Number.isFinite(lastMs)) return true;
    return Date.now() - lastMs > gapHours * 3600 * 1000;
  }

  function getPersonalityConfig() {
    const defaults = getConfigDefaults();
    return {
      ownerName: repos.settings.get('ownerName', defaults.ownerName || 'Juky'),
      assistantName: repos.settings.get('assistantName', `AI Assistant-nya ${defaults.ownerName || 'Juky'}`),
      tone: repos.settings.get(
        'tone',
        'Santai, ramah, sopan, natural pakai bahasa Indonesia sehari-hari (boleh pakai gue/kamu atau aku/kamu sesuai konteks).',
      ),
      introTemplate: repos.settings.get(
        'introTemplate',
        `Halo, gue AI Assistant-nya ${defaults.ownerName || 'Juky'}. ${defaults.ownerName || 'Juky'} lagi sibuk, ada yang mau disampaikan?`,
      ),
      statusMessage: repos.settings.get('statusMessage', `${defaults.ownerName || 'Juky'} lagi sibuk atau istirahat`),
      ownerFacts: repos.settings.get('ownerFacts', ''),
      customInstructions: repos.settings.get('customInstructions', ''),
      model: repos.settings.get('aiModel', repos.settings.get('openaiModel', defaults.openaiModel || 'gemini-3.5-flash-lite')),
      temperature: Number(repos.settings.get('temperature', 0.7)),
      maxOutputTokens: Number(repos.settings.get('maxOutputTokens', 400)),
    };
  }

  async function resolveContactIds(remoteJid, remoteJidAlt) {
    const cleanRemote = canonicalizeJid(remoteJid);
    const cleanAlt = canonicalizeJid(remoteJidAlt);
    let phoneNumber = null;
    let lid = null;

    if (cleanRemote && isPnJid(cleanRemote)) phoneNumber = normalizePhoneNumber(cleanRemote);
    if (cleanRemote && isLidJid(cleanRemote)) lid = cleanRemote;
    if (!phoneNumber && cleanAlt && isPnJid(cleanAlt)) phoneNumber = normalizePhoneNumber(cleanAlt);
    if (!lid && cleanAlt && isLidJid(cleanAlt)) lid = cleanAlt;

    if (!phoneNumber && lid) {
      phoneNumber = repos.lidMappings.getPhoneByLid(lid);
      if (!phoneNumber && whatsapp.resolvePnForLid) {
        const resolved = await whatsapp.resolvePnForLid(lid);
        if (resolved) {
          const pn = normalizePhoneNumber(resolved);
          if (pn) {
            phoneNumber = pn;
            repos.lidMappings.upsert(lid, pn);
          }
        }
      }
    }

    return {
      canonicalJid: phoneNumber ? `${phoneNumber}@s.whatsapp.net` : (cleanRemote || remoteJid),
      phoneNumber,
      lid,
    };
  }

  async function handleMessage(msg, upsertType = 'notify') {
    // Only react to live incoming/outgoing notifications (skip historical sync append)
    if (upsertType !== 'notify') return { action: 'ignored_history_sync' };
    if (!msg || !msg.key || !msg.message) return { action: 'ignored_invalid' };

    const waMessageId = msg.key.id || null;
    const remoteJid = msg.key.remoteJid;
    const remoteJidAlt = msg.key.remoteJidAlt || null;
    const fromMe = Boolean(msg.key.fromMe);

    if (!remoteJid) return { action: 'ignored_no_jid' };

    // Always ignore broadcast/status/newsletters
    if (isBroadcastOrStatusJid(remoteJid) || isNewsletterJid(remoteJid)) {
      return { action: 'ignored_channel_or_status' };
    }

    // Never process bot's own generated replies (critical to avoid takeover self-trigger loop!)
    if (fromMe && waMessageId && whatsapp.isSentByBot?.(waMessageId)) {
      return { action: 'ignored_bot_echo' };
    }

    // Persist any PN <-> LID mapping seen in this message key
    syncLidMappingFromKey(remoteJid, remoteJidAlt);

    // Reject groups by default
    const replyGroups = Boolean(repos.settings.get('replyGroups', false));
    if (isGroupJid(remoteJid) && !replyGroups) {
      return { action: 'ignored_group' };
    }

    // Ignore stale backlog messages older than configured threshold
    const maxAgeSec = Math.max(15, Number(getConfigDefaults().maxMessageAgeSeconds) || 120);
    const msgTsMs = getMessageTimestampMs(msg);
    if (Date.now() - msgTsMs > maxAgeSec * 1000) {
      return { action: 'ignored_stale' };
    }

    const extracted = extractMessageContent(msg.message);
    if (extracted.messageType === 'ignore') {
      return { action: 'ignored_protocol' };
    }

    const isSelfChat = isSelfChatJid(remoteJid, remoteJidAlt);
    const ids = await resolveContactIds(remoteJid, remoteJidAlt);

    // Deduplicate message IDs atomically in SQLite
    if (waMessageId && !repos.processedMessages.mark(waMessageId, ids.canonicalJid, fromMe ? 'outgoing' : 'incoming')) {
      return { action: 'ignored_duplicate' };
    }

    // Check owner WhatsApp commands FIRST (strictly fromMe === true)
    if (fromMe && extracted.text.startsWith('!')) {
      const chatContact = !isSelfChat && !isGroupJid(remoteJid)
        ? repos.contacts.upsert({
          canonicalJid: ids.canonicalJid,
          phoneNumber: ids.phoneNumber,
          lid: ids.lid,
        })
        : null;

      const handled = await commandHandler.tryHandle({
        text: extracted.text,
        isOwnerSender: true,
        isSelfChat,
        chatJid: remoteJid,
        chatContact,
      });
      if (handled) return { action: 'command_handled' };
    }

    // Manual outgoing reply from owner in a direct chat triggers automatic Takeover Mode
    if (fromMe) {
      if (isSelfChat || isGroupJid(remoteJid)) {
        return { action: 'ignored_self_chat' };
      }

      const contact = repos.contacts.upsert({
        canonicalJid: ids.canonicalJid,
        phoneNumber: ids.phoneNumber,
        lid: ids.lid,
      });

      const recordedText = extracted.text || `[${extracted.messageType}]`;
      const savedMsg = repos.messages.add({
        contactId: contact.id,
        waMessageId,
        direction: 'outgoing_manual',
        senderLabel: repos.settings.get('ownerName', 'Juky'),
        content: recordedText,
        messageType: extracted.messageType,
      });
      repos.contacts.incrementManualReply(contact.id);
      repos.stats.increment('manualReply');

      const updatedContact = takeoverManager.start(contact.id, {
        reason: 'manual_owner_reply',
      });

      emitEvent?.('message', { contact: updatedContact, message: savedMsg });
      emitEvent?.('stats', repos.stats.getSummary(7));
      return { action: 'takeover_activated', contactId: contact.id };
    }

    // Ignore incoming from own account (unless somehow from another device)
    if (isSelfChat) {
      return { action: 'ignored_self' };
    }

    // Persist incoming contact & message (even if excluded/AI off, so owner sees history & stats)
    const contact = repos.contacts.upsert({
      canonicalJid: ids.canonicalJid,
      phoneNumber: ids.phoneNumber,
      lid: ids.lid,
      pushName: msg.pushName || null,
    });

    const incomingContent = extracted.text || `[Pesan ${extracted.messageType}]`;
    const incomingMsg = repos.messages.add({
      contactId: contact.id,
      waMessageId,
      direction: 'incoming',
      senderLabel: contact.displayName,
      content: incomingContent,
      messageType: extracted.messageType,
    });
    repos.contacts.incrementIncoming(contact.id);
    repos.stats.increment('incoming');

    emitEvent?.('message', { contact: repos.contacts.findById(contact.id), message: incomingMsg });
    emitEvent?.('stats', repos.stats.getSummary(7));

    // =========================================================================
    // GATE 1 (MANDATORY): EXCLUSION / WHITELIST CHECK BEFORE ANY AI PROCESSING
    // =========================================================================
    const exclusionCheck = await exclusionManager.findExclusion({
      remoteJid,
      remoteJidAlt,
      phoneNumber: ids.phoneNumber,
      lid: ids.lid,
      resolvePnForLid: whatsapp.resolvePnForLid,
    });

    if (exclusionCheck.excluded) {
      repos.stats.increment('excludedSkipped');
      logger?.info(
        'exclusion',
        `Pesan dari ${contact.displayName} dilewati — masuk daftar pengecualian (${exclusionCheck.rule.name} · ${exclusionCheck.rule.category}). AI tidak memproses pesan ini.`,
        { ruleId: exclusionCheck.rule.id, identifier: exclusionCheck.rule.identifier },
        contact.id,
      );
      emitEvent?.('stats', repos.stats.getSummary(7));
      return { action: 'skipped_excluded', ruleId: exclusionCheck.rule.id };
    }

    // =========================================================================
    // GATE 2: GLOBAL AI ON/OFF
    // =========================================================================
    const aiEnabled = Boolean(repos.settings.get('aiEnabled', true));
    if (!aiEnabled) {
      logger?.debug('auto_reply', `AI nonaktif, pesan dari ${contact.displayName} tidak dibalas.`, {}, contact.id);
      return { action: 'skipped_ai_disabled' };
    }

    // =========================================================================
    // GATE 3: TAKEOVER MODE ACTIVE FOR THIS CONTACT
    // =========================================================================
    if (takeoverManager.isActive(contact)) {
      const remMins = takeoverManager.getRemainingMinutes(contact);
      logger?.info(
        'takeover',
        `Pesan dari ${contact.displayName} dilewati karena Takeover Mode aktif (${remMins} menit tersisa).`,
        { remainingMinutes: remMins },
        contact.id,
      );
      return { action: 'skipped_takeover', remainingMinutes: remMins };
    }

    // =========================================================================
    // GATE 4: RATE LIMIT (Per-contact + Cooldown + Global cap)
    // =========================================================================
    const limitResult = rateLimiter.checkAndConsume(contact.canonicalJid);
    if (!limitResult.allowed) {
      logger?.warn(
        'rate_limit',
        `Auto-reply ke ${contact.displayName} ditahan oleh rate limit (${limitResult.reason}).`,
        { retryAfterMs: limitResult.retryAfterMs },
        contact.id,
      );
      return { action: 'skipped_rate_limit', reason: limitResult.reason };
    }

    // =========================================================================
    // GATE 5: MEDIA-ONLY / NON-TEXT MESSAGE
    // =========================================================================
    if (extracted.isMediaOnly || !extracted.text) {
      const ownerName = repos.settings.get('ownerName', 'Juky');
      const assistantName = repos.settings.get('assistantName', `AI Assistant-nya ${ownerName}`);
      const politeNotice = `Halo, gue ${assistantName}. Saat ini gue cuma bisa baca pesan teks aja ya, belum bisa buka ${extracted.messageType.replace('_', ' ')}. Kalau ada hal penting, boleh tulis lewat teks aja biar bisa gue catat.`;
      try {
        const sent = await whatsapp.sendText(remoteJid, politeNotice);
        const outMsg = repos.messages.add({
          contactId: contact.id,
          waMessageId: sent.messageId,
          direction: 'outgoing_ai',
          senderLabel: assistantName,
          content: politeNotice,
          messageType: 'text',
        });
        repos.contacts.incrementAiReply(contact.id);
        repos.stats.increment('aiReply');
        if (needsIntroduction(contact)) {
          repos.contacts.updateIntroTime(contact.id);
        }
        emitEvent?.('message', { contact: repos.contacts.findById(contact.id), message: outMsg });
        emitEvent?.('stats', repos.stats.getSummary(7));
        return { action: 'replied_media_notice' };
      } catch (err) {
        repos.stats.increment('error');
        logger?.error('auto_reply', `Gagal mengirim info media-only ke ${contact.displayName}: ${err.message}`, {}, contact.id);
        return { action: 'error_send_media_notice' };
      }
    }

    // =========================================================================
    // GATE 6: AI ENGINE (Isolated per-contact memory)
    // =========================================================================
    const personality = getPersonalityConfig();
    const maxMemory = Math.min(60, Math.max(4, Number(repos.settings.get('memoryMaxMessages', 20)) || 20));
    // Fetch strictly this contact's history excluding the brand-new message row we just saved
    const rawHistory = repos.messages.getRecentForMemory(contact.id, maxMemory + 1);
    const historyMessages = rawHistory.filter((m) => m.id !== incomingMsg.id).slice(-maxMemory);
    const shouldIntro = needsIntroduction(contact);

    const heuristic = notificationService.detectUrgencyHeuristic(extracted.text);

    // Optional typing indicator & short natural delay
    const replyDelayMs = Math.min(4000, Math.max(0, Number(repos.settings.get('replyDelayMs', 900)) || 0));
    await whatsapp.sendTyping?.(remoteJid, true);

    let aiResult;
    try {
      const [generated] = await Promise.all([
        aiEngine.generateReply({
          contact,
          historyMessages,
          currentMessageText: extracted.text,
          personality,
          needsIntro: shouldIntro,
        }),
        replyDelayMs > 0 ? sleep(replyDelayMs) : Promise.resolve(),
      ]);
      aiResult = generated;
    } catch (err) {
      await whatsapp.sendTyping?.(remoteJid, false);
      repos.stats.increment('error');
      const errMsg = err instanceof Error ? err.message : String(err);
      logger?.error('ai', `Gagal memproses AI untuk ${contact.displayName}: ${errMsg}`, { code: err?.code || null }, contact.id);

      // Still notify owner if local heuristic flagged urgent message even though AI failed!
      if (heuristic.isUrgent) {
        await notificationService.notifyOwnerIfUrgent({
          contact,
          messageText: extracted.text,
          heuristic,
        });
      }
      emitEvent?.('stats', repos.stats.getSummary(7));
      return { action: 'error_ai', error: errMsg };
    }

    await whatsapp.sendTyping?.(remoteJid, false);

    // =========================================================================
    // GATE 7: RE-CHECK STATE AFTER ASYNC AI CALL (Race-condition guard)
    // =========================================================================
    if (!Boolean(repos.settings.get('aiEnabled', true))) {
      logger?.info('auto_reply', `Balasan AI untuk ${contact.displayName} dibatalkan karena AI dimatikan saat memproses.`, {}, contact.id);
      return { action: 'aborted_ai_disabled' };
    }
    const recheckExclusion = await exclusionManager.findExclusion({
      remoteJid,
      remoteJidAlt,
      phoneNumber: ids.phoneNumber,
      lid: ids.lid,
      resolvePnForLid: whatsapp.resolvePnForLid,
    });
    if (recheckExclusion.excluded) {
      logger?.info('exclusion', `Balasan AI untuk ${contact.displayName} dibatalkan karena masuk whitelist saat memproses.`, {}, contact.id);
      return { action: 'aborted_excluded' };
    }
    if (takeoverManager.isActive(contact.id)) {
      logger?.info('takeover', `Balasan AI untuk ${contact.displayName} dibatalkan karena takeover aktif saat memproses.`, {}, contact.id);
      return { action: 'aborted_takeover' };
    }

    // =========================================================================
    // GATE 8: URGENT NOTIFICATION (Verify delivery BEFORE replying honestly)
    // =========================================================================
    const notifyResult = await notificationService.notifyOwnerIfUrgent({
      contact,
      messageText: extracted.text,
      aiAssessment: aiResult,
      heuristic,
    });

    let finalReply = aiResult.reply;
    if (notifyResult.triggered) {
      if (notifyResult.delivered) {
        finalReply += `\n\n(Update sistem: notifikasi pesan penting ini sudah berhasil dikirim ke chat pribadi ${personality.ownerName}.)`;
      } else {
        finalReply += `\n\n(Update sistem: notifikasi ke ${personality.ownerName} belum berhasil terkirim saat ini, tapi pesanmu tetap tersimpan di dashboard.)`;
      }
    }

    // =========================================================================
    // GATE 9: SEND REPLY & PERSIST MEMORY
    // =========================================================================
    try {
      const sent = await whatsapp.sendText(remoteJid, finalReply);
      const outMsg = repos.messages.add({
        contactId: contact.id,
        waMessageId: sent.messageId,
        direction: 'outgoing_ai',
        senderLabel: personality.assistantName,
        content: finalReply,
        messageType: 'text',
        isUrgent: notifyResult.triggered,
        metadata: {
          model: aiResult.model,
          urgencyLevel: aiResult.urgencyLevel,
          notificationDelivered: notifyResult.triggered ? notifyResult.delivered : null,
        },
      });
      repos.contacts.incrementAiReply(contact.id);
      repos.stats.increment('aiReply');
      if (shouldIntro) {
        repos.contacts.updateIntroTime(contact.id);
      }

      logger?.info(
        'auto_reply',
        `Balasan AI terkirim ke ${contact.displayName}${notifyResult.triggered ? ' [URGENT]' : ''}.`,
        { model: aiResult.model, urgent: notifyResult.triggered },
        contact.id,
      );

      emitEvent?.('message', { contact: repos.contacts.findById(contact.id), message: outMsg });
      emitEvent?.('stats', repos.stats.getSummary(7));
      return { action: 'replied_ai', urgent: notifyResult.triggered, notificationDelivered: notifyResult.delivered };
    } catch (err) {
      repos.stats.increment('error');
      const errMsg = err instanceof Error ? err.message : String(err);
      logger?.error('auto_reply', `Gagal mengirim balasan AI ke ${contact.displayName}: ${errMsg}`, {}, contact.id);
      emitEvent?.('stats', repos.stats.getSummary(7));
      return { action: 'error_send_reply', error: errMsg };
    }
  }

  return { handleMessage };
}
