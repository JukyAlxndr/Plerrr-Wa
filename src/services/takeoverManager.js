/**
 * Manages Takeover Mode so the owner can seamlessly step into a chat.
 * When the owner replies manually (or invokes !takeover / dashboard button),
 * AI stops auto-replying to that specific contact for the configured duration.
 */
export function createTakeoverManager(repos, logger, emitEvent = null) {
  function getDurationMinutes() {
    const raw = Number(repos.settings.get('takeoverMinutes', 30));
    if (!Number.isFinite(raw) || raw < 1) return 30;
    return Math.min(1440, Math.round(raw));
  }

  function start(contactId, { durationMinutes = null, reason = 'manual_owner_reply' } = {}) {
    const contact = repos.contacts.findById(contactId);
    if (!contact) return null;

    const minutes = durationMinutes ? Math.min(1440, Math.max(1, Math.round(Number(durationMinutes)))) : getDurationMinutes();
    const untilIso = new Date(Date.now() + minutes * 60 * 1000).toISOString();
    const updated = repos.contacts.setTakeover(contactId, untilIso, reason);

    logger?.info(
      'takeover',
      `Takeover aktif untuk ${updated.displayName} selama ${minutes} menit (${reason}).`,
      { durationMinutes: minutes, reason, takeoverUntil: untilIso },
      contactId,
    );

    emitEvent?.('contact', updated);
    return updated;
  }

  function resume(contactId, reason = 'manual_resume') {
    const contact = repos.contacts.findById(contactId);
    if (!contact) return null;

    const updated = repos.contacts.clearTakeover(contactId);
    logger?.info(
      'takeover',
      `AI diaktifkan kembali (resume) untuk ${updated.displayName} (${reason}).`,
      { reason },
      contactId,
    );

    emitEvent?.('contact', updated);
    return updated;
  }

  function isActive(contactOrId) {
    const contact = typeof contactOrId === 'number' ? repos.contacts.findById(contactOrId) : contactOrId;
    if (!contact || !contact.takeoverUntil) return false;
    const untilMs = Date.parse(contact.takeoverUntil);
    if (!Number.isFinite(untilMs)) return false;
    if (untilMs <= Date.now()) {
      // Auto-clean expired takeover timestamp lazily
      repos.contacts.clearTakeover(contact.id);
      return false;
    }
    return true;
  }

  function getRemainingMinutes(contact) {
    if (!contact || !contact.takeoverUntil) return 0;
    const diffMs = Date.parse(contact.takeoverUntil) - Date.now();
    if (!Number.isFinite(diffMs) || diffMs <= 0) return 0;
    return Math.ceil(diffMs / 60000);
  }

  return {
    getDurationMinutes,
    start,
    resume,
    isActive,
    getRemainingMinutes,
  };
}
