import test from 'node:test';
import assert from 'node:assert/strict';
import { io as ClientIO } from 'socket.io-client';
import { createBlindtestServer } from '../src/server.js';

const silentLogger = { log() {}, error() {} };

function once(socket, event, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(event, handler); reject(new Error(`Timed out waiting for ${event}`)); }, timeoutMs);
    const handler = data => { clearTimeout(timer); resolve(data); };
    socket.once(event, handler);
  });
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = ClientIO(url, { transports: ['websocket'], forceNew: true });
    const timer = setTimeout(() => reject(new Error('socket connect timeout')), 4000);
    socket.on('connect', () => { clearTimeout(timer); resolve(socket); });
    socket.on('connect_error', error => { clearTimeout(timer); reject(error); });
  });
}

function candidate(track) {
  if (track.title.includes('Missing')) return null;
  return {
    previewUrl: `https://audio-ssl.itunes.apple.com/preview/${encodeURIComponent(track.title)}.m4a`,
    artworkUrl: 'https://is1-ssl.mzstatic.com/image/100x100bb.jpg',
    album: 'Test album',
    year: '2004'
  };
}

test('HTTP and socket journey: import, private room, invite, late join, reconnect and expiry', async t => {
  const server = createBlindtestServer({
    previewResolver: async track => candidate(track),
    gameManagerOptions: { autoCleanup: false, reconnectGraceMs: 300 },
    logger: silentLogger
  });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.disconnect();
    await server.close();
  });

  const address = await server.start(0);
  const url = `http://127.0.0.1:${address.port}`;

  const features = await (await fetch(`${url}/api/features`)).json();
  assert.equal(features.spotifyImport, false);
  assert.equal(features.customTrackLists, true);
  assert.ok(features.spotifyConfigurationMissing.includes('SPOTIFY_CLIENT_ID'));

  const playlists = await (await fetch(`${url}/api/playlists`)).json();
  assert.equal(playlists.length, 3);

  const sixTracks = Array.from({ length: 6 }, (_, index) => ({ artist: `Artist ${index}`, title: `Good Song ${index}` }));
  const importResponse = await fetch(`${url}/api/playlists/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Imported mix', tracks: sixTracks, guestId: 'guest-http' })
  });
  assert.equal(importResponse.status, 200);
  const imported = await importResponse.json();
  assert.equal(imported.summary.discovered, 6);
  assert.equal(imported.summary.playable, 6);
  assert.equal(imported.playlist.summary.playable, 6);
  assert.equal(JSON.stringify(imported).includes('previewUrl'), false);
  assert.equal(imported.playlist.tracks[0].artworkUrl.includes('mzstatic.com'), true);

  const insufficientResponse = await fetch(`${url}/api/playlists/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tracks: [
      { artist: 'A', title: 'Missing 1' },
      { artist: 'B', title: 'Missing 2' },
      { artist: 'C', title: 'Missing 3' },
      { artist: 'D', title: 'Good 4' },
      { artist: 'E', title: 'Good 5' },
      { artist: 'F', title: 'Good 6' }
    ] })
  });
  assert.equal(insufficientResponse.status, 422);
  const insufficient = await insufficientResponse.json();
  assert.equal(insufficient.code, 'insufficient_playable_tracks');
  assert.equal(insufficient.summary.playable, 3);

  const host = await connect(url); clients.push(host);
  host.emit('create_room', {
    name: 'Imported room',
    playlistId: imported.playlist.id,
    nickname: 'Host',
    avatar: 'mic',
    guestId: 'guest-http'
  });
  const hostRoom = await once(host, 'room_joined');
  assert.equal(hostRoom.name, 'Imported room');
  assert.equal(hostRoom.playlistName, 'Imported mix');
  assert.equal(hostRoom.isHost, true);
  assert.match(hostRoom.code, /^[A-Z0-9]{6}$/);
  assert.equal(JSON.stringify(hostRoom).includes('playerToken'), false);

  const publicRooms = await (await fetch(`${url}/api/rooms`)).json();
  assert.equal(publicRooms.length, 3);
  assert.equal(publicRooms.some(room => room.name === 'Imported room'), false);

  const roomInfo = await (await fetch(`${url}/api/rooms/${hostRoom.id}`)).json();
  assert.equal(roomInfo.playerCount, 1);
  assert.equal(roomInfo.isFull, false);
  assert.equal(JSON.stringify(roomInfo).includes('playerToken'), false);
  assert.equal(JSON.stringify(roomInfo).includes('previewUrl'), false);

  const guest = await connect(url); clients.push(guest);
  guest.emit('join_room', { roomId: hostRoom.id, nickname: 'Guest', avatar: 'disc' });
  const guestRoom = await once(guest, 'room_joined');
  assert.equal(guestRoom.isHost, false);
  assert.equal(guestRoom.players.length, 2);

  const byCode = await connect(url); clients.push(byCode);
  byCode.emit('join_room', { code: hostRoom.code.toLowerCase(), nickname: 'Code Guest', avatar: 'zap' });
  const codeRoom = await once(byCode, 'room_joined');
  assert.equal(codeRoom.players.length, 3);

  const intruder = await connect(url); clients.push(intruder);
  intruder.emit('create_room', {
    name: 'Steal',
    playlistId: imported.playlist.id,
    nickname: 'Intruder',
    guestId: 'different-guest'
  });
  const forbidden = await once(intruder, 'game_error');
  assert.equal(forbidden.code, 'playlist_forbidden');

  host.emit('start_game');
  const countdown = await once(host, 'countdown_started');
  assert.equal(countdown.countdown, 2);
  const round = await once(guest, 'round_started', 5000);
  assert.equal(round.trackList, undefined);
  assert.equal(round.title, undefined);
  assert.equal(round.artist, undefined);
  assert.match(round.previewUrl, /^https:\/\/audio-ssl\.itunes\.apple\.com\//);

  // Temporary reconnection before the grace period preserves the same seat.
  const reconnectRoom = await connect(url); clients.push(reconnectRoom);
  reconnectRoom.emit('create_room', { name: 'Resume', playlistId: 'rap_us', nickname: 'Resumer' });
  const reconnectState = await once(reconnectRoom, 'room_joined');
  // session_issued may arrive before room_joined; read the seat from the store.
  const resumeToken = [...server.gameManager.rooms.get(reconnectState.id).players.values()][0].token;
  reconnectRoom.disconnect();
  const resumed = await connect(url); clients.push(resumed);
  resumed.emit('resume_room', { roomId: reconnectState.id, playerToken: resumeToken });
  const resumedState = await once(resumed, 'room_joined');
  assert.equal(resumedState.resumed, true);
  assert.equal(resumedState.myPlayerId, reconnectState.myPlayerId);

  // A stale token after the grace period is rejected.
  resumed.disconnect();
  await new Promise(resolve => setTimeout(resolve, 450));
  const stale = await connect(url); clients.push(stale);
  stale.emit('resume_room', { roomId: reconnectState.id, playerToken: resumeToken });
  const failed = await once(stale, 'resume_failed');
  assert.ok(['session_invalid', 'room_not_found'].includes(failed.code));

  // Host disconnect transfers ownership; the active room is not destroyed.
  host.disconnect();
  await new Promise(resolve => setTimeout(resolve, 450));
  const roomAfter = server.gameManager.rooms.get(hostRoom.id);
  assert.ok(roomAfter);
  assert.notEqual(roomAfter.hostId, host.id);
  assert.ok(roomAfter.players.size >= 1);

  server.gameManager.expireRoom(roomAfter, 'inactive');
  const expiredInfo = await (await fetch(`${url}/api/rooms/${hostRoom.id}`)).json();
  assert.equal(expiredInfo.status, 'EXPIRED');
  assert.equal(expiredInfo.canJoin, false);

  const missingInfo = await fetch(`${url}/api/rooms/NOPE123456`);
  assert.equal(missingInfo.status, 404);
});

