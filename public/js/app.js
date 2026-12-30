import { apiRequest, onUnauthorized } from './api.js';

const VIEW_META = {
  overview: {
    title: 'Ringkasan',
    sub: 'Pantau status WhatsApp dan aktivitas auto-reply AI secara real-time.',
  },
  chats: {
    title: 'Kontak & Riwayat Chat',
    sub: 'Memory percakapan terisolasi per kontak dengan kontrol Takeover & Reset.',
  },
  exclusions: {
    title: 'Nomor Pengecualian (Whitelist)',
    sub: 'Daftar nomor yang wajib dilewati sebelum pesan diproses oleh AI.',
  },
  notifications: {
    title: 'Notifikasi Penting',
    sub: 'Pesan mendesak yang terdeteksi beserta status pengiriman aktualnya.',
  },
  personality: {
    title: 'Kepribadian AI',
    sub: 'Atur identitas transparan, gaya bahasa santai, dan fakta resmi pemilik.',
  },
  settings: {
    title: 'OpenAI & Sistem',
    sub: 'Konfigurasi API OpenAI, takeover mode, rate limit, dan keamanan.',
  },
  logs: {
    title: 'Log Aktivitas',
    sub: 'Pemantauan langsung kejadian koneksi, whitelist, AI, dan error.',
  },
};

const state = {
  authenticated: false,
  username: '',
  activeView: 'overview',
  contactFilter: 'all',
  contactSearch: '',
  selectedContactId: null,
  contacts: [],
  exclusions: [],
  exclusionSearch: '',
  logs: [],
  eventSource: null,
  takeoverTick: null,
  overview: null,
  aiPresets: [],
  providerKeyStatuses: {},
  savedAiProvider: null,
  ownerName: 'Juky',
  statusMessage: '',
};

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
}

function formatDateTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatCountdown(untilIso) {
  if (!untilIso) return '';
  const diffSec = Math.max(0, Math.ceil((Date.parse(untilIso) - Date.now()) / 1000));
  if (diffSec <= 0) return 'selesai';
  const m = Math.floor(diffSec / 60);
  const s = diffSec % 60;
  return `${m}m ${String(s).padStart(2, '0')}d`;
}

function initials(name) {
  const clean = String(name || '?').trim();
  if (!clean) return '?';
  const parts = clean.split(/\s+/);
  return (parts[0][0] + (parts[1]?.[0] || '')).toUpperCase();
}

function showToast(message, type = 'info') {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

// Reusable custom modal (replaces native alert/confirm/prompt cleanly)
function openModal({ title, message, confirmLabel = 'Lanjutkan', inputLabel = null, inputValue = '', inputPlaceholder = '' }) {
  return new Promise((resolve) => {
    const overlay = $('modal-overlay');
    const titleEl = $('modal-title');
    const msgEl = $('modal-message');
    const inputWrap = $('modal-input-wrap');
    const inputLabelEl = $('modal-input-label');
    const inputEl = $('modal-input');
    const cancelBtn = $('modal-cancel');
    const confirmBtn = $('modal-confirm');

    titleEl.textContent = title;
    msgEl.textContent = message;
    confirmBtn.textContent = confirmLabel;

    if (inputLabel) {
      inputWrap.classList.remove('hidden');
      inputLabelEl.textContent = inputLabel;
      inputEl.value = inputValue;
      inputEl.placeholder = inputPlaceholder;
    } else {
      inputWrap.classList.add('hidden');
    }

    overlay.classList.remove('hidden');
    if (inputLabel) {
      setTimeout(() => inputEl.focus(), 40);
    }

    function cleanup(result) {
      overlay.classList.add('hidden');
      cancelBtn.removeEventListener('click', onCancel);
      confirmBtn.removeEventListener('click', onConfirm);
      overlay.removeEventListener('click', onBackdrop);
      resolve(result);
    }

    function onCancel() { cleanup(null); }
    function onConfirm() { cleanup(inputLabel ? inputEl.value : true); }
    function onBackdrop(e) { if (e.target === overlay) cleanup(null); }

    cancelBtn.addEventListener('click', onCancel);
    confirmBtn.addEventListener('click', onConfirm);
    overlay.addEventListener('click', onBackdrop);
  });
}

// ================= AUTH & SHELL =================
function showLogin() {
  state.authenticated = false;
  closeSse();
  $('app-shell').classList.add('hidden');
  $('login-screen').classList.remove('hidden');
  $('login-password').value = '';
}

async function enterApp(username) {
  state.authenticated = true;
  state.username = username;
  $('sidebar-username').textContent = username;
  $('user-avatar').textContent = initials(username);
  $('login-screen').classList.add('hidden');
  $('app-shell').classList.remove('hidden');

  connectSse();
  await Promise.all([loadOverview(), loadExclusions()]);
  startTakeoverCountdownLoop();
}

function closeSse() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
}

function setLiveStatus(online) {
  const pill = $('sse-indicator');
  const label = $('sse-label');
  if (online) {
    pill.classList.remove('offline');
    label.textContent = 'Live';
  } else {
    pill.classList.add('offline');
    label.textContent = 'Terputus';
  }
}

