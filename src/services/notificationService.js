import { formatDisplayPhone, phoneToJid } from '../utils/phone.js';

const URGENT_PATTERNS = [
  { regex: /\b(darurat|emergency|sos|kecelakaan|rumah sakit|rs|ambulance|ambulans|masuk igd|meninggal|duka)\b/i, level: 'critical', reason: 'Kata kunci kondisi darurat' },
  { regex: /\b(urgent|mendesak|sangat penting|penting banget|asap|segera|cepat balas|tolong cepat|butuh sekarang)\b/i, level: 'high', reason: 'Pesan ditandai mendesak' },
  { regex: /\b(deadline|hari ini terakhir|besok pagi|sidang|bimbingan|dosen|rektor|nilai|revisi sekarang|ujian)\b/i, level: 'high', reason: 'Terkait akademik/deadline penting' },
  { regex: /\b(telepon balik|telpon balik|telp balik|call me|angkat telp|misscall|missed call|tolong angkat)\b/i, level: 'high', reason: 'Permintaan telepon segera' },
  { regex: /\b(transfer|bayar sekarang|tagihan|rekening|kehilangan|terkunci|kena tipu|hacked|dibobol)\b/i, level: 'high', reason: 'Terkait keuangan/keamanan' },
];

/**
 * Fast local urgency heuristic to supplement AI classification.
 */
export function detectUrgencyHeuristic(text) {
  if (!text || typeof text !== 'string') {
    return { isUrgent: false, level: 'normal', reason: '' };
  }

  const normalized = text.trim();
  for (const rule of URGENT_PATTERNS) {
    if (rule.regex.test(normalized)) {
      return { isUrgent: true, level: rule.level, reason: rule.reason };
    }
  }
  return { isUrgent: false, level: 'normal', reason: '' };
}

/**
 * Handles urgent message notifications to the owner.
 * IMPORTANT: Never claims a message was forwarded unless WhatsApp actually
 * confirmed delivery (returned messageId without throwing).
 */
export function createNotificationService({ repos, logger, getOwnerTargetJid, sendWhatsAppText, emitEvent = null }) {
  async function notifyOwnerIfUrgent({
    contact,
    messageText,
    aiAssessment = null,
    heuristic = null,
  }) {
    const enabled = Boolean(repos.settings.get('urgentNotificationsEnabled', true));
    const localHeuristic = heuristic || detectUrgencyHeuristic(messageText);

    const isUrgent =
      localHeuristic.isUrgent ||
      Boolean(aiAssessment?.isUrgent) ||
      aiAssessment?.urgencyLevel === 'high' ||
      aiAssessment?.urgencyLevel === 'critical';

    if (!isUrgent) {
      return { triggered: false, delivered: false, record: null };
    }

    const urgencyLevel =
      aiAssessment?.urgencyLevel === 'critical' || localHeuristic.level === 'critical'
        ? 'critical'
        : 'high';

    const reason =
      (aiAssessment?.urgencyReason && aiAssessment.urgencyReason.trim()) ||
      localHeuristic.reason ||
      'Terdeteksi pesan penting/mendesak';

    const summary =
      (aiAssessment?.summary && aiAssessment.summary.trim()) ||
      messageText.slice(0, 220);

    const configuredOwnerNumber = repos.settings.get('ownerNumber', '') || '';
    const targetJid =
      (configuredOwnerNumber ? phoneToJid(configuredOwnerNumber) : null) ||
      getOwnerTargetJid?.() ||
      null;

    const contactDisplay = contact.displayName || contact.phoneNumber || contact.canonicalJid;
    const contactPhone = contact.phoneNumber ? formatDisplayPhone(contact.phoneNumber) : contact.canonicalJid;

    const record = repos.notifications.create({
      contactId: contact.id,
      contactName: contactDisplay,
      contactNumber: contactPhone,
      messagePreview: messageText.slice(0, 400),
      reason,
      urgencyLevel,
      targetJid,
      deliveryStatus: 'pending',
    });

    repos.stats.increment('urgent');

    if (!enabled) {
      const updated = repos.notifications.updateDelivery(record.id, {
        deliveryStatus: 'skipped',
        errorMessage: 'Notifikasi WhatsApp ke pemilik sedang dinonaktifkan di pengaturan.',
      });
      logger?.warn('notification', `Pesan penting dari ${contactDisplay} terdeteksi, tetapi notifikasi WA dinonaktifkan.`, { notificationId: record.id }, contact.id);
      emitEvent?.('notification', updated);
      return { triggered: true, delivered: false, skipped: true, record: updated };
    }

    if (!targetJid) {
      const updated = repos.notifications.updateDelivery(record.id, {
        deliveryStatus: 'failed',
        errorMessage: 'Nomor tujuan pemilik (OWNER_NUMBER) atau sesi self-chat tidak tersedia.',
      });
      logger?.error('notification', `Gagal mengirim notifikasi penting dari ${contactDisplay}: target pemilik kosong.`, { notificationId: record.id }, contact.id);
      emitEvent?.('notification', updated);
      return { triggered: true, delivered: false, error: updated.errorMessage, record: updated };
    }

    const levelBadge = urgencyLevel === 'critical' ? '🚨 DARURAT' : '⚠️ PENTING';
    const ownerAlertText = [
      `${levelBadge} — Juky AI Personal Assistant`,
      '',
      `Dari: ${contactDisplay} (${contactPhone})`,
      `Alasan: ${reason}`,
      `Ringkasan: ${summary}`,
      '',
      `Pesan asli:`,
      `"${messageText.slice(0, 500)}"`,
      '',
      `Waktu: ${new Date().toLocaleString('id-ID')}`,
      contact.phoneNumber ? `Balas cepat: !takeover ${contact.phoneNumber}` : 'Tip: buka chat kontak untuk membalas manual.',
    ].join('\n');

    try {
      const result = await sendWhatsAppText(targetJid, ownerAlertText);
      if (!result || !result.messageId) {
        throw new Error('WhatsApp tidak mengembalikan ID pesan terkirim.');
      }

      const updated = repos.notifications.updateDelivery(record.id, {
        deliveryStatus: 'sent',
        waMessageId: result.messageId,
        targetJid,
        errorMessage: null,
      });

      logger?.info('notification', `Notifikasi penting dari ${contactDisplay} berhasil dikirim ke pemilik.`, {
        notificationId: record.id,
        waMessageId: result.messageId,
        urgencyLevel,
      }, contact.id);

      emitEvent?.('notification', updated);
      return { triggered: true, delivered: true, waMessageId: result.messageId, record: updated };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      const updated = repos.notifications.updateDelivery(record.id, {
        deliveryStatus: 'failed',
        errorMessage: errorMsg,
      });

      repos.stats.increment('error');
      logger?.error('notification', `Gagal mengirim notifikasi penting dari ${contactDisplay}: ${errorMsg}`, {
        notificationId: record.id,
      }, contact.id);

      emitEvent?.('notification', updated);
      return { triggered: true, delivered: false, error: errorMsg, record: updated };
    }
  }

  return { notifyOwnerIfUrgent, detectUrgencyHeuristic };
}
