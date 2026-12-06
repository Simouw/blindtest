import test from 'node:test';
import assert from 'node:assert/strict';
import { SpotifyService, normalizeSpotifyPlaylist, normalizeSpotifyTrack } from '../src/spotify.js';

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  const normalized = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: key => normalized[String(key).toLowerCase()] ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

function playlist(overrides = {}) {
  return {
    id: 'playlist123',
    name: 'Road trip',
    description: 'Songs for the car',
    images: [{ url: 'https://i.scdn.co/image/abc', width: 600, height: 600 }],
    items: { total: 2 },
    owner: { display_name: 'Alex' },
    collaborative: false,
    public: true,
    external_urls: { spotify: 'https://open.spotify.com/playlist/playlist123' },
    ...overrides
  };
}

function trackItem(index, overrides = {}) {
  return {
    is_local: false,
    item: {
      id: `track${index}`,
      type: 'track',
      name: `Song ${index}`,
      artists: [{ name: `Artist ${index}` }],
      album: { name: `Album ${index}`, release_date: '2004-03-01', images: [{ url: 'https://i.scdn.co/image/track' }] },
      external_ids: { isrc: `ISRC${index}` },
      duration_ms: 200000,
      explicit: false,
      ...overrides
    }
  };
}

function mockSpotify({ token = {}, playlists = [playlist()], pages = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).startsWith('https://accounts.spotify.com/api/token')) {
      return jsonResponse({ access_token: 'access-token', refresh_token: 'refresh-token', expires_in: 3600, token_type: 'Bearer', ...token });
    }
    if (String(url).endsWith('/me')) return jsonResponse({ id: 'alex', display_name: 'Alex' });
    if (String(url).includes('/me/playlists')) {
      const offset = Number(new URL(String(url)).searchParams.get('offset') || 0);
      return jsonResponse({ items: playlists.slice(offset, offset + 50), total: playlists.length, next: offset + 50 < playlists.length ? 'next' : null });
    }
    if (pages) {
      const response = pages(String(url), options);
      if (response) return response;
    }
    return jsonResponse({ error: { message: 'Unexpected request' } }, { status: 404 });
  };
  return { fetchImpl, calls };
}

function serviceWith(fetchImpl, options = {}) {
  return new SpotifyService({
    clientId: 'client-id',
    clientSecret: 'client-secret',
    redirectUri: 'http://localhost:3001/api/spotify/callback',
    fetchImpl,
    retryDelayMs: 0,
    ...options
  });
}

