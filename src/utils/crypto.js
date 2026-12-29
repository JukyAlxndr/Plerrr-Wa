import crypto from 'node:crypto';

/**
 * Secure password hashing with Node's built-in scrypt and timing-safe checks.
 */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!password || !storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, originalHex] = parts;
  if (!salt || !originalHex) return false;

  const derived = crypto.scryptSync(String(password), salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export function safeEqualStrings(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8');
  const bufB = Buffer.from(String(b ?? ''), 'utf8');
  if (bufA.length !== bufB.length) {
    // Still perform a dummy comparison to keep timing behavior consistent
    const dummy = Buffer.alloc(bufA.length || 1);
    crypto.timingSafeEqual(bufA.length ? bufA : dummy, dummy);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/**
 * Minimal safe cookie header parser.
 */
export function parseCookies(cookieHeader) {
  const result = Object.create(null);
  if (!cookieHeader || typeof cookieHeader !== 'string') return result;

  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

/**
 * Returns a safe masked representation of an API key for dashboard display.
 * Never returns the full secret.
 */
export function maskSecret(secret) {
  if (!secret || typeof secret !== 'string') return '';
  const trimmed = secret.trim();
  if (trimmed.length <= 8) return '••••••••';
  let prefix = '';
  if (trimmed.startsWith('sk-or-')) prefix = 'sk-or-';
  else if (trimmed.startsWith('sk-')) prefix = 'sk-';
  else if (trimmed.startsWith('gsk_')) prefix = 'gsk_';
  else if (trimmed.startsWith('AIza')) prefix = 'AIza';
  const tail = trimmed.slice(-4);
  return `${prefix}••••••••${tail}`;
}
