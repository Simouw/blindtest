/**
 * High-level playlist import: parse -> deduplicate -> resolve authorised
 * previews -> validate. Nothing is stored until the caller creates a registry
 * snapshot, so a failed import leaves no partial room data behind.
 *
 * Large playlists are bounded twice: a maximum number of preview checks and a
 * maximum playable snapshot. The candidate order is shuffled when a playlist is
 * bigger than the check budget, so a 2,000-track playlist does not always use
 * its first tracks.
 */

import {
  MAX_IMPORT_TRACKS,
  MIN_PLAYABLE_TRACKS,
  parseTrackList,
  PlaylistImportError
} from './parsePlaylist.js';
import { resolvePlaylistPreviews } from './itunes.js';
import { trackDedupeKey } from '../playlistRegistry.js';

const shuffleTracks = tracks => {
  const array = [...tracks];
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
};

export async function buildImportedPlaylist({
  name,
  description = '',
  text,
  tracks,
  resolver,
  batchSize,
  maxPlayableTracks = MAX_IMPORT_TRACKS,
  maxChecks = 180,
  targetPlayableTracks = 10,
  maxEntries,
  shuffleFn = shuffleTracks,
  onProgress
}) {
  const parsed = parseTrackList({ text, tracks, maxEntries });
  const requested = Math.max(1, Math.min(maxPlayableTracks, Number(targetPlayableTracks) || 10));
  const uniqueCount = parsed.tracks.length;
  const desiredPool = Math.min(
    maxPlayableTracks,
    uniqueCount <= maxPlayableTracks
      ? uniqueCount
      : Math.max(requested * 2, 20)
  );
  const poolTarget = Math.max(MIN_PLAYABLE_TRACKS, desiredPool);
  const checkBudget = Math.min(
    Math.max(uniqueCount, 1),
    Math.max(poolTarget + 10, requested * 2, 20),
    Math.max(maxChecks, poolTarget)
  );
  const resolution = await resolvePlaylistPreviews(parsed.tracks, {
    resolver,
    batchSize,
    maxChecks: checkBudget,
    targetPlayable: poolTarget,
    shuffleFn,
    onProgress
  });

  const seen = new Set();
  const playable = [];
  for (const track of resolution.playable) {
    const key = trackDedupeKey(track);
    if (seen.has(key)) continue;
    seen.add(key);
    playable.push(track);
  }

  const snapshotTracks = playable.length > maxPlayableTracks
    ? shuffleFn(playable).slice(0, maxPlayableTracks)
    : playable;

  const summary = {
    discovered: parsed.summary.discovered,
    unique: parsed.tracks.length,
    checked: resolution.checked,
    notChecked: resolution.notChecked,
    stoppedEarly: resolution.stoppedEarly,
    targetPlayableTracks: requested,
    playablePoolTarget: poolTarget,
    playable: snapshotTracks.length,
    unavailable: resolution.unavailable.length,
    failed: resolution.failed.length,
    failedReasons: resolution.failedReasons,
    duplicatesRemoved: parsed.summary.duplicatesRemoved,
    invalid: parsed.summary.invalid,
    partial: resolution.aborted,
    aborted: resolution.aborted,
    byProvider: resolution.byProvider,
    providerErrors: resolution.providerErrors
  };

  if (snapshotTracks.length < MIN_PLAYABLE_TRACKS) {
    // If the run was cut short by providers being unavailable (rather than by
    // the tracks genuinely having no preview), surface that. Telling someone
    // "your playlist is bad" when the provider rate-limited us sends them to
    // the wrong fix.
    const providerError = resolution.providerErrors?.[0];
    if (providerError && snapshotTracks.length === 0) {
      throw new PlaylistImportError(
        'The preview providers are unavailable right now. Try again in a few minutes.',
        providerError.code,
        { summary, minimum: MIN_PLAYABLE_TRACKS, providers: resolution.providerErrors, retryable: true }
      );
    }
    throw new PlaylistImportError(
      `Only ${snapshotTracks.length} of ${parsed.tracks.length} tracks have a playable 30-second preview. A game needs at least ${MIN_PLAYABLE_TRACKS}.`,
      'insufficient_playable_tracks',
      {
        summary,
        minimum: MIN_PLAYABLE_TRACKS,
        partial: resolution.aborted,
        providers: resolution.providerErrors,
        retryable: resolution.aborted
      }
    );
  }

  return {
    name,
    description,
    tracks: snapshotTracks,
    sourceTracks: parsed.tracks,
    summary,
    unavailable: resolution.unavailable.slice(0, 25)
  };
}
