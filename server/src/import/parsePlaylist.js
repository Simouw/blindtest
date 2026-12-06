/**
 * Parses an independently supplied track list.
 *
 * Supported inputs:
 *  - Plain text, one "Artist - Title" pair per line.
 *  - Tab or pipe separated artist/title columns.
 *  - CSV with a header row (Title/Track Name and Artist/Artist Name(s) are the
 *    only required columns; album, year/release date and ISRC are optional).
 *
 * No provider is contacted here. The parser only turns text into a bounded,
 * deduplicated candidate list that the preview resolver can validate.
 */

import { sanitizeDisplayText } from '../identity.js';
import { normalizeString } from '../fuzzyMatch.js';

export const MAX_IMPORT_ENTRIES = 10000;
export const MAX_IMPORT_TRACKS = 60;
export const MIN_PLAYABLE_TRACKS = 5;
export const MAX_INPUT_LINES = MAX_IMPORT_ENTRIES;

const HEADER_ALIASES = {
  title: ['title', 'track', 'track name', 'trackname', 'song', 'song name', 'name'],
  artist: ['artist', 'artists', 'artist name', 'artist name(s)', 'artist names', 'artist(s)', 'band'],
  album: ['album', 'album name', 'albumname'],
  year: ['year', 'release year', 'album release date', 'release date', 'date'],
  isrc: ['isrc', 'isrc code']
};

export class PlaylistImportError extends Error {
  constructor(message, code = 'import_failed', details = {}) {
    super(message);
    this.name = 'PlaylistImportError';
    this.code = code;
    this.details = details;
  }
}

function trimTo(value, max) {
  return [...sanitizeDisplayText(value, max + 1)].slice(0, max).join('');
}

/**
 * RFC 4180-ish CSV line parser: quoted fields, escaped quotes, commas inside
 * quotes. Returns null for a malformed quote sequence.
 */
export function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      fields.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  if (quoted) return null;
  fields.push(current);
  return fields.map(field => field.trim());
}

function headerIndex(headers, aliases) {
  const lowered = headers.map(header => header.toLocaleLowerCase().trim());
  return lowered.findIndex(header => aliases.includes(header));
}

function makeTrack({ artist, title, album, year, isrc, artists }) {
  const cleanArtist = trimTo(artist, 120);
  const cleanTitle = trimTo(title, 140);
  if (!cleanArtist || !cleanTitle) return null;
  const yearMatch = String(year ?? '').match(/\b(19|20)\d{2}\b/);
  return {
    artist: cleanArtist,
    artists: Array.isArray(artists)
      ? artists.map(value => trimTo(value, 120)).filter(Boolean).slice(0, 12)
      : [],
    title: cleanTitle,
    album: trimTo(album, 120),
    year: yearMatch ? yearMatch[0] : '',
    isrc: trimTo(isrc, 24)
  };
}

function splitPlainLine(line) {
  const tabIndex = line.indexOf('\t');
  if (tabIndex > 0) return { artist: line.slice(0, tabIndex).trim(), title: line.slice(tabIndex + 1).trim() };
  const pipeParts = line.split(/\s+\|\s+/).map(part => part.trim()).filter(Boolean);
  if (pipeParts.length >= 2) return { artist: pipeParts[0], title: pipeParts.slice(1).join(' ') };
  const dash = line.match(/^(.*?)\s+[–—-]\s+(.*)$/);
  if (dash) return { artist: dash[1], title: dash[2] };
  return null;
}

/**
 * @param {{ text?: string, tracks?: Array<object> }} input
 * @returns {{
 *   tracks: Array<{artist:string,title:string,album:string,year:string,isrc:string}>,
 *   summary: {
 *     discovered: number,
 *     duplicatesRemoved: number,
 *     invalid: number,
 *     unique: number
 *   }
 * }}
 */