function connectSse() {
  closeSse();
  const es = new EventSource('/api/events', { withCredentials: true });
  state.eventSource = es;

  es.addEventListener('connected', () => setLiveStatus(true));
  es.addEventListener('wa_status', (e) => {
    try { renderWaStatus(JSON.parse(e.data)); } catch { /* ignore */ }
  });
  es.addEventListener('stats', (e) => {
    try { renderStats(JSON.parse(e.data)); } catch { /* ignore */ }
  });
  es.addEventListener('settings', (e) => {
    try {
      const payload = JSON.parse(e.data);
      if (typeof payload.aiEnabled === 'boolean') {
        renderAiState(payload.aiEnabled);
      } else if (payload.general && typeof payload.general.aiEnabled === 'boolean') {
        renderAiState(payload.general.aiEnabled);
      }
      if (payload.general?.takeoverMinutes) {
        $('overview-takeover-mins').textContent = `${payload.general.takeoverMinutes} menit`;
      }
      if (typeof payload.ownerName === 'string' && payload.ownerName.trim()) {
        state.ownerName = payload.ownerName.trim();
      }
      if (typeof payload.statusMessage === 'string') {
        renderOwnerStatus(payload.statusMessage, state.ownerName);
      } else if (payload.personality?.statusMessage) {
        state.ownerName = payload.personality.ownerName || state.ownerName;
        renderOwnerStatus(payload.personality.statusMessage, state.ownerName);
      }
    } catch { /* ignore */ }
  });
  es.addEventListener('log', (e) => {
    try {
      const entry = JSON.parse(e.data);
      state.logs.unshift(entry);
      if (state.logs.length > 250) state.logs.pop();
      renderOverviewLogs(state.logs.slice(0, 15));
      if (state.activeView === 'logs') renderLogsConsole();
    } catch { /* ignore */ }
  });
  es.addEventListener('notification', () => {
    if (state.activeView === 'overview') loadOverview();
    if (state.activeView === 'notifications') loadNotifications();
  });
  es.addEventListener('contact', () => {
    if (state.activeView === 'chats') loadContacts();
    if (state.activeView === 'overview') loadOverview();
  });
  es.addEventListener('message', (e) => {
    try {
      const payload = JSON.parse(e.data);
      if (state.activeView === 'chats') {
        loadContacts();
        if (state.selectedContactId === payload.contact?.id) {
          loadContactMessages(state.selectedContactId);
        }
      }
    } catch { /* ignore */ }
  });
  es.addEventListener('memory_reset', (e) => {
    try {
      const payload = JSON.parse(e.data);
      if (state.activeView === 'chats' && (payload.contactId === null || payload.contactId === state.selectedContactId)) {
        if (state.selectedContactId) loadContactMessages(state.selectedContactId);
      }
    } catch { /* ignore */ }
  });
  es.onerror = () => setLiveStatus(false);
}

// ================= NAVIGATION =================
function switchView(viewName) {
  if (!VIEW_META[viewName]) return;
  state.activeView = viewName;

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.querySelectorAll('.view').forEach((section) => {
    section.classList.toggle('active', section.id === `view-${viewName}`);
  });

  $('page-title').textContent = VIEW_META[viewName].title;
  $('page-subtitle').textContent = VIEW_META[viewName].sub;

  // Close mobile drawer
  $('sidebar').classList.remove('open');
  $('sidebar-backdrop').classList.add('hidden');

  if (viewName === 'overview') loadOverview();
  if (viewName === 'chats') loadContacts();
  if (viewName === 'exclusions') loadExclusions();
  if (viewName === 'notifications') loadNotifications();
  if (viewName === 'personality' || viewName === 'settings') loadSettings();
  if (viewName === 'logs') loadLogs();
}

// ================= RENDERERS =================
function renderWaStatus(wa) {
  const dot = $('wa-status-dot');
  const text = $('wa-status-text');
  const detail = $('wa-status-detail');
  const qrBox = $('qr-container');
  const qrImg = $('qr-image');

  dot.className = `status-dot ${wa.state || 'disconnected'}`;

  const labels = {
    open: 'Terhubung',
    qr: 'Menunggu Scan QR',
    connecting: 'Menghubungkan...',
    logged_out: 'Logged Out',
    error: 'Terjadi Error',
    disconnected: 'Terputus',
  };
  text.textContent = labels[wa.state] || wa.state || 'Tidak diketahui';

  if (wa.state === 'open') {
    detail.textContent = `Nomor: ${wa.phoneNumber || '-'} ${wa.userName ? `· ${wa.userName}` : ''}`;
  } else if (wa.state === 'qr') {
    detail.textContent = 'Scan QR code menggunakan WhatsApp di HP Anda untuk menautkan bot.';
  } else if (wa.lastDisconnectReason) {
    detail.textContent = `Info: ${wa.lastDisconnectReason}`;
  } else {
    detail.textContent = 'Menyiapkan koneksi Baileys WhatsApp...';
  }

  if (wa.state === 'qr' && wa.qrDataUrl) {
    qrImg.src = wa.qrDataUrl;
    qrBox.classList.remove('hidden');
  } else {
    qrBox.classList.add('hidden');
  }
}

function renderOwnerStatus(statusMessage, ownerName = state.ownerName) {
  const cleanStatus = String(statusMessage || '').trim() || `${ownerName || 'Juky'} sedang sibuk`;
  state.statusMessage = cleanStatus;
  if (ownerName) state.ownerName = ownerName;

  $('overview-owner-status').textContent = cleanStatus;
  $('quick-status-input').value = cleanStatus;

  const normalized = cleanStatus.toLowerCase();
  document.querySelectorAll('[data-quick-status]').forEach((btn) => {
    const expected = `${state.ownerName || 'Juky'} ${btn.dataset.quickStatus}`.toLowerCase();
    btn.classList.toggle('active', normalized === expected);
  });
  document.querySelectorAll('[data-fill-status]').forEach((btn) => {
    const typedOwner = ($('p-owner-name').value || state.ownerName || 'Juky').trim();
    const expected = `${typedOwner} ${btn.dataset.fillStatus}`.toLowerCase();
    btn.classList.toggle('active', ($('p-status-message').value || cleanStatus).trim().toLowerCase() === expected);
  });
}

function renderAiState(enabled) {
  $('global-ai-toggle').checked = Boolean(enabled);
  const badge = $('overview-ai-badge');
  $('overview-ai-state').textContent = enabled ? 'Aktif (Menjawab Otomatis)' : 'Nonaktif (Dijeda)';
  badge.textContent = enabled ? 'ON' : 'OFF';
  badge.className = enabled ? 'badge badge-success' : 'badge badge-neutral';
}

