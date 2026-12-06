import test from 'node:test';
import assert from 'node:assert/strict';
import { io as ClientIO } from 'socket.io-client';
import { createBlindtestServer } from '../src/server.js';
import { SpotifyService } from '../src/spotify.js';

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  const normalized = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: key => normalized[String(key).toLowerCase()] ?? null },
    json: async () => body
  };
}

function spotifyItem(index) {
  return {
    is_local: false,
    item: {
      id: `track${index}`,
      type: 'track',
      name: `Spotify Song ${index}`,
      artists: [{ name: `Artist ${index}` }],
      album: { name: 'Album', release_date: '2003-01-01', images: [{ url: 'https://i.scdn.co/image/track' }] },
      external_ids: { isrc: `ISRC${index}` },
      duration_ms: 200000
    }
  };
}

function mockSpotifyFetch() {
  return async url => {
    const value = String(url);
    if (value.startsWith('https://accounts.spotify.com/api/token')) {
      return jsonResponse({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600, token_type: 'Bearer' });
    }
    if (value.endsWith('/me')) return jsonResponse({ id: 'alex', display_name: 'Alex' });
    if (value.includes('/me/playlists')) {
      return jsonResponse({
        total: 1,
        next: null,
        items: [{
          id: 'pl123',
          name: 'Spotify test mix',
          description: 'Eight tracks',
          images: [{ url: 'https://i.scdn.co/image/playlist' }],
          items: { total: 8 },
          owner: { display_name: 'Alex' },
          external_urls: { spotify: 'https://open.spotify.com/playlist/pl123' }
        }]
      });
    }
    if (value.includes('/playlists/pl123/items')) {
      return jsonResponse({ total: 8, next: null, items: Array.from({ length: 8 }, (_, index) => spotifyItem(index)) });
    }
    if (value.includes('/playlists/pl123')) {
      return jsonResponse({
        id: 'pl123', name: 'Spotify test mix', description: 'Eight tracks',
        images: [{ url: 'https://i.scdn.co/image/playlist' }], items: { total: 8 },
        owner: { display_name: 'Alex' }, external_urls: { spotify: 'https://open.spotify.com/playlist/pl123' }
      });
    }
    return jsonResponse({ error: { message: `Unexpected ${value}` } }, { status: 404 });
  };
}

function once(socket, event, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), timeoutMs);
    socket.once(event, data => { clearTimeout(timer); resolve(data); });
  });
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = ClientIO(url, { transports: ['websocket'], forceNew: true });
    const timer = setTimeout(() => reject(new Error('socket timeout')), 4000);
    socket.on('connect', () => { clearTimeout(timer); resolve(socket); });
    socket.on('connect_error', reject);
  });
}

