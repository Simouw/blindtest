import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeezerProvider } from '../src/import/providers/deezer.js';
import { createPreviewRouter } from '../src/import/providers/router.js';
import { createPreviewCache } from '../src/import/previewCache.js';
import { resolvePlaylistPreviews } from '../src/import/itunes.js';
import { buildImportedPlaylist } from '../src/import/service.js';
import { PlaylistImportError } from '../src/import/parsePlaylist.js';
import { isAllowedMediaUrl } from '../src/playlistRegistry.js';
import { createBlindtestServer } from '../src/server.js';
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

function providerWide(code = 'provider_forbidden', provider = 'apple') {
  const error = new PlaylistImportError('provider unavailable', code);
  error.details = { provider };
  return error;
}

test('Deezer maps a confident match and caches it', async () => {
  let calls = 0;
  const provider = createDeezerProvider({
    retryDelayMs: 0,
    minIntervalMs: 0,
    fetchImpl: async () => {
      calls++;
      return response({
        data: [
          {
            id: 7,
            readable: true,
            title: 'One More Time',
            artist: { name: 'Daft Punk' },
            album: { title: 'Discovery', cover_xl: 'https://e-cdns-images.dzcdn.net/cover/1000x1000.jpg' },
            preview: 'https://cdns-preview-1.dzcdn.net/stream/one.mp3'
          },
          {
            id: 8,
            readable: true,
            title: 'One More Time',
            artist: { name: 'Some Cover Band' },
            album: { title: 'Tributes' },
            preview: 'https://cdns-preview-1.dzcdn.net/stream/cover.mp3'
          }
        ]
      });
    }
  });

  const match = await provider.resolve({ artist: 'Daft Punk', title: 'One More Time' });
  assert.equal(match.previewUrl, 'https://cdns-preview-1.dzcdn.net/stream/one.mp3');
  assert.equal(match.provider, 'deezer');
  assert.equal(match.providerId, '7');
  assert.equal(match.artworkUrl, 'https://e-cdns-images.dzcdn.net/cover/1000x1000.jpg');

  await provider.resolve({ artist: 'Daft Punk', title: 'One More Time' });
  assert.equal(calls, 1, 'second resolution comes from the cache');
});

test('Deezer ignores previews outside its CDN and never caches provider errors', async () => {
  const unsafe = createDeezerProvider({
    retryDelayMs: 0,
    minIntervalMs: 0,
    fetchImpl: async () => response({
      data: [{
        id: 9,
        readable: true,
        title: 'One More Time',
        artist: { name: 'Daft Punk' },
        preview: 'https://evil.example/track.mp3'
      }]
    })
  });
  assert.equal(await unsafe.resolve({ artist: 'Daft Punk', title: 'One More Time' }), null);

  let calls = 0;
  const limited = createDeezerProvider({
    retryDelayMs: 0,
    minIntervalMs: 0,
    fetchImpl: async () => {
      calls++;
      return response({ error: { type: 'Quota limit exceeded', code: 4, message: 'Quota limit exceeded' } });
    }
  });
  await assert.rejects(
    () => limited.resolve({ artist: 'Daft Punk', title: 'One More Time' }),
    error => error.code === 'provider_rate_limited'
  );
  await assert.rejects(
    () => limited.resolve({ artist: 'Daft Punk', title: 'One More Time' }),
    error => error.code === 'provider_rate_limited'
  );
  assert.equal(calls, 2, 'an outage is retried, not remembered as a miss');
});

test('router splits lookups across both providers', async () => {
  const counts = { apple: 0, deezer: 0 };
  let flip = 0;
  const router = createPreviewRouter({
    providers: [
      {
        id: 'apple',
        resolve: async track => {
          counts.apple++;
          return { previewUrl: `https://audio-ssl.itunes.apple.com/${track.title}.m4a`, provider: 'apple' };
        }
      },
      {
        id: 'deezer',
        resolve: async track => {
          counts.deezer++;
          return { previewUrl: `https://cdns-preview-1.dzcdn.net/${track.title}.mp3`, provider: 'deezer' };
        }
      }
    ],
    random: () => (flip++ % 2 === 0 ? 0.1 : 0.9),
    cache: createPreviewCache(),
    maxInFlight: 10
  });

  for (let index = 0; index < 10; index++) {
    await router.resolve({ artist: 'Artist', title: `Song ${index}` });
  }
  assert.equal(counts.apple, 5);
  assert.equal(counts.deezer, 5);
});

