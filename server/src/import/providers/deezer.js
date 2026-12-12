/**
 * Deezer Search provider.
 *
 * Deezer exposes the same kind of asset Apple does: a licensed 30-second
 * preview clip. Matching and normalisation are shared with the Apple provider,
 * only the response shape and host allow-list differ.
 *
 * The public search endpoint is intentionally paced (one request at a time with
 * a minimum interval) because it has no published quota and answers abused IPs
 * with 403/429. The router treats those as "provider unhealthy" and hands work
 * to the other provider instead of failing the import.
 */

import { normalizeString, similarityRatio } from '../../fuzzyMatch.js';
import { DEEZER_MEDIA_HOSTS, isAllowedHost } from '../../playlistRegistry.js';
import { fetchJson } from '../http.js';
import { createPreviewCache } from '../previewCache.js';

const DEEZER_SEARCH_URL = 'https://api.deezer.com/search';
const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CACHE_LIMIT = 2_000;

function candidateScore(track, candidate) {
  const wantedArtist = normalizeString(track.artist);
  const wantedTitle = normalizeString(track.title);
  const candidateArtist = normalizeString(candidate?.artist?.name || '');
  const candidateTitle = normalizeString(candidate?.title || '');
  if (!candidateArtist || !candidateTitle) return -1;

  const titleScore = similarityRatio(wantedTitle, candidateTitle);
  const artistScore = similarityRatio(wantedArtist, candidateArtist);
  const artistContains = candidateArtist.includes(wantedArtist) || wantedArtist.includes(candidateArtist);
  const titleContains = candidateTitle.includes(wantedTitle) || wantedTitle.includes(candidateTitle);

  if (titleScore < 0.72 && !titleContains) return -1;
  if (artistScore < 0.5 && !artistContains) return -1;

  let score = titleScore * 0.66 + artistScore * 0.3;
  if (candidateTitle === wantedTitle) score += 0.08;
  if (candidateArtist === wantedArtist) score += 0.06;
  if (titleContains) score += 0.04;
  return score;
}

function deezerError(data) {
  if (!data || typeof data !== 'object' || !data.error) return null;
  const code = Number(data.error.code);
  const type = String(data.error.type || '');
  if (code === 4 || code === 700 || /quota|limit|busy|too many/i.test(type)) {
    return 'provider_rate_limited';
  }
  return 'provider_refused';
}

export function createDeezerProvider({
  fetchImpl = globalThis.fetch,
  appId = '',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retryDelayMs = 300,
  minIntervalMs = 150,
  cache = createPreviewCache({ positiveTtlMs: DEFAULT_TTL_MS, limit: CACHE_LIMIT }),
  now = Date.now
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('A fetch implementation is required to resolve previews.');
  }
  let nextSlotAt = 0;

  async function pace() {
    if (minIntervalMs <= 0) return;
    const current = now();
    if (current < nextSlotAt) {
      await new Promise(resolve => setTimeout(resolve, nextSlotAt - current));
    }
    nextSlotAt = Math.max(now(), nextSlotAt) + minIntervalMs;
  }

  async function resolve(track) {
    const key = `deezer|${normalizeString(track.artist)}|${normalizeString(track.title)}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;

    const query = `${track.artist} ${track.title}`;
    const params = new URLSearchParams({
      q: query,
      limit: '10',
      output: 'json'
    });
    if (appId) params.set('app_id', appId);

    await pace();
    const data = await fetchJson(`${DEEZER_SEARCH_URL}?${params.toString()}`, {
      fetchImpl,
      timeoutMs,
      retryDelayMs,
      label: 'Deezer’s preview service'
    });

    const failure = deezerError(data);
    if (failure) {
      // A provider-level error must never be cached as "track unavailable".
      const error = new Error(data.error.message || 'Deezer rejected the request.');
      error.code = failure;
      error.details = { provider: 'deezer', status: data.error.code };
      throw error;
    }

    const results = Array.isArray(data?.data) ? data.data : [];
    let best = null;
    let bestScore = 0;
    for (const candidate of results) {
      if (candidate?.readable === false) continue;
      if (!isAllowedHost(candidate?.preview, DEEZER_MEDIA_HOSTS)) continue;
      const score = candidateScore(track, candidate);
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }

    const value = best
      ? {
        previewUrl: best.preview,
        artworkUrl: isAllowedHost(best.album?.cover_xl, DEEZER_MEDIA_HOSTS) ? best.album.cover_xl : null,
        album: typeof best.album?.title === 'string' ? best.album.title : '',
        year: '',
        providerId: String(best.id || ''),
        provider: 'deezer'
      }
      : null;
    cache.set(key, value);
    return value;
  }

  return {
    id: 'deezer',
    label: 'Deezer',
    hosts: DEEZER_MEDIA_HOSTS,
    cache,
    now,
    resolve
  };
}
