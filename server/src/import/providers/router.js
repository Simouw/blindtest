/**
 * Preview provider router.
 *
 * The router turns two independent preview sources into one resolver with the
 * shape the import pipeline already expects (`track -> match | null`).
 *
 * Goals, in order:
 *  1. Never lose a whole import because one provider is unhealthy.
 *  2. Split the work so each provider sees roughly half the request volume.
 *  3. Fall back to the other provider on a miss, so a track that is missing
 *     from one catalog can still be found in the other.
 *  4. Remember the outcome so a retry (or a later game) does not pay for the
 *     same lookup again.
 *
 * A provider-wide failure opens that provider's circuit breaker. While it is
 * open every new track goes to the healthy provider; after the cooldown a
 * single probe decides whether it closes again. When no provider can answer,
 * the router throws a provider-wide error and the import layer keeps whatever
 * it has already resolved instead of discarding it.
 */

import { normalizeString } from '../../fuzzyMatch.js';
import { isAllowedHost } from '../../playlistRegistry.js';
import { PlaylistImportError } from '../parsePlaylist.js';
import { createPreviewCache } from '../previewCache.js';
import { isProviderWideError } from '../providerErrors.js';

const DEFAULT_COOLDOWN_MS = 60_000;
const DEFAULT_MAX_COOLDOWN_MS = 10 * 60_000;

export function createPreviewRouter({
  providers = [],
  weights = {},
  country = '',
  localLookup = null,
  fallbackOnMiss = true,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  maxCooldownMs = DEFAULT_MAX_COOLDOWN_MS,
  maxInFlight = 6,
  now = Date.now,
  random = Math.random,
  cache = createPreviewCache(),
  logger = console
} = {}) {
  const states = new Map(providers.map(provider => [provider.id, {
    openUntil: 0,
    failures: 0,
    openCount: 0,
    probing: false,
    stats: { requests: 0, matches: 0, misses: 0, failures: 0 }
  }]));

  const warn = (...args) => (logger.warn || logger.log || (() => {})).apply(logger, args);

  let active = 0;
  const queue = [];

  function drain() {
    while (active < maxInFlight && queue.length > 0) {
      const start = queue.shift();
      start();
    }
  }

  function withSlot(fn) {
    return new Promise((resolve, reject) => {
      const start = () => {
        active++;
        Promise.resolve()
          .then(fn)
          .then(resolve, reject)
          .finally(() => {
            active--;
            drain();
          });
      };
      if (active < maxInFlight) start();
      else queue.push(start);
    });
  }

  function acquire(id) {
    const state = states.get(id);
    if (!state) return false;
    if (state.openUntil === 0) return true;
    if (now() < state.openUntil) return false;
    if (state.probing) return false;
    state.probing = true;
    return true;
  }

  function succeed(id) {
    const state = states.get(id);
    if (!state) return;
    state.openUntil = 0;
    state.failures = 0;
    state.openCount = 0;
    state.probing = false;
  }

  function trip(id, error) {
    const state = states.get(id);
    if (!state) return;
    state.stats.failures++;
    state.failures++;
    const immediate = error?.code === 'provider_forbidden' || error?.code === 'provider_rate_limited';
    const threshold = immediate ? 1 : 2;
    if (state.failures < threshold) return;
    const delay = Math.min(maxCooldownMs, cooldownMs * 2 ** state.openCount);
    state.openCount++;
    state.openUntil = now() + delay;
    state.probing = false;
    warn(`[Preview] ${id} paused for ${Math.round(delay / 1000)}s after ${error?.code || 'a provider error'}`);
  }

  function weightedOrder() {
    const pool = providers
      .map(provider => ({ provider, weight: Math.max(0, Number(weights[provider.id] ?? 1)) }))
      .filter(entry => entry.weight > 0);
    if (pool.length === 0) {
      // A misconfigured weight list must not disable every provider.
      return providers.map(provider => provider);
    }
    const ordered = [];
    while (pool.length > 0) {
      if (pool.length === 1) {
        ordered.push(pool.pop().provider);
        break;
      }
      const total = pool.reduce((sum, entry) => sum + entry.weight, 0);
      let target = random() * total;
      let index = pool.length - 1;
      for (let i = 0; i < pool.length; i++) {
        target -= pool[i].weight;
        if (target <= 0) { index = i; break; }
      }
      ordered.push(pool.splice(index, 1)[0].provider);
    }
    return ordered;
  }

  function retryAfterMs() {
    const waits = [...states.values()]
      .map(state => state.openUntil - now())
      .filter(value => value > 0);
    return waits.length > 0 ? Math.min(...waits) : cooldownMs;
  }

  function status() {
    const timestamp = now();
    return providers.map(provider => {
      const state = states.get(provider.id);
      return {
        id: provider.id,
        state: state.openUntil > timestamp ? 'open' : 'closed',
        openUntil: state.openUntil > timestamp ? state.openUntil : null,
        failures: state.failures,
        stats: { ...state.stats }
      };
    });
  }

  async function resolve(track) {
    const cacheKey = `match|${country}|${normalizeString(track.artist)}|${normalizeString(track.title)}`;
    const cached = cache.get(cacheKey);
    if (cached !== undefined) return cached;

    const local = typeof localLookup === 'function' ? localLookup(track.artist, track.title) : null;
    if (local?.previewUrl && isAllowedHost(local.previewUrl)) {
      const match = {
        previewUrl: local.previewUrl,
        artworkUrl: isAllowedHost(local.artworkUrl) ? local.artworkUrl : null,
        album: local.album || '',
        year: local.year || '',
        providerId: String(local.id || ''),
        provider: 'local'
      };
      cache.set(cacheKey, match);
      return match;
    }

    let answered = false;
    let skipped = false;
    let lastError = null;

    for (const provider of weightedOrder()) {
      if (!acquire(provider.id)) {
        skipped = true;
        continue;
      }
      const state = states.get(provider.id);
      state.stats.requests++;
      try {
        const match = await withSlot(() => provider.resolve(track));
        if (match) {
          state.stats.matches++;
          succeed(provider.id);
          const normalized = { ...match, provider: match.provider || provider.id };
          cache.set(cacheKey, normalized);
          return normalized;
        }
        state.stats.misses++;
        answered = true;
        succeed(provider.id);
        if (!fallbackOnMiss) break;
      } catch (error) {
        if (isProviderWideError(error)) {
          trip(provider.id, error);
          lastError = error;
          continue;
        }
        state.stats.failures++;
        state.probing = false;
        lastError = error;
      }
    }

    if (!answered) {
      if (lastError) throw lastError;
      throw new PlaylistImportError(
        'All preview providers are cooling down after failures. Try again in a moment.',
        'provider_rate_limited',
        { providers: status(), retryAfterMs: retryAfterMs() }
      );
    }

    // Only remember a miss when every configured provider actually answered.
    // If one was skipped because its breaker is open, the track deserves
    // another look once that provider recovers.
    if (!skipped) cache.set(cacheKey, null);
    return null;
  }

  async function resolveAll(tracks) {
    return Promise.all(tracks.map(track => resolve(track)));
  }

  return {
    resolve,
    resolveAll,
    status,
    hasHealthyProvider: () => providers.some(provider => {
      const state = states.get(provider.id);
      return state.openUntil <= now();
    }),
    retryAfterMs,
    providers: providers.map(provider => provider.id)
  };
}
