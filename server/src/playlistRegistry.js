/**
 * Unified playlist store.
 *
 * Built-in catalogs and imported room snapshots are consumed through the same
 * `getPlaylist()` API. Imported playlists are immutable, room-scoped snapshots:
 * the game engine never talks to an external provider while a round is running.
 */

import { randomBytes } from 'node:crypto';
import { PLAYLISTS } from './data/playlists.js';
import { sanitizeDisplayText } from './identity.js';
import { artistAliases, normalizeString, titleAliases } from './fuzzyMatch.js';

export const IMPORTED_PLAYLIST_TTL_MS = 12 * 60 * 60 * 1000;

const TRACK_FIELDS = {
  artist: 120,
  title: 140,
  album: 120,
  year: 10,
  isrc: 24
};

/**
 * Audio and artwork must come from an allow-listed preview CDN. This prevents
 * an imported track list from turning the shared audio player into an
 * SSRF/beacon vector. Each provider keeps its own list so one provider's
 * response can never smuggle in another provider's host.
 */
export const APPLE_MEDIA_HOSTS = [
  'itunes.apple.com',
  'audio-ssl.itunes.apple.com',
  'mzstatic.com',
  'is1-ssl.mzstatic.com',
  'is2-ssl.mzstatic.com',
  'is3-ssl.mzstatic.com',
  'is4-ssl.mzstatic.com',
  'is5-ssl.mzstatic.com'
];

export const DEEZER_MEDIA_HOSTS = ['dzcdn.net'];

const ALLOWED_MEDIA_HOSTS = [...APPLE_MEDIA_HOSTS, ...DEEZER_MEDIA_HOSTS];

export function isAllowedHost(value, hosts = ALLOWED_MEDIA_HOSTS) {
  if (typeof value !== 'string' || !value) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    return hosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
}

export function isAllowedMediaUrl(value, hosts) {
  return isAllowedHost(value, hosts);
}

export function isAllowedArtworkUrl(value) {
  if (isAllowedMediaUrl(value)) return true;
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    return url.hostname === 'scdn.co' ||
      url.hostname.endsWith('.scdn.co') ||
      url.hostname === 'spotifycdn.com' ||
      url.hostname.endsWith('.spotifycdn.com');
  } catch {
    return false;
  }
}

function clean(value, maxLength) {
  return sanitizeDisplayText(typeof value === 'string' ? value : '', maxLength);
}

function normalizeYear(value) {
  const match = String(value ?? '').match(/\b(19|20)\d{2}\b/);
  return match ? match[0] : '';
}

export function normalizeTrack(track, { id, source = 'import' } = {}) {
  const artist = clean(track?.artist, TRACK_FIELDS.artist);
  const title = clean(track?.title, TRACK_FIELDS.title);
  if (!artist || !title) return null;

  const previewUrl = isAllowedMediaUrl(track?.previewUrl) ? track.previewUrl : null;
  if (!previewUrl) return null;

  const artworkUrl = isAllowedMediaUrl(track?.artworkUrl) ? track.artworkUrl : null;
  const artists = Array.isArray(track?.artists)
    ? track.artists.map(value => clean(value, TRACK_FIELDS.artist)).filter(Boolean).slice(0, 12)
    : [];
  return {
    id: id || `import-${randomBytes(6).toString('hex')}`,
    artist,
    artists,
    title,
    album: clean(track?.album, TRACK_FIELDS.album),
    year: normalizeYear(track?.year),
    isrc: clean(track?.isrc, TRACK_FIELDS.isrc),
    previewUrl,
    artworkUrl,
    source,
    aliasesArtist: artistAliases({ artist, artists }),
    aliasesTitle: titleAliases({ title })
  };
}

export function trackDedupeKey(track) {
  return `${normalizeString(track.artist)}|${normalizeString(track.title)}`;
}

function normalizeSourceTrack(track) {
  const artist = clean(track?.artist, TRACK_FIELDS.artist);
  const title = clean(track?.title, TRACK_FIELDS.title);
  if (!artist || !title) return null;
  const key = `${normalizeString(artist)}|${normalizeString(title)}`;
  return {
    key,
    artist,
    artists: Array.isArray(track?.artists)
      ? track.artists.map(value => clean(value, TRACK_FIELDS.artist)).filter(Boolean).slice(0, 12)
      : [],
    title,
    album: clean(track?.album, TRACK_FIELDS.album),
    year: normalizeYear(track?.year),
    isrc: clean(track?.isrc, TRACK_FIELDS.isrc),
    artworkUrl: isAllowedArtworkUrl(track?.artworkUrl) ? track.artworkUrl : null
  };
}

export class PlaylistRegistry {
  constructor({ now = Date.now, importedTtlMs = IMPORTED_PLAYLIST_TTL_MS, maxImported = 500 } = {}) {
    this.now = now;
    this.importedTtlMs = importedTtlMs;
    this.maxImported = maxImported;
    this.imported = new Map(); // token -> playlist snapshot
    this.builtInTrackIndex = new Map();
    for (const playlist of Object.values(PLAYLISTS)) {
      for (const track of playlist.tracks || []) {
        const key = `${normalizeString(track.artist)}|${normalizeString(track.title)}`;
        if (!this.builtInTrackIndex.has(key)) this.builtInTrackIndex.set(key, track);
      }
    }
  }

