/**
 * Provider-agnostic preview cache.
 *
 * The server keeps rooms and imported playlists in memory, so a cache with an
 * optional JSON snapshot on disk fits the single-instance deployment model. A
 * snapshot means a restart (or a deploy) no longer forces every imported track
 * to be resolved against an external provider again.
 *
 * `get()` returns `undefined` on a miss and the stored value on a hit, where a
 * stored `null` is a deliberate "no match" result. That distinction is what
 * lets a retry skip work without pretending a track is unavailable forever.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const POSITIVE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const NEGATIVE_TTL_MS = 10 * 60 * 1000;

export function createPreviewCache({
  limit = 4000,
  now = Date.now,
  path = null,
  positiveTtlMs = POSITIVE_TTL_MS,
  negativeTtlMs = NEGATIVE_TTL_MS,
  flushDelayMs = 1500,
  logger = console
} = {}) {
  const entries = new Map();
  let flushTimer = null;

  if (path) load();

  function load() {
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8'));
      const stored = raw?.entries;
      if (!stored || typeof stored !== 'object') return;
      for (const [key, entry] of Object.entries(stored)) {
        if (!entry || typeof entry !== 'object') continue;
        const expiresAt = Number(entry.expiresAt);
        if (!Number.isFinite(expiresAt) || expiresAt <= now()) continue;
        entries.set(key, {
          value: entry.value ?? null,
          expiresAt,
          negative: Boolean(entry.negative)
        });
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        logger.error?.('[PreviewCache] could not read the cache snapshot:', error.message);
      }
    }
  }

  function scheduleFlush() {
    if (!path || flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush();
    }, flushDelayMs);
    flushTimer?.unref?.();
  }

  function flush() {
    if (!path) return;
    const snapshot = { version: 1, savedAt: now(), entries: {} };
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= now()) continue;
      snapshot.entries[key] = entry;
    }
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(snapshot), 'utf8');
    } catch (error) {
      logger.error?.('[PreviewCache] could not write the cache snapshot:', error.message);
    }
  }

  function get(key) {
    const entry = entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now()) {
      entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  function set(key, value, { ttlMs } = {}) {
    const negative = value == null;
    const ttl = Number.isFinite(ttlMs) ? ttlMs : (negative ? negativeTtlMs : positiveTtlMs);
    if (!entries.has(key) && entries.size >= limit) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey !== undefined) entries.delete(oldestKey);
    }
    entries.set(key, { value: value ?? null, expiresAt: now() + ttl, negative });
    scheduleFlush();
  }

  return {
    get,
    set,
    flush,
    clear() {
      entries.clear();
      scheduleFlush();
    },
    size() {
      return entries.size;
    }
  };
}
