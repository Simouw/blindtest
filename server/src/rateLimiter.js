/**
 * Small in-memory sliding-window rate limiter.
 *
 * The game is a single Node process (see README), so a process-local limiter is
 * enough. A multi-instance deployment would need a shared store; that is not
 * required by the current architecture.
 */
export class RateLimiter {
  constructor({ limit, windowMs, now = Date.now }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.hits = new Map();
  }

  consume(key, cost = 1) {
    const now = this.now();
    const windowStart = now - this.windowMs;
    const previous = this.hits.get(key) || [];
    const recent = previous.filter(timestamp => timestamp > windowStart);
    if (recent.length + cost > this.limit) {
      this.hits.set(key, recent);
      return {
        allowed: false,
        retryAfterMs: Math.max(0, recent[0] + this.windowMs - now)
      };
    }
    for (let i = 0; i < cost; i++) recent.push(now);
    this.hits.set(key, recent);
    return { allowed: true, remaining: this.limit - recent.length, retryAfterMs: 0 };
  }

  clear(key) {
    this.hits.delete(key);
  }

  cleanup() {
    const windowStart = this.now() - this.windowMs;
    for (const [key, timestamps] of this.hits.entries()) {
      const recent = timestamps.filter(timestamp => timestamp > windowStart);
      if (recent.length === 0) this.hits.delete(key);
      else this.hits.set(key, recent);
    }
  }
}

export function clientAddress(req) {
  const forwarded = req?.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req?.ip || req?.socket?.remoteAddress || 'unknown';
}

export function clientKey(socket) {
  const forwarded = socket?.handshake?.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return socket?.handshake?.address || 'unknown';
}
