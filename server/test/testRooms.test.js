import test from 'node:test';
import assert from 'node:assert/strict';
import { GameManager } from '../src/gameEngine.js';
import { PlaylistRegistry } from '../src/playlistRegistry.js';
import { createFakeIo, createSocket, lastEvent, lastReceived, makePlayableTracks, wait } from './helpers.js';

function setup(options = {}) {
  const io = createFakeIo();
  const registry = new PlaylistRegistry();
  const gm = new GameManager(io, {
    playlistRegistry: registry,
    autoCleanup: false,
    reconnectGraceMs: 20,
    ...options
  });
  return { io, registry, gm };
}

function join(gm, io, roomId, id, nickname = id, extra = {}) {
  const socket = createSocket(io, id);
  gm.joinRoom(roomId, socket, { nickname, avatar: 'headphones', ...extra });
  return socket;
}

test('built-in public rooms remain available and custom rooms are unlisted', () => {
  const { gm, registry } = setup();
  assert.equal(gm.getPublicRooms().length, 3);
  assert.deepEqual(gm.getPublicRooms().map(room => room.id).sort(), ['emo-alt-room', 'pop-2000-room', 'rap-us-room']);

  const imported = registry.createImported({ name: 'Mine', tracks: makePlayableTracks(6), ownerKey: 'g1' });
  const room = gm.createRoom({ name: 'Private', playlistId: imported.id, importedOwnerKey: 'g1' });
  const other = gm.createRoom({ name: 'Private 2', playlistId: 'rap_us' });
  assert.match(room.id, /^[A-Z0-9]{10}$/);
  assert.match(room.code, /^[A-Z0-9]{6}$/);
  assert.notEqual(room.id, other.id);
  assert.notEqual(room.code, other.code);
  assert.equal(room.isPublic, false);
  assert.equal(gm.getPublicRooms().length, 3);
  gm.stop();
});

test('guests join by full invitation id or short code without any provider account', () => {
  const { gm, io } = setup();
  const room = gm.createRoom({ name: 'Friday', playlistId: 'rap_us' });
  const byId = join(gm, io, room.id, 'guest-1', 'Alex');
  assert.equal(room.players.size, 1);
  assert.equal(byId.received.find(entry => entry.event === 'session_issued')?.data.playerId.startsWith('p_'), true);

  const codeSocket = createSocket(io, 'guest-2');
  gm.joinByCode(room.code.toLowerCase(), codeSocket, { nickname: 'Sam' });
  assert.equal(room.players.size, 2);
  assert.equal(gm.getRoomInfo(room.id).canJoin, true);
  const info = gm.getRoomInfo(room.id);
  assert.equal(info.hostNickname, 'Alex');
  assert.equal(info.playerCount, 2);
  assert.equal(JSON.stringify(info).includes('previewUrl'), false);
  assert.equal(JSON.stringify(info).includes('playerToken'), false);
  gm.stop();
});

test('nickname validation is enforced and duplicate names are adjusted, not rejected', () => {
  const { gm, io } = setup();
  const room = gm.createRoom({ name: 'Names', playlistId: 'rap_us' });
  join(gm, io, room.id, 'a', 'Alex');
  join(gm, io, room.id, 'b', 'alex');
  join(gm, io, room.id, 'c', 'Alex');
  const nicknames = [...room.players.values()].map(player => player.nickname);
  assert.deepEqual(nicknames, ['Alex', 'alex (2)', 'Alex (3)']);

  assert.throws(() => join(gm, io, room.id, 'd', ''), error => error.code === 'nickname_required');
  assert.throws(() => join(gm, io, room.id, 'e', 'bad/name'), error => error.code === 'nickname_invalid');
  assert.throws(() => join(gm, io, room.id, 'f', 'x'.repeat(21)), error => error.code === 'nickname_invalid' || error.code === 'nickname_too_long');
  gm.stop();
});

test('full rooms and expired invitation ids fail with actionable errors', () => {
  const { gm, io } = setup({ maxPlayersPerRoom: 2 });
  const room = gm.createRoom({ name: 'Small', playlistId: 'rap_us' });
  join(gm, io, room.id, 'a', 'A');
  join(gm, io, room.id, 'b', 'B');
  assert.throws(() => join(gm, io, room.id, 'c', 'C'), error => error.code === 'room_full');
  assert.throws(() => join(gm, io, 'DOES-NOT-EXIST', 'd', 'D'), error => error.code === 'room_not_found');
  gm.stop();
});

