/**
 * Preview resolution surface.
 *
 * Providers live in `./providers`. This module keeps the import pipeline's
 * public API stable: a single `resolver(track)` function, a bounded resolver
 * for whole playlists, and the legacy Apple-only factory used by tests.
 *
 * Provider-wide failures never abort a run with a thrown error here. The run
 * stops, keeps everything it has resolved, and reports the failure so the
 * caller can create a partial playlist instead of throwing the work away.
 */

import { createAppleProvider } from './providers/apple.js';
import { createDeezerProvider } from './providers/deezer.js';
import { createPreviewRouter } from './providers/router.js';
import { isProviderWideError } from './providerErrors.js';

export { createAppleProvider, createDeezerProvider, createPreviewRouter };

export const RESOLVE_BATCH_SIZE = 3;

/**
 * Apple-only resolver, kept for backwards compatibility and for callers that
 * want a single provider. Server wiring uses `createPreviewRouter` instead.
 */
export function createPreviewResolver(options = {}) {
  const provider = createAppleProvider(options);
  return track => provider.resolve(track);
}

function shuffleTracks(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Resolves a whole candidate list in bounded pages. This keeps provider
 * pressure predictable and gives the client real progress milestones.
 *
 * When every provider is unhealthy the run aborts but returns the partial
 * result rather than throwing, so the caller can still build a playable room
 * snapshot from what it already has.
 */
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
  const byProvider = {};
  const providerErrors = [];
  let aborted = false;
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
        if (isProviderWideError(error)) {
          // One provider-wide failure means the router tried every source it
          // had. Keep the page's earlier results and stop asking.
          aborted = true;
          const providerErrorsKey = `${error.details?.provider || ''}:${error.code}`;
          if (!providerErrors.some(entry => `${entry.provider || ''}:${entry.code}` === providerErrorsKey)) {
            providerErrors.push({
              provider: error.details?.provider || null,
              code: error.code
            });
          }
          continue;
        }
        const reason = error.code || 'error';
        failed.push({ artist: track.artist, title: track.title, reason });
        failedReasons[reason] = (failedReasons[reason] || 0) + 1;
      } else if (match) {
        if (match.provider) byProvider[match.provider] = (byProvider[match.provider] || 0) + 1;
        playable.push({
          ...track,
          previewUrl: match.previewUrl,
          artworkUrl: match.artworkUrl || '',
          album: track.album || match.album || '',
          year: track.year || match.year || '',
          providerId: match.providerId || match.itunesTrackId || '',
          provider: match.provider || ''
        });
      } else {
        unavailable.push({ artist: track.artist, title: track.title });
      }
    }

    if (aborted) break;

    onProgress({
      processed: checked,
      total: queue.length,
      sourceTotal: tracks.length,
      playable: playable.length,
      unavailable: unavailable.length
    });

    if (playable.length >= target) break;
    if (batchDelayMs > 0 && offset + batchSize < queue.length) await new Promise(resolve => setTimeout(resolve, batchDelayMs));
  }

  return {
    playable,
    unavailable,
    failed,
    failedReasons,
    checked,
    notChecked: Math.max(0, tracks.length - checked),
    stoppedEarly: checked < tracks.length,
    aborted,
    providerErrors,
    byProvider
  };
}

/**
 * Returns a resolver that tries the healthy providers in weighted order.
 */
export function createRouterResolver(options = {}) {
  const router = createPreviewRouter(options);
  return track => router.resolve(track);
}

