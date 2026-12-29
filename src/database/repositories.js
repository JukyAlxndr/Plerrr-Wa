import { canonicalizeJid, normalizePhoneNumber } from '../utils/phone.js';

export function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const STAT_COLUMNS = {
  incoming: 'incoming_count',
  aiReply: 'ai_reply_count',
  manualReply: 'manual_reply_count',
  excludedSkipped: 'excluded_skipped_count',
  urgent: 'urgent_count',
  error: 'error_count',
};

function safeJsonParse(raw, fallback = null) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function mapContact(row) {
  if (!row) return null;
  const nowMs = Date.now();
  const takeoverMs = row.takeover_until ? Date.parse(row.takeover_until) : 0;
  const takeoverActive = Number.isFinite(takeoverMs) && takeoverMs > nowMs;
  return {
    id: row.id,
    canonicalJid: row.canonical_jid,
    phoneNumber: row.phone_number || null,
    lid: row.lid || null,
    pushName: row.push_name || null,
    customName: row.custom_name || null,
    displayName: row.custom_name || row.push_name || row.phone_number || row.canonical_jid,
    takeoverUntil: takeoverActive ? row.takeover_until : null,
    takeoverReason: takeoverActive ? row.takeover_reason : null,
    takeoverActive,
    takeoverRemainingSeconds: takeoverActive ? Math.ceil((takeoverMs - nowMs) / 1000) : 0,
    lastMessageAt: row.last_message_at,
    lastIntroAt: row.last_intro_at,
    totalIncoming: row.total_incoming,
    totalAiReplies: row.total_ai_replies,
    totalManualReplies: row.total_manual_replies,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessage(row) {
  if (!row) return null;
  return {
    id: row.id,
    contactId: row.contact_id,
    waMessageId: row.wa_message_id,
    direction: row.direction,
    senderLabel: row.sender_label,
    content: row.content,
    messageType: row.message_type,
    isUrgent: Boolean(row.is_urgent),
    metadata: safeJsonParse(row.metadata_json, null),
    createdAt: row.created_at,
  };
}

function mapExclusion(row) {
  if (!row) return null;
  return {
    id: row.id,
    identifier: row.identifier,
    identifierType: row.identifier_type,
    phoneNumber: row.phone_number,
    jid: row.jid,
    name: row.name,
    category: row.category,
    notes: row.notes || '',
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapNotification(row) {
  if (!row) return null;
  return {
    id: row.id,
    contactId: row.contact_id,
    contactName: row.contact_name,
    contactNumber: row.contact_number,
    messagePreview: row.message_preview,
    reason: row.reason,
    urgencyLevel: row.urgency_level,
    targetJid: row.target_jid,
    deliveryStatus: row.delivery_status,
    waMessageId: row.wa_message_id,
    errorMessage: row.error_message,
    createdAt: row.created_at,
  };
}

function mapLog(row) {
  if (!row) return null;
  return {
    id: row.id,
    level: row.level,
    category: row.category,
    message: row.message,
    contactId: row.contact_id,
    metadata: safeJsonParse(row.metadata_json, null),
    createdAt: row.created_at,
  };
}

export function createRepositories(db) {
  const settings = {
    get(key, fallback = null) {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      if (!row) return fallback;
      return safeJsonParse(row.value, row.value);
    },
    getAll() {
      const rows = db.prepare('SELECT key, value FROM settings').all();
      const result = {};
      for (const row of rows) {
        result[row.key] = safeJsonParse(row.value, row.value);
      }
      return result;
    },
    set(key, value) {
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO settings (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at
      `).run(key, JSON.stringify(value), now);
    },
    setMany(entries) {
      const stmt = db.prepare(`
        INSERT INTO settings (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at
      `);
      const now = new Date().toISOString();
      db.exec('BEGIN');
      try {
        for (const [k, v] of Object.entries(entries)) {
          stmt.run(k, JSON.stringify(v), now);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    seedDefaults(defaults) {
      const stmt = db.prepare(`
        INSERT OR IGNORE INTO settings (key, value, updated_at)
        VALUES (?, ?, ?)
      `);
      const now = new Date().toISOString();
      db.exec('BEGIN');
      try {
        for (const [k, v] of Object.entries(defaults)) {
          stmt.run(k, JSON.stringify(v), now);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };

  const lidMappings = {
    upsert(lid, phoneNumber) {
      const cleanLid = canonicalizeJid(lid);
      const cleanPhone = normalizePhoneNumber(phoneNumber);
      if (!cleanLid || !cleanLid.endsWith('@lid') || !cleanPhone) return false;
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO lid_mappings (lid, phone_number, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(lid) DO UPDATE SET
          phone_number = excluded.phone_number,
          updated_at = excluded.updated_at
      `).run(cleanLid, cleanPhone, now);
      return true;
    },
    getPhoneByLid(lid) {
      const cleanLid = canonicalizeJid(lid);
      if (!cleanLid) return null;
      const row = db.prepare('SELECT phone_number FROM lid_mappings WHERE lid = ?').get(cleanLid);
      return row ? row.phone_number : null;
    },
    getLidsByPhone(phoneNumber) {
      const cleanPhone = normalizePhoneNumber(phoneNumber);
      if (!cleanPhone) return [];
      const rows = db.prepare('SELECT lid FROM lid_mappings WHERE phone_number = ?').all(cleanPhone);
      return rows.map((r) => r.lid);
    },
  };

  const contacts = {
    findById(id) {
      const row = db.prepare('SELECT * FROM contacts WHERE id = ?').get(id);
      return mapContact(row);
    },
    findByJid(jid) {
      const clean = canonicalizeJid(jid);
      if (!clean) return null;
      const row = db.prepare('SELECT * FROM contacts WHERE canonical_jid = ?').get(clean);
      return mapContact(row);
    },
    findByPhone(phone) {
      const clean = normalizePhoneNumber(phone);
      if (!clean) return null;
      const row = db.prepare('SELECT * FROM contacts WHERE phone_number = ?').get(clean);
      return mapContact(row);
    },
    findByLid(lid) {
      const clean = canonicalizeJid(lid);
      if (!clean) return null;
      const row = db.prepare('SELECT * FROM contacts WHERE lid = ?').get(clean);
      return mapContact(row);
    },
    upsert({ canonicalJid, phoneNumber = null, lid = null, pushName = null }) {
      const cleanJid = canonicalizeJid(canonicalJid);
      if (!cleanJid) throw new Error('Invalid contact JID');
      const cleanPhone = normalizePhoneNumber(phoneNumber);
      const cleanLid = lid ? canonicalizeJid(lid) : (cleanJid.endsWith('@lid') ? cleanJid : null);
      const now = new Date().toISOString();

      // Match existing contact by canonical JID, phone number, or LID to keep memory unified
      let existing =
        db.prepare('SELECT * FROM contacts WHERE canonical_jid = ?').get(cleanJid) ||
        (cleanPhone ? db.prepare('SELECT * FROM contacts WHERE phone_number = ?').get(cleanPhone) : null) ||
        (cleanLid ? db.prepare('SELECT * FROM contacts WHERE lid = ?').get(cleanLid) : null);

      if (existing) {
        const nextPhone = existing.phone_number || cleanPhone || null;
        const nextLid = existing.lid || cleanLid || null;
        const nextPushName = (pushName && pushName.trim()) ? pushName.trim() : existing.push_name;
        const nextCanonical = nextPhone ? `${nextPhone}@s.whatsapp.net` : existing.canonical_jid;

        // Avoid UNIQUE collision if canonical_jid is already claimed by another row
        const safeCanonical =
          nextCanonical !== existing.canonical_jid &&
          db.prepare('SELECT id FROM contacts WHERE canonical_jid = ?').get(nextCanonical)
            ? existing.canonical_jid
            : nextCanonical;

        db.prepare(`
          UPDATE contacts
          SET canonical_jid = ?,
              phone_number = ?,
              lid = ?,
              push_name = ?,
              updated_at = ?
          WHERE id = ?
        `).run(safeCanonical, nextPhone, nextLid, nextPushName, now, existing.id);

        return this.findById(existing.id);
      }

      const initialCanonical = cleanPhone ? `${cleanPhone}@s.whatsapp.net` : cleanJid;
      const result = db.prepare(`
        INSERT INTO contacts (canonical_jid, phone_number, lid, push_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(initialCanonical, cleanPhone, cleanLid, pushName ? pushName.trim() : null, now, now);

      return this.findById(Number(result.lastInsertRowid));
    },
    list({ search = '', filter = 'all', limit = 200, offset = 0 } = {}) {
      const clauses = [];
      const params = [];

      if (search && search.trim()) {
        const like = `%${search.trim()}%`;
        clauses.push('(push_name LIKE ? OR custom_name LIKE ? OR phone_number LIKE ? OR canonical_jid LIKE ?)');
        params.push(like, like, like, like);
      }

      if (filter === 'takeover') {
        clauses.push('takeover_until IS NOT NULL AND takeover_until > ?');
        params.push(new Date().toISOString());
      }

      const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = db
        .prepare(`
          SELECT * FROM contacts
          ${whereSql}
          ORDER BY COALESCE(last_message_at, updated_at) DESC, id DESC
          LIMIT ? OFFSET ?
        `)
        .all(...params, Math.min(500, Math.max(1, limit)), Math.max(0, offset));

      return rows.map(mapContact);
    },
    count() {
      return db.prepare('SELECT COUNT(*) AS count FROM contacts').get().count;
    },
    countActiveTakeovers() {
      return db
        .prepare('SELECT COUNT(*) AS count FROM contacts WHERE takeover_until IS NOT NULL AND takeover_until > ?')
        .get(new Date().toISOString()).count;
    },
    setTakeover(id, untilIso, reason = 'manual_owner_reply') {
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE contacts
        SET takeover_until = ?, takeover_reason = ?, updated_at = ?
        WHERE id = ?
      `).run(untilIso, reason, now, id);
      return this.findById(id);
    },
    clearTakeover(id) {
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE contacts
        SET takeover_until = NULL, takeover_reason = NULL, updated_at = ?
        WHERE id = ?
      `).run(now, id);
      return this.findById(id);
    },
    updateIntroTime(id, iso = new Date().toISOString()) {
      db.prepare('UPDATE contacts SET last_intro_at = ?, updated_at = ? WHERE id = ?').run(iso, iso, id);
    },
    updateCustomName(id, name) {
      const now = new Date().toISOString();
      const cleaned = name && name.trim() ? name.trim().slice(0, 100) : null;
      db.prepare('UPDATE contacts SET custom_name = ?, updated_at = ? WHERE id = ?').run(cleaned, now, id);
      return this.findById(id);
    },
    incrementIncoming(id) {
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE contacts
        SET total_incoming = total_incoming + 1,
            last_message_at = ?,
            updated_at = ?
        WHERE id = ?
      `).run(now, now, id);
    },
    incrementAiReply(id) {
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE contacts
        SET total_ai_replies = total_ai_replies + 1,
            last_message_at = ?,
            updated_at = ?
        WHERE id = ?
      `).run(now, now, id);
    },
    incrementManualReply(id) {
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE contacts
        SET total_manual_replies = total_manual_replies + 1,
            last_message_at = ?,
            updated_at = ?
        WHERE id = ?
      `).run(now, now, id);
    },
  };

  const messages = {
    add({
      contactId,
      waMessageId = null,
      direction,
      senderLabel = null,
      content,
      messageType = 'text',
      isUrgent = false,
      metadata = null,
      createdAt = new Date().toISOString(),
    }) {
      const result = db.prepare(`
        INSERT INTO messages (
          contact_id, wa_message_id, direction, sender_label,
          content, message_type, is_urgent, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        contactId,
        waMessageId,
        direction,
        senderLabel,
        String(content ?? ''),
        messageType,
        isUrgent ? 1 : 0,
        metadata ? JSON.stringify(metadata) : null,
        createdAt,
      );
      const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(result.lastInsertRowid));
      return mapMessage(row);
    },
    getByContact(contactId, limit = 150) {
      const safeLimit = Math.min(500, Math.max(1, limit));
      const rows = db
        .prepare(`
          SELECT * FROM (
            SELECT * FROM messages
            WHERE contact_id = ?
            ORDER BY id DESC
            LIMIT ?
          ) sub
          ORDER BY id ASC
        `)
        .all(contactId, safeLimit);
      return rows.map(mapMessage);
    },
    /**
     * Strictly retrieves conversation memory ONLY for a single contact_id.
     * Never mixes history across contacts.
     */
    getRecentForMemory(contactId, limit = 20) {
      const safeLimit = Math.min(60, Math.max(1, limit));
      const rows = db
        .prepare(`
          SELECT * FROM (
            SELECT * FROM messages
            WHERE contact_id = ?
              AND direction IN ('incoming', 'outgoing_ai', 'outgoing_manual')
            ORDER BY id DESC
            LIMIT ?
          ) sub
          ORDER BY id ASC
        `)
        .all(contactId, safeLimit);
      return rows.map(mapMessage);
    },
    resetContactMemory(contactId) {
      const now = new Date().toISOString();
      db.exec('BEGIN');
      try {
        const info = db.prepare('DELETE FROM messages WHERE contact_id = ?').run(contactId);
        db.prepare('UPDATE contacts SET last_intro_at = NULL, updated_at = ? WHERE id = ?').run(now, contactId);
        db.exec('COMMIT');
        return Number(info.changes || 0);
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    resetAllMemory() {
      const now = new Date().toISOString();
      db.exec('BEGIN');
      try {
        const info = db.prepare('DELETE FROM messages').run();
        db.prepare('UPDATE contacts SET last_intro_at = NULL, updated_at = ?').run(now);
        db.exec('COMMIT');
        return Number(info.changes || 0);
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    countTotal() {
      return db.prepare('SELECT COUNT(*) AS count FROM messages').get().count;
    },
  };

  const exclusions = {
    list() {
      const rows = db.prepare('SELECT * FROM exclusions ORDER BY is_active DESC, name ASC, id DESC').all();
      return rows.map(mapExclusion);
    },
    listActive() {
      const rows = db.prepare('SELECT * FROM exclusions WHERE is_active = 1 ORDER BY id DESC').all();
      return rows.map(mapExclusion);
    },
    findById(id) {
      const row = db.prepare('SELECT * FROM exclusions WHERE id = ?').get(id);
      return mapExclusion(row);
    },
    findByIdentifier(identifier) {
      const row = db.prepare('SELECT * FROM exclusions WHERE identifier = ?').get(identifier);
      return mapExclusion(row);
    },
    findActiveMatch({ phoneNumbers = [], lids = [], jids = [] } = {}) {
      const cleanPhones = [...new Set(phoneNumbers.map((p) => normalizePhoneNumber(p)).filter(Boolean))];
      const cleanLids = [...new Set(lids.map((l) => canonicalizeJid(l)).filter(Boolean))];
      const cleanJids = [...new Set(jids.map((j) => canonicalizeJid(j)).filter(Boolean))];

      const candidates = [...new Set([...cleanPhones, ...cleanLids, ...cleanJids])];
      if (!candidates.length) return null;

      const placeholders = candidates.map(() => '?').join(',');
      const row = db
        .prepare(`
          SELECT * FROM exclusions
          WHERE is_active = 1
            AND (
              identifier IN (${placeholders})
              OR phone_number IN (${placeholders})
              OR jid IN (${placeholders})
            )
          LIMIT 1
        `)
        .get(...candidates, ...candidates, ...candidates);

      return mapExclusion(row);
    },
    create({ identifier, identifierType, phoneNumber, jid, name, category = 'Penting', notes = '', isActive = true }) {
      const now = new Date().toISOString();
      const result = db.prepare(`
        INSERT INTO exclusions (
          identifier, identifier_type, phone_number, jid,
          name, category, notes, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(identifier, identifierType, phoneNumber, jid, name, category, notes, isActive ? 1 : 0, now, now);
      return this.findById(Number(result.lastInsertRowid));
    },
    update(id, fields) {
      const existing = this.findById(id);
      if (!existing) return null;
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE exclusions
        SET identifier = ?,
            identifier_type = ?,
            phone_number = ?,
            jid = ?,
            name = ?,
            category = ?,
            notes = ?,
            is_active = ?,
            updated_at = ?
        WHERE id = ?
      `).run(
        fields.identifier ?? existing.identifier,
        fields.identifierType ?? existing.identifierType,
        fields.phoneNumber !== undefined ? fields.phoneNumber : existing.phoneNumber,
        fields.jid !== undefined ? fields.jid : existing.jid,
        fields.name ?? existing.name,
        fields.category ?? existing.category,
        fields.notes !== undefined ? fields.notes : existing.notes,
        fields.isActive !== undefined ? (fields.isActive ? 1 : 0) : (existing.isActive ? 1 : 0),
        now,
        id,
      );
      return this.findById(id);
    },
    remove(id) {
      const info = db.prepare('DELETE FROM exclusions WHERE id = ?').run(id);
      return Number(info.changes || 0) > 0;
    },
    countActive() {
      return db.prepare('SELECT COUNT(*) AS count FROM exclusions WHERE is_active = 1').get().count;
    },
  };

  const processedMessages = {
    has(waMessageId) {
      if (!waMessageId) return false;
      const row = db.prepare('SELECT 1 FROM processed_messages WHERE wa_message_id = ?').get(waMessageId);
      return Boolean(row);
    },
    /**
     * Atomically marks a message ID as processed.
     * Returns true if newly recorded, false if already seen (duplicate).
     */
    mark(waMessageId, chatJid = null, direction = 'incoming') {
      if (!waMessageId) return true;
      const info = db.prepare(`
        INSERT OR IGNORE INTO processed_messages (wa_message_id, chat_jid, direction, processed_at)
        VALUES (?, ?, ?, ?)
      `).run(waMessageId, chatJid, direction, new Date().toISOString());
      return Number(info.changes || 0) > 0;
    },
    pruneOlderThan(days = 7) {
      const cutoff = new Date(Date.now() - days * 86400 * 1000).toISOString();
      db.prepare('DELETE FROM processed_messages WHERE processed_at < ?').run(cutoff);
    },
  };

  const notifications = {
    create({
      contactId = null,
      contactName = null,
      contactNumber = null,
      messagePreview,
      reason,
      urgencyLevel = 'high',
      targetJid = null,
      deliveryStatus = 'pending',
      waMessageId = null,
      errorMessage = null,
    }) {
      const now = new Date().toISOString();
      const result = db.prepare(`
        INSERT INTO notifications (
          contact_id, contact_name, contact_number, message_preview,
          reason, urgency_level, target_jid, delivery_status,
          wa_message_id, error_message, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        contactId,
        contactName,
        contactNumber,
        messagePreview,
        reason,
        urgencyLevel,
        targetJid,
        deliveryStatus,
        waMessageId,
        errorMessage,
        now,
      );
      const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(Number(result.lastInsertRowid));
      return mapNotification(row);
    },
    updateDelivery(id, { deliveryStatus, waMessageId = null, errorMessage = null, targetJid = undefined }) {
      if (targetJid !== undefined) {
        db.prepare(`
          UPDATE notifications
          SET delivery_status = ?, wa_message_id = ?, error_message = ?, target_jid = ?
          WHERE id = ?
        `).run(deliveryStatus, waMessageId, errorMessage, targetJid, id);
      } else {
        db.prepare(`
          UPDATE notifications
          SET delivery_status = ?, wa_message_id = ?, error_message = ?
          WHERE id = ?
        `).run(deliveryStatus, waMessageId, errorMessage, id);
      }
      const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
      return mapNotification(row);
    },
    list(limit = 100) {
      const safeLimit = Math.min(300, Math.max(1, limit));
      const rows = db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT ?').all(safeLimit);
      return rows.map(mapNotification);
    },
    countTotal() {
      return db.prepare('SELECT COUNT(*) AS count FROM notifications').get().count;
    },
  };

  const activityLogs = {
    add({ level = 'info', category = 'system', message, contactId = null, metadata = null, createdAt = new Date().toISOString() }) {
      const result = db.prepare(`
        INSERT INTO activity_logs (level, category, message, contact_id, metadata_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(level, category, String(message), contactId, metadata ? JSON.stringify(metadata) : null, createdAt);
      const row = db.prepare('SELECT * FROM activity_logs WHERE id = ?').get(Number(result.lastInsertRowid));
      return mapLog(row);
    },
    list({ level = '', category = '', search = '', limit = 150 } = {}) {
      const clauses = [];
      const params = [];

      if (level && ['info', 'warn', 'error'].includes(level)) {
        clauses.push('level = ?');
        params.push(level);
      }
      if (category && category.trim()) {
        clauses.push('category = ?');
        params.push(category.trim());
      }
      if (search && search.trim()) {
        clauses.push('message LIKE ?');
        params.push(`%${search.trim()}%`);
      }

      const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = db
        .prepare(`SELECT * FROM activity_logs ${whereSql} ORDER BY id DESC LIMIT ?`)
        .all(...params, Math.min(500, Math.max(1, limit)));
      return rows.map(mapLog);
    },
    clear() {
      db.prepare('DELETE FROM activity_logs').run();
    },
    pruneOlderThan(days = 30) {
      const cutoff = new Date(Date.now() - days * 86400 * 1000).toISOString();
      db.prepare('DELETE FROM activity_logs WHERE created_at < ?').run(cutoff);
    },
  };

  const sessions = {
    create({ tokenHash, username, ip = null, userAgent = null, expiresAt }) {
      db.prepare(`
        INSERT INTO sessions (token_hash, username, ip, user_agent, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(tokenHash, username, ip, userAgent, expiresAt, new Date().toISOString());
    },
    findValid(tokenHash) {
      if (!tokenHash) return null;
      const row = db
        .prepare('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?')
        .get(tokenHash, new Date().toISOString());
      return row || null;
    },
    delete(tokenHash) {
      if (!tokenHash) return;
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    },
    deleteAll() {
      db.prepare('DELETE FROM sessions').run();
    },
    pruneExpired() {
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
    },
  };

  const stats = {
    increment(metric, amount = 1, dateKey = getLocalDateKey()) {
      const col = STAT_COLUMNS[metric];
      if (!col) throw new Error(`Unknown stat metric: ${metric}`);
      db.prepare(`
        INSERT INTO daily_stats (date, ${col})
        VALUES (?, ?)
        ON CONFLICT(date) DO UPDATE SET
          ${col} = ${col} + excluded.${col}
      `).run(dateKey, amount);
    },
    getSummary(days = 7) {
      const todayKey = getLocalDateKey();
      const todayRow = db.prepare('SELECT * FROM daily_stats WHERE date = ?').get(todayKey);
      const totalRow = db.prepare(`
        SELECT
          COALESCE(SUM(incoming_count), 0) AS incoming,
          COALESCE(SUM(ai_reply_count), 0) AS aiReplies,
          COALESCE(SUM(manual_reply_count), 0) AS manualReplies,
          COALESCE(SUM(excluded_skipped_count), 0) AS excludedSkipped,
          COALESCE(SUM(urgent_count), 0) AS urgent,
          COALESCE(SUM(error_count), 0) AS errors
        FROM daily_stats
      `).get();

      const safeDays = Math.min(30, Math.max(1, days));
      const series = [];
      const rowMap = new Map();
      const oldestDate = new Date();
      oldestDate.setDate(oldestDate.getDate() - (safeDays - 1));
      const rows = db
        .prepare('SELECT * FROM daily_stats WHERE date >= ? ORDER BY date ASC')
        .all(getLocalDateKey(oldestDate));
      for (const r of rows) rowMap.set(r.date, r);

      for (let i = safeDays - 1; i >= 0; i -= 1) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const key = getLocalDateKey(d);
        const r = rowMap.get(key);
        series.push({
          date: key,
          incoming: r ? r.incoming_count : 0,
          aiReplies: r ? r.ai_reply_count : 0,
          manualReplies: r ? r.manual_reply_count : 0,
          excludedSkipped: r ? r.excluded_skipped_count : 0,
          urgent: r ? r.urgent_count : 0,
        });
      }

      return {
        today: {
          date: todayKey,
          incoming: todayRow ? todayRow.incoming_count : 0,
          aiReplies: todayRow ? todayRow.ai_reply_count : 0,
          manualReplies: todayRow ? todayRow.manual_reply_count : 0,
          excludedSkipped: todayRow ? todayRow.excluded_skipped_count : 0,
          urgent: todayRow ? todayRow.urgent_count : 0,
          errors: todayRow ? todayRow.error_count : 0,
        },
        totals: {
          incoming: totalRow.incoming,
          aiReplies: totalRow.aiReplies,
          manualReplies: totalRow.manualReplies,
          excludedSkipped: totalRow.excludedSkipped,
          urgent: totalRow.urgent,
          errors: totalRow.errors,
          contacts: contacts.count(),
          activeTakeovers: contacts.countActiveTakeovers(),
          activeExclusions: exclusions.countActive(),
          notifications: notifications.countTotal(),
        },
        series,
      };
    },
  };

  return {
    settings,
    lidMappings,
    contacts,
    messages,
    exclusions,
    processedMessages,
    notifications,
    activityLogs,
    sessions,
    stats,
  };
}