function renderStats(stats) {
  if (!stats) return;
  $('kpi-incoming-today').textContent = stats.today.incoming;
  $('kpi-incoming-total').textContent = `Total: ${stats.totals.incoming}`;
  $('kpi-replied-today').textContent = stats.today.aiReplies;
  $('kpi-replied-total').textContent = `Total: ${stats.totals.aiReplies}`;
  $('kpi-excluded-today').textContent = stats.today.excludedSkipped;
  $('kpi-excluded-total').textContent = `Total: ${stats.totals.excludedSkipped}`;
  $('kpi-takeovers').textContent = stats.totals.activeTakeovers;
  $('kpi-contacts-total').textContent = `Kontak tersimpan: ${stats.totals.contacts}`;
  $('overview-whitelist-count').textContent = `${stats.totals.activeExclusions} nomor`;

  const navBadge = $('nav-badge-takeover');
  if (stats.totals.activeTakeovers > 0) {
    navBadge.textContent = stats.totals.activeTakeovers;
    navBadge.classList.remove('hidden');
  } else {
    navBadge.classList.add('hidden');
  }

  renderActivityChart(stats.series || []);
}

function renderActivityChart(series) {
  const wrap = $('activity-chart');
  if (!series.length) {
    wrap.innerHTML = '<div class="empty-inline">Belum ada data aktivitas.</div>';
    return;
  }

  const width = 560;
  const height = 210;
  const padTop = 18;
  const padBottom = 34;
  const padX = 24;
  const chartH = height - padTop - padBottom;
  const maxVal = Math.max(4, ...series.map((d) => Math.max(d.incoming, d.aiReplies)));
  const slotW = (width - padX * 2) / series.length;
  const barW = Math.min(22, slotW * 0.34);

  const gridLines = [0, 0.5, 1]
    .map((ratio) => {
      const y = padTop + chartH * (1 - ratio);
      const val = Math.round(maxVal * ratio);
      return `<line x1="${padX}" y1="${y}" x2="${width - padX}" y2="${y}" stroke="rgba(255,255,255,0.06)" stroke-dasharray="3 3" />
              <text x="${padX - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="#68758a">${val}</text>`;
    })
    .join('');

  const bars = series
    .map((d, idx) => {
      const cx = padX + idx * slotW + slotW / 2;
      const inH = Math.max(2, (d.incoming / maxVal) * chartH);
      const aiH = Math.max(2, (d.aiReplies / maxVal) * chartH);
      const dayLabel = d.date.slice(5);
      return `
        <rect x="${cx - barW - 2}" y="${padTop + chartH - inH}" width="${barW}" height="${inH}" rx="4" fill="#6366f1">
          <title>${escapeHtml(d.date)} · Masuk: ${d.incoming}</title>
        </rect>
        <rect x="${cx + 2}" y="${padTop + chartH - aiH}" width="${barW}" height="${aiH}" rx="4" fill="#22c55e">
          <title>${escapeHtml(d.date)} · Dibalas AI: ${d.aiReplies}</title>
        </rect>
        <text x="${cx}" y="${height - 12}" text-anchor="middle" font-size="10.5" fill="#8b96a8">${escapeHtml(dayLabel)}</text>
      `;
    })
    .join('');

  wrap.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Grafik pesan masuk dan balasan AI 7 hari terakhir">${gridLines}${bars}</svg>`;
}

function renderOverviewTakeovers(list) {
  const container = $('overview-takeover-list');
  if (!list || !list.length) {
    container.innerHTML = '<div class="empty-inline">Tidak ada kontak dalam Takeover Mode.</div>';
    return;
  }
  container.innerHTML = list
    .map(
      (c) => `
      <div class="list-item">
        <div class="list-item-main">
          <strong>${escapeHtml(c.displayName)}</strong>
          <span class="muted mono">${escapeHtml(c.phoneNumber || c.canonicalJid)} · <span data-countdown="${escapeHtml(c.takeoverUntil)}">${escapeHtml(formatCountdown(c.takeoverUntil))}</span></span>
        </div>
        <button class="btn btn-primary btn-sm" type="button" data-resume-id="${c.id}">Resume AI</button>
      </div>
    `,
    )
    .join('');
}

function deliveryBadge(status) {
  if (status === 'sent') return '<span class="badge badge-success">Terkirim</span>';
  if (status === 'failed') return '<span class="badge badge-danger">Gagal</span>';
  if (status === 'skipped') return '<span class="badge badge-neutral">Dilewati</span>';
  return '<span class="badge badge-warn">Pending</span>';
}

function levelBadge(level) {
  if (level === 'error') return '<span class="badge badge-danger">ERROR</span>';
  if (level === 'warn') return '<span class="badge badge-warn">WARN</span>';
  return '<span class="badge badge-sky">INFO</span>';
}

function renderOverviewNotifications(list) {
  const container = $('overview-notifications');
  if (!list || !list.length) {
    container.innerHTML = '<div class="empty-inline">Belum ada pesan penting yang terdeteksi.</div>';
    return;
  }
  container.innerHTML = list
    .slice(0, 5)
    .map(
      (n) => `
      <div class="list-item">
        <div class="list-item-main">
          <strong>${escapeHtml(n.contactName || n.contactNumber || 'Kontak')} · ${escapeHtml(n.reason)}</strong>
          <span class="muted">${escapeHtml(n.messagePreview.slice(0, 80))}${n.messagePreview.length > 80 ? '…' : ''}</span>
        </div>
        ${deliveryBadge(n.deliveryStatus)}
      </div>
    `,
    )
    .join('');
}

function renderOverviewLogs(list) {
  const container = $('overview-logs');
  if (!list || !list.length) {
    container.innerHTML = '<div class="empty-inline">Belum ada log aktivitas.</div>';
    return;
  }
  container.innerHTML = list
    .map(
      (l) => `
      <div class="log-row">
        <span class="time">${escapeHtml(formatTime(l.createdAt))}</span>
        <span>${levelBadge(l.level)}</span>
        <span class="msg">${escapeHtml(l.message)}</span>
      </div>
    `,
    )
    .join('');
}

