import {
  canonicalizeJid,
  isLidJid,
  isPnJid,
  normalizeExclusionIdentifier,
  normalizePhoneNumber,
} from '../utils/phone.js';

/**
 * Manages the mandatory WhatsApp exclusion (whitelist) list.
 * Runs BEFORE any AI processing so excluded contacts (lecturers, family,
 * boss, important contacts) never trigger auto-replies or OpenAI API calls.
 * Supports both Phone Number JIDs (@s.whatsapp.net) and Baileys v7 LIDs (@lid).
 */
export function createExclusionManager(repos, logger) {
  function list() {
    return repos.exclusions.list();
  }

  function add({ phone, name, category = 'Penting', notes = '', isActive = true }) {
    const normalized = normalizeExclusionIdentifier(phone);
    if (!normalized) {
      const err = new Error('Nomor WhatsApp atau LID tidak valid. Contoh: 081234567890, +6281234567890, atau 12345@lid.');
      err.statusCode = 400;
      throw err;
    }

    const cleanName = String(name ?? '').trim();
    if (!cleanName) {
      const err = new Error('Nama kontak pengecualian wajib diisi.');
      err.statusCode = 400;
      throw err;
    }

    const existing = repos.exclusions.findByIdentifier(normalized.identifier);
    if (existing) {
      const err = new Error(`Nomor/ID ${normalized.identifier} sudah ada di daftar pengecualian (${existing.name}).`);
      err.statusCode = 409;
      throw err;
    }

    const created = repos.exclusions.create({
      ...normalized,
      name: cleanName.slice(0, 100),
      category: String(category || 'Penting').trim().slice(0, 50) || 'Penting',
      notes: String(notes || '').trim().slice(0, 500),
      isActive: Boolean(isActive),
    });

    logger?.info('exclusion', `Nomor pengecualian ditambahkan: ${created.name} (${created.identifier})`, {
      exclusionId: created.id,
      category: created.category,
    });
    return created;
  }

  function update(id, payload) {
    const existing = repos.exclusions.findById(id);
    if (!existing) {
      const err = new Error('Data pengecualian tidak ditemukan.');
      err.statusCode = 404;
      throw err;
    }

    const fields = {};
    if (payload.phone !== undefined) {
      const normalized = normalizeExclusionIdentifier(payload.phone);
      if (!normalized) {
        const err = new Error('Nomor WhatsApp atau LID tidak valid.');
        err.statusCode = 400;
        throw err;
      }
      const duplicate = repos.exclusions.findByIdentifier(normalized.identifier);
      if (duplicate && duplicate.id !== existing.id) {
        const err = new Error(`Nomor/ID ${normalized.identifier} sudah digunakan oleh ${duplicate.name}.`);
        err.statusCode = 409;
        throw err;
      }
      Object.assign(fields, normalized);
    }

    if (payload.name !== undefined) {
      const cleanName = String(payload.name).trim();
      if (!cleanName) {
        const err = new Error('Nama kontak tidak boleh kosong.');
        err.statusCode = 400;
        throw err;
      }
      fields.name = cleanName.slice(0, 100);
    }

    if (payload.category !== undefined) {
      fields.category = String(payload.category || 'Penting').trim().slice(0, 50) || 'Penting';
    }
    if (payload.notes !== undefined) {
      fields.notes = String(payload.notes || '').trim().slice(0, 500);
    }
    if (payload.isActive !== undefined) {
      fields.isActive = Boolean(payload.isActive);
    }

    const updated = repos.exclusions.update(id, fields);
    logger?.info('exclusion', `Nomor pengecualian diperbarui: ${updated.name} (${updated.identifier})`, {
      exclusionId: updated.id,
    });
    return updated;
  }

  function remove(id) {
    const existing = repos.exclusions.findById(id);
    if (!existing) {
      const err = new Error('Data pengecualian tidak ditemukan.');
      err.statusCode = 404;
      throw err;
    }
    repos.exclusions.remove(id);
    logger?.info('exclusion', `Nomor pengecualian dihapus: ${existing.name} (${existing.identifier})`, {
      exclusionId: existing.id,
    });
    return existing;
  }

  /**
   * Resolves all possible identifiers (PN, LID, alt JID, DB lid_mappings, Baileys LID lookup)
   * and returns the matching active exclusion record or null.
   */
  async function findExclusion({ remoteJid, remoteJidAlt = null, phoneNumber = null, lid = null, resolvePnForLid = null }) {
    const phoneSet = new Set();
    const lidSet = new Set();
    const jidSet = new Set();

    const addCandidate = (value) => {
      if (!value || typeof value !== 'string') return;
      const cleanJid = canonicalizeJid(value);
      if (cleanJid) {
        jidSet.add(cleanJid);
        if (isPnJid(cleanJid)) {
          const p = normalizePhoneNumber(cleanJid);
          if (p) phoneSet.add(p);
        } else if (isLidJid(cleanJid)) {
          lidSet.add(cleanJid);
        }
      } else {
        const p = normalizePhoneNumber(value);
        if (p) {
          phoneSet.add(p);
          jidSet.add(`${p}@s.whatsapp.net`);
        }
      }
    };

    addCandidate(remoteJid);
    addCandidate(remoteJidAlt);
    addCandidate(phoneNumber);
    addCandidate(lid);

    // Check persisted SQLite LID <-> PN mappings
    for (const candidateLid of [...lidSet]) {
      const mappedPhone = repos.lidMappings.getPhoneByLid(candidateLid);
      if (mappedPhone) {
        phoneSet.add(mappedPhone);
        jidSet.add(`${mappedPhone}@s.whatsapp.net`);
      } else if (typeof resolvePnForLid === 'function') {
        try {
          const resolved = await resolvePnForLid(candidateLid);
          if (resolved) {
            const p = normalizePhoneNumber(resolved);
            if (p) {
              phoneSet.add(p);
              jidSet.add(`${p}@s.whatsapp.net`);
              repos.lidMappings.upsert(candidateLid, p);
            }
          }
        } catch {
          // Safe fallback: continue matching with known candidates
        }
      }
    }

    // Reverse check: if we know phone numbers, also include known LIDs mapped to those phones
    for (const candidatePhone of [...phoneSet]) {
      for (const mappedLid of repos.lidMappings.getLidsByPhone(candidatePhone)) {
        lidSet.add(mappedLid);
        jidSet.add(mappedLid);
      }
    }

    const match = repos.exclusions.findActiveMatch({
      phoneNumbers: [...phoneSet],
      lids: [...lidSet],
      jids: [...jidSet],
    });

    return {
      excluded: Boolean(match),
      rule: match,
      checkedPhones: [...phoneSet],
      checkedLids: [...lidSet],
    };
  }

  function isNumberExcludedSync(phoneOrJid) {
    const normalized = normalizeExclusionIdentifier(phoneOrJid);
    if (!normalized) return { excluded: false, rule: null };
    const phoneNumbers = normalized.phoneNumber ? [normalized.phoneNumber] : [];
    const lids = normalized.identifierType === 'lid' ? [normalized.identifier] : [];
    const jids = normalized.jid ? [normalized.jid] : [];
    if (normalized.phoneNumber) {
      for (const mappedLid of repos.lidMappings.getLidsByPhone(normalized.phoneNumber)) {
        lids.push(mappedLid);
        jids.push(mappedLid);
      }
    }
    const rule = repos.exclusions.findActiveMatch({ phoneNumbers, lids, jids });
    return { excluded: Boolean(rule), rule };
  }

  return {
    list,
    add,
    update,
    remove,
    findExclusion,
    isNumberExcludedSync,
  };
}
