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
import { normalizeString } from './fuzzyMatch.js';

export const IMPORTED_PLAYLIST_TTL_MS = 12 * 60 * 60 * 1000;

const TRACK_FIELDS = {
  artist: 120,
  title: 140,
  album: 120,
  year: 10,
  isrc: 24
};

/**
 * Audio and artwork must come from the allow-listed Apple preview CDNs. This
 * prevents an imported track list from turning the shared audio player into an
 * SSRF/beacon vector.
 */
const ALLOWED_MEDIA_HOSTS = [
  'itunes.apple.com',
  'audio-ssl.itunes.apple.com',
  'mzstatic.com',
  'is1-ssl.mzstatic.com',
  'is2-ssl.mzstatic.com',
  'is3-ssl.mzstatic.com',
  'is4-ssl.mzstatic.com',
  'is5-ssl.mzstatic.com'
];

export function isAllowedMediaUrl(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    return ALLOWED_MEDIA_HOSTS.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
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
  return {
    id: id || `import-${randomBytes(6).toString('hex')}`,
    artist,
    title,
    album: clean(track?.album, TRACK_FIELDS.album),
    year: normalizeYear(track?.year),
    isrc: clean(track?.isrc, TRACK_FIELDS.isrc),
    previewUrl,
    artworkUrl,
    source,
    aliasesArtist: [artist, artist.toLocaleLowerCase()],
    aliasesTitle: [title, title.toLocaleLowerCase()]
  };
}

export function trackDedupeKey(track) {
  return `${normalizeString(track.artist)}|${normalizeString(track.title)}`;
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

  createImported({ name, description = '', tracks, source = 'import', ownerKey = null, artworkUrl = null }) {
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
      normalizedTracks.push(normalized);
    }
    if (normalizedTracks.length === 0) {
      throw new Error('No playable tracks remained after validation.');
    }

    const snapshot = Object.freeze({
      id: playlistId,
      name: clean(name, 60) || 'Imported playlist',
      description: clean(description, 200),
      badge: 'CUSTOM',
      source,
      ownerKey,
      artworkUrl: isAllowedArtworkUrl(artworkUrl) ? artworkUrl : null,
      createdAt: this.now(),
      expiresAt: this.now() + this.importedTtlMs,
      tracks: Object.freeze(normalizedTracks)
    });
    this.imported.set(playlistId, snapshot);
    return snapshot;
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