test('router falls back to the second provider on a miss', async () => {
  const router = createPreviewRouter({
    providers: [
      { id: 'apple', resolve: async () => null },
      {
        id: 'deezer',
        resolve: async () => ({ previewUrl: 'https://cdns-preview-1.dzcdn.net/x.mp3', provider: 'deezer' })
      }
    ],
    random: () => 0.1,
    cache: createPreviewCache()
  });

  const match = await router.resolve({ artist: 'Rare Artist', title: 'Deep Cut' });
  assert.equal(match.provider, 'deezer');
});

test('a forbidden provider is paused and the healthy one takes over', async () => {
  let clock = 1_000;
  let appleCalls = 0;
  const router = createPreviewRouter({
    providers: [
      {
        id: 'apple',
        resolve: async () => {
          appleCalls++;
          throw providerWide('provider_forbidden', 'apple');
        }
      },
      {
        id: 'deezer',
        resolve: async () => ({ previewUrl: 'https://cdns-preview-1.dzcdn.net/x.mp3', provider: 'deezer' })
      }
    ],
    random: () => 0.1,
    cache: createPreviewCache(),
    now: () => clock,
    cooldownMs: 1_000,
    maxCooldownMs: 4_000
  });

  assert.equal((await router.resolve({ artist: 'A', title: 'One' })).provider, 'deezer');
  assert.equal(appleCalls, 1);

  assert.equal((await router.resolve({ artist: 'A', title: 'Two' })).provider, 'deezer');
  assert.equal(appleCalls, 1, 'the breaker kept Apple out of the second lookup');

  const appleStatus = router.status().find(entry => entry.id === 'apple');
  assert.equal(appleStatus.state, 'open');

  clock += 1_001;
  assert.equal((await router.resolve({ artist: 'A', title: 'Three' })).provider, 'deezer');
  assert.equal(appleCalls, 2, 'the half-open probe tried Apple once more');
});

test('when every provider is down the router throws a provider-wide error', async () => {
  const router = createPreviewRouter({
    providers: [
      { id: 'apple', resolve: async () => { throw providerWide('provider_forbidden', 'apple'); } },
      { id: 'deezer', resolve: async () => { throw providerWide('provider_forbidden', 'deezer'); } }
    ],
    random: () => 0.1,
    cache: createPreviewCache()
  });

  await assert.rejects(
    () => router.resolve({ artist: 'A', title: 'One' }),
    error => error.code === 'provider_forbidden'
  );
  // Both breakers are now open, so the next lookup cannot even try.
  await assert.rejects(
    () => router.resolve({ artist: 'A', title: 'Two' }),
    error => error.code === 'provider_rate_limited' && Number.isFinite(error.details.retryAfterMs)
  );
});

test('resolution keeps partial results when a provider dies mid-run', async () => {
  let calls = 0;
  const resolver = async track => {
    calls++;
    if (calls > 6) throw providerWide('provider_forbidden', 'apple');
    return {
      previewUrl: `https://audio-ssl.itunes.apple.com/${track.title}.m4a`,
      provider: 'apple'
    };
  };
  const tracks = makePlayableTracks(12).map(track => ({ artist: track.artist, title: track.title }));

  const result = await resolvePlaylistPreviews(tracks, { resolver, batchSize: 3, batchDelayMs: 0 });

  assert.equal(result.aborted, true);
  assert.equal(result.playable.length, 6);
  assert.equal(result.byProvider.apple, 6);
  assert.deepEqual(result.providerErrors, [{ provider: 'apple', code: 'provider_forbidden' }]);
});

test('a partial import still produces a playable snapshot', async () => {
  let calls = 0;
  const tracks = makePlayableTracks(12);
  const built = await buildImportedPlaylist({
    name: 'Half a playlist',
    tracks,
    resolver: async track => {
      calls++;
      if (calls > 6) throw providerWide('provider_forbidden', 'apple');
      return {
        previewUrl: `https://audio-ssl.itunes.apple.com/${track.title}.m4a`,
        artworkUrl: null,
        provider: 'apple'
      };
    }
  });

  assert.equal(built.tracks.length, 6);
  assert.equal(built.summary.partial, true);
  assert.equal(built.summary.byProvider.apple, 6);
  assert.equal(built.summary.providerErrors.length, 1);
});

