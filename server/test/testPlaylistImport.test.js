import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTrackList, PlaylistImportError, MAX_IMPORT_ENTRIES } from '../src/import/parsePlaylist.js';
import { createPreviewResolver, resolvePlaylistPreviews } from '../src/import/itunes.js';
import { buildImportedPlaylist } from '../src/import/service.js';
import { PlaylistRegistry, isAllowedMediaUrl, normalizeTrack } from '../src/playlistRegistry.js';
import { makePlayableTracks } from './helpers.js';

function response(body, { status = 200, headers = {} } = {}) {
  const normalized = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: key => normalized[String(key).toLowerCase()] ?? null },
    text: async () => JSON.stringify(body)
  };
}

test('plain track lists split Artist - Title, deduplicate and report invalid lines', () => {
  const result = parseTrackList({
    text: [
      '# my mix',
      'Daft Punk - One More Time',
      'Nelly - Hot in Herre',
      'Daft Punk - One More Time',
      'daft punk - one more time',
      'Eminem - Lose Yourself',
      'Usher - Yeah!',
      'Outkast - Hey Ya!',
      'This line has no separator'
    ].join('\n')
  });

  assert.equal(result.tracks.length, 5);
  assert.equal(result.summary.discovered, 8);
  assert.equal(result.summary.duplicatesRemoved, 2);
  assert.equal(result.summary.invalid, 1);
  assert.equal(result.tracks[0].artist, 'Daft Punk');
  assert.equal(result.tracks[0].title, 'One More Time');
});

test('plain lists keep commas in artist names', () => {
  const result = parseTrackList({
    text: [
      'Earth, Wind & Fire - September',
      'Daft Punk - One More Time',
      'Nelly - Hot in Herre',
      'Eminem - Lose Yourself',
      'Usher - Yeah!'
    ].join('\n')
  });
  assert.equal(result.tracks[0].artist, 'Earth, Wind & Fire');
  assert.equal(result.tracks[0].title, 'September');
});

test('CSV headers from common exports map title, artist, album, year and ISRC', () => {
  const csv = [
    'Track Name,Artist Name(s),Album Name,Album Release Date,ISRC',
    '"One More Time","Daft Punk","Discovery","2001-03-12","GBDUW0000059"',
    '"Hot in Herre","Nelly","Nellyville","2002","USUR10200228"',
    '"Lose Yourself","Eminem","8 Mile","2002-10-29","USUM71214058"',
    '"Yeah!","Usher feat. Lil Jon","Confessions","2004","USAR10300123"',
    '"Hey Ya!","Outkast","Speakerboxxx","2003","USAR10300456"',
    '"One More Time (Remastered)","Daft Punk","Discovery","2001","GBDUW0000060"'
  ].join('\n');

  const result = parseTrackList({ text: csv });
  assert.equal(result.summary.duplicatesRemoved, 1);
  assert.equal(result.tracks.length, 5);
  assert.equal(result.tracks[0].album, 'Discovery');
  assert.equal(result.tracks[0].year, '2001');
  assert.equal(result.tracks[0].isrc, 'GBDUW0000059');
  assert.equal(result.tracks[3].artist, 'Usher feat. Lil Jon');
});

test('headerless two-column CSV is interpreted as artist, title', () => {
  const result = parseTrackList({
    text: [
      'Daft Punk,One More Time',
      'Nelly,Hot in Herre',
      'Eminem,Lose Yourself',
      'Usher,Yeah!',
      'Outkast,Hey Ya!'
    ].join('\n')
  });
  assert.equal(result.tracks.length, 5);
  assert.equal(result.tracks[1].artist, 'Nelly');
  assert.equal(result.tracks[1].title, 'Hot in Herre');
});

