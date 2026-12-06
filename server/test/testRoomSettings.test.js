import test from 'node:test';
import assert from 'node:assert/strict';
import { GameManager, COUNTDOWN_DURATION } from '../src/gameEngine.js';
import { PlaylistRegistry } from '../src/playlistRegistry.js';
import { DEFAULT_ROOM_SETTINGS } from '../src/roomSettings.js';
import { createFakeIo, createSocket, lastEvent, lastReceived, makePlayableTracks } from './helpers.js';

function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const io = createFakeIo();
  const registry = new PlaylistRegistry();
  const gm = new GameManager(io, {
    playlistRegistry: registry,
    autoCleanup: false,
    ...options
  });
  const join = (roomId, id, nickname = id) => {
    const socket = createSocket(io, id);
    gm.joinRoom(roomId, socket, { nickname, avatar: 'headphones' });
    return socket;
  };
  const tick = seconds => { for (let i = 0; i < seconds; i++) t.mock.timers.tick(1000); };
  t.after(() => gm.stop());
  return { io, registry, gm, join, tick };
}

test('public rooms use the 6-second hint default and 30-second rounds', t => {
  const { gm, io, join, tick } = setup(t);
  const room = gm.rooms.get('rap-us-room');
  assert.equal(room.settings.helpTimerSeconds, 6);
  assert.equal(room.settings.roundDuration, 30);
  assert.equal(room.settings.hintsEnabled, true);
  join(room.id, 'host');
  gm.startGame(room.id, 'host');
  tick(COUNTDOWN_DURATION);
  assert.equal(lastEvent(io, 'round_started', room.id).data.duration, 30);
  tick(24);
  const cue = lastEvent(io, 'last_chance_cue');
  assert.ok(cue);
  assert.equal(lastEvent(io, 'timer_tick', room.id).data.remaining, 6);
  tick(3);
  assert.equal(lastEvent(io, 'last_chance_cue'), cue);
});

test('custom help timing and disabled hints are enforced server-side', t => {
  const { gm, io, join, tick } = setup(t);
  const room = gm.createRoom({
    name: 'Custom hints',
    playlistId: 'rap_us',
    settings: { rounds: 3, roundDuration: 15, helpTimerSeconds: 4, hintsEnabled: true, shuffle: true, allowLateJoin: true, maxPlayers: 8 }
  });
  join(room.id, 'host');
  gm.startGame(room.id, 'host');
  tick(COUNTDOWN_DURATION);
  const started = lastEvent(io, 'round_started', room.id).data;
  assert.equal(started.duration, 15);
  assert.equal(started.helpTimerSeconds, 4);
  tick(11);
  assert.equal(lastEvent(io, 'timer_tick', room.id).data.remaining, 4);
  assert.ok(lastEvent(io, 'last_chance_cue', room.id));

  const noHints = gm.createRoom({
    name: 'No hints',
    playlistId: 'rap_us',
    settings: { rounds: 2, roundDuration: 15, helpTimerSeconds: 6, hintsEnabled: false, shuffle: true, allowLateJoin: true, maxPlayers: 8 }
  });
  join(noHints.id, 'host2');
  gm.startGame(noHints.id, 'host2');
  tick(COUNTDOWN_DURATION + 15);
  assert.equal(lastEvent(io, 'last_chance_cue', noHints.id), undefined);
});

test('only the host can update settings, and only while waiting or between games', t => {
  const { gm, io, join } = setup(t);
  const room = gm.createRoom({ name: 'Settings', playlistId: 'rap_us' });
  join(room.id, 'host');
  join(room.id, 'guest');

  assert.throws(() => gm.updateRoomSettings(room.id, 'guest', { rounds: 5 }), error => error.code === 'host_only');
  const updated = gm.updateRoomSettings(room.id, 'host', {
    rounds: 5,
    roundDuration: 20,
    helpTimerSeconds: 5,
    hintsEnabled: false,
    shuffle: false,
    allowLateJoin: false,
    maxPlayers: 2
  });
  assert.equal(updated.rounds, 5);
  assert.equal(updated.helpTimerSeconds, 5);
  assert.equal(room.settings.roundDuration, 20);
  assert.equal(room.settings.hintsEnabled, false);
  assert.deepEqual(lastReceived(io.sockets.sockets.get('guest'), 'room_update').settings, updated);

  assert.throws(() => gm.updateRoomSettings(room.id, 'host', { rounds: 251 }), error => error.code === 'invalid_settings');
  assert.throws(() => gm.updateRoomSettings(room.id, 'host', { roundDuration: 31 }), error => error.code === 'invalid_settings');
  assert.throws(() => gm.updateRoomSettings(room.id, 'host', { roundDuration: 10, helpTimerSeconds: 10 }), error => error.code === 'invalid_settings');
  assert.throws(() => gm.updateRoomSettings(room.id, 'host', { rounds: 2.5 }), error => error.code === 'invalid_settings');
  assert.throws(() => gm.updateRoomSettings(room.id, 'host', { maxPlayers: 1 }), error => error.code === 'invalid_settings');

  gm.startGame(room.id, 'host');
  assert.throws(() => gm.updateRoomSettings(room.id, 'host', { rounds: 4 }), error => error.code === 'settings_locked');
  gm.clearRoomTimers(room);
  room.status = 'ENDED';
  assert.equal(gm.updateRoomSettings(room.id, 'host', { rounds: 4 }).rounds, 4);
});