test('per-IP import and room-creation limits stop abuse without affecting a normal first request', async t => {
  const previousImport = process.env.IMPORT_RATE_LIMIT;
  const previousCreate = process.env.CREATE_ROOM_RATE_LIMIT;
  process.env.IMPORT_RATE_LIMIT = '1';
  process.env.CREATE_ROOM_RATE_LIMIT = '1';
  t.after(() => {
    if (previousImport === undefined) delete process.env.IMPORT_RATE_LIMIT;
    else process.env.IMPORT_RATE_LIMIT = previousImport;
    if (previousCreate === undefined) delete process.env.CREATE_ROOM_RATE_LIMIT;
    else process.env.CREATE_ROOM_RATE_LIMIT = previousCreate;
  });

  const server = createBlindtestServer({
    previewResolver: async track => candidate(track),
    gameManagerOptions: { autoCleanup: false },
    logger: silentLogger
  });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.disconnect();
    await server.close();
  });
  const address = await server.start(0);
  const url = `http://127.0.0.1:${address.port}`;
  const tracks = Array.from({ length: 5 }, (_, index) => ({ artist: `Limit ${index}`, title: `Song ${index}` }));

  const first = await fetch(`${url}/api/playlists/import`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tracks })
  });
  assert.equal(first.status, 200);
  const second = await fetch(`${url}/api/playlists/import`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tracks })
  });
  assert.equal(second.status, 429);
  assert.equal((await second.json()).code, 'rate_limited');

  const socket = await connect(url); clients.push(socket);
  socket.emit('create_room', { name: 'First room', playlistId: 'rap_us', nickname: 'Host' });
  const joined = await once(socket, 'room_joined');
  assert.ok(joined.id);
  socket.emit('create_room', { name: 'Second room', playlistId: 'rap_us', nickname: 'Host' });
  const blocked = await once(socket, 'game_error');
  assert.equal(blocked.code, 'rate_limited');
});