test('a partial import below the minimum reports the partial result instead of hiding it', async () => {
  let calls = 0;
  const tracks = makePlayableTracks(12);
  await assert.rejects(
    () => buildImportedPlaylist({
      name: 'Too small',
      tracks,
      resolver: async track => {
        calls++;
        if (calls > 4) throw providerWide('provider_forbidden', 'apple');
        return { previewUrl: `https://audio-ssl.itunes.apple.com/${track.title}.m4a`, provider: 'apple' };
      }
    }),
    error => error.code === 'insufficient_playable_tracks' &&
      error.details.partial === true &&
      error.details.retryable === true &&
      error.details.summary.playable === 4
  );
});

test('a total outage is reported as a provider error, not a bad playlist', async () => {
  await assert.rejects(
    () => buildImportedPlaylist({
      name: 'Outage',
      tracks: makePlayableTracks(6),
      resolver: async () => { throw providerWide('provider_forbidden', 'apple'); }
    }),
    error => error.code === 'provider_forbidden' && error.details.retryable === true
  );
});

test('the allow-list covers Deezer CDNs and nothing else', () => {
  assert.equal(isAllowedMediaUrl('https://cdns-preview-1.dzcdn.net/stream/x.mp3'), true);
  assert.equal(isAllowedMediaUrl('https://e-cdns-images.dzcdn.net/images/cover/x.jpg'), true);
  assert.equal(isAllowedMediaUrl('http://cdns-preview-1.dzcdn.net/stream/x.mp3'), false);
  assert.equal(isAllowedMediaUrl('https://dzcdn.net.evil.example/x.mp3'), false);
});

test('the HTTP import path uses both providers by default', async t => {
  const calls = { apple: 0, deezer: 0 };
  const fetchImpl = async input => {
    const url = new URL(String(input));
    if (url.hostname === 'api.deezer.com') {
      calls.deezer++;
      const query = url.searchParams.get('q') || '';
      const parsed = query.match(/^(.*?) (Song \d+)$/);
      const artist = parsed?.[1] ?? query;
      const title = parsed?.[2] ?? '';
      return response({
        data: [{
          id: 11,
          readable: true,
          title,
          artist: { name: artist },
          album: { title: 'Deezer album', cover_xl: 'https://e-cdns-images.dzcdn.net/cover/1000x1000.jpg' },
          preview: 'https://cdns-preview-1.dzcdn.net/stream/x.mp3'
        }]
      });
    }
    calls.apple++;
    const term = url.searchParams.get('term') || '';
    const parsed = term.match(/^(.*?) (Song \d+)$/);
    const artist = parsed?.[1] ?? term;
    const title = parsed?.[2] ?? '';
    return response({
      results: [{
        trackName: title,
        artistName: artist,
        collectionName: 'Apple album',
        releaseDate: '2004-01-01T00:00:00Z',
        previewUrl: 'https://audio-ssl.itunes.apple.com/preview/x.m4a',
        artworkUrl100: 'https://is1-ssl.mzstatic.com/image/100x100bb.jpg',
        trackId: 21
      }]
    });
  };

  let flip = 0;
  const server = createBlindtestServer({
    fetchImpl,
    previewRandom: () => (flip++ % 2 === 0 ? 0.1 : 0.9),
    gameManagerOptions: { autoCleanup: false },
    logger: { log() {}, error() {}, warn() {} }
  });
  t.after(async () => { await server.close(); });
  const address = await server.start(0);
  const url = `http://127.0.0.1:${address.port}`;

  const tracks = Array.from({ length: 6 }, (_, index) => ({
    artist: `Split ${index + 1}`,
    title: `Song ${index + 1}`
  }));
  const importedResponse = await fetch(`${url}/api/playlists/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Split mix', tracks })
  });
  assert.equal(importedResponse.status, 200);
  const imported = await importedResponse.json();

  assert.ok(calls.apple > 0, 'Apple handled part of the import');
  assert.ok(calls.deezer > 0, 'Deezer handled part of the import');
  assert.equal(imported.summary.partial, false);
  assert.ok(imported.summary.byProvider.apple > 0);
  assert.ok(imported.summary.byProvider.deezer > 0);
});
