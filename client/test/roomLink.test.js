import test from 'node:test';
import assert from 'node:assert/strict';
import { getRoomIdFromPath, getLegacyRoomId, roomPath, roomInviteUrl, normalizeRoomCode, isValidRoomCode } from '../src/lib/roomLink.js';
import { nicknameError, sanitizeNickname } from '../src/lib/identity.js';

test('invitation paths resolve with or without a trailing slash', () => {
  assert.equal(getRoomIdFromPath('/room/X7K9P2'), 'X7K9P2');
  assert.equal(getRoomIdFromPath('/room/X7K9P2/'), 'X7K9P2');
  assert.equal(getRoomIdFromPath('/room/rap-us-room'), 'rap-us-room');
  assert.equal(getRoomIdFromPath('/'), null);
  assert.equal(getRoomIdFromPath('/room/'), null);
  assert.equal(getRoomIdFromPath('/room/abc'), null);
  assert.equal(getRoomIdFromPath('/room/abc<script>'), null);
});

test('legacy ?room links are mapped to the path router', () => {
  assert.equal(getLegacyRoomId('?room=X7K9P2'), 'X7K9P2');
  assert.equal(getLegacyRoomId('?room='), null);
  assert.equal(getLegacyRoomId('?other=1'), null);
});

test('room links encode the id and keep the client origin', () => {
  assert.equal(roomPath('X7K9P2'), '/room/X7K9P2');
  assert.equal(roomInviteUrl('X7K9P2', 'https://blindtest.example'), 'https://blindtest.example/room/X7K9P2');
});

test('room codes normalize to uppercase and validate at 4-8 characters', () => {
  assert.equal(normalizeRoomCode(' x7k-9p2 '), 'X7K9P2');
  assert.equal(isValidRoomCode('X7K9P2'), true);
  assert.equal(isValidRoomCode('x7k9p2'), true);
  assert.equal(isValidRoomCode('ABC'), false);
  assert.equal(isValidRoomCode(''), false);
});

test('client nickname validation mirrors the server', () => {
  assert.equal(nicknameError('Alex'), '');
  assert.equal(nicknameError('Zoë'), '');
  assert.match(nicknameError(''), /Enter a nickname/);
  assert.match(nicknameError('x'.repeat(21)), /20 characters/);
  assert.match(nicknameError('bad/name'), /letters, numbers/);
  assert.equal(sanitizeNickname('  Alex  '), 'Alex');
  assert.equal(sanitizeNickname('<b>Alex</b>'), 'bAlex/b');
});

test('room sessions are stored per room so two tabs do not overwrite each other', async () => {
  const store = new Map();
  globalThis.window = { localStorage: {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key)
  } };
  const { saveRoomSession, readRoomSession, clearRoomSession } = await import('../src/lib/identity.js');
  saveRoomSession({ roomId: 'ROOMAAAAAA', playerId: 'p1', playerToken: 'token-one' });
  saveRoomSession({ roomId: 'ROOMBBBBBB', playerId: 'p2', playerToken: 'token-two' });
  assert.equal(readRoomSession('ROOMAAAAAA').playerToken, 'token-one');
  assert.equal(readRoomSession('ROOMBBBBBB').playerToken, 'token-two');
  assert.equal(readRoomSession().roomId, 'ROOMBBBBBB');
  clearRoomSession('ROOMBBBBBB');
  assert.equal(readRoomSession('ROOMBBBBBB'), null);
  assert.equal(readRoomSession('ROOMAAAAAA').playerToken, 'token-one');
  delete globalThis.window;
});

test('private room settings clamp to playlist size and validate relationships', async () => {
  const { clampSettings, defaultSettingsForPlaylist, validateClientSettings, roundOptions, helpTimerOptions, loadPrivateSettings, savePrivateSettings } = await import('../src/lib/roomSettings.js');
  assert.equal(defaultSettingsForPlaylist(6).rounds, 6);
  assert.equal(defaultSettingsForPlaylist(250).rounds, 10);
  assert.equal(clampSettings({ rounds: 20, roundDuration: 15, helpTimerSeconds: 12, maxPlayers: 16 }, 6).rounds, 6);
  assert.equal(clampSettings({ rounds: 10, roundDuration: 15, helpTimerSeconds: 12 }, 50).helpTimerSeconds, 12);
  assert.match(validateClientSettings({ rounds: 7, roundDuration: 30, helpTimerSeconds: 6, maxPlayers: 8 }, { maxRounds: 6 }), /between 1 and 6/);
  assert.match(validateClientSettings({ rounds: 5, roundDuration: 10, helpTimerSeconds: 10, maxPlayers: 8 }, { maxRounds: 50 }), /before the round ends/);
  assert.deepEqual(roundOptions(6), [3, 5, 6]);
  assert.deepEqual(helpTimerOptions(10), [3, 4, 5, 6, 8]);
});

test('host settings are remembered locally and can be reset', async () => {
  const store = new Map();
  globalThis.window = { localStorage: {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key)
  } };
  const { savePrivateSettings, loadPrivateSettings, DEFAULT_PRIVATE_SETTINGS } = await import('../src/lib/roomSettings.js');
  savePrivateSettings({ ...DEFAULT_PRIVATE_SETTINGS, rounds: 8, roundDuration: 20, helpTimerSeconds: 5, hintsEnabled: false });
  const loaded = loadPrivateSettings();
  assert.equal(loaded.rounds, 8);
  assert.equal(loaded.roundDuration, 20);
  assert.equal(loaded.hintsEnabled, false);
  store.set('blindtest_private_settings', '{broken');
  assert.deepEqual(loadPrivateSettings(), DEFAULT_PRIVATE_SETTINGS);
  delete globalThis.window;
});

test('Spotify callback moves the opaque session out of the URL and preserves room drafts', async () => {
  const storage = new Map();
  const replaced = [];
  globalThis.window = {
    location: {
      href: 'https://blindtest.example/?spotify=connected#spotify_session=opaque-session',
      search: '?spotify=connected',
      hash: '#spotify_session=opaque-session',
      origin: 'https://blindtest.example',
      assign: value => { globalThis.window.location.assigned = value; }
    },
    sessionStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: key => storage.delete(key)
    },
    history: { replaceState: (_state, _title, value) => replaced.push(value) }
  };
  const spotify = await import('../src/lib/spotify.js');
  const captured = spotify.captureSpotifyCallback();
  assert.equal(captured.session, 'opaque-session');
  assert.equal(spotify.readSpotifySession(), 'opaque-session');
  assert.equal(storage.get('blindtest_open_spotify_import'), '1');
  assert.ok(replaced.some(value => value === '/'));

  spotify.saveSpotifyDraft({ roomName: 'Friday', settings: { rounds: 8 }, selected: 'spotify' });
  assert.equal(spotify.loadSpotifyDraft().roomName, 'Friday');
  spotify.clearSpotifyDraft();
  assert.equal(spotify.loadSpotifyDraft(), null);

  spotify.setSpotifyError('Cancelled');
  assert.equal(spotify.takeSpotifyError(), 'Cancelled');
  spotify.startSpotifyAuth();
  assert.match(globalThis.window.location.assigned, /\/api\/spotify\/authorize\?origin=https%3A%2F%2Fblindtest\.example/);
  delete globalThis.window;
});
