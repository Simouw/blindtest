/**
 * Preview resolution.
 *
 * Playlist metadata is supplied by the host; playable audio is resolved
 * separately against Apple's public iTunes Search API, the same licensed
 * 30-second preview source already used by the built-in catalogs. A track only
 * enters a room snapshot once it has an allow-listed HTTPS preview URL.
 *
 * The retry/backoff shape follows Exportify's MIT-licensed request helper
 * (honour Retry-After, retry 5xx with backoff, bounded attempts). See
 * THIRD_PARTY_NOTICES.md.
 */

import { normalizeString, similarityRatio } from '../fuzzyMatch.js';
import { isAllowedMediaUrl } from '../playlistRegistry.js';
import { PlaylistImportError } from './parsePlaylist.js';

const ITUNES_SEARCH_URL = 'https://itunes.apple.com/search';
export const RESOLVE_BATCH_SIZE = 3;
const MAX_ATTEMPTS = 4;
const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_RETRY_AFTER_MS = 20_000;
const CACHE_LIMIT = 2_000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function candidateScore(track, candidate) {
  const wantedArtist = normalizeString(track.artist);
  const wantedTitle = normalizeString(track.title);
  const candidateArtist = normalizeString(candidate.artistName || '');
  const candidateTitle = normalizeString(candidate.trackName || '');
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

async function fetchJson(url, { fetchImpl, timeoutMs, retryDelayMs, attempt = 1 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { accept: 'application/json' }
    });

    if (response.status === 429) {
      if (attempt >= MAX_ATTEMPTS) {
        throw new PlaylistImportError('Apple’s preview service is rate limiting imports. Try again shortly.', 'provider_rate_limited');
      }
      const retryAfter = Number(response.headers?.get?.('retry-after') || 1);
      const delay = Math.min(MAX_RETRY_AFTER_MS, Math.max(0, retryAfter * 1000)) + retryDelayMs;
      await sleep(delay);
      return fetchJson(url, { fetchImpl, timeoutMs, retryDelayMs, attempt: attempt + 1 });
    }

    if (response.status >= 500) {
      if (attempt >= MAX_ATTEMPTS) {
        throw new PlaylistImportError('The preview service is temporarily unavailable.', 'provider_unavailable');
      }
      await sleep(retryDelayMs * 2 ** (attempt - 1));
      return fetchJson(url, { fetchImpl, timeoutMs, retryDelayMs, attempt: attempt + 1 });
    }

    if (!response.ok) {
      if (response.status === 403) {
        throw new PlaylistImportError(
          'Apple’s preview service refused this server (403). It may be rate-limiting imports; try again in a few minutes.',
          'provider_forbidden',
          { status: response.status }
        );
      }
      throw new PlaylistImportError('The preview service rejected the import.', 'provider_refused', { status: response.status });
    }

    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new PlaylistImportError('The preview service returned an invalid response.', 'provider_invalid_response');
    }
  } catch (error) {
    if (error instanceof PlaylistImportError) throw error;
    if (error?.name === 'AbortError' && attempt < MAX_ATTEMPTS) {
      await sleep(retryDelayMs * attempt);
      return fetchJson(url, { fetchImpl, timeoutMs, retryDelayMs, attempt: attempt + 1 });
    }
    if (attempt < MAX_ATTEMPTS) {
      await sleep(retryDelayMs * 2 ** (attempt - 1));
      return fetchJson(url, { fetchImpl, timeoutMs, retryDelayMs, attempt: attempt + 1 });
    }
    throw new PlaylistImportError('Could not reach the preview service.', 'provider_unreachable');
  } finally {
    clearTimeout(timer);
  }
}