test('complete Spotify OAuth, playlist selection, import, room creation and gameplay journey', async t => {
  const spotifyService = new SpotifyService({
    clientId: 'client-id',
    clientSecret: 'client-secret',
    redirectUri: 'http://127.0.0.1:3001/api/spotify/callback',
    fetchImpl: mockSpotifyFetch(),
    retryDelayMs: 0
  });
  const server = createBlindtestServer({
    spotifyService,
    previewResolver: async track => ({
      previewUrl: `https://audio-ssl.itunes.apple.com/${encodeURIComponent(track.title)}.m4a`,
      artworkUrl: 'https://is1-ssl.mzstatic.com/image/100x100bb.jpg',
      year: '2003'
    }),
    gameManagerOptions: { autoCleanup: false },
    logger: { log() {}, error() {} }
  });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.disconnect();
    await server.close();
  });
  const address = await server.start(0);
  const url = `http://127.0.0.1:${address.port}`;

  const status = await (await fetch(`${url}/api/spotify/status`)).json();
  assert.equal(status.configured, true);
  assert.equal(status.authenticated, false);

  const authorize = await fetch(`${url}/api/spotify/authorize?origin=${encodeURIComponent('https://blindtest.c-mo.fr')}&returnPath=${encodeURIComponent('/')}`, { redirect: 'manual' });
  assert.equal(authorize.status, 302);
  const authorizeLocation = authorize.headers.get('location');
  assert.match(authorizeLocation, /accounts\.spotify\.com\/authorize/);
  const state = new URL(authorizeLocation).searchParams.get('state');

  const callback = await fetch(`${url}/api/spotify/callback?code=auth-code&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
  assert.equal(callback.status, 302);
  const clientRedirect = callback.headers.get('location');
  assert.match(clientRedirect, /spotify=connected/);
  const sessionId = new URL(clientRedirect).hash.match(/spotify_session=([^&]+)/)[1];
  assert.ok(sessionId);

  const denied = await fetch(`${url}/api/spotify/playlists`);
  assert.equal(denied.status, 401);

  const playlistsResponse = await fetch(`${url}/api/spotify/playlists`, { headers: { authorization: `Bearer ${sessionId}` } });
  assert.equal(playlistsResponse.status, 200);
  const playlists = await playlistsResponse.json();
  assert.equal(playlists.playlists.length, 1);
  assert.equal(playlists.playlists[0].trackCount, 8);
  assert.equal(playlists.playlists[0].name, 'Spotify test mix');

  const importStart = await fetch(`${url}/api/spotify/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${sessionId}` },
    body: JSON.stringify({ playlistId: 'pl123', guestId: 'spotify-guest', async: true })
  });
  assert.equal(importStart.status, 202);
  const { jobId } = await importStart.json();
  let job = null;
  for (let attempt = 0; attempt < 300; attempt++) {
    job = await (await fetch(`${url}/api/imports/${jobId}`)).json();
    if (job.status !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(job.status, 'done');
  assert.equal(job.result.summary.playable, 8);
  assert.equal(job.result.spotify.playlistId, 'pl123');
  assert.equal(job.result.spotify.sourceTrackCount, 8);
  assert.equal(JSON.stringify(job.result).includes('previewUrl'), false);

  const host = await connect(url); clients.push(host);
  host.emit('create_room', {
    name: 'Spotify room',
    playlistId: job.result.playlist.id,
    nickname: 'SpotifyHost',
    guestId: 'spotify-guest',
    settings: { rounds: 4, roundDuration: 20, helpTimerSeconds: 5, hintsEnabled: true, shuffle: true, allowLateJoin: true, maxPlayers: 6 }
  });
  const room = await once(host, 'room_joined');
  assert.equal(room.playlistName, 'Spotify test mix');
  assert.equal(room.settings.rounds, 4);
  assert.equal(room.totalCatalogTracks, 8);

  const guest = await connect(url); clients.push(guest);
  guest.emit('join_room', { roomId: room.id, nickname: 'SpotifyGuest' });
  const guestRoom = await once(guest, 'room_joined');
  assert.equal(guestRoom.isHost, false);

  host.emit('start_game');
  const round = await once(guest, 'round_started');
  assert.equal(round.totalRounds, 4);
  assert.equal(round.duration, 20);
  assert.equal(round.title, undefined);
  assert.equal(round.artist, undefined);
  assert.match(round.previewUrl, /^https:\/\/audio-ssl\.itunes\.apple\.com\//);

  const unlock = await fetch(`${url}/api/spotify/logout`, { method: 'POST', headers: { authorization: `Bearer ${sessionId}` } });
  assert.equal(unlock.status, 204);
  const afterLogout = await fetch(`${url}/api/spotify/playlists`, { headers: { authorization: `Bearer ${sessionId}` } });
  assert.equal(afterLogout.status, 401);
});

test('Spotify endpoints fail clearly when credentials are absent', async t => {
  const server = createBlindtestServer({
    spotifyService: new SpotifyService({ clientId: '', redirectUri: '' }),
    previewResolver: async () => null,
    gameManagerOptions: { autoCleanup: false },
    logger: { log() {}, error() {} }
  });
  t.after(async () => { await server.close(); });
  const address = await server.start(0);
  const url = `http://127.0.0.1:${address.port}`;

  const features = await (await fetch(`${url}/api/features`)).json();
  assert.equal(features.spotifyImport, false);
  assert.deepEqual(features.spotifyConfigurationMissing, ['SPOTIFY_CLIENT_ID', 'SPOTIFY_REDIRECT_URI']);

  const status = await (await fetch(`${url}/api/spotify/status`)).json();
  assert.equal(status.configured, false);
  assert.equal(status.authenticated, false);

  const authorize = await fetch(`${url}/api/spotify/authorize?origin=${encodeURIComponent('https://blindtest.c-mo.fr')}`, { redirect: 'manual' });
  assert.equal(authorize.status, 503);
  const error = await authorize.json();
  assert.equal(error.code, 'spotify_not_configured');
  assert.deepEqual(error.missing, ['SPOTIFY_CLIENT_ID', 'SPOTIFY_REDIRECT_URI']);
});