  /**
   * Imported playlists often contain mainstream tracks already present in the
   * built-in catalogs. Reusing their curated Apple previews avoids an external
   * search request and survives temporary provider throttling.
   */
  findBuiltInPreview(artist, title) {
    return this.builtInTrackIndex.get(`${normalizeString(artist)}|${normalizeString(title)}`) || null;
  }

  getPlaylist(playlistId) {
    if (PLAYLISTS[playlistId]) return PLAYLISTS[playlistId];
    return this.imported.get(playlistId) || null;
  }

  has(playlistId) {
    return Boolean(this.getPlaylist(playlistId));
  }

  isImported(playlistId) {
    return this.imported.has(playlistId);
  }

  createImported({ name, description = '', tracks, sourceTracks = null, source = 'import', ownerKey = null, artworkUrl = null }) {
    if (!Array.isArray(tracks) || tracks.length === 0) {
      throw new Error('An imported playlist needs at least one playable track.');
    }
    if (this.imported.size >= this.maxImported) {
      this.cleanup();
      if (this.imported.size >= this.maxImported) {
        throw new Error('Too many playlists are being imported right now. Try again in a few minutes.');
      }
    }

    const playlistId = `import_${randomBytes(12).toString('base64url')}`;
    const seen = new Set();
    const normalizedTracks = [];
    for (const track of tracks) {
      const normalized = normalizeTrack(track, { id: `import-${randomBytes(6).toString('hex')}`, source });
      if (!normalized) continue;
      const key = trackDedupeKey(normalized);
      if (seen.has(key)) continue;
      seen.add(key);
      normalized.id = key;
      normalized.sourceKey = key;
      normalizedTracks.push(normalized);
    }
    if (normalizedTracks.length === 0) {
      throw new Error('No playable tracks remained after validation.');
    }

    const sourceSeen = new Set();
    const candidates = [];
    for (const track of (Array.isArray(sourceTracks) ? sourceTracks : normalizedTracks)) {
      const normalized = normalizeSourceTrack(track);
      if (!normalized || sourceSeen.has(normalized.key)) continue;
      sourceSeen.add(normalized.key);
      candidates.push(normalized);
    }
    for (const track of normalizedTracks) {
      if (!sourceSeen.has(track.sourceKey)) {
        sourceSeen.add(track.sourceKey);
        candidates.push({
          key: track.sourceKey,
          artist: track.artist,
          title: track.title,
          album: track.album,
          year: track.year,
          isrc: track.isrc,
          artworkUrl: track.artworkUrl
        });
      }
    }

    const snapshot = {
      id: playlistId,
      name: clean(name, 60) || 'Imported playlist',
      description: clean(description, 200),
      badge: 'CUSTOM',
      source,
      ownerKey,
      artworkUrl: isAllowedArtworkUrl(artworkUrl) ? artworkUrl : null,
      createdAt: this.now(),
      expiresAt: this.now() + this.importedTtlMs,
      tracks: normalizedTracks,
      sourceTracks: candidates,
      resolvedKeys: new Set(normalizedTracks.map(track => track.sourceKey)),
      unavailableKeys: new Set()
    };
    this.imported.set(playlistId, snapshot);
    return snapshot;
  }

  getCatalogTrackCount(playlistId) {
    const playlist = this.getPlaylist(playlistId);
    if (!playlist) return 0;
    return playlist.sourceTracks?.length || playlist.tracks?.length || 0;
  }

  getUnresolvedCandidates(playlistId, { excludeKeys = new Set(), limit = 50 } = {}) {
    const playlist = this.imported.get(playlistId);
    if (!playlist) return [];
    const candidates = (playlist.sourceTracks || []).filter(track =>
      !playlist.resolvedKeys.has(track.key) &&
      !playlist.unavailableKeys.has(track.key) &&
      !excludeKeys.has(track.key)
    );
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
    return candidates.slice(0, Math.max(1, limit));
  }

  addResolvedTracks(playlistId, tracks) {
    const playlist = this.imported.get(playlistId);
    if (!playlist) return 0;
    let added = 0;
    for (const track of tracks) {
      const key = trackDedupeKey(track);
      if (playlist.resolvedKeys.has(key)) continue;
      const normalized = normalizeTrack({ ...track, previewUrl: track.previewUrl }, { id: key, source: playlist.source });
      if (!normalized) continue;
      normalized.id = key;
      normalized.sourceKey = key;
      playlist.tracks.push(normalized);
      playlist.resolvedKeys.add(key);
      added++;
    }
    return added;
  }

  markUnavailable(playlistId, tracks) {
    const playlist = this.imported.get(playlistId);
    if (!playlist) return;
    for (const track of tracks) {
      playlist.unavailableKeys.add(trackDedupeKey(track));
    }
  }

  availableResolvedCount(playlistId, excludeIds = new Set()) {
    const playlist = this.getPlaylist(playlistId);
    if (!playlist) return 0;
    return (playlist.tracks || []).filter(track => !excludeIds.has(track.id)).length;
  }

  cleanup() {
    const now = this.now();
    for (const [id, playlist] of this.imported.entries()) {
      if (playlist.expiresAt <= now) this.imported.delete(id);
    }
  }

  clear() {
    this.imported.clear();
  }
}