test('public room settings are locked and reset restores private defaults', t => {
  const { gm, join } = setup(t);
  const publicRoom = gm.rooms.get('rap-us-room');
  join(publicRoom.id, 'public-host');
  assert.throws(() => gm.updateRoomSettings(publicRoom.id, 'public-host', { rounds: 5 }), error => error.code === 'public_room_locked');

  const privateRoom = gm.createRoom({ name: 'Reset', playlistId: 'rap_us' });
  join(privateRoom.id, 'private-host');
  gm.updateRoomSettings(privateRoom.id, 'private-host', { rounds: 4, roundDuration: 15, helpTimerSeconds: 4, maxPlayers: 4 });
  const reset = gm.resetRoomSettings(privateRoom.id, 'private-host');
  assert.equal(reset.rounds, DEFAULT_ROOM_SETTINGS.rounds);
  assert.equal(reset.roundDuration, DEFAULT_ROOM_SETTINGS.roundDuration);
  assert.equal(reset.helpTimerSeconds, 6);
  assert.equal(reset.maxPlayers, DEFAULT_ROOM_SETTINGS.maxPlayers);
});

test('round counts cannot exceed the playlist and settings validate relationships', t => {
  const { gm, registry, join } = setup(t);
  const imported = registry.createImported({ name: 'Six', tracks: makePlayableTracks(6), ownerKey: 'g' });
  assert.throws(() => gm.createRoom({
    name: 'Too many rounds',
    playlistId: imported.id,
    settings: { ...DEFAULT_ROOM_SETTINGS, rounds: 7, maxPlayers: 8 }
  }), error => error.code === 'invalid_settings' && error.details.max === 6);

  const room = gm.createRoom({ name: 'Six rounds', playlistId: imported.id, settings: { ...DEFAULT_ROOM_SETTINGS, rounds: 6, maxPlayers: 8 } });
  assert.equal(room.settings.rounds, 6);
  assert.equal(room.trackList.length, 6);
  join(room.id, 'host');
  gm.startGame(room.id, 'host');
  assert.equal(room.trackList.length, 6);
});

test('late joining can be disabled without blocking the original seats', t => {
  const { gm, join } = setup(t);
  const room = gm.createRoom({
    name: 'No late join',
    playlistId: 'rap_us',
    settings: { ...DEFAULT_ROOM_SETTINGS, allowLateJoin: false, maxPlayers: 8 }
  });
  const host = join(room.id, 'host');
  const token = room.players.get(host.id).token;
  gm.startGame(room.id, 'host');
  assert.throws(() => join(room.id, 'late', 'Late'), error => error.code === 'late_join_disabled');
  const resumed = createSocket(gm.io, 'host-2');
  gm.resumeRoom(room.id, resumed, token);
  assert.equal(room.players.get('host-2').connected, true);
});

test('custom max player limits are enforced', t => {
  const { gm, join } = setup(t);
  const room = gm.createRoom({
    name: 'Small custom room',
    playlistId: 'rap_us',
    settings: { ...DEFAULT_ROOM_SETTINGS, maxPlayers: 2 }
  });
  join(room.id, 'a');
  join(room.id, 'b');
  assert.throws(() => join(room.id, 'c'), error => error.code === 'room_full');
  assert.equal(gm.getRoomInfo(room.id).maxPlayers, 2);
  assert.equal(gm.getRoomInfo(room.id).isFull, true);
});

test('shuffle off follows playlist order while preserving rotation', t => {
  const { gm, join } = setup(t);
  const room = gm.createRoom({
    name: 'Ordered',
    playlistId: 'rap_us',
    settings: { ...DEFAULT_ROOM_SETTINGS, rounds: 4, shuffle: false, maxPlayers: 8 }
  });
  const expected = gm.getPlaylistTracks('rap_us')
    .filter(track => !gm.getExcludedTrackIds('rap_us').has(track.id))
    .slice(0, 4)
    .map(track => track.id);
  join(room.id, 'host');
  gm.startGame(room.id, 'host');
  assert.deepEqual(room.trackList.map(track => track.id), expected);
});

test('large imported playlists prepare only the next game and rotate across games', async t => {
  const { gm, registry, io } = setup(t);
  const initial = makePlayableTracks(10, 'initial');
  const extra = Array.from({ length: 20 }, (_, index) => ({
    artist: `Extra Artist ${index}`,
    title: `Extra Song ${index}`,
    album: 'Extra',
    year: '2004'
  }));
  const snapshot = registry.createImported({
    name: 'Large supplied playlist',
    tracks: initial,
    sourceTracks: [...initial, ...extra]
  });
  const room = gm.createRoom({
    name: 'Large room',
    playlistId: snapshot.id,
    settings: { ...DEFAULT_ROOM_SETTINGS, rounds: 10, maxPlayers: 8 }
  });
  const host = createSocket(io, 'large-host');
  gm.joinRoom(room.id, host, { nickname: 'Large Host', avatar: 'mic' });
  const resolver = async track => ({
    previewUrl: `https://audio-ssl.itunes.apple.com/${encodeURIComponent(track.title)}.m4a`,
    artworkUrl: 'https://is1-ssl.mzstatic.com/image/100x100bb.jpg',
    year: '2004'
  });

  const first = await gm.prepareAndStartGame(room.id, host.id, { resolver, batchDelayMs: 0 });
  assert.equal(first.success, true);
  assert.equal(room.status, 'COUNTDOWN');
  const firstTracks = new Set(room.trackList.map(track => track.id));
  assert.equal(firstTracks.size, 10);

  gm.clearRoomTimers(room);
  gm.endGame(room);
  const second = await gm.prepareAndStartGame(room.id, host.id, { resolver, batchDelayMs: 0 });
  assert.equal(second.success, true);
  const secondIds = room.trackList.map(track => track.id);
  assert.equal(secondIds.length, 10);
  assert.equal(secondIds.some(id => firstTracks.has(id)), false);
  gm.stop();
});