test('opaque resume tokens restore a seat and score after a temporary disconnect', () => {
  const { gm, io } = setup();
  const room = gm.createRoom({ name: 'Reconnect', playlistId: 'rap_us' });
  const host = join(gm, io, room.id, 'host', 'Alex');
  join(gm, io, room.id, 'friend', 'Sam');
  const player = room.players.get(host.id);
  const token = player.token;
  const playerId = player.id;
  player.score = 875;

  gm.handleDisconnect(host);
  assert.equal(player.connected, false);
  assert.equal(room.players.size, 2, 'seat is held during the grace period');
  assert.equal(room.hostId, 'host');

  const resumed = createSocket(io, 'host-2');
  gm.resumeRoom(room.id, resumed, token);
  assert.equal(room.players.get('host-2').score, 875);
  assert.equal(room.players.get('host-2').id, playerId);
  assert.equal(room.hostId, 'host-2');
  assert.equal(room.players.has('host'), false);
  assert.equal(JSON.stringify(lastReceived(resumed, 'room_joined')).includes(token), false);
  gm.stop();
});

test('a stolen or stale token cannot impersonate a player', () => {
  const { gm, io } = setup();
  const room = gm.createRoom({ name: 'Tokens', playlistId: 'rap_us' });
  join(gm, io, room.id, 'host', 'Alex');
  assert.throws(() => gm.resumeRoom(room.id, createSocket(io, 'thief'), 'not-a-real-token-but-long-enough'), error => error.code === 'session_invalid');
  const existing = [...room.players.values()][0];
  assert.throws(() => gm.resumeRoom(room.id, createSocket(io, 'thief'), existing.token.slice(0, -1)), error => error.code === 'session_invalid');
  gm.stop();
});

test('host disconnect transfers ownership after the grace period without ending the game', async () => {
  const { gm, io } = setup({ reconnectGraceMs: 10 });
  const room = gm.createRoom({ name: 'Host', playlistId: 'rap_us' });
  const host = join(gm, io, room.id, 'host', 'Alex');
  join(gm, io, room.id, 'friend', 'Sam');
  gm.startGame(room.id, host.id);
  assert.equal(room.status, 'COUNTDOWN');

  gm.handleDisconnect(host);
  await wait(30);
  assert.equal(room.status, 'COUNTDOWN');
  assert.equal(room.hostId, 'friend');
  assert.equal(room.players.size, 1);
  assert.equal(gm.serializeRoomState(room, 'friend').isHost, true);
  gm.stop();
});

test('a host who reconnects inside the grace period keeps the host role', async () => {
  const { gm, io } = setup({ reconnectGraceMs: 25 });
  const room = gm.createRoom({ name: 'Host back', playlistId: 'rap_us' });
  const host = join(gm, io, room.id, 'host', 'Alex');
  join(gm, io, room.id, 'friend', 'Sam');
  const token = room.players.get(host.id).token;
  gm.handleDisconnect(host);
  const resumed = createSocket(io, 'host-2');
  gm.resumeRoom(room.id, resumed, token);
  await wait(40);
  assert.equal(room.players.size, 2);
  assert.equal(room.hostId, 'host-2');
  gm.stop();
});

test('inactive rooms expire and leave a graceful tombstone', () => {
  let now = 10_000;
  const { gm, io } = setup({ now: () => now, emptyRoomTtlMs: 1_000, roomTtlMs: 100_000 });
  const room = gm.createRoom({ name: 'Temporary', playlistId: 'rap_us' });
  const host = join(gm, io, room.id, 'host', 'Alex');
  gm.handleDisconnect(host);
  now += 1_001;
  gm.cleanup();
  assert.equal(gm.rooms.has(room.id), false);
  assert.ok(lastEvent(io, 'room_closed'));
  const info = gm.getRoomInfo(room.id);
  assert.equal(info.status, 'EXPIRED');
  assert.equal(info.canJoin, false);
  assert.throws(() => join(gm, io, room.id, 'late', 'Late'), error => error.code === 'room_not_found');
  gm.stop();
});

test('active rooms expire at the room TTL and clean their timers', () => {
  let now = 10_000;
  const { gm, io } = setup({ now: () => now, roomTtlMs: 5_000 });
  const room = gm.createRoom({ name: 'TTL', playlistId: 'rap_us' });
  const host = join(gm, io, room.id, 'host', 'Alex');
  gm.startGame(room.id, host.id);
  assert.ok(room.timer);
  now += 5_001;
  gm.cleanup();
  assert.equal(gm.rooms.has(room.id), false);
  assert.equal(room.timer, null);
  gm.stop();
});

test('multiple rooms keep independent players, scores and rounds', () => {
  const { gm, io } = setup();
  const a = gm.createRoom({ name: 'A', playlistId: 'rap_us' });
  const b = gm.createRoom({ name: 'B', playlistId: 'pop_2000' });
  join(gm, io, a.id, 'a-host', 'A Host');
  join(gm, io, b.id, 'b-host', 'B Host');

  gm.startGame(a.id, 'a-host');
  assert.equal(a.status, 'COUNTDOWN');
  assert.equal(b.status, 'LOBBY');
  a.players.get('a-host').score = 500;
  assert.equal(b.players.get('b-host').score, 0);

  gm.clearRoomTimers(a);
  gm.startPlayingRound(a);
  gm.handleGuess(b.id, 'a-host', 'anything');
  assert.equal(b.status, 'LOBBY');
  assert.equal(a.players.get('a-host').score, 500);
  gm.stop();
});