test('imports reject short, empty and over-large input lists', () => {
  assert.throws(() => parseTrackList({ text: '' }), error => error instanceof PlaylistImportError && error.code === 'empty_import');
  assert.throws(() => parseTrackList({ text: 'A - B\nC - D' }), error => error.code === 'insufficient_tracks');
  const tooMany = Array.from({ length: MAX_IMPORT_ENTRIES + 1 }, (_, index) => `Artist ${index} - Song ${index}`).join('\n');
  assert.throws(() => parseTrackList({ text: tooMany }), error => error.code === 'too_many_tracks');
});

test('preview resolver accepts an exact licensed match and rewrites artwork size', async () => {
  let requested = 0;
  const resolver = createPreviewResolver({
    retryDelayMs: 0,
    fetchImpl: async () => {
      requested++;
      return response({ results: [{
        trackName: 'One More Time',
        artistName: 'Daft Punk',
        collectionName: 'Discovery',
        releaseDate: '2001-03-12T00:00:00Z',
        previewUrl: 'https://audio-ssl.itunes.apple.com/preview/one.m4a',
        artworkUrl100: 'https://is1-ssl.mzstatic.com/image/100x100bb.jpg',
        trackId: 42
      }] });
    }
  });

  const match = await resolver({ artist: 'Daft Punk', title: 'One More Time' });
  assert.equal(requested, 1);
  assert.equal(match.previewUrl, 'https://audio-ssl.itunes.apple.com/preview/one.m4a');
  assert.equal(match.artworkUrl, 'https://is1-ssl.mzstatic.com/image/600x600bb.jpg');
  assert.equal(match.year, '2001');

  await resolver({ artist: 'Daft Punk', title: 'One More Time' });
  assert.equal(requested, 1, 'second resolution is cached');
});

test('preview resolver retries 429 with Retry-After and rejects unsafe or mismatched URLs', async () => {
  let calls = 0;
  const resolver = createPreviewResolver({
    retryDelayMs: 0,
    fetchImpl: async () => {
      calls++;
      if (calls === 1) return response({}, { status: 429, headers: { 'Retry-After': '0' } });
      return response({ results: [
        { trackName: 'One More Time', artistName: 'Daft Punk', previewUrl: 'https://evil.example/track.m4a' },
        { trackName: 'One More Time', artistName: 'Daft Punk', previewUrl: 'http://audio-ssl.itunes.apple.com/preview/one.m4a' },
        { trackName: 'Completely Different', artistName: 'Nobody', previewUrl: 'https://audio-ssl.itunes.apple.com/preview/wrong.m4a' }
      ] });
    }
  });

  const match = await resolver({ artist: 'Daft Punk', title: 'One More Time' });
  assert.equal(calls, 2);
  assert.equal(match, null);
  assert.equal(isAllowedMediaUrl('https://evil.example/track.m4a'), false);
  assert.equal(isAllowedMediaUrl('javascript:alert(1)'), false);
});

test('provider outages fail the import instead of silently dropping every track', async () => {
  const resolver = createPreviewResolver({
    retryDelayMs: 0,
    fetchImpl: async () => response({}, { status: 503 })
  });
  await assert.rejects(
    () => resolver({ artist: 'Daft Punk', title: 'One More Time' }),
    error => error.code === 'provider_unavailable'
  );
});

test('playlist resolution runs in bounded pages and reports progress', async () => {
  const tracks = makePlayableTracks(45).map(track => ({ artist: track.artist, title: track.title }));
  const seen = [];
  const progress = [];
  const result = await resolvePlaylistPreviews(tracks, {
    batchSize: 20,
    resolver: async track => {
      seen.push(track.title);
      if (track.title === 'Song 2') return null;
      return { previewUrl: `https://audio-ssl.itunes.apple.com/${encodeURIComponent(track.title)}.m4a`, artworkUrl: null, year: '2001' };
    },
    onProgress: value => progress.push(value)
  });

  assert.equal(seen.length, 45);
  assert.equal(result.playable.length, 44);
  assert.equal(result.unavailable.length, 1);
  assert.deepEqual(progress, [
    { processed: 20, total: 45, sourceTotal: 45, playable: 19, unavailable: 1 },
    { processed: 40, total: 45, sourceTotal: 45, playable: 39, unavailable: 1 },
    { processed: 45, total: 45, sourceTotal: 45, playable: 44, unavailable: 1 }
  ]);
});

