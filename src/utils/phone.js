/**
 * Phone number normalization, validation, and WhatsApp JID helpers.
 * Supports both traditional Phone Number JIDs (@s.whatsapp.net) and
 * Baileys v7 Linked Identity JIDs (@lid).
 */

export function extractJidUser(jid) {
  if (!jid || typeof jid !== 'string') return '';
  const beforeAt = jid.split('@')[0] || '';
  return beforeAt.split(':')[0] || '';
}

export function extractJidServer(jid) {
  if (!jid || typeof jid !== 'string') return '';
  const parts = jid.split('@');
  return parts.length > 1 ? parts[1].toLowerCase() : '';
}

export function isGroupJid(jid) {
  return typeof jid === 'string' && jid.toLowerCase().endsWith('@g.us');
}

export function isBroadcastOrStatusJid(jid) {
  if (typeof jid !== 'string') return false;
  const lower = jid.toLowerCase();
  return lower === 'status@broadcast' || lower.endsWith('@broadcast');
}

export function isNewsletterJid(jid) {
  return typeof jid === 'string' && jid.toLowerCase().endsWith('@newsletter');
}

export function isLidJid(jid) {
  return typeof jid === 'string' && jid.toLowerCase().endsWith('@lid');
}

export function isPnJid(jid) {
  if (typeof jid !== 'string') return false;
  const lower = jid.toLowerCase();
  return lower.endsWith('@s.whatsapp.net') || lower.endsWith('@c.us');
}

export function isDirectChatJid(jid) {
  return isPnJid(jid) || isLidJid(jid);
}

/**
 * Normalizes a phone number into digits-only international format (e.g. 6281234567890).
 * Indonesian local numbers starting with 0 (e.g. 0812...) are converted to 62812...
 * Returns null if the input is not a valid phone number.
 */
export function normalizePhoneNumber(input) {
  if (input === null || input === undefined) return null;
  let raw = String(input).trim();
  if (!raw) return null;

  // Reject group/broadcast/newsletter/lid JIDs for phone normalization
  const lower = raw.toLowerCase();
  if (lower.includes('@')) {
    if (!isPnJid(lower)) return null;
    raw = extractJidUser(raw);
  }

  // Strip common formatting characters
  let digits = raw.replace(/[\s\-().+]/g, '');

  // Handle international 00 prefix (e.g. 0062812...)
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }

  // Reject non-digits remaining
  if (!/^\d+$/.test(digits)) return null;

  // Indonesian local format: 08xxxxxxxx -> 628xxxxxxxx
  if (digits.startsWith('0') && digits.length >= 9 && digits.length <= 15) {
    digits = `62${digits.slice(1)}`;
  }

  // Standard E.164 digit length bounds (8 to 15 digits)
  if (digits.length < 8 || digits.length > 15) return null;

  return digits;
}

export function isValidPhoneNumber(input) {
  return normalizePhoneNumber(input) !== null;
}

export function phoneToJid(input) {
  const normalized = normalizePhoneNumber(input);
  if (!normalized) return null;
  return `${normalized}@s.whatsapp.net`;
}

export function canonicalizeJid(jid) {
  if (!jid || typeof jid !== 'string') return null;
  const trimmed = jid.trim().toLowerCase();
  if (!trimmed.includes('@')) return null;

  const user = extractJidUser(trimmed);
  const server = extractJidServer(trimmed);
  if (!user || !server) return null;

  if (server === 'c.us' || server === 's.whatsapp.net') {
    const normalized = normalizePhoneNumber(user);
    return normalized ? `${normalized}@s.whatsapp.net` : `${user}@s.whatsapp.net`;
  }
  return `${user}@${server}`;
}

/**
 * Validates and normalizes an exclusion entry identifier.
 * Accepts either a phone number (08..., +62..., 62..., PN JID) or an explicit LID (...@lid).
 */
export function normalizeExclusionIdentifier(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (isLidJid(trimmed)) {
    const user = extractJidUser(trimmed);
    if (!user || !/^[a-zA-Z0-9._-]+$/.test(user)) return null;
    const lid = `${user.toLowerCase()}@lid`;
    return {
      identifier: lid,
      identifierType: 'lid',
      phoneNumber: null,
      jid: lid,
    };
  }

  const phone = normalizePhoneNumber(trimmed);
  if (!phone) return null;
  return {
    identifier: phone,
    identifierType: 'phone',
    phoneNumber: phone,
    jid: `${phone}@s.whatsapp.net`,
  };
}

export function formatDisplayPhone(value) {
  if (!value) return '-';
  const digits = normalizePhoneNumber(value);
  if (!digits) return String(value);

  if (digits.startsWith('62') && digits.length >= 10) {
    const rest = digits.slice(2);
    const p1 = rest.slice(0, 3);
    const p2 = rest.slice(3, 7);
    const p3 = rest.slice(7);
    return `+62 ${p1}-${p2}${p3 ? `-${p3}` : ''}`;
  }
  return `+${digits}`;
}