test('only the host can start or advance, and cross-room guesses do nothing', () => {
  const { gm, io } = setup();
  const room = gm.createRoom({ name: 'Auth', playlistId: 'rap_us' });
  join(gm, io, room.id, 'host', 'Host');
  join(gm, io, room.id, 'friend', 'Friend');
  assert.ok(gm.startGame(room.id, 'friend').error);
  gm.startGame(room.id, 'host');
  gm.clearRoomTimers(room);
  gm.startPlayingRound(room);
  const scoreBefore = room.players.get('friend').score;
  gm.handleGuess('emo-alt-room', 'friend', 'anything');
  assert.equal(room.players.get('friend').score, scoreBefore);
  gm.passRound(room.id, 'friend');
  gm.nextRound(room.id, 'friend');
  assert.equal(room.status, 'PLAYING');
  gm.passRound(room.id, 'host');
  gm.nextRound(room.id, 'friend');
  assert.equal(room.status, 'REVEALING');
  gm.nextRound(room.id, 'host');
  assert.equal(room.status, 'PLAYING');
  gm.stop();
});

test('a scoreable answer can only be counted once per round', () => {
  const { gm, io } = setup();
  const room = gm.createRoom({ name: 'Score', playlistId: 'rap_us' });
  join(gm, io, room.id, 'host', 'Host');
  gm.startGame(room.id, 'host');
  gm.clearRoomTimers(room);
  gm.startPlayingRound(room);
  const track = room.trackList[0];
  gm.handleGuess(room.id, 'host', track.artist);
  const afterArtist = room.players.get('host').score;
  gm.handleGuess(room.id, 'host', track.artist);
  gm.handleGuess(room.id, 'host', track.artist.toUpperCase());
  assert.equal(room.players.get('host').score, afterArtist);
  gm.handleGuess(room.id, 'host', track.title);
  const afterBoth = room.players.get('host').score;
  assert.ok(afterBoth > afterArtist);
  assert.equal(room.players.get('host').currentRound.bothBonusGiven, true);
  gm.handleGuess(room.id, 'host', `${track.artist} - ${track.title}`);
  assert.equal(room.players.get('host').score, afterBoth);
  gm.stop();
});

test('clients never receive the answer key before the reveal', () => {
  const { gm, io } = setup();
  const room = gm.createRoom({ name: 'Secrets', playlistId: 'rap_us' });
  join(gm, io, room.id, 'host', 'Host');
  join(gm, io, room.id, 'late', 'Late');
  gm.startGame(room.id, 'host');
  gm.clearRoomTimers(room);
  gm.startPlayingRound(room);

  const started = lastEvent(io, 'round_started', room.id).data;
  const track = room.trackList[0];
  assert.equal(started.title, undefined);
  assert.equal(started.artist, undefined);
  assert.equal(started.track, undefined);
  assert.equal(started.trackList, undefined);
  assert.equal(started.previewUrl, track.previewUrl);

  const state = gm.serializeRoomState(room, 'late');
  const serialized = JSON.stringify(state);
  assert.equal(serialized.includes(track.title), false);
  assert.equal(serialized.includes(track.artist), false);
  assert.equal(serialized.includes('previewUrl'), false);
  assert.equal(serialized.includes('playerToken'), false);

  const late = createSocket(io, 'later');
  gm.joinRoom(room.id, late, { nickname: 'Later' });
  const lateStart = lastReceived(late, 'round_started');
  assert.equal(lateStart.title, undefined);
  assert.equal(lateStart.artist, undefined);
  assert.equal(lateStart.myState.foundArtist, false);

  gm.passRound(room.id, 'host');
  gm.passRound(room.id, 'late');
  gm.passRound(room.id, 'later');
  assert.equal(room.status, 'REVEALING');
  const reveal = lastEvent(io, 'round_ended', room.id).data;
  assert.equal(reveal.track.title, track.title);
  assert.equal(reveal.track.artist, track.artist);
  gm.stop();
});

test('imported playlist snapshots are reused by the existing engine', () => {
  const { gm, io, registry } = setup();
  const imported = registry.createImported({ name: 'Custom', tracks: makePlayableTracks(12), ownerKey: 'guest' });
  const room = gm.createRoom({ name: 'Custom room', playlistId: imported.id, importedOwnerKey: 'guest' });
  join(gm, io, room.id, 'host', 'Host');
  assert.equal(room.playlistName, 'Custom');
  assert.ok(room.trackList.length <= 10);
  assert.ok(room.trackList.every(track => track.previewUrl.startsWith('https://audio-ssl.itunes.apple.com/')));
  gm.startGame(room.id, 'host');
  assert.equal(room.trackList.length, 10);
  gm.stop();
});