test('buildImportedPlaylist reports discovered, playable, unavailable and duplicate counts', async () => {
  const tracks = makePlayableTracks(8).map(track => ({ artist: track.artist, title: track.title }));
  tracks.push({ artist: 'Artist 1', title: 'Song 1' });

  const result = await buildImportedPlaylist({
    name: 'My mix',
    tracks,
    resolver: async track => track.title === 'Song 3'
      ? null
      : {
        previewUrl: `https://audio-ssl.itunes.apple.com/${track.title}.m4a`,
        artworkUrl: 'https://is1-ssl.mzstatic.com/image.jpg',
        year: '2001'
      }
  });

  assert.equal(result.tracks.length, 7);
  assert.deepEqual(result.summary, {
    discovered: 9,
    unique: 8,
    checked: 8,
    notChecked: 0,
    stoppedEarly: false,
    targetPlayableTracks: 10,
    playablePoolTarget: 8,
    playable: 7,
    unavailable: 1,
    failed: 0,
    failedReasons: {},
    duplicatesRemoved: 1,
    invalid: 0,
    partial: false,
    aborted: false,
    byProvider: {},
    providerErrors: []
  });
  assert.equal(result.unavailable[0].title, 'Song 3');
});

test('buildImportedPlaylist rejects a list with too few playable previews', async () => {
  await assert.rejects(
    () => buildImportedPlaylist({
      name: 'Broken mix',
      tracks: makePlayableTracks(6),
      resolver: async () => null
    }),
    error => error.code === 'insufficient_playable_tracks' && error.details.summary.playable === 0
  );
});

test('playlist snapshots are immutable, deduplicated and expire', () => {
  let now = 1_000;
  const registry = new PlaylistRegistry({ now: () => now, importedTtlMs: 500 });
  const snapshot = registry.createImported({ name: 'Mix', tracks: makePlayableTracks(6), ownerKey: 'guest-1' });
  assert.equal(snapshot.tracks.length, 6);
  assert.equal(registry.getPlaylist(snapshot.id), snapshot);
  assert.equal(snapshot.tracks[0].artist, 'Artist 1');
  assert.equal(registry.isImported(snapshot.id), true);

  const duplicate = registry.createImported({
    name: 'Mix',
    tracks: [makePlayableTracks(6)[0], makePlayableTracks(6)[0]]
  });
  assert.equal(duplicate.tracks.length, 1);

  now += 501;
  registry.cleanup();
  assert.equal(registry.getPlaylist(snapshot.id), null);
});

test('normalizeTrack rejects tracks without an allowed preview', () => {
  assert.equal(normalizeTrack({ artist: 'A', title: 'B' }), null);
  assert.equal(normalizeTrack({ artist: 'A', title: 'B', previewUrl: 'https://evil.example/a.m4a' }), null);
  assert.equal(normalizeTrack({ artist: '', title: 'B', previewUrl: 'https://audio-ssl.itunes.apple.com/a.m4a' }), null);
  assert.ok(normalizeTrack({ artist: 'A', title: 'B', previewUrl: 'https://audio-ssl.itunes.apple.com/a.m4a' }));
});

