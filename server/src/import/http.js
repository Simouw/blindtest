/**
 * Shared JSON fetch helper for preview providers.
 *
 * Shape follows Exportify's MIT-licensed request helper: honour Retry-After,
 * retry 5xx and timeouts with bounded backoff. See THIRD_PARTY_NOTICES.md.
 */

import { PlaylistImportError } from './parsePlaylist.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function fetchJson(url, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 8_000,
  retryDelayMs = 300,
  maxAttempts = 4,
  maxRetryAfterMs = 20_000,
  label = 'The preview service',
  headers = {}
} = {}) {
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        signal: controller.signal,
        headers: { accept: 'application/json', ...headers }
      });

      if (response.status === 429) {
        if (attempt >= maxAttempts) {
          throw new PlaylistImportError(`${label} is rate limiting imports. Try again shortly.`, 'provider_rate_limited');
        }
        const retryAfter = Number(response.headers?.get?.('retry-after') || 1);
        await sleep(Math.min(maxRetryAfterMs, Math.max(0, retryAfter * 1000)) + retryDelayMs);
        continue;
      }

      if (response.status >= 500) {
        if (attempt >= maxAttempts) {
          throw new PlaylistImportError(`${label} is temporarily unavailable.`, 'provider_unavailable');
        }
        await sleep(retryDelayMs * 2 ** (attempt - 1));
        continue;
      }

      if (!response.ok) {
        if (response.status === 403) {
          throw new PlaylistImportError(
            `${label} refused this server (403). It may be rate-limiting imports; try again in a few minutes.`,
            'provider_forbidden',
            { status: response.status }
          );
        }
        throw new PlaylistImportError(`${label} rejected the import.`, 'provider_refused', { status: response.status });
      }

      const text = await response.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new PlaylistImportError(`${label} returned an invalid response.`, 'provider_invalid_response');
      }
    } catch (error) {
      if (error instanceof PlaylistImportError) throw error;
      if (attempt >= maxAttempts) {
        if (error?.name === 'AbortError') {
          throw new PlaylistImportError('The preview service timed out. Try again.', 'provider_timeout');
        }
        throw new PlaylistImportError(`Could not reach ${label}.`, 'provider_unreachable');
      }
      await sleep(error?.name === 'AbortError' ? retryDelayMs * attempt : retryDelayMs * 2 ** (attempt - 1));
      continue;
    } finally {
      clearTimeout(timer);
    }
  }
}
