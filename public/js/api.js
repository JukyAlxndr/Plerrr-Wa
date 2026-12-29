/**
 * Minimal fetch wrapper for Juky AI Personal Assistant dashboard API.
 * Uses HttpOnly SameSite=Strict session cookies automatically.
 */
let unauthorizedHandler = null;

export function onUnauthorized(fn) {
  unauthorizedHandler = fn;
}

export async function apiRequest(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body = options.body;

  if (body !== undefined && typeof body === 'object' && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }

  const res = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers,
    body,
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json().catch(() => null) : null;

  if (res.status === 401 && !url.includes('/api/auth/login') && !url.includes('/api/auth/me')) {
    unauthorizedHandler?.();
  }

  if (!res.ok) {
    const err = new Error(data?.error || `Permintaan gagal (${res.status}).`);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data;
}