test('full Exportify CSV headers are detected automatically', () => {
  const header = 'Track URI,Track Name,Artist URI(s),Artist Name(s),Album URI,Album Name,Album Artist URI(s),Album Artist Name(s),Album Release Date,Album Image URL,Disc Number,Track Number,Track Duration,Track Preview URL,Explicit,Popularity,ISRC,Added By,Added At';
  const row = (title, artist, date, isrc) => `"spotify:track:x","${title}","spotify:artist:x","${artist}","spotify:album:x","Album","spotify:artist:x","${artist}","${date}","https://i.scdn.co/image/x",1,1,210000,"",false,50,"${isrc}","user","2024-01-01"`;
  const csv = [
    header,
    row('One More Time', 'Daft Punk', '2001-03-12', 'GBDUW0000059'),
    row('Hot in Herre', 'Nelly', '2002-06-25', 'USUR10200228'),
    row('Lose Yourself', 'Eminem', '2002-10-29', 'USUM71214058'),
    row('Yeah!', 'Usher', '2004-03-23', 'USAR10300123'),
    row('Hey Ya!', 'Outkast', '2003-09-23', 'USAR10300456')
  ].join('\n');
  const result = parseTrackList({ text: csv });
  assert.equal(result.tracks.length, 5);
  assert.equal(result.tracks[0].album, 'Album');
  assert.equal(result.tracks[0].year, '2001');
  assert.equal(result.tracks[0].isrc, 'GBDUW0000059');
});

test('large playlists sample across the list and stop after enough playable previews', async () => {
  const tracks = makePlayableTracks(400).map(track => ({ artist: track.artist, title: track.title }));
  const result = await resolvePlaylistPreviews(tracks, {
    batchSize: 10,
    maxChecks: 50,
    targetPlayable: 10,
    shuffleFn: items => [...items].reverse(),
    resolver: async track => ({
      previewUrl: `https://audio-ssl.itunes.apple.com/${encodeURIComponent(track.title)}.m4a`,
      artworkUrl: null
    })
  });

  assert.equal(result.checked, 10);
  assert.equal(result.notChecked, 390);
  assert.equal(result.stoppedEarly, true);
  assert.equal(result.playable.length, 10);
  assert.equal(result.playable[0].title, 'Song 400');
});

test('large imported playlists are capped to the playable snapshot size', async () => {
  const tracks = makePlayableTracks(300).map(track => ({ artist: track.artist, title: track.title }));
  const result = await buildImportedPlaylist({
    name: 'Huge playlist',
    tracks,
    maxPlayableTracks: 12,
    maxChecks: 60,
    shuffleFn: items => [...items].reverse(),
    resolver: async track => ({
      previewUrl: `https://audio-ssl.itunes.apple.com/${encodeURIComponent(track.title)}.m4a`,
      artworkUrl: null
    })
  });

  assert.equal(result.tracks.length, 12);
  assert.equal(result.summary.playable, 12);
  assert.equal(result.summary.checked, 12);
  assert.equal(result.summary.notChecked, 288);
  assert.equal(result.summary.stoppedEarly, true);
});

test('preview resolution is bounded by the requested game size, not the whole playlist', async () => {
  const tracks = makePlayableTracks(250).map(track => ({ artist: track.artist, title: track.title }));
  const result = await buildImportedPlaylist({
    name: 'Large game mix',
    tracks,
    targetPlayableTracks: 10,
    maxPlayableTracks: 60,
    maxChecks: 180,
    resolver: async track => ({
      previewUrl: `https://audio-ssl.itunes.apple.com/${encodeURIComponent(track.title)}.m4a`,
      artworkUrl: null
    })
  });
  assert.ok(result.tracks.length >= 10);
  assert.ok(result.tracks.length <= 60);
  assert.ok(result.summary.checked <= 50);
  assert.equal(result.summary.targetPlayableTracks, 10);
  assert.ok(result.summary.notChecked > 200);
});

test('built-in catalog previews are reused before calling the provider', async () => {
  let calls = 0;
  const resolver = createPreviewResolver({
    retryDelayMs: 0,
    localLookup: () => ({
      id: 'rap-1',
      previewUrl: 'https://audio-ssl.itunes.apple.com/built-in.m4a',
      artworkUrl: 'https://is1-ssl.mzstatic.com/built-in.jpg',
      year: '2002'
    }),
    fetchImpl: async () => {
      calls++;
      return response({ results: [] });
    }
  });
  const match = await resolver({ artist: 'Eminem', title: 'Lose Yourself' });
  assert.equal(calls, 0);
  assert.equal(match.previewUrl, 'https://audio-ssl.itunes.apple.com/built-in.m4a');
});
