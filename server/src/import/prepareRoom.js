import { resolvePlaylistPreviews } from './itunes.js';

/**
 * Resolves only the additional previews needed for the next game. Large
 * imported playlists keep all their metadata; audio previews are filled in
 * lazily from the unresolved source pool instead of during import.
 */
export async function preparePlaylistTracks(registry, playlistId, {
  needed,
  excludeKeys = new Set(),
  resolver,
  batchSize = 3,
  batchDelayMs,
  onProgress = () => {}
} = {}) {
  if (!registry.isImported(playlistId)) {
    return { available: registry.availableResolvedCount(playlistId, excludeKeys), resolvedNow: 0 };
  }
  const playlist = registry.getPlaylist(playlistId);
  const available = registry.availableResolvedCount(playlistId, excludeKeys);
  if (available >= needed) return { available, resolvedNow: 0 };

  const shortfall = needed - available;
  const candidateLimit = Math.min(
    playlist.sourceTracks.length,
    Math.max(shortfall * 4, 30)
  );
  const candidates = registry.getUnresolvedCandidates(playlistId, { excludeKeys, limit: candidateLimit });
  if (candidates.length === 0) return { available, resolvedNow: 0, candidates: 0 };

  const resolution = await resolvePlaylistPreviews(candidates, {
    resolver,
    batchSize,
    batchDelayMs,
    maxChecks: candidates.length,
    targetPlayable: shortfall,
    onProgress: progress => onProgress({
      ...progress,
      needed,
      availableBefore: available,
      resolved: available + progress.playable
    })
  });
  registry.addResolvedTracks(playlistId, resolution.playable);
  registry.markUnavailable(playlistId, resolution.unavailable);
  onProgress({
    phase: 'previews',
    processed: resolution.checked,
    total: candidates.length,
    needed,
    availableBefore: available,
    resolved: available + resolution.playable.length
  });
  return {
    available: available + resolution.playable.length,
    resolvedNow: resolution.playable.length,
    candidates: candidates.length,
    checked: resolution.checked,
    providerErrors: resolution.providerErrors
  };
}