export function parseTrackList({ text, tracks, maxEntries = MAX_IMPORT_ENTRIES } = {}) {
  const candidates = [];
  let invalid = 0;
  let discovered = 0;

  if (Array.isArray(tracks)) {
    if (tracks.length > maxEntries) {
      throw new PlaylistImportError(`A playlist can contain at most ${maxEntries} entries.`, 'too_many_tracks');
    }
    for (const entry of tracks) {
      discovered++;
      const track = makeTrack(entry || {});
      if (track) candidates.push(track);
      else invalid++;
    }
  } else {
    if (typeof text !== 'string' || !text.trim()) {
      throw new PlaylistImportError('Paste a track list or choose a CSV file first.', 'empty_import');
    }
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith('#'));
    if (lines.length > maxEntries) {
      throw new PlaylistImportError(`A playlist can contain at most ${maxEntries} entries.`, 'too_many_tracks');
    }

    const firstFields = parseCsvLine(lines[0]);
    const titleIndex = firstFields ? headerIndex(firstFields, HEADER_ALIASES.title) : -1;
    const artistIndex = firstFields ? headerIndex(firstFields, HEADER_ALIASES.artist) : -1;
    const hasHeader = titleIndex >= 0 && artistIndex >= 0;

    if (hasHeader) {
      const albumIndex = headerIndex(firstFields, HEADER_ALIASES.album);
      const yearIndex = headerIndex(firstFields, HEADER_ALIASES.year);
      const isrcIndex = headerIndex(firstFields, HEADER_ALIASES.isrc);
      for (const line of lines.slice(1)) {
        const fields = parseCsvLine(line);
        if (!fields) { invalid++; continue; }
        discovered++;
        const track = makeTrack({
          artist: fields[artistIndex],
          title: fields[titleIndex],
          album: albumIndex >= 0 ? fields[albumIndex] : '',
          year: yearIndex >= 0 ? fields[yearIndex] : '',
          isrc: isrcIndex >= 0 ? fields[isrcIndex] : ''
        });
        if (track) candidates.push(track);
        else invalid++;
      }
    } else {
      const firstLineLooksLikePair = /\s+[–—-]\s+/.test(lines[0]) || lines[0].includes('\t');
      const firstIsCsv = !firstLineLooksLikePair && firstFields && firstFields.length >= 2;
      for (const line of lines) {
        discovered++;
        let parsed;
        if (firstIsCsv) {
          const fields = parseCsvLine(line);
          if (!fields || fields.length < 2) { invalid++; continue; }
          // Headerless two-column CSV is interpreted as Artist, Title.
          parsed = { artist: fields[0], title: fields.slice(1).join(' ') };
        } else {
          parsed = splitPlainLine(line);
        }
        const track = parsed ? makeTrack(parsed) : null;
        if (track) candidates.push(track);
        else invalid++;
      }
    }
  }

  if (candidates.length === 0) {
    throw new PlaylistImportError('No usable Artist - Title pairs were found in that list.', 'invalid_tracks');
  }

  const seen = new Set();
  const unique = [];
  let duplicatesRemoved = 0;
  for (const track of candidates) {
    const key = `${normalizeString(track.artist)}|${normalizeString(track.title)}`;
    if (seen.has(key)) {
      duplicatesRemoved++;
      continue;
    }
    seen.add(key);
    unique.push(track);
  }

  if (unique.length > maxEntries) {
    throw new PlaylistImportError(
      `A playlist can contain at most ${maxEntries} entries. Split it into smaller lists.`,
      'too_many_tracks',
      { max: maxEntries, found: unique.length }
    );
  }

  if (unique.length < MIN_PLAYABLE_TRACKS) {
    throw new PlaylistImportError(
      `A game needs at least ${MIN_PLAYABLE_TRACKS} different tracks. This list has ${unique.length}.`,
      'insufficient_tracks',
      { minimum: MIN_PLAYABLE_TRACKS, unique: unique.length }
    );
  }

  return {
    tracks: unique,
    summary: {
      discovered,
      duplicatesRemoved,
      invalid,
      unique: unique.length
    }
  };
}