test('async import jobs report progress and return a preview-free playlist', async t => {
  const server = createBlindtestServer({
    previewResolver: async track => {
      await new Promise(resolve => setTimeout(resolve, 2));
      return candidate(track);
    },
    gameManagerOptions: { autoCleanup: false },
    logger: silentLogger
  });
  t.after(async () => { await server.close(); });
  const address = await server.start(0);
  const url = `http://127.0.0.1:${address.port}`;
  const tracks = Array.from({ length: 20 }, (_, index) => ({ artist: `Job ${index}`, title: `Song ${index}` }));

  const start = await fetch(`${url}/api/playlists/import`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Async mix', tracks, async: true, guestId: 'job-guest' })
  });
  assert.equal(start.status, 202);
  const { jobId } = await start.json();
  assert.match(jobId, /^impjob_/);

  let job = null;
  for (let attempt = 0; attempt < 300; attempt++) {
    job = await (await fetch(`${url}/api/imports/${jobId}`)).json();
    if (job.status !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(job.status, 'done');
  assert.equal(job.result.summary.playable, 20);
  assert.equal(job.result.summary.checked, 20);
  assert.equal(JSON.stringify(job.result).includes('previewUrl'), false);
  assert.match(job.result.playlist.id, /^import_/);

  const missing = await fetch(`${url}/api/imports/does-not-exist`);
  assert.equal(missing.status, 404);
});

test('room settings update in real time and lock once the game starts', async t => {
  const server = createBlindtestServer({
    previewResolver: async track => candidate(track),
    gameManagerOptions: { autoCleanup: false },
    logger: silentLogger
  });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.disconnect();
    await server.close();
  });
  const address = await server.start(0);
  const url = `http://127.0.0.1:${address.port}`;

  const host = await connect(url); clients.push(host);
  host.emit('create_room', {
    name: 'Settings room', playlistId: 'rap_us', nickname: 'Host',
    settings: { rounds: 6, roundDuration: 20, helpTimerSeconds: 5, hintsEnabled: true, shuffle: true, allowLateJoin: false, maxPlayers: 4 }
  });
  const room = await once(host, 'room_joined');
  assert.equal(room.settings.rounds, 6);
  assert.equal(room.settings.roundDuration, 20);
  assert.equal(room.settings.allowLateJoin, false);

  const guest = await connect(url); clients.push(guest);
  guest.emit('join_room', { roomId: room.id, nickname: 'Guest' });
  await once(guest, 'room_joined');

  const updatePromise = once(guest, 'room_update');
  host.emit('update_room_settings', { settings: { rounds: 4, roundDuration: 15, helpTimerSeconds: 4, hintsEnabled: false, shuffle: false, allowLateJoin: true, maxPlayers: 4 } });
  const updatedState = await updatePromise;
  assert.equal(updatedState.settings.rounds, 4);
  assert.equal(updatedState.settings.hintsEnabled, false);
  assert.equal(updatedState.settings.allowLateJoin, true);

  guest.emit('update_room_settings', { settings: { rounds: 3 } });
  const denied = await once(guest, 'game_error');
  assert.equal(denied.code, 'host_only');

  host.emit('start_game');
  await once(host, 'countdown_started');
  host.emit('update_room_settings', { settings: { rounds: 3 } });
  const locked = await once(host, 'game_error');
  assert.equal(locked.code, 'settings_locked');
});