export function createPreviewResolver({
  fetchImpl = globalThis.fetch,
  country = 'US',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retryDelayMs = 300,
  localLookup = null,
  now = Date.now
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('A fetch implementation is required to resolve previews.');
  }
  const cache = new Map(); // key -> {expiresAt, value}

  function cacheGet(key) {
    const entry = cache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now()) { cache.delete(key); return undefined; }
    return entry.value;
  }

  function cacheSet(key, value) {
    if (cache.size >= CACHE_LIMIT) {
      const firstKey = cache.keys().next().value;
      cache.delete(firstKey);
    }
    cache.set(key, { expiresAt: now() + 60 * 60 * 1000, value });
  }

  async function resolveOne(track) {
    const key = `${normalizeString(track.artist)}|${normalizeString(track.title)}|${country}`;
    const cached = cacheGet(key);
    if (cached !== undefined) return cached;

    const local = typeof localLookup === 'function' ? localLookup(track.artist, track.title) : null;
    if (local?.previewUrl && isAllowedMediaUrl(local.previewUrl)) {
      const value = {
        previewUrl: local.previewUrl,
        artworkUrl: isAllowedMediaUrl(local.artworkUrl) ? local.artworkUrl : null,
        album: local.album || '',
        year: local.year || '',
        itunesTrackId: local.id || ''
      };
      cacheSet(key, value);
      return value;
    }

    const query = `${track.artist} ${track.title}`;
    const url = `${ITUNES_SEARCH_URL}?term=${encodeURIComponent(query)}&entity=song&limit=10&country=${encodeURIComponent(country)}`;
    const data = await fetchJson(url, { fetchImpl, timeoutMs, retryDelayMs });
    const results = Array.isArray(data?.results) ? data.results : [];

    let best = null;
    let bestScore = 0;
    for (const candidate of results) {
      if (!isAllowedMediaUrl(candidate.previewUrl)) continue;
      const score = candidateScore(track, candidate);
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }

    const value = best
      ? {
        previewUrl: best.previewUrl,
        artworkUrl: isAllowedMediaUrl(best.artworkUrl100) ? best.artworkUrl100.replace('/100x100bb', '/600x600bb') : null,
        album: typeof best.collectionName === 'string' ? best.collectionName : '',
        year: typeof best.releaseDate === 'string' ? best.releaseDate.slice(0, 4) : '',
        itunesTrackId: String(best.trackId || '')
      }
      : null;
    cacheSet(key, value);
    return value;
  }

  return async function resolvePreview(track) {
    return resolveOne(track);
  };
}

/**
 * Resolves a whole candidate list in bounded pages. This keeps provider
 * pressure predictable and gives the client real progress milestones.
 */
function shuffleTracks(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export async function resolvePlaylistPreviews(tracks, {
  resolver,
  batchSize = RESOLVE_BATCH_SIZE,
  maxChecks = 180,
  targetPlayable = 60,
  batchDelayMs = 200,
  shuffleFn = shuffleTracks,
  onProgress = () => {}
} = {}) {
  if (typeof resolver !== 'function') throw new Error('A preview resolver is required.');
  const playable = [];
  const unavailable = [];
  const failed = [];
  const failedReasons = {};
  const checkLimit = Math.max(1, Math.min(tracks.length, Number(maxChecks) || tracks.length));
  const queue = tracks.length > checkLimit ? shuffleFn(tracks).slice(0, checkLimit) : [...tracks];
  const target = Math.max(1, Number(targetPlayable) || checkLimit);
  let checked = 0;

  for (let offset = 0; offset < queue.length; offset += batchSize) {
    const page = queue.slice(offset, offset + batchSize);
    const results = await Promise.all(page.map(async track => {
      try {
        return { track, match: await resolver(track), error: null };
      } catch (error) {
        return { track, match: null, error };
      }
    }));

    for (const { track, match, error } of results) {
      checked++;
      if (error) {
        // A provider-wide failure should fail the import rather than silently
        // discard the rest of the playlist.
        if (error.code === 'provider_rate_limited' || error.code === 'provider_forbidden' || error.code === 'provider_unavailable' || error.code === 'provider_unreachable' || error.code === 'provider_invalid_response') {
          throw error;
        }
        const reason = error.code || 'error';
        failed.push({ artist: track.artist, title: track.title, reason });
        failedReasons[reason] = (failedReasons[reason] || 0) + 1;
      } else if (match) {
        playable.push({
          ...track,
          previewUrl: match.previewUrl,
          artworkUrl: match.artworkUrl || '',
          album: track.album || match.album || '',
          year: track.year || match.year || '',
          itunesTrackId: match.itunesTrackId || ''
        });
      } else {
        unavailable.push({ artist: track.artist, title: track.title });
      }
    }

    onProgress({
      processed: checked,
      total: queue.length,
      sourceTotal: tracks.length,
      playable: playable.length,
      unavailable: unavailable.length
    });

    if (playable.length >= target) break;
    if (batchDelayMs > 0 && offset + batchSize < queue.length) await sleep(batchDelayMs);
  }

  return {
    playable,
    unavailable,
    failed,
    failedReasons,
    checked,
    notChecked: Math.max(0, tracks.length - checked),
    stoppedEarly: checked < tracks.length
  };
}
