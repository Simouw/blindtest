/**
 * Apple iTunes Search provider.
 *
 * Playlist metadata is supplied by the host; this provider only resolves a
 * licensed 30-second preview URL for a track. Matching is provider-local: it
 * scores candidates with the same normalisation the answer matcher uses.
 */

import { normalizeString, similarityRatio } from '../../fuzzyMatch.js';
import { APPLE_MEDIA_HOSTS, isAllowedHost } from '../../playlistRegistry.js';
import { fetchJson } from '../http.js';
import { createPreviewCache } from '../previewCache.js';

const ITUNES_SEARCH_URL = 'https://itunes.apple.com/search';
const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_TTL_MS = 60 * 60 * 1000;
const CACHE_LIMIT = 2_000;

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

export function createAppleProvider({
  fetchImpl = globalThis.fetch,
  country = 'US',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retryDelayMs = 300,
  localLookup = null,
  cache = createPreviewCache({ positiveTtlMs: DEFAULT_TTL_MS, limit: CACHE_LIMIT }),
  now = Date.now
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('A fetch implementation is required to resolve previews.');
  }

  async function resolve(track) {
    const key = `apple|${country}|${normalizeString(track.artist)}|${normalizeString(track.title)}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;

    const local = typeof localLookup === 'function' ? localLookup(track.artist, track.title) : null;
    if (local?.previewUrl && isAllowedHost(local.previewUrl, APPLE_MEDIA_HOSTS)) {
      const value = {
        previewUrl: local.previewUrl,
        artworkUrl: isAllowedHost(local.artworkUrl, APPLE_MEDIA_HOSTS) ? local.artworkUrl : null,
        album: local.album || '',
        year: local.year || '',
        providerId: String(local.id || ''),
        provider: 'apple'
      };
      cache.set(key, value);
      return value;
    }

    const query = `${track.artist} ${track.title}`;
    const url = `${ITUNES_SEARCH_URL}?term=${encodeURIComponent(query)}&entity=song&limit=10&country=${encodeURIComponent(country)}`;
    const data = await fetchJson(url, {
      fetchImpl,
      timeoutMs,
      retryDelayMs,
      label: 'Apple’s preview service'
    });
    const results = Array.isArray(data?.results) ? data.results : [];

    let best = null;
    let bestScore = 0;
    for (const candidate of results) {
      if (!isAllowedHost(candidate.previewUrl, APPLE_MEDIA_HOSTS)) continue;
      const score = candidateScore(track, candidate);
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }

    const value = best
      ? {
        previewUrl: best.previewUrl,
        artworkUrl: isAllowedHost(best.artworkUrl100, APPLE_MEDIA_HOSTS)
          ? best.artworkUrl100.replace('/100x100bb', '/600x600bb')
          : null,
        album: typeof best.collectionName === 'string' ? best.collectionName : '',
        year: typeof best.releaseDate === 'string' ? best.releaseDate.slice(0, 4) : '',
        providerId: String(best.trackId || ''),
        provider: 'apple'
      }
      : null;
    cache.set(key, value);
    return value;
  }

  return {
    id: 'apple',
    label: 'Apple',
    hosts: APPLE_MEDIA_HOSTS,
    cache,
    now,
    resolve
  };
}
