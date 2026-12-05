/**
 * High-level playlist import: parse -> deduplicate -> resolve authorised
 * previews -> validate. Nothing is stored until the caller creates a registry
 * snapshot, so a failed import leaves no partial room data behind.
 */

import {
  MIN_PLAYABLE_TRACKS,
  parseTrackList,
  PlaylistImportError
} from './parsePlaylist.js';
import { resolvePlaylistPreviews } from './itunes.js';
import { trackDedupeKey } from '../playlistRegistry.js';

export async function buildImportedPlaylist({
  name,
  description = '',
  text,
  tracks,
  resolver,
  batchSize,
  maxTracks,
  onProgress
}) {
  const parsed = parseTrackList({ text, tracks, maxTracks });
  const resolution = await resolvePlaylistPreviews(parsed.tracks, { resolver, batchSize, onProgress });

  const seen = new Set();
  const playable = [];
  for (const track of resolution.playable) {
    const key = trackDedupeKey(track);
    if (seen.has(key)) continue;
    seen.add(key);
    playable.push(track);
  }

  const summary = {
    discovered: parsed.summary.discovered,
    unique: parsed.tracks.length,
    playable: playable.length,
    unavailable: resolution.unavailable.length,
    failed: resolution.failed.length,
    duplicatesRemoved: parsed.summary.duplicatesRemoved,
    invalid: parsed.summary.invalid
  };

  if (playable.length < MIN_PLAYABLE_TRACKS) {
    throw new PlaylistImportError(
      `Only ${playable.length} of ${parsed.tracks.length} tracks have a playable 30-second preview. A game needs at least ${MIN_PLAYABLE_TRACKS}.`,
      'insufficient_playable_tracks',
      { summary, minimum: MIN_PLAYABLE_TRACKS }
    );
  }

  return {
    name,
    description,
    tracks: playable,
    summary,
    unavailable: resolution.unavailable.slice(0, 25)
  };
}
