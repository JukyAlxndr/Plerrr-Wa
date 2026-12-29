import { normalizePhoneNumber, phoneToJid } from '../utils/phone.js';

/**
 * Handles owner-only WhatsApp commands:
 *   !ai on
 *   !ai off
 *   !ai status
 *   !takeover [nomor_opsional]
 *   !resume [nomor_opsional]
 *   !reset [nomor_opsional]
 *   !help
 *
 * Security: Commands are strictly restricted to owner messages (fromMe === true).
 * Safety: When executed inside an external contact's chat, confirmation output
 * is routed to the owner's self-chat so external contacts never see bot internals.
 */
export function createCommandHandler({
  repos,
  takeoverManager,
  logger,
  getWaStatus,
  getOwnerTargetJid,
  sendWhatsAppText,
  emitEvent = null,
}) {
  function resolveTargetContact({ argPhone, isSelfChat, chatContact }) {
    if (argPhone) {
      const normalized = normalizePhoneNumber(argPhone);
      if (!normalized) {
        return { error: `Nomor "${argPhone}" tidak valid. Gunakan format contoh: 081234567890 atau 6281234567890.` };
      }
      const existing = repos.contacts.findByPhone(normalized);
      if (existing) return { contact: existing };
      return {
        contact: repos.contacts.upsert({
          canonicalJid: phoneToJid(normalized),
          phoneNumber: normalized,
        }),
      };
    }

    if (!isSelfChat && chatContact) {
      return { contact: chatContact };
    }

    return {
      error: 'Sertakan nomor tujuan jika dijalankan di chat pribadi (self-chat), contoh: !takeover 081234567890.',
    };
  }

  async function replyToOwner({ isSelfChat, chatJid, text }) {
    const ownerSelfJid = getOwnerTargetJid?.();
    const destination = isSelfChat ? chatJid : (ownerSelfJid || null);
    if (!destination) {
      logger?.warn('command', 'Tidak ada tujuan self-chat untuk membalas command.');
      return;
    }
    try {
      await sendWhatsAppText(destination, text);
    } catch (err) {
      logger?.error('command', `Gagal mengirim balasan command: ${err.message}`);
    }
  }

  async function tryHandle({ text, isOwnerSender, isSelfChat, chatJid, chatContact }) {
    if (!isOwnerSender) return false;
    if (!text || typeof text !== 'string') return false;

    const trimmed = text.trim();
    if (!trimmed.startsWith('!')) return false;

    const parts = trimmed.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const sub = (parts[1] || '').toLowerCase();

    // Match !ai on / !ai off / !ai status
    if (cmd === '!ai') {
      if (sub === 'on') {
        repos.settings.set('aiEnabled', true);
        logger?.info('command', 'AI auto-reply diaktifkan lewat command WhatsApp (!ai on).');
        emitEvent?.('settings', { aiEnabled: true });
        await replyToOwner({
          isSelfChat,
          chatJid,
          text: '✅ AI Auto-Reply *AKTIF*.\nPesan pribadi dari kontak non-whitelist akan dibalas otomatis.',
        });
        return true;
      }

      if (sub === 'off') {
        repos.settings.set('aiEnabled', false);
        logger?.info('command', 'AI auto-reply dinonaktifkan lewat command WhatsApp (!ai off).');
        emitEvent?.('settings', { aiEnabled: false });
        await replyToOwner({
          isSelfChat,
          chatJid,
          text: '⏸️ AI Auto-Reply *NONAKTIF*.\nSemua balasan otomatis dihentikan sementara.',
        });
        return true;
      }

      if (sub === 'status' || sub === '') {
        const aiEnabled = Boolean(repos.settings.get('aiEnabled', true));
        const waStatus = getWaStatus?.() || { state: 'unknown' };
        const summary = repos.stats.getSummary(1);
        const takeoverMins = takeoverManager.getDurationMinutes();
        const statusLines = [
          '🤖 *Status Juky AI Personal Assistant*',
          '',
          `• AI Auto-Reply: ${aiEnabled ? 'AKTIF ✅' : 'NONAKTIF ⏸️'}`,
          `• WhatsApp: ${waStatus.state === 'open' ? 'Terhubung ✅' : waStatus.state}`,
          `• Pesan masuk hari ini: ${summary.today.incoming}`,
          `• Dibalas AI hari ini: ${summary.today.aiReplies}`,
          `• Dilewati (whitelist): ${summary.today.excludedSkipped}`,
          `• Takeover aktif: ${summary.totals.activeTakeovers} kontak (${takeoverMins} menit default)`,
          `• Nomor pengecualian aktif: ${summary.totals.activeExclusions}`,
        ];
        await replyToOwner({ isSelfChat, chatJid, text: statusLines.join('\n') });
        return true;
      }

      await replyToOwner({
        isSelfChat,
        chatJid,
        text: 'Perintah `!ai` tidak dikenal. Gunakan:\n• !ai on\n• !ai off\n• !ai status',
      });
      return true;
    }

    if (cmd === '!takeover') {
      const target = resolveTargetContact({ argPhone: parts[1], isSelfChat, chatContact });
      if (target.error) {
        await replyToOwner({ isSelfChat, chatJid, text: `⚠️ ${target.error}` });
        return true;
      }
      const mins = parts[2] ? Number.parseInt(parts[2], 10) : null;
      const validMins = mins && Number.isFinite(mins) && mins >= 1 ? mins : takeoverManager.getDurationMinutes();
      const updated = takeoverManager.start(target.contact.id, {
        durationMinutes: validMins,
        reason: 'whatsapp_command',
      });
      await replyToOwner({
        isSelfChat,
        chatJid,
        text: `🧑‍💻 Takeover aktif untuk *${updated.displayName}* selama *${validMins} menit*.\nAI berhenti membalas kontak ini sampai kamu ketik \`!resume\`.`,
      });
      return true;
    }

    if (cmd === '!resume') {
      const target = resolveTargetContact({ argPhone: parts[1], isSelfChat, chatContact });
      if (target.error) {
        await replyToOwner({ isSelfChat, chatJid, text: `⚠️ ${target.error}` });
        return true;
      }
      const updated = takeoverManager.resume(target.contact.id, 'whatsapp_command');
      await replyToOwner({
        isSelfChat,
        chatJid,
        text: `▶️ AI diaktifkan kembali (resume) untuk *${updated.displayName}*.`,
      });
      return true;
    }

    if (cmd === '!reset') {
      const target = resolveTargetContact({ argPhone: parts[1], isSelfChat, chatContact });
      if (target.error) {
        await replyToOwner({ isSelfChat, chatJid, text: `⚠️ ${target.error}` });
        return true;
      }
      const removed = repos.messages.resetContactMemory(target.contact.id);
      logger?.info('command', `Memory percakapan ${target.contact.displayName} direset (${removed} pesan dihapus).`, {}, target.contact.id);
      emitEvent?.('memory_reset', { contactId: target.contact.id, removed });
      await replyToOwner({
        isSelfChat,
        chatJid,
        text: `🧹 Memory percakapan *${target.contact.displayName}* sudah direset (${removed} pesan dihapus).`,
      });
      return true;
    }

    if (cmd === '!help') {
      await replyToOwner({
        isSelfChat,
        chatJid,
        text: [
          '📘 *Command Juky AI Assistant*',
          '• `!ai on` — Aktifkan auto-reply AI',
          '• `!ai off` — Matikan auto-reply AI',
          '• `!ai status` — Cek status & statistik hari ini',
          '• `!takeover [nomor]` — Jeda AI untuk kontak',
          '• `!resume [nomor]` — Aktifkan AI kembali untuk kontak',
          '• `!reset [nomor]` — Reset riwayat memory kontak',
        ].join('\n'),
      });
      return true;
    }

    return false;
  }

  return { tryHandle };
}