test('Spotify authorization uses PKCE, state, minimum scopes and never exposes tokens', async () => {
  const { fetchImpl } = mockSpotify();
  const service = serviceWith(fetchImpl);
  const authUrl = new URL(await service.startAuth({ origin: 'http://localhost:5173', returnPath: '/' }));
  assert.equal(authUrl.hostname, 'accounts.spotify.com');
  assert.equal(authUrl.searchParams.get('client_id'), 'client-id');
  assert.equal(authUrl.searchParams.get('response_type'), 'code');
  assert.match(authUrl.searchParams.get('scope'), /playlist-read-private/);
  assert.match(authUrl.searchParams.get('scope'), /playlist-read-collaborative/);
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(authUrl.searchParams.get('code_challenge'));
  assert.ok(authUrl.searchParams.get('state'));

  const state = authUrl.searchParams.get('state');
  const callback = await service.handleCallback({ code: 'auth-code', state });
  assert.match(callback.redirectUrl, /spotify=connected/);
  assert.match(callback.redirectUrl, /#spotify_session=/);
  assert.equal(callback.redirectUrl.includes('access-token'), false);
  assert.equal(callback.redirectUrl.includes('refresh-token'), false);
  const session = service.sessionFromHeader(`Bearer ${callback.sessionId}`);
  assert.ok(session);
  assert.equal(service.statusFor(session).displayName, 'Alex');
});

test('callback cancellation and invalid state redirect to a safe client error', async () => {
  const { fetchImpl } = mockSpotify();
  const service = serviceWith(fetchImpl);
  const authUrl = new URL(await service.startAuth({ origin: 'http://localhost:5173' }));
  const state = authUrl.searchParams.get('state');
  const denied = await service.handleCallback({ error: 'access_denied', state });
  assert.match(denied.redirectUrl, /localhost:5173\/\?spotify=error&reason=access_denied/);

  const invalid = await service.handleCallback({ code: 'x', state: 'not-real' });
  assert.match(invalid.redirectUrl, /spotify=error/);
});

test('playlist listing paginates and exposes artwork, names and track counts', async () => {
  const rawPlaylists = Array.from({ length: 120 }, (_, index) => playlist({ id: `p${index}`, name: `Playlist ${index}` }));
  const { fetchImpl, calls } = mockSpotify({ playlists: rawPlaylists });
  const service = serviceWith(fetchImpl);
  const auth = await service.handleCallback({ code: 'code', state: (await service.startAuth({ origin: 'http://localhost:5173' })).split('state=')[1].split('&')[0] });
  const session = service.sessionFromHeader(`Bearer ${auth.sessionId}`);
  const result = await service.listPlaylists(session);
  assert.equal(result.playlists.length, 120);
  assert.equal(result.playlists[0].artworkUrl, 'https://i.scdn.co/image/abc');
  assert.equal(result.playlists[0].trackCount, 2);
  assert.ok(calls.filter(call => call.url.includes('/me/playlists')).length >= 2);
  const searched = await service.listPlaylists(session, { query: 'playlist 119' });
  assert.equal(searched.playlists.length, 1);
});

test('track pagination samples across a large playlist and normalizes metadata', async () => {
  const total = 250;
  const { fetchImpl } = mockSpotify({
    pages: url => {
      const parsed = new URL(url);
      if (parsed.pathname === '/v1/playlists/playlist123') {
        return jsonResponse(playlist({ items: { total } }));
      }
      if (!parsed.pathname.includes('/items')) return null;
      const offset = Number(parsed.searchParams.get('offset') || 0);
      return jsonResponse({
        items: Array.from({ length: Math.min(100, total - offset) }, (_, index) => trackItem(offset + index)),
        total,
        next: offset + 100 < total ? 'next' : null
      });
    }
  });
  const service = serviceWith(fetchImpl, { maxTracks: 200 });
  const auth = await service.handleCallback({ code: 'code', state: (await service.startAuth({ origin: 'http://localhost:5173' })).split('state=')[1].split('&')[0] });
  const session = service.sessionFromHeader(`Bearer ${auth.sessionId}`);
  const progress = [];
  const result = await service.getPlaylistTracks(session, 'playlist123', { onProgress: value => progress.push(value) });
  assert.equal(result.tracks.length, 200);
  assert.equal(result.truncated, true);
  assert.equal(result.total, 250);
  assert.equal(result.tracks[0].artist, 'Artist 0');
  assert.equal(result.tracks[0].isrc, 'ISRC0');
  assert.equal(result.tracks[0].year, '2004');
  assert.ok(progress.some(value => value.phase === 'tracks' && value.processed === 2));
});

test('unavailable, local and episode entries are skipped', () => {
  assert.equal(normalizeSpotifyTrack(null), null);
  assert.equal(normalizeSpotifyTrack({ item: { type: 'episode', name: 'Episode' } }), null);
  assert.equal(normalizeSpotifyTrack({ is_local: true, item: { type: 'track', name: 'Local', artists: [{ name: 'A' }] } }), null);
  assert.equal(normalizeSpotifyTrack({ item: { type: 'track', name: 'Gone', artists: [{ name: 'A' }], is_playable: false } }), null);
  assert.ok(normalizeSpotifyTrack(trackItem(1)));
});

test('expired access tokens refresh before API calls', async () => {
  let now = 1_000_000;
  let tokenCalls = 0;
  const fetchImpl = async (url, options = {}) => {
    if (String(url).startsWith('https://accounts.spotify.com/api/token')) {
      tokenCalls++;
      return jsonResponse({ access_token: `token-${tokenCalls}`, refresh_token: 'refresh-token', expires_in: 60, token_type: 'Bearer' });
    }
    if (String(url).endsWith('/me')) return jsonResponse({ id: 'alex', display_name: 'Alex' });
    if (String(url).includes('/me/playlists')) return jsonResponse({ items: [playlist()], total: 1, next: null });
    return jsonResponse({});
  };
  const service = serviceWith(fetchImpl, { now: () => now, sessionTtlMs: 60 * 60 * 1000 });
  const auth = await service.handleCallback({ code: 'code', state: (await service.startAuth({ origin: 'http://localhost:5173' })).split('state=')[1].split('&')[0] });
  const session = service.sessionFromHeader(`Bearer ${auth.sessionId}`);
  now += 65_000;
  await service.listPlaylists(session);
  assert.ok(tokenCalls >= 2);
});

test('rate-limited Spotify requests retry with Retry-After', async () => {
  let apiCalls = 0;
  const fetchImpl = async url => {
    if (String(url).startsWith('https://accounts.spotify.com/api/token')) return jsonResponse({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 });
    if (String(url).endsWith('/me')) return jsonResponse({ id: 'alex', display_name: 'Alex' });
    if (String(url).includes('/me/playlists')) {
      apiCalls++;
      if (apiCalls === 1) return jsonResponse({ error: { message: 'rate limited' } }, { status: 429, headers: { 'Retry-After': '0' } });
      return jsonResponse({ items: [playlist()], total: 1, next: null });
    }
    return jsonResponse({}, { status: 404 });
  };
  const service = serviceWith(fetchImpl);
  const auth = await service.handleCallback({ code: 'code', state: (await service.startAuth({ origin: 'http://localhost:5173' })).split('state=')[1].split('&')[0] });
  const session = service.sessionFromHeader(`Bearer ${auth.sessionId}`);
  const result = await service.listPlaylists(session);
  assert.equal(result.playlists.length, 1);
  assert.equal(apiCalls, 2);
});

test('configuration and normalized playlist metadata are explicit', () => {
  const service = new SpotifyService({ clientId: '', redirectUri: '' });
  assert.equal(service.configured, false);
  assert.deepEqual(service.missingConfiguration, ['SPOTIFY_CLIENT_ID', 'SPOTIFY_REDIRECT_URI']);
  const normalized = normalizeSpotifyPlaylist(playlist());
  assert.equal(normalized.name, 'Road trip');
  assert.equal(normalized.artworkUrl, 'https://i.scdn.co/image/abc');
  assert.equal(normalized.trackCount, 2);
  assert.equal(normalized.ownerName, 'Alex');
});
