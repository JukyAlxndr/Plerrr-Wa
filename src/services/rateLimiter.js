/**
 * Sliding-window rate limiter for WhatsApp auto-replies.
 * Prevents credit drain, spam loops, and duplicate message bursts.
 */
export function createReplyRateLimiter(getLimits) {
  const contactWindows = new Map(); // contactKey -> number[] timestamps
  const contactLastReply = new Map(); // contactKey -> last timestamp
  const globalWindow = []; // number[] timestamps

  function prune(arr, cutoffMs) {
    while (arr.length > 0 && arr[0] <= cutoffMs) {
      arr.shift();
    }
  }

  function checkAndConsume(contactKey, nowMs = Date.now()) {
    const limits = getLimits();
    const perContactMax = Math.max(1, Number(limits.perContactPerMin) || 4);
    const globalMax = Math.max(1, Number(limits.globalPerMin) || 20);
    const cooldownMs = Math.max(0, Number(limits.cooldownMs) || 0);
    const windowCutoff = nowMs - 60_000;

    prune(globalWindow, windowCutoff);
    if (globalWindow.length >= globalMax) {
      return { allowed: false, reason: 'global_rate_limit', retryAfterMs: Math.max(1000, globalWindow[0] + 60_000 - nowMs) };
    }

    const lastAt = contactLastReply.get(contactKey) || 0;
    if (cooldownMs > 0 && nowMs - lastAt < cooldownMs) {
      return { allowed: false, reason: 'contact_cooldown', retryAfterMs: cooldownMs - (nowMs - lastAt) };
    }

    let timestamps = contactWindows.get(contactKey);
    if (!timestamps) {
      timestamps = [];
      contactWindows.set(contactKey, timestamps);
    }
    prune(timestamps, windowCutoff);

    if (timestamps.length >= perContactMax) {
      return { allowed: false, reason: 'contact_rate_limit', retryAfterMs: Math.max(1000, timestamps[0] + 60_000 - nowMs) };
    }

    timestamps.push(nowMs);
    globalWindow.push(nowMs);
    contactLastReply.set(contactKey, nowMs);

    // Periodic cleanup of stale keys
    if (contactWindows.size > 500) {
      for (const [k, list] of contactWindows.entries()) {
        prune(list, windowCutoff);
        if (list.length === 0) {
          contactWindows.delete(k);
          contactLastReply.delete(k);
        }
      }
    }

    return { allowed: true, reason: null, retryAfterMs: 0 };
  }

  function reset() {
    contactWindows.clear();
    contactLastReply.clear();
    globalWindow.length = 0;
  }

  return { checkAndConsume, reset };
}