// ================= DATA LOADERS =================
async function loadOverview() {
  try {
    const data = await apiRequest('/api/overview?days=7');
    state.overview = data;
    renderWaStatus(data.wa);
    renderAiState(data.aiEnabled);
    renderOwnerStatus(data.statusMessage, data.ownerName || 'Juky');
    renderStats(data.stats);
    $('overview-takeover-mins').textContent = `${data.takeoverMinutes} menit`;
    $('overview-openai-state').textContent = data.openai.configured
      ? `${data.openai.shortLabel || 'AI'}: ${data.openai.model} · Siap`
      : `${data.openai.shortLabel || 'AI'} API key belum diatur`;
    renderOverviewTakeovers(data.activeTakeovers);
    renderOverviewNotifications(data.recentNotifications);
    state.logs = data.recentLogs || [];
    renderOverviewLogs(state.logs);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadContacts() {
  try {
    const params = new URLSearchParams({
      search: state.contactSearch,
      filter: state.contactFilter,
    });
    const data = await apiRequest(`/api/contacts?${params.toString()}`);
    state.contacts = data.contacts || [];
    renderContactsList();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderContactsList() {
  const container = $('contacts-list');
  if (!state.contacts.length) {
    container.innerHTML = '<div class="empty-inline">Tidak ada kontak yang cocok.</div>';
    return;
  }
  container.innerHTML = state.contacts
    .map((c) => {
      const badge = c.isExcluded
        ? '<span class="badge badge-indigo">Whitelist</span>'
        : (c.takeoverActive ? '<span class="badge badge-warn">Takeover</span>' : '');
      return `
        <button class="contact-item ${state.selectedContactId === c.id ? 'active' : ''}" type="button" data-contact-id="${c.id}">
          <div class="avatar">${escapeHtml(initials(c.displayName))}</div>
          <div class="contact-item-body">
            <div class="contact-item-top">
              <strong>${escapeHtml(c.displayName)}</strong>
              ${badge}
            </div>
            <div class="contact-item-sub">
              <span class="mono">${escapeHtml(c.phoneNumber || 'LID')}</span>
              <span>${escapeHtml(c.lastMessageAt ? formatDateTime(c.lastMessageAt) : '-')}</span>
            </div>
          </div>
        </button>
      `;
    })
    .join('');
}

async function loadContactMessages(contactId) {
  try {
    const data = await apiRequest(`/api/contacts/${contactId}/messages?limit=200`);
    const contact = data.contact;
    state.selectedContactId = contact.id;

    $('chat-empty-state').classList.add('hidden');
    $('chat-panel').classList.remove('hidden');

    $('chat-avatar').textContent = initials(contact.displayName);
    $('chat-contact-name').textContent = contact.displayName;
    $('chat-contact-phone').textContent = contact.phoneNumber ? `${contact.phoneNumber} (${contact.canonicalJid})` : contact.canonicalJid;

    const badge = $('chat-contact-badge');
    if (contact.isExcluded) {
      badge.textContent = `Whitelist · ${contact.exclusionRule?.category || 'Penting'}`;
      badge.className = 'badge badge-indigo';
      badge.classList.remove('hidden');
    } else if (contact.takeoverActive) {
      badge.textContent = 'Takeover Aktif';
      badge.className = 'badge badge-warn';
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    const takeoverBtn = $('chat-takeover-btn');
    const resumeBtn = $('chat-resume-btn');
    const banner = $('chat-takeover-banner');

    if (contact.takeoverActive) {
      takeoverBtn.classList.add('hidden');
      resumeBtn.classList.remove('hidden');
      banner.classList.remove('hidden');
      banner.innerHTML = `Takeover Mode aktif. AI dijeda selama <strong data-countdown="${escapeHtml(contact.takeoverUntil)}">${escapeHtml(formatCountdown(contact.takeoverUntil))}</strong> lagi.`;
    } else {
      takeoverBtn.classList.remove('hidden');
      resumeBtn.classList.add('hidden');
      banner.classList.add('hidden');
    }

    $('chat-exclude-btn').textContent = contact.isExcluded ? 'Sudah Whitelist' : 'Whitelist';
    $('chat-exclude-btn').disabled = Boolean(contact.isExcluded);

    const msgWrap = $('chat-messages');
    const msgs = data.messages || [];
    if (!msgs.length) {
      msgWrap.innerHTML = '<div class="empty-inline">Belum ada riwayat pesan atau memory telah direset.</div>';
    } else {
      msgWrap.innerHTML = msgs
        .map((m) => {
          const senderText =
            m.direction === 'incoming'
              ? (contact.displayName || 'Kontak')
              : m.direction === 'outgoing_ai'
                ? (m.senderLabel || 'AI Assistant')
                : `${m.senderLabel || 'Juky'} (Manual)`;
          const urgentTag = m.isUrgent ? '<span class="badge badge-danger">Urgent</span>' : '';
          return `
            <div class="bubble bubble-${escapeHtml(m.direction)}">
              <div class="bubble-meta">
                <span>${escapeHtml(senderText)}</span>
                <span>${escapeHtml(formatDateTime(m.createdAt))}</span>
                ${urgentTag}
              </div>
              <div>${escapeHtml(m.content)}</div>
            </div>
          `;
        })
        .join('');
      msgWrap.scrollTop = msgWrap.scrollHeight;
    }

    renderContactsList();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadExclusions() {
  try {
    const data = await apiRequest('/api/exclusions');
    state.exclusions = data.exclusions || [];
    renderExclusionsTable();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderExclusionsTable() {
  const tbody = $('exclusions-tbody');
  const filter = state.exclusionSearch.trim().toLowerCase();
  const list = state.exclusions.filter((ex) => {
    if (!filter) return true;
    return (
      ex.name.toLowerCase().includes(filter) ||
      ex.identifier.toLowerCase().includes(filter) ||
      ex.category.toLowerCase().includes(filter) ||
      (ex.notes || '').toLowerCase().includes(filter)
    );
  });

  $('exclusion-count-text').textContent = `${state.exclusions.length} nomor tersimpan permanen di SQLite`;

  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-inline">Belum ada nomor pengecualian yang cocok.</td></tr>';
    return;
  }

  tbody.innerHTML = list
    .map(
      (ex) => `
      <tr>
        <td>
          <strong>${escapeHtml(ex.name)}</strong>
          ${ex.notes ? `<span class="cell-sub">${escapeHtml(ex.notes)}</span>` : ''}
        </td>
        <td class="mono">${escapeHtml(ex.identifier)}</td>
        <td><span class="badge badge-indigo">${escapeHtml(ex.category)}</span></td>
        <td>${ex.isActive ? '<span class="badge badge-success">Aktif</span>' : '<span class="badge badge-neutral">Nonaktif</span>'}</td>
        <td class="text-right">
          <div class="btn-row" style="justify-content:flex-end;">
            <button class="btn btn-ghost btn-sm" type="button" data-edit-ex="${ex.id}">Edit</button>
            <button class="btn btn-danger-ghost btn-sm" type="button" data-del-ex="${ex.id}">Hapus</button>
          </div>
        </td>
      </tr>
    `,
    )
    .join('');
}

function resetExclusionForm() {
  $('exclusion-id').value = '';
  $('exclusion-phone').value = '';
  $('exclusion-name').value = '';
  $('exclusion-category').value = 'Penting';
  $('exclusion-notes').value = '';
  $('exclusion-active').checked = true;
  $('exclusion-form-title').textContent = 'Tambah Nomor Pengecualian';
  $('exclusion-submit').textContent = 'Simpan ke Whitelist';
  $('exclusion-cancel-edit').classList.add('hidden');
}

async function loadNotifications() {
  try {
    const data = await apiRequest('/api/notifications?limit=150');
    const tbody = $('notifications-tbody');
    const list = data.notifications || [];
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-inline">Belum ada notifikasi pesan penting.</td></tr>';
      return;
    }
    tbody.innerHTML = list
      .map(
        (n) => `
        <tr>
          <td class="mono">${escapeHtml(formatDateTime(n.createdAt))}</td>
          <td>
            <strong>${escapeHtml(n.contactName || 'Kontak')}</strong>
            <span class="cell-sub mono">${escapeHtml(n.contactNumber || '-')}</span>
          </td>
          <td>${n.urgencyLevel === 'critical' ? '<span class="badge badge-danger">DARURAT</span>' : '<span class="badge badge-warn">PENTING</span>'}</td>
          <td>
            <strong>${escapeHtml(n.reason)}</strong>
            <span class="cell-sub">${escapeHtml(n.messagePreview)}</span>
          </td>
          <td>
            ${deliveryBadge(n.deliveryStatus)}
            ${n.errorMessage ? `<span class="cell-sub">${escapeHtml(n.errorMessage)}</span>` : ''}
          </td>
        </tr>
      `,
      )
      .join('');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadSettings() {
  try {
    const data = await apiRequest('/api/settings');
    const { personality, general, openai } = data;

    $('p-owner-name').value = personality.ownerName || '';
    $('p-assistant-name').value = personality.assistantName || '';
    $('p-status-message').value = personality.statusMessage || '';
    $('p-intro-template').value = personality.introTemplate || '';
    $('p-tone').value = personality.tone || '';
    $('p-owner-facts').value = personality.ownerFacts || '';
    $('p-custom-instructions').value = personality.customInstructions || '';
    $('p-memory-max').value = personality.memoryMaxMessages;
    $('p-intro-gap').value = personality.introGapHours;
    $('p-delay-ms').value = personality.replyDelayMs;
    $('p-temperature').value = personality.temperature;
    $('p-max-tokens').value = personality.maxOutputTokens;

    $('g-ai-enabled').checked = Boolean(general.aiEnabled);
    $('g-urgent-enabled').checked = Boolean(general.urgentNotificationsEnabled);
    $('g-reply-groups').checked = Boolean(general.replyGroups);
    $('g-owner-number').value = general.ownerNumber || '';
    $('g-takeover-minutes').value = general.takeoverMinutes;
    $('g-rl-contact').value = general.rateLimitPerContactPerMin;
    $('g-rl-global').value = general.rateLimitGlobalPerMin;
    $('g-rl-cooldown').value = general.rateLimitCooldownMs;

    state.aiPresets = openai.providers || [];
    state.providerKeyStatuses = openai.providerKeyStatuses || {};
    state.savedAiProvider = openai.provider || 'gemini';

    $('o-provider').value = state.savedAiProvider;
    applyProviderPresetUi(state.savedAiProvider, { keepCurrentValues: true });
    updateOpenAiBadge(openai);
    $('o-api-key').value = '';
    $('o-model').value = openai.model || '';
    $('o-base-url').value = openai.baseUrl || '';
    $('o-timeout').value = openai.timeoutMs || 25000;
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function getProviderPresetById(id) {
  return state.aiPresets.find((p) => p.id === id) || null;
}

function applyProviderPresetUi(providerId, { keepCurrentValues = false } = {}) {
  const preset = getProviderPresetById(providerId);
  if (!preset) return;

  $('o-provider-note').textContent = preset.note || '';
  const link = $('o-provider-key-link');
  if (preset.keyUrl) {
    link.href = preset.keyUrl;
    link.textContent = preset.keyUrl;
    link.parentElement.classList.remove('hidden');
  } else {
    link.parentElement.classList.add('hidden');
  }

  $('o-api-key').placeholder = preset.keyPlaceholder || 'API key (opsional jika tidak diganti)';

  const datalist = $('openai-model-presets');
  datalist.innerHTML = (preset.models || [])
    .map((m) => `<option value="${escapeHtml(m)}"></option>`)
    .join('');

  if (!keepCurrentValues) {
    $('o-model').value = preset.defaultModel || '';
    $('o-base-url').value = preset.baseUrl || '';
  }
  $('o-model').placeholder = preset.defaultModel || 'Masukkan nama model';
  $('o-base-url').placeholder = preset.baseUrl || 'Endpoint resmi OpenAI (kosongkan)';

  const status = state.providerKeyStatuses[providerId];
  if (status) {
    updateOpenAiBadge({
      configured: status.configured,
      requiresApiKey: status.requiresApiKey,
      hasStoredKey: status.hasStoredKey,
      maskedKey: status.maskedKey,
    });
  }
}

function updateOpenAiBadge(openai) {
  const badge = $('openai-config-badge');
  const requiresKey = openai.requiresApiKey !== false;
  if (!requiresKey && !openai.hasStoredKey) {
    $('openai-masked-key').textContent = 'Tidak diperlukan (lokal)';
  } else {
    $('openai-masked-key').textContent = openai.maskedKey || 'Belum dikonfigurasi';
  }
  if (openai.configured) {
    badge.textContent = requiresKey ? 'Terkonfigurasi' : 'Siap (Lokal)';
    badge.className = 'badge badge-success';
  } else {
    badge.textContent = 'Belum Diatur';
    badge.className = 'badge badge-danger';
  }
}

async function loadLogs() {
  try {
    const params = new URLSearchParams({
      level: $('log-level-filter').value,
      search: $('log-search').value.trim(),
      limit: '200',
    });
    const data = await apiRequest(`/api/logs?${params.toString()}`);
    state.logs = data.logs || [];
    renderLogsConsole();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderLogsConsole() {
  const levelFilter = $('log-level-filter').value;
  const search = $('log-search').value.trim().toLowerCase();
  const filtered = state.logs.filter((l) => {
    if (levelFilter && l.level !== levelFilter) return false;
    if (search && !l.message.toLowerCase().includes(search) && !(l.category || '').toLowerCase().includes(search)) {
      return false;
    }
    return true;
  });

  const container = $('logs-container');
  if (!filtered.length) {
    container.innerHTML = '<div class="empty-inline">Tidak ada log yang cocok.</div>';
    return;
  }
  container.innerHTML = filtered
    .map(
      (l) => `
      <div class="log-row">
        <span class="time">${escapeHtml(formatDateTime(l.createdAt))}</span>
        <span>${levelBadge(l.level)}</span>
        <span class="msg"><span class="badge badge-neutral">${escapeHtml(l.category)}</span> ${escapeHtml(l.message)}</span>
      </div>
    `,
    )
    .join('');
}

function startTakeoverCountdownLoop() {
  if (state.takeoverTick) clearInterval(state.takeoverTick);
  state.takeoverTick = setInterval(() => {
    document.querySelectorAll('[data-countdown]').forEach((el) => {
      const until = el.getAttribute('data-countdown');
      if (until) el.textContent = formatCountdown(until);
    });
  }, 1000);
}

// ================= EVENT BINDINGS =================
function bindEvents() {
  onUnauthorized(() => showLogin());

  // Login
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('login-error');
    const btn = $('login-submit');
    errEl.classList.add('hidden');
    btn.disabled = true;
    try {
      const data = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: {
          username: $('login-username').value.trim(),
          password: $('login-password').value,
        },
      });
      await enterApp(data.username);
      showToast('Berhasil masuk ke dashboard.', 'success');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  // Logout
  $('logout-btn').addEventListener('click', async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    showLogin();
    showToast('Anda telah keluar.', 'info');
  });

  // Sidebar navigation & mobile drawer
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.querySelectorAll('[data-jump-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.jumpView));
  });
  $('menu-toggle').addEventListener('click', () => {
    $('sidebar').classList.add('open');
    $('sidebar-backdrop').classList.remove('hidden');
  });
  $('sidebar-close').addEventListener('click', () => {
    $('sidebar').classList.remove('open');
    $('sidebar-backdrop').classList.add('hidden');
  });
  $('sidebar-backdrop').addEventListener('click', () => {
    $('sidebar').classList.remove('open');
    $('sidebar-backdrop').classList.add('hidden');
  });

  // Global AI ON/OFF switch
  $('global-ai-toggle').addEventListener('change', async (e) => {
    const enabled = e.target.checked;
    try {
      const res = await apiRequest('/api/ai/toggle', { method: 'POST', body: { enabled } });
      renderAiState(res.aiEnabled);
      showToast(`AI Auto-Reply ${res.aiEnabled ? 'diaktifkan' : 'dinonaktifkan'}.`, res.aiEnabled ? 'success' : 'warn');
    } catch (err) {
      e.target.checked = !enabled;
      showToast(err.message, 'error');
    }
  });

  // WhatsApp actions
  $('wa-reconnect-btn').addEventListener('click', async () => {
    try {
      await apiRequest('/api/whatsapp/reconnect', { method: 'POST' });
      showToast('Mencoba menghubungkan ulang WhatsApp...', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  $('wa-logout-btn').addEventListener('click', async () => {
    const ok = await openModal({
      title: 'Reset Sesi WhatsApp?',
      message: 'Sesi WhatsApp saat ini akan di-logout dan dihapus. Anda perlu scan QR Code ulang untuk menghubungkan kembali.',
      confirmLabel: 'Ya, Reset Sesi',
    });
    if (!ok) return;
    try {
      await apiRequest('/api/whatsapp/logout', { method: 'POST' });
      showToast('Sesi direset. Menunggu QR code baru...', 'warn');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Overview resume takeover delegation
  $('overview-takeover-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-resume-id]');
    if (!btn) return;
    try {
      await apiRequest(`/api/contacts/${btn.dataset.resumeId}/resume`, { method: 'POST' });
      showToast('AI diaktifkan kembali untuk kontak tersebut.', 'success');
      loadOverview();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Contacts search & filters
  let searchTimer;
  $('contact-search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.contactSearch = e.target.value;
      loadContacts();
    }, 200);
  });
  document.querySelectorAll('[data-contact-filter]').forEach((pill) => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('[data-contact-filter]').forEach((p) => p.classList.remove('active'));
      pill.classList.add('active');
      state.contactFilter = pill.dataset.contactFilter;
      loadContacts();
    });
  });
  $('contacts-list').addEventListener('click', (e) => {
    const item = e.target.closest('[data-contact-id]');
    if (!item) return;
    loadContactMessages(Number(item.dataset.contactId));
  });

  // Chat action buttons
  $('chat-edit-name-btn').addEventListener('click', async () => {
    if (!state.selectedContactId) return;
    const current = state.contacts.find((c) => c.id === state.selectedContactId);
    const val = await openModal({
      title: 'Ubah Nama Tampilan Kontak',
      message: 'Nama khusus ini hanya tampil di dashboard dan dipakai sebagai konteks AI.',
      inputLabel: 'Nama Khusus',
      inputValue: current?.customName || current?.pushName || '',
      confirmLabel: 'Simpan',
    });
    if (val === null) return;
    try {
      await apiRequest(`/api/contacts/${state.selectedContactId}`, { method: 'PATCH', body: { customName: val } });
      showToast('Nama kontak diperbarui.', 'success');
      await loadContacts();
      await loadContactMessages(state.selectedContactId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('chat-exclude-btn').addEventListener('click', async () => {
    if (!state.selectedContactId) return;
    const contact = state.contacts.find((c) => c.id === state.selectedContactId);
    if (!contact) return;
    const identifier = contact.phoneNumber || contact.lid || contact.canonicalJid;
    try {
      await apiRequest('/api/exclusions', {
        method: 'POST',
        body: {
          phone: identifier,
          name: contact.displayName,
          category: 'Penting',
          notes: 'Ditambahkan dari halaman percakapan',
        },
      });
      showToast(`${contact.displayName} ditambahkan ke whitelist.`, 'success');
      await Promise.all([loadExclusions(), loadContacts(), loadContactMessages(contact.id)]);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('chat-takeover-btn').addEventListener('click', async () => {
    if (!state.selectedContactId) return;
    try {
      await apiRequest(`/api/contacts/${state.selectedContactId}/takeover`, { method: 'POST', body: {} });
      showToast('Takeover Mode diaktifkan untuk kontak ini.', 'warn');
      await Promise.all([loadContacts(), loadContactMessages(state.selectedContactId)]);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('chat-resume-btn').addEventListener('click', async () => {
    if (!state.selectedContactId) return;
    try {
      await apiRequest(`/api/contacts/${state.selectedContactId}/resume`, { method: 'POST' });
      showToast('AI diaktifkan kembali (resume).', 'success');
      await Promise.all([loadContacts(), loadContactMessages(state.selectedContactId)]);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('chat-reset-memory-btn').addEventListener('click', async () => {
    if (!state.selectedContactId) return;
    const ok = await openModal({
      title: 'Reset Memory Kontak?',
      message: 'Seluruh riwayat percakapan kontak ini akan dihapus dan AI akan memperkenalkan diri ulang pada pesan berikutnya.',
      confirmLabel: 'Reset Memory',
    });
    if (!ok) return;
    try {
      const res = await apiRequest(`/api/contacts/${state.selectedContactId}/reset-memory`, { method: 'POST' });
      showToast(`Memory direset (${res.removed} pesan dihapus).`, 'success');
      await loadContactMessages(state.selectedContactId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Exclusions CRUD
  $('exclusion-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('exclusion-id').value;
    const payload = {
      phone: $('exclusion-phone').value.trim(),
      name: $('exclusion-name').value.trim(),
      category: $('exclusion-category').value,
      notes: $('exclusion-notes').value.trim(),
      isActive: $('exclusion-active').checked,
    };
    try {
      if (id) {
        await apiRequest(`/api/exclusions/${id}`, { method: 'PUT', body: payload });
        showToast('Nomor pengecualian berhasil diperbarui.', 'success');
      } else {
        await apiRequest('/api/exclusions', { method: 'POST', body: payload });
        showToast('Nomor ditambahkan ke whitelist.', 'success');
      }
      resetExclusionForm();
      await loadExclusions();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  $('exclusion-cancel-edit').addEventListener('click', resetExclusionForm);
  $('exclusion-search').addEventListener('input', (e) => {
    state.exclusionSearch = e.target.value;
    renderExclusionsTable();
  });

  $('exclusions-tbody').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-ex]');
    if (editBtn) {
      const ex = state.exclusions.find((item) => item.id === Number(editBtn.dataset.editEx));
      if (!ex) return;
      $('exclusion-id').value = ex.id;
      $('exclusion-phone').value = ex.identifier;
      $('exclusion-name').value = ex.name;
      $('exclusion-category').value = ex.category;
      $('exclusion-notes').value = ex.notes || '';
      $('exclusion-active').checked = Boolean(ex.isActive);
      $('exclusion-form-title').textContent = `Edit Pengecualian — ${ex.name}`;
      $('exclusion-submit').textContent = 'Simpan Perubahan';
      $('exclusion-cancel-edit').classList.remove('hidden');
      return;
    }

    const delBtn = e.target.closest('[data-del-ex]');
    if (delBtn) {
      const ex = state.exclusions.find((item) => item.id === Number(delBtn.dataset.delEx));
      if (!ex) return;
      const ok = await openModal({
        title: 'Hapus dari Whitelist?',
        message: `${ex.name} (${ex.identifier}) akan dihapus dari daftar pengecualian. Jika AI aktif, kontak ini dapat kembali dibalas otomatis.`,
        confirmLabel: 'Hapus',
      });
      if (!ok) return;
      try {
        await apiRequest(`/api/exclusions/${ex.id}`, { method: 'DELETE' });
        showToast(`${ex.name} dihapus dari whitelist.`, 'success');
        await loadExclusions();
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  });

  $('exclusion-check-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('exclusion-check-result');
    const phone = $('exclusion-check-input').value.trim();
    if (!phone) return;
    try {
      const res = await apiRequest('/api/exclusions/check', { method: 'POST', body: { phone } });
      box.classList.remove('hidden', 'ok', 'warn');
      if (res.excluded) {
        box.classList.add('ok');
        box.textContent = `DILINDUNGI: Cocok dengan "${res.rule.name}" (${res.rule.category}) — AI tidak akan memproses nomor ini.`;
      } else {
        box.classList.add('warn');
        box.textContent = 'TIDAK ada di whitelist aktif — pesan dari nomor ini akan diproses oleh AI jika AI aktif.';
      }
    } catch (err) {
      box.classList.remove('hidden', 'ok');
      box.classList.add('warn');
      box.textContent = err.message;
    }
  });

  // Notifications
  $('refresh-notifications-btn').addEventListener('click', loadNotifications);

  // Personality form
  $('personality-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/api/settings/personality', {
        method: 'PUT',
        body: {
          ownerName: $('p-owner-name').value.trim(),
          assistantName: $('p-assistant-name').value.trim(),
          statusMessage: $('p-status-message').value.trim(),
          introTemplate: $('p-intro-template').value.trim(),
          tone: $('p-tone').value.trim(),
          ownerFacts: $('p-owner-facts').value,
          customInstructions: $('p-custom-instructions').value,
          memoryMaxMessages: Number($('p-memory-max').value),
          introGapHours: Number($('p-intro-gap').value),
          replyDelayMs: Number($('p-delay-ms').value),
          temperature: Number($('p-temperature').value),
          maxOutputTokens: Number($('p-max-tokens').value),
        },
      });
      showToast('Kepribadian AI berhasil disimpan.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // AI Provider selector & settings form
  $('o-provider').addEventListener('change', (e) => {
    applyProviderPresetUi(e.target.value, { keepCurrentValues: false });
    $('openai-test-result').classList.add('hidden');
  });

  $('openai-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const provider = $('o-provider').value;
      const res = await apiRequest('/api/settings/openai', {
        method: 'PUT',
        body: {
          provider,
          apiKey: $('o-api-key').value.trim(),
          model: $('o-model').value.trim(),
          baseUrl: $('o-base-url').value.trim(),
          timeoutMs: Number($('o-timeout').value),
        },
      });
      $('o-api-key').value = '';
      state.aiPresets = res.openai.providers || state.aiPresets;
      state.providerKeyStatuses = res.openai.providerKeyStatuses || state.providerKeyStatuses;
      state.savedAiProvider = res.openai.provider;
      updateOpenAiBadge(res.openai);
      showToast(`Provider ${res.openai.shortLabel} tersimpan aman di .env.`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('openai-test-btn').addEventListener('click', async () => {
    const btn = $('openai-test-btn');
    const resultEl = $('openai-test-result');
    const selectedProvider = $('o-provider').value;
    if (state.savedAiProvider && selectedProvider !== state.savedAiProvider) {
      resultEl.classList.remove('hidden', 'ok');
      resultEl.classList.add('warn');
      resultEl.textContent = 'Klik "Simpan Pengaturan AI" terlebih dahulu setelah mengganti provider.';
      return;
    }
    btn.disabled = true;
    resultEl.classList.remove('hidden', 'ok', 'warn');
    resultEl.textContent = 'Menguji koneksi ke provider AI...';
    try {
      const res = await apiRequest('/api/settings/openai/test', {
        method: 'POST',
        body: { model: $('o-model').value.trim() },
      });
      resultEl.classList.add('ok');
      resultEl.textContent = `Berhasil! Provider: ${res.provider} · Model: ${res.model} · Latensi: ${res.latencyMs}ms · Respons: "${res.output}"`;
    } catch (err) {
      resultEl.classList.add('warn');
      resultEl.textContent = `Gagal: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  });

  // General settings form
  $('general-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await apiRequest('/api/settings/general', {
        method: 'PUT',
        body: {
          aiEnabled: $('g-ai-enabled').checked,
          urgentNotificationsEnabled: $('g-urgent-enabled').checked,
          replyGroups: $('g-reply-groups').checked,
          ownerNumber: $('g-owner-number').value.trim(),
          takeoverMinutes: Number($('g-takeover-minutes').value),
          rateLimitPerContactPerMin: Number($('g-rl-contact').value),
          rateLimitGlobalPerMin: Number($('g-rl-global').value),
          rateLimitCooldownMs: Number($('g-rl-cooldown').value),
        },
      });
      renderAiState(res.general.aiEnabled);
      showToast('Pengaturan umum & keamanan berhasil disimpan.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('reset-all-memory-btn').addEventListener('click', async () => {
    const val = await openModal({
      title: 'Reset Seluruh Memory Percakapan?',
      message: 'Tindakan ini menghapus semua riwayat pesan di database (kontak dan whitelist tetap aman). Ketik RESET untuk konfirmasi.',
      inputLabel: 'Ketik RESET',
      inputPlaceholder: 'RESET',
      confirmLabel: 'Hapus Semua Memory',
    });
    if (val !== 'RESET') {
      if (val !== null) showToast('Konfirmasi tidak cocok, dibatalkan.', 'warn');
      return;
    }
    try {
      const res = await apiRequest('/api/memory/reset-all', { method: 'POST', body: { confirm: 'RESET' } });
      showToast(`Berhasil menghapus ${res.removed} pesan dari memory.`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Quick status chips & form (Overview + Personality)
  async function saveQuickStatus(statusText) {
    const cleaned = String(statusText || '').trim();
    if (cleaned.length < 2) {
      showToast('Status pemilik minimal 2 karakter.', 'warn');
      return;
    }
    try {
      const res = await apiRequest('/api/settings/status', {
        method: 'PUT',
        body: { statusMessage: cleaned },
      });
      renderOwnerStatus(res.statusMessage, res.ownerName);
      if ($('p-status-message')) $('p-status-message').value = res.statusMessage;
      showToast(`Status diubah: "${res.statusMessage}"`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  $('quick-status-chips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-quick-status]');
    if (!btn) return;
    const owner = state.ownerName || 'Juky';
    saveQuickStatus(`${owner} ${btn.dataset.quickStatus}`);
  });

  $('quick-status-form').addEventListener('submit', (e) => {
    e.preventDefault();
    saveQuickStatus($('quick-status-input').value);
  });

  $('personality-status-chips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fill-status]');
    if (!btn) return;
    const owner = ($('p-owner-name').value || state.ownerName || 'Juky').trim();
    const text = `${owner} ${btn.dataset.fillStatus}`;
    $('p-status-message').value = text;
    document.querySelectorAll('[data-fill-status]').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
  });

  // Logs controls
  $('log-level-filter').addEventListener('change', renderLogsConsole);
  $('log-search').addEventListener('input', renderLogsConsole);
  $('log-refresh-btn').addEventListener('click', loadLogs);
  $('log-clear-btn').addEventListener('click', async () => {
    const ok = await openModal({
      title: 'Bersihkan Log Aktivitas?',
      message: 'Semua entri log aktivitas yang tersimpan di dashboard akan dihapus.',
      confirmLabel: 'Bersihkan',
    });
    if (!ok) return;
    try {
      await apiRequest('/api/logs', { method: 'DELETE' });
      await loadLogs();
      showToast('Log aktivitas dibersihkan.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

// ================= INIT =================
async function init() {
  bindEvents();
  try {
    const me = await apiRequest('/api/auth/me');
    if (me?.authenticated) {
      await enterApp(me.username);
      return;
    }
  } catch {
    // Not authenticated
  }
  showLogin();
}

init();
