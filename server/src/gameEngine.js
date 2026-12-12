/**
 * Multiplayer Blindtest Game Engine
 *
 * One authoritative engine for every room. Built-in and imported playlists are
 * supplied by the PlaylistRegistry, so rounds, scoring, streaks, timers and
 * chat behave identically regardless of where the track list came from.
 *
 * Rooms are in memory on purpose. The deployment is a single long-running Node
 * process; see README for restart and multi-instance behaviour.
 */

import { randomBytes } from 'node:crypto';
import { PlaylistRegistry } from './playlistRegistry.js';
import { evaluateSubmission } from './fuzzyMatch.js';
import { preparePlaylistTracks } from './import/prepareRoom.js';
import {
  AUDIO_PREVIEW_SECONDS,
  DEFAULT_ROOM_SETTINGS,
  SettingsError,
  defaultSettingsForPlaylist,
  normalizeRoomSettings
} from './roomSettings.js';
import {
  createPlayerId,
  createPlayerToken,
  sanitizeAvatar,
  sanitizeDisplayText,
  uniqueNickname,
  validateNickname
} from './identity.js';

// Phase durations in seconds
export const COUNTDOWN_DURATION = 2;
export const ROUND_DURATION = AUDIO_PREVIEW_SECONDS;
export const REVEAL_DURATION = 4;
export const TRACKS_PER_GAME = DEFAULT_ROOM_SETTINGS.rounds;
export const HELP_TIMER_SECONDS = DEFAULT_ROOM_SETTINGS.helpTimerSeconds;

const ROOM_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_ROOM_IDS = new Set(['rap-us-room', 'pop-2000-room', 'emo-alt-room']);
const TOMBSTONE_TTL_MS = 15 * 60 * 1000;

function envInt(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export const DEFAULT_CONFIG = Object.freeze({
  reconnectGraceMs: envInt('RECONNECT_GRACE_MS', 60_000),
  emptyRoomTtlMs: envInt('EMPTY_ROOM_TTL_MS', 10 * 60_000),
  roomTtlMs: envInt('ROOM_TTL_MS', 6 * 60 * 60_000),
  cleanupIntervalMs: envInt('ROOM_CLEANUP_INTERVAL_MS', 30_000),
  maxRooms: envInt('MAX_ROOMS', 300),
  maxPlayersPerRoom: envInt('MAX_PLAYERS_PER_ROOM', 16)
});

export class GameError extends Error {
  constructor(message, code = 'game_error', details = {}) {
    super(message);
    this.name = 'GameError';
    this.code = code;
    this.details = details;
  }
}

function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function randomFromAlphabet(length) {
  const bytes = randomBytes(length);
  let result = '';
  for (let i = 0; i < length; i++) result += ROOM_ID_ALPHABET[bytes[i] % ROOM_ID_ALPHABET.length];
  return result;
}

function createLastChanceCue(track) {
  const artist = String(track.artist || '').trim();
  const title = String(track.title || '').trim();
  return {
    artistInitial: artist.charAt(0).toUpperCase() || '?',
    titleWords: title ? title.split(/\s+/).length : 0,
    year: track.year || null
  };
}

function nowTime() {
  return Date.now();
}

export class GameManager {
  constructor(io, {
    playlistRegistry = new PlaylistRegistry(),
    now = nowTime,
    reconnectGraceMs = DEFAULT_CONFIG.reconnectGraceMs,
    emptyRoomTtlMs = DEFAULT_CONFIG.emptyRoomTtlMs,
    roomTtlMs = DEFAULT_CONFIG.roomTtlMs,
    cleanupIntervalMs = DEFAULT_CONFIG.cleanupIntervalMs,
    maxRooms = DEFAULT_CONFIG.maxRooms,
    maxPlayersPerRoom = DEFAULT_CONFIG.maxPlayersPerRoom,
    allowImplicitRooms = false,
    autoCleanup = true
  } = {}) {
    this.io = io;
    this.now = now;
    this.registry = playlistRegistry;
    this.reconnectGraceMs = reconnectGraceMs;
    this.emptyRoomTtlMs = emptyRoomTtlMs;
    this.roomTtlMs = roomTtlMs;
    this.maxRooms = maxRooms;
    this.maxPlayersPerRoom = maxPlayersPerRoom;
    this.allowImplicitRooms = allowImplicitRooms;
    this.rooms = new Map(); // roomId -> Room
    this.codeToRoomId = new Map();
    this.expiredRooms = new Map(); // roomId -> public tombstone summary
    this.playlistHistories = new Map(); // playlistId -> Array<Set<trackId>>
    this.playlistPlayed = new Map(); // playlistId -> Set<trackId> for the current cycle
    this.initDefaultRooms();
    this.cleanupTimer = null;
    if (autoCleanup) {
      this.cleanupTimer = setInterval(() => this.cleanup(), cleanupIntervalMs);
      this.cleanupTimer?.unref?.();
    }
  }

  initDefaultRooms() {
    this.createRoom({
      id: 'rap-us-room',
      code: 'RAPUS',
      name: 'RAP US Classics & Current',
      playlistId: 'rap_us',
      isDefault: true,
      isPublic: true
    });
    this.createRoom({
      id: 'pop-2000-room',
      code: 'POP2K',
      name: 'POP 2000-2010 Hits',
      playlistId: 'pop_2000',
      isDefault: true,
      isPublic: true
    });
    this.createRoom({
      id: 'emo-alt-room',
      code: 'EMOALT',
      name: 'EMO & ALT Old to New',
      playlistId: 'emo_alt',
      isDefault: true,
      isPublic: true
    });
  }

  touch(room) {
    room.lastActivityAt = this.now();
  }

  getExcludedTrackIds(playlistId) {
    return this.getPlayedTrackIds(playlistId);
  }

  getPlayedTrackIds(playlistId) {
    return new Set(this.playlistPlayed.get(playlistId) || []);
  }

  resetPlaylistRotation(playlistId) {
    this.playlistHistories.delete(playlistId);
    this.playlistPlayed.delete(playlistId);
  }

  getPlaylistTracks(playlistId) {
    return this.registry.getPlaylist(playlistId)?.tracks || [];
  }

  getCatalogTrackCount(playlistId) {
    return this.registry.getCatalogTrackCount(playlistId);
  }

  getAvailableTracksCount(playlistId) {
    const tracks = this.getPlaylistTracks(playlistId);
    const excluded = this.getExcludedTrackIds(playlistId);
    return tracks.filter(track => !excluded.has(track.id)).length;
  }

  recordTracksInHistory(playlistId, tracks) {
    let history = this.playlistHistories.get(playlistId);
    if (!history) {
      history = [];
      this.playlistHistories.set(playlistId, history);
    }
    history.push(new Set(tracks.map(track => track.id)));
    if (history.length > 2) history.shift();
    let played = this.playlistPlayed.get(playlistId);
    if (!played) {
      played = new Set();
      this.playlistPlayed.set(playlistId, played);
    }
    for (const track of tracks) played.add(track.id);
  }

  selectTracksForGame(playlistId, count = TRACKS_PER_GAME, { shuffle: shouldShuffle = true, recordHistory = true } = {}) {
    const allTracks = this.getPlaylistTracks(playlistId);
    if (allTracks.length === 0) return [];

    const excluded = this.getExcludedTrackIds(playlistId);
    let available = allTracks.filter(track => !excluded.has(track.id));

    // Start a fresh cycle only once every known track has been played. A
    // partially exhausted large playlist never repeats just to fill a round.
    if (available.length === 0 && excluded.size > 0) {
      this.resetPlaylistRotation(playlistId);
      available = [...allTracks];
    }

    const ordered = shouldShuffle ? shuffle(available) : available;
    const selected = ordered.slice(0, Math.min(count, ordered.length));
    if (recordHistory) this.recordTracksInHistory(playlistId, selected);
    return selected;
  }

  resolveRoom(roomIdOrCode) {
    if (typeof roomIdOrCode !== 'string') return null;
    const value = roomIdOrCode.trim();
    if (!value) return null;
    if (this.rooms.has(value)) return this.rooms.get(value);
    const byCode = this.codeToRoomId.get(value.toUpperCase());
    return byCode ? this.rooms.get(byCode) || null : null;
  }

  getRoomInfo(roomIdOrCode) {
    const room = this.resolveRoom(roomIdOrCode);
    if (!room) {
      const tombstone = this.expiredRooms.get(String(roomIdOrCode || '').trim());
      if (tombstone) return { ...tombstone, canJoin: false, isFull: false };
      return null;
    }
    const host = room.hostId ? room.players.get(room.hostId) : null;
    const playerCount = room.players.size;
    const hasStarted = ['COUNTDOWN', 'PREPARING', 'PLAYING', 'REVEALING'].includes(room.status);
    const isFull = playerCount >= room.settings.maxPlayers;
    const canJoin = !isFull && (!hasStarted || room.settings.allowLateJoin);
    return {
      id: room.id,
      code: room.code,
      name: room.name,
      playlistId: room.playlistId,
      playlistName: room.playlistName,
      playlistArtworkUrl: room.playlistArtworkUrl,
      status: room.status,
      playerCount,
      connectedPlayers: [...room.players.values()].filter(player => player.connected).length,
      maxPlayers: room.settings.maxPlayers,
      maxPlayersAllowed: this.maxPlayersPerRoom,
      settings: room.settings,
      isFull,
      canJoin,
      lateJoinAllowed: room.settings.allowLateJoin,
      hasStarted,
      totalRounds: room.settings.rounds,
      isDefault: room.isDefault,
      hostNickname: host?.nickname || null,
      players: [...room.players.values()].map(player => ({
        nickname: player.nickname,
        avatar: player.avatar,
        isHost: player.socketId === room.hostId,
        connected: player.connected
      }))
    };
  }

  getPublicRooms() {
    const list = [];
    for (const room of this.rooms.values()) {
      if (!room.isPublic) continue;
      const totalCatalog = this.getCatalogTrackCount(room.playlistId);
      list.push({
        id: room.id,
        code: room.code,
        name: room.name,
        playlistId: room.playlistId,
        playlistName: room.playlistName,
        playlistArtworkUrl: room.playlistArtworkUrl,
        playerCount: room.players.size,
        connectedPlayers: [...room.players.values()].filter(player => player.connected).length,
        status: room.status,
        currentRound: room.currentTrackIndex + 1,
        totalRounds: room.settings.rounds,
        totalCatalogTracks: totalCatalog,
        availableTracks: this.getAvailableTracksCount(room.playlistId),
        isDefault: room.isDefault,
        maxPlayers: room.settings.maxPlayers,
        settings: room.settings
      });
    }
    return list;
  }

  generateRoomIdentity() {
    let id;
    do {
      id = randomFromAlphabet(10);
    } while (this.rooms.has(id) || this.expiredRooms.has(id));

    let code;
    do {
      code = randomFromAlphabet(6);
    } while (this.codeToRoomId.has(code));

    return { id, code };
  }

  validateSettings(input, { trackCount, currentPlayers = 0, previous = null } = {}) {
    try {
      return normalizeRoomSettings(input, {
        trackCount,
        maxPlayers: this.maxPlayersPerRoom,
        currentPlayers,
        previous
      });
    } catch (error) {
      if (error instanceof SettingsError) throw new GameError(error.message, error.code, error.details);
      throw error;
    }
  }

  createRoom({
    id,
    code,
    name,
    playlistId = 'rap_us',
    isDefault = false,
    isPublic = isDefault,
    creatorSocketId = null,
    importedOwnerKey = null,
    settings = null
  }) {
    if (this.rooms.size >= this.maxRooms) {
      throw new GameError('The server has reached its room limit. Try again in a few minutes.', 'room_limit');
    }
    const playlist = this.registry.getPlaylist(playlistId);
    if (!playlist || !playlist.tracks?.length) {
      throw new GameError('That playlist is no longer available. Choose another one.', 'playlist_unavailable');
    }

    const identity = id ? { id, code: code || this.generateRoomIdentity().code } : this.generateRoomIdentity();
    if (this.rooms.has(identity.id)) {
      throw new GameError('That room already exists.', 'room_exists');
    }
    let roomCode = (identity.code || '').toUpperCase();
    if (this.codeToRoomId.has(roomCode)) roomCode = this.generateRoomIdentity().code;

    const roomSettings = isDefault
      ? defaultSettingsForPlaylist(playlist.tracks.length, { maxPlayers: this.maxPlayersPerRoom })
      : this.validateSettings(settings, { trackCount: this.getCatalogTrackCount(playlistId) });
    const selectedTracks = this.selectTracksForGame(playlistId, roomSettings.rounds, {
      shuffle: roomSettings.shuffle,
      recordHistory: !this.registry.isImported(playlistId)
    });
    const room = {
      id: identity.id,
      code: roomCode,
      name: sanitizeDisplayText(name, 40) || playlist.name,
      playlistId,
      playlistName: playlist.name,
      playlistArtworkUrl: playlist.artworkUrl || playlist.tracks.find(track => track.artworkUrl)?.artworkUrl || null,
      isDefault,
      isPublic,
      importedOwnerKey,
      settings: roomSettings,
      hostId: creatorSocketId,
      status: 'LOBBY', // LOBBY | COUNTDOWN | PLAYING | REVEALING | ENDED | EXPIRED
      trackList: selectedTracks,
      currentTrackIndex: 0,
      roundStartTime: 0,
      timer: null,
      countdownValue: COUNTDOWN_DURATION,
      roundTimeRemaining: roomSettings.roundDuration,
      revealRemaining: 0,
      revealData: null,
      preparation: null,
      players: new Map(), // current socketId -> Player
      history: [],
      createdAt: this.now(),
      lastActivityAt: this.now(),
      emptySince: null,
      gameNumber: 0
    };

    this.rooms.set(room.id, room);
    this.codeToRoomId.set(room.code, room.id);
    return room;
  }

  updateRoomSettings(roomId, socketId, input) {
    const room = this.rooms.get(roomId);
    if (!room) throw new GameError('Room not found.', 'room_not_found');
    if (room.hostId !== socketId || !room.players.has(socketId)) {
      throw new GameError('Only the host can change game settings.', 'host_only');
    }
    if (room.isDefault) {
      throw new GameError('Public rooms use the standard rules and cannot be changed.', 'public_room_locked');
    }
    if (!['LOBBY', 'ENDED'].includes(room.status)) {
      throw new GameError('Settings are locked while a game is running.', 'settings_locked');
    }
    const trackCount = this.getCatalogTrackCount(room.playlistId);
    const next = this.validateSettings(input, {
      trackCount,
      currentPlayers: room.players.size,
      previous: room.settings
    });
    room.settings = next;
    room.roundTimeRemaining = next.roundDuration;
    this.touch(room);
    this.broadcastRoomUpdate(room);
    this.broadcastRoomsList();
    return next;
  }

  resetRoomSettings(roomId, socketId) {
    const room = this.rooms.get(roomId);
    if (!room) throw new GameError('Room not found.', 'room_not_found');
    if (room.hostId !== socketId || !room.players.has(socketId)) {
      throw new GameError('Only the host can change game settings.', 'host_only');
    }
    if (room.isDefault) {
      throw new GameError('Public rooms use the standard rules and cannot be changed.', 'public_room_locked');
    }
    if (!['LOBBY', 'ENDED'].includes(room.status)) {
      throw new GameError('Settings are locked while a game is running.', 'settings_locked');
    }
    return this.updateRoomSettings(roomId, socketId, defaultSettingsForPlaylist(
      this.getCatalogTrackCount(room.playlistId),
      { maxPlayers: this.maxPlayersPerRoom }
    ));
  }

  findPlayerByToken(room, token) {
    if (typeof token !== 'string' || token.length < 20) return null;
    for (const player of room.players.values()) {
      if (player.token === token) return player;
    }
    return null;
  }

  makePlayer({ socket, nickname, avatar, room }) {
    return {
      id: createPlayerId(),
      token: createPlayerToken(),
      socketId: socket.id,
      nickname: uniqueNickname(room, nickname),
      avatar: sanitizeAvatar(avatar),
      score: 0,
      streak: 0,
      streakWeakened: false,
      isHost: room.players.size === 0,
      connected: true,
      joinedAt: this.now(),
      lastSeenAt: this.now(),
      lastGuessAt: 0,
      lastChatAt: 0,
      disconnectTimer: null,
      currentRound: {
        foundArtist: false,
        foundTitle: false,
        roundScore: 0,
        answeredAt: null,
        passed: false
      }
    };
  }

  attachSocket(room, player, socket) {
    const oldSocketId = player.socketId;
    const oldSocket = oldSocketId && this.io?.sockets?.sockets?.get?.(oldSocketId);
    if (oldSocket && oldSocket.id !== socket.id) {
      oldSocket.emit?.('session_replaced', { message: 'This player opened the room in another tab.' });
      oldSocket.leave?.(room.id);
      delete oldSocket.roomId;
    }

    if (player.disconnectTimer) {
      clearTimeout(player.disconnectTimer);
      player.disconnectTimer = null;
    }
    if (oldSocketId && oldSocketId !== socket.id) room.players.delete(oldSocketId);

    player.socketId = socket.id;
    player.connected = true;
    player.lastSeenAt = this.now();
    room.players.set(socket.id, player);

    if (room.hostId === oldSocketId || (!room.hostId && player.isHost)) {
      room.hostId = socket.id;
    }
    if (room.players.size > 0) room.emptySince = null;

    socket.join?.(room.id);
    socket.roomId = room.id;
    socket.playerId = player.id;
    socket.playerToken = player.token;
    return oldSocketId;
  }

  issueSession(socket, room, player) {
    socket.emit('session_issued', {
      roomId: room.id,
      playerId: player.id,
      playerToken: player.token
    });
  }

  joinRoom(roomIdOrCode, socket, { nickname, avatar, playerToken } = {}) {
    let room = this.resolveRoom(roomIdOrCode);
    if (!room) {
      if (!this.allowImplicitRooms) {
        throw new GameError('This room has closed. Ask the host for a new invitation link.', 'room_not_found');
      }
      room = this.createRoom({
        id: typeof roomIdOrCode === 'string' ? roomIdOrCode : undefined,
        name: `Room ${roomIdOrCode}`,
        creatorSocketId: socket.id
      });
    }
    if (!room || room.status === 'EXPIRED') {
      throw new GameError('This room has expired. Ask the host for a new invitation link.', 'room_expired');
    }

    if (socket.roomId && socket.roomId !== room.id) this.leaveRoom(socket);
    if (room.players.has(socket.id)) {
      socket.emit('room_joined', this.serializeRoomState(room, socket.id));
      this.syncPhase(room, socket);
      return room;
    }

    const existing = this.findPlayerByToken(room, playerToken);
    if (existing) {
      this.attachSocket(room, existing, socket);
      this.touch(room);
      socket.emit('room_joined', { ...this.serializeRoomState(room, socket.id), resumed: true });
      this.syncPhase(room, socket);
      this.broadcastRoomUpdate(room);
      this.broadcastRoomsList();
      return room;
    }

    if (room.players.size >= room.settings.maxPlayers) {
      throw new GameError('This room is full. Ask the host to make space or start a new room.', 'room_full');
    }
    const hasStarted = ['COUNTDOWN', 'PREPARING', 'PLAYING', 'REVEALING'].includes(room.status);
    if (hasStarted && !room.settings.allowLateJoin) {
      throw new GameError('The host disabled late joining, and this game has already started.', 'late_join_disabled');
    }

    const validation = validateNickname(nickname);
    if (!validation.ok) throw new GameError(validation.error, validation.code);

    const player = this.makePlayer({ socket, nickname: validation.nickname, avatar, room });
    room.players.set(socket.id, player);
    room.hostId = room.hostId || socket.id;
    player.isHost = room.hostId === socket.id;
    room.emptySince = null;

    socket.join?.(room.id);
    socket.roomId = room.id;
    socket.playerId = player.id;
    socket.playerToken = player.token;

    this.touch(room);
    this.issueSession(socket, room, player);
    socket.emit('room_joined', this.serializeRoomState(room, socket.id));
    this.syncPhase(room, socket);

    this.io.to(room.id).emit('chat_message', this.systemMessage('join', `${player.nickname} joined the room.`));
    this.broadcastRoomUpdate(room);
    this.broadcastRoomsList();
    return room;
  }

  joinByCode(code, socket, payload = {}) {
    const roomId = this.codeToRoomId.get(String(code || '').trim().toUpperCase());
    if (!roomId) throw new GameError('No room matches that code. Check it and try again.', 'room_not_found');
    return this.joinRoom(roomId, socket, payload);
  }

  /**
   * Re-attaches a browser to an existing seat. Unlike joinRoom this never
   * creates a fresh seat, so a stale/expired token cannot silently reset a
   * player's score or impersonate a new player.
   */
  resumeRoom(roomIdOrCode, socket, playerToken) {
    const room = this.resolveRoom(roomIdOrCode);
    if (!room) throw new GameError('This room is no longer open.', 'room_not_found');
    const player = this.findPlayerByToken(room, playerToken);
    if (!player) throw new GameError('Your seat in this room has expired. Join again to keep playing.', 'session_invalid');
    if (socket.roomId && socket.roomId !== room.id) this.leaveRoom(socket);
    this.attachSocket(room, player, socket);
    this.touch(room);
    socket.emit('room_joined', { ...this.serializeRoomState(room, socket.id), resumed: true });
    this.syncPhase(room, socket);
    this.broadcastRoomUpdate(room);
    this.broadcastRoomsList();
    return room;
  }

  systemMessage(systemType, text, extra = {}) {
    return {
      id: `sys-${systemType}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'system',
      systemType,
      text,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      ...extra
    };
  }

  leaveRoom(socket) {
    const roomId = socket.roomId;
    if (!roomId) return;
    const room = this.rooms.get(roomId);
    const player = room?.players.get(socket.id);
    socket.leave?.(roomId);
    delete socket.roomId;
    delete socket.playerId;
    delete socket.playerToken;
    if (!room || !player) return;

    this.removePlayer(room, player, { announce: true, reason: 'leave' });
  }

  handleDisconnect(socket) {
    const roomId = socket.roomId;
    if (!roomId) return;
    const room = this.rooms.get(roomId);
    const player = room?.players.get(socket.id);
    delete socket.roomId;
    delete socket.playerId;
    delete socket.playerToken;
    if (!room || !player) return;

    player.connected = false;
    player.lastSeenAt = this.now();
    this.touch(room);
    if (player.disconnectTimer) clearTimeout(player.disconnectTimer);
    player.disconnectTimer = setTimeout(() => {
      player.disconnectTimer = null;
      if (!player.connected && room.players.get(player.socketId) === player) {
        this.removePlayer(room, player, { announce: true, reason: 'disconnect' });
      }
    }, this.reconnectGraceMs);
    player.disconnectTimer?.unref?.();

    if (![...room.players.values()].some(candidate => candidate.connected)) {
      room.emptySince = this.now();
    }
    this.checkAllPlayersFinished(room);
    this.broadcastRoomUpdate(room);
    this.broadcastRoomsList();
  }

  removePlayer(room, player, { announce = true, reason = 'leave' } = {}) {
    if (player.disconnectTimer) {
      clearTimeout(player.disconnectTimer);
      player.disconnectTimer = null;
    }
    room.players.delete(player.socketId);
    this.touch(room);

    if (announce && reason === 'leave') {
      this.io.to(room.id).emit('chat_message', this.systemMessage('leave', `${player.nickname} left the room.`));
    }

    if (room.players.size === 0) {
      if (room.isDefault) {
        this.resetRoom(room);
      } else {
        this.deleteRoom(room, 'empty');
      }
    } else {
      if (room.hostId === player.socketId || !room.players.has(room.hostId)) {
        this.transferHost(room);
      }
      if (room.status === 'PLAYING') this.checkAllPlayersFinished(room);
      this.broadcastRoomUpdate(room);
    }
    this.broadcastRoomsList();
  }

  transferHost(room) {
    const candidates = [...room.players.values()];
    const nextHost = candidates.find(player => player.connected) || candidates[0];
    if (!nextHost) {
      room.hostId = null;
      return null;
    }
    room.hostId = nextHost.socketId;
    for (const player of room.players.values()) player.isHost = player === nextHost;
    this.io.to(room.id).emit('chat_message', this.systemMessage('host', `${nextHost.nickname} is now the host.`));
    return nextHost;
  }

  async prepareAndStartGame(roomId, socketId, { resolver, batchDelayMs } = {}) {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found' };
    if (!room.players.has(socketId) || room.hostId !== socketId) {
      return { error: 'Only the host can start the game.' };
    }
    if (!['LOBBY', 'ENDED'].includes(room.status)) {
      return { error: 'Game is already in progress.' };
    }
    if (room.players.size === 0) return { error: 'Wait for at least one player.' };
    if (room.players.size > room.settings.maxPlayers) {
      return { error: 'There are more players than the configured limit. Raise the player limit first.' };
    }

    const playlist = this.registry.getPlaylist(room.playlistId);
    if (!playlist || !playlist.tracks) return { error: 'This playlist is no longer available.' };
    if (this.registry.isImported(room.playlistId)) {
      const played = this.getPlayedTrackIds(room.playlistId);
      const unresolved = this.registry.getUnresolvedCandidates(room.playlistId, { limit: 1 });
      if (unresolved.length === 0 && playlist.tracks.length > 0 && playlist.tracks.every(track => played.has(track.id))) {
        this.resetPlaylistRotation(room.playlistId);
      }
    }
    const excluded = this.getExcludedTrackIds(room.playlistId);
    const available = this.registry.isImported(room.playlistId)
      ? this.registry.availableResolvedCount(room.playlistId, excluded)
      : playlist.tracks.filter(track => !excluded.has(track.id)).length;
    if (available >= room.settings.rounds || !this.registry.isImported(room.playlistId)) {
      return this.startGame(roomId, socketId);
    }
    if (!resolver) return { error: 'Preview preparation is unavailable.' };

    const originalStatus = room.status;
    room.status = 'PREPARING';
    room.preparation = {
      target: room.settings.rounds,
      resolved: available,
      checked: 0,
      total: 0
    };
    this.touch(room);
    this.io.to(room.id).emit('game_preparing', room.preparation);
    this.broadcastRoomUpdate(room);

    try {
      const result = await preparePlaylistTracks(this.registry, room.playlistId, {
        needed: room.settings.rounds,
        excludeKeys: excluded,
        resolver,
        batchDelayMs,
        onProgress: progress => {
          room.preparation = {
            target: room.settings.rounds,
            resolved: progress.resolved ?? available,
            checked: progress.processed ?? 0,
            total: progress.total ?? 0,
            phase: progress.phase || 'previews'
          };
          this.io.to(room.id).emit('game_preparing', room.preparation);
          this.broadcastRoomUpdate(room);
        }
      });
      if (result.available < room.settings.rounds) {
        const providerDown = (result.providerErrors?.length || 0) > 0;
        throw new GameError(
          providerDown
            ? `The preview providers are unavailable right now. Only ${result.available} of ${room.settings.rounds} tracks are ready — try again in a few minutes.`
            : `Only ${result.available} playable previews are available for ${room.settings.rounds} rounds. Lower the round count or try again later.`,
          providerDown ? 'preview_provider_unavailable' : 'insufficient_playable_tracks',
          { available: result.available, minimum: room.settings.rounds, providers: result.providerErrors }
        );
      }
    } catch (error) {
      room.status = originalStatus;
      room.preparation = null;
      this.broadcastRoomUpdate(room);
      if (error instanceof GameError) throw error;
      throw new GameError(
        error.message || 'The songs for this game could not be prepared.',
        error.code || 'preview_unavailable',
        error.details || {}
      );
    }

    room.status = originalStatus;
    room.preparation = null;
    const result = this.startGame(roomId, socketId);
    if (result.error) {
      room.status = originalStatus;
      this.broadcastRoomUpdate(room);
      throw new GameError(result.error, 'game_start_failed');
    }
    return result;
  }

  startGame(roomId, socketId) {
    const room = this.rooms.get(roomId);
    if (!room) return { error: 'Room not found' };
    if (!room.players.has(socketId) || room.hostId !== socketId) {
      return { error: 'Only the host can start the game.' };
    }
    if (!['LOBBY', 'ENDED'].includes(room.status)) {
      return { error: 'Game is already in progress.' };
    }
    if (room.players.size === 0) return { error: 'Wait for at least one player.' };

    const playlistTracks = this.getPlaylistTracks(room.playlistId);
    if (playlistTracks.length === 0) return { error: 'This playlist has no playable tracks.' };
    if (playlistTracks.length < room.settings.rounds) {
      return { error: `This playlist now has only ${playlistTracks.length} tracks. Lower the round count or choose another playlist.` };
    }
    if (room.players.size > room.settings.maxPlayers) {
      return { error: 'There are more players than the configured limit. Raise the player limit first.' };
    }

    room.currentTrackIndex = 0;
    room.history = [];
    room.gameNumber++;
    room.trackList = this.selectTracksForGame(room.playlistId, room.settings.rounds, { shuffle: room.settings.shuffle });
    if (room.trackList.length === 0) return { error: 'This playlist has no playable tracks.' };

    for (const player of room.players.values()) {
      player.score = 0;
      player.streak = 0;
      player.streakWeakened = false;
      player.currentRound = { foundArtist: false, foundTitle: false, roundScore: 0, answeredAt: null, passed: false };
    }

    this.touch(room);
    this.startCountdown(room);
    this.broadcastRoomsList();
    return { success: true };
  }

  startCountdown(room) {
    this.clearRoomTimers(room);
    room.status = 'COUNTDOWN';
    room.countdownValue = COUNTDOWN_DURATION;

    for (const player of room.players.values()) {
      player.currentRound = { foundArtist: false, foundTitle: false, roundScore: 0, answeredAt: null, passed: false };
    }

    this.io.to(room.id).emit('countdown_started', {
      countdown: COUNTDOWN_DURATION,
      currentRound: room.currentTrackIndex + 1,
      totalRounds: room.trackList.length,
      roomState: this.serializeRoomState(room)
    });

    this.startPhaseTimer(room, () => {
      room.countdownValue--;
      if (room.countdownValue > 0) {
        this.io.to(room.id).emit('countdown_tick', { countdown: room.countdownValue });
      } else {
        this.startPlayingRound(room);
      }
    });
  }

  startPlayingRound(room) {
    this.clearRoomTimers(room);
    const track = room.trackList[room.currentTrackIndex];
    if (!track) {
      this.endGame(room);
      return;
    }

    room.status = 'PLAYING';
    for (const player of room.players.values()) {
      player.currentRound = { foundArtist: false, foundTitle: false, roundScore: 0, answeredAt: null, passed: false };
    }
    room.roundStartTime = this.now();
    room.roundTimeRemaining = room.settings.roundDuration;
    this.touch(room);

    // Never send artist/title before the reveal phase.
    this.io.to(room.id).emit('round_started', {
      roundIndex: room.currentTrackIndex + 1,
      totalRounds: room.trackList.length,
      previewUrl: track.previewUrl,
      artworkUrl: track.artworkUrl,
      duration: room.settings.roundDuration,
      remaining: room.settings.roundDuration,
      helpTimerSeconds: room.settings.helpTimerSeconds,
      hintsEnabled: room.settings.hintsEnabled,
      startedAt: room.roundStartTime,
      playlistName: room.playlistName,
      roomCode: room.code
    });
    this.broadcastRoomUpdate(room);
    this.broadcastRoomsList();

    this.startPhaseTimer(room, () => {
      room.roundTimeRemaining--;
      this.io.to(room.id).emit('timer_tick', { remaining: room.roundTimeRemaining });

      if (room.settings.hintsEnabled && room.roundTimeRemaining === room.settings.helpTimerSeconds) {
        this.io.to(room.id).emit('last_chance_cue', createLastChanceCue(track));
      }
      if (room.roundTimeRemaining <= 0) this.endRound(room, 'timeout');
    });
  }

  handleGuess(roomId, socketId, guessText) {
    const room = this.rooms.get(roomId);
    if (!room || room.status !== 'PLAYING') return;
    const player = room.players.get(socketId);
    if (!player || !player.connected) return;
    if (typeof guessText !== 'string') return;

    const now = this.now();
    // Provider-level rate limiting lives in the socket gateway. The engine only
    // needs to reject duplicate scoreable submissions through the round flags.
    player.lastGuessAt = now;

    const track = room.trackList[room.currentTrackIndex];
    if (!track) return;
    if (player.currentRound.passed || (player.currentRound.foundArtist && player.currentRound.foundTitle)) return;

    const evalResult = evaluateSubmission(guessText, track, {
      artist: player.currentRound.foundArtist,
      title: player.currentRound.foundTitle
    });

    if (!evalResult.matched) {
      this.io.to(socketId).emit('guess_feedback', {
        correct: false,
        message: 'Not quite, keep trying!'
      });
      return;
    }

    const elapsedSec = Math.min(room.settings.roundDuration, (now - room.roundStartTime) / 1000);
    const remainingSec = Math.max(0, room.settings.roundDuration - elapsedSec);
    let pointsAwarded = 0;
    const unlockedTypes = [];

    if (evalResult.foundArtist && !player.currentRound.foundArtist) {
      player.currentRound.foundArtist = true;
      pointsAwarded += Math.round(300 + remainingSec * 15);
      unlockedTypes.push('artist');
    }
    if (evalResult.foundTitle && !player.currentRound.foundTitle) {
      player.currentRound.foundTitle = true;
      pointsAwarded += Math.round(400 + remainingSec * 20);
      unlockedTypes.push('title');
    }

    const bothComplete = player.currentRound.foundArtist && player.currentRound.foundTitle;
    if (bothComplete && !player.currentRound.bothBonusGiven) {
      player.currentRound.bothBonusGiven = true;
      pointsAwarded += 250;
    }

    player.score += pointsAwarded;
    player.currentRound.roundScore += pointsAwarded;
    player.currentRound.answeredAt = now;
    this.touch(room);

    this.io.to(socketId).emit('guess_feedback', {
      correct: true,
      foundArtist: player.currentRound.foundArtist,
      foundTitle: player.currentRound.foundTitle,
      bothComplete,
      pointsAwarded,
      unlockedTypes,
      totalScore: player.score,
      message: bothComplete
        ? `Perfect! Found both (+${pointsAwarded} pts)`
        : `${unlockedTypes.join(' & ')} found! (+${pointsAwarded} pts)`
    });

    const solveType = bothComplete && evalResult.foundBoth
      ? 'both'
      : (unlockedTypes.includes('artist') ? 'artist' : 'title');
    const solveLabel = solveType === 'both'
      ? 'both Artist & Title'
      : (solveType === 'artist' ? 'the Artist' : 'the Title');

    this.io.to(room.id).emit('chat_message', this.systemMessage('solve', `${player.nickname} found ${solveLabel}!`, {
      playerId: player.id,
      nickname: player.nickname,
      avatar: player.avatar,
      solveType
    }));
    this.io.to(room.id).emit('player_solved', {
      playerId: player.id,
      nickname: player.nickname,
      avatar: player.avatar,
      solveType,
      bothComplete,
      leaderboard: this.getLeaderboard(room)
    });
    this.io.to(room.id).emit('leaderboard_update', { leaderboard: this.getLeaderboard(room) });
    this.checkAllPlayersFinished(room);
  }

  handlePlayerChat(roomId, socketId, messageText) {
    const room = this.rooms.get(roomId);
    if (!room) return;
    const player = room.players.get(socketId);
    if (!player || !player.connected) return;
    const now = this.now();
    if (now - (player.lastChatAt || 0) < 750) return;
    const text = sanitizeDisplayText(String(messageText || ''), 120);
    if (!text) return;
    player.lastChatAt = now;
    this.touch(room);

    this.io.to(room.id).emit('chat_message', {
      id: 'msg-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
      type: 'user',
      playerId: player.id,
      nickname: player.nickname,
      avatar: player.avatar,
      text,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    });
  }

  checkAllPlayersFinished(room) {
    if (room.status !== 'PLAYING' || room.players.size === 0) return;
    const activePlayers = [...room.players.values()].filter(player => player.connected);
    if (activePlayers.length === 0) return;

    const allFinished = activePlayers.every(player =>
      player.currentRound.passed || (player.currentRound.foundArtist && player.currentRound.foundTitle)
    );
    if (allFinished) {
      this.clearRoomTimers(room);
      this.endRound(room, 'all_found');
    }
  }

  endRound(room, reason = 'timeout') {
    if (room.status !== 'PLAYING') return;
    this.clearRoomTimers(room);
    room.status = 'REVEALING';
    const track = room.trackList[room.currentTrackIndex];

    for (const player of room.players.values()) {
      const foundArtist = player.currentRound.foundArtist;
      const foundTitle = player.currentRound.foundTitle;
      if (foundArtist && foundTitle) {
        player.streak = (player.streak || 0) + 1;
        player.streakWeakened = false;
        if (player.streak >= 2) {
          this.io.to(room.id).emit('chat_message', this.systemMessage('streak', `${player.nickname} is on a ${player.streak}x streak!`, {
            nickname: player.nickname,
            streak: player.streak
          }));
        }
      } else if (foundArtist || foundTitle) {
        if (player.streakWeakened) {
          player.streak = 0;
          player.streakWeakened = false;
        } else if (player.streak > 0) {
          player.streakWeakened = true;
        } else {
          player.streak = 0;
          player.streakWeakened = false;
        }
      } else {
        player.streak = 0;
        player.streakWeakened = false;
      }
    }

    const revealData = {
      roundIndex: room.currentTrackIndex + 1,
      totalRounds: room.trackList.length,
      track: {
        id: track.id,
        title: track.title,
        artist: track.artist,
        artworkUrl: track.artworkUrl,
        year: track.year
      },
      reason,
      leaderboard: this.getLeaderboard(room),
      duration: REVEAL_DURATION
    };

    room.history.push({
      round: room.currentTrackIndex + 1,
      track: { title: track.title, artist: track.artist, artworkUrl: track.artworkUrl }
    });
    room.revealData = revealData;
    room.revealRemaining = REVEAL_DURATION;
    this.touch(room);
    this.io.to(room.id).emit('round_ended', revealData);
    this.broadcastRoomsList();

    let revealRemaining = REVEAL_DURATION;
    this.startPhaseTimer(room, () => {
      revealRemaining--;
      room.revealRemaining = revealRemaining;
      this.io.to(room.id).emit('reveal_tick', { remaining: revealRemaining });
      if (revealRemaining <= 0) {
        if (room.currentTrackIndex + 1 < room.trackList.length) {
          room.currentTrackIndex++;
          this.startPlayingRound(room);
        } else {
          this.endGame(room);
        }
      }
    });
  }

  endGame(room) {
    this.clearRoomTimers(room);
    room.status = 'ENDED';
    room.endedAt = this.now();
    this.touch(room);
    this.io.to(room.id).emit('game_ended', {
      leaderboard: this.getLeaderboard(room),
      totalRounds: room.trackList.length,
      history: room.history
    });
    this.broadcastRoomsList();
  }

  passRound(roomId, socketId) {
    const room = this.rooms.get(roomId);
    const player = room?.players.get(socketId);
    if (!player || room.status !== 'PLAYING') return;
    player.currentRound.passed = true;
    this.touch(room);
    this.broadcastRoomUpdate(room);
    this.checkAllPlayersFinished(room);
  }

  nextRound(roomId, socketId) {
    const room = this.rooms.get(roomId);
    if (!room || room.hostId !== socketId || room.status !== 'REVEALING') return;
    if (room.currentTrackIndex + 1 < room.trackList.length) {
      room.currentTrackIndex++;
      this.startPlayingRound(room);
    } else {
      this.endGame(room);
    }
  }

  syncPhase(room, socket) {
    if (room.status === 'PREPARING') {
      socket.emit('game_preparing', room.preparation || { target: room.settings.rounds, resolved: 0, checked: 0, total: 0 });
    } else if (room.status === 'COUNTDOWN') {
      socket.emit('countdown_started', {
        countdown: room.countdownValue,
        currentRound: room.currentTrackIndex + 1,
        totalRounds: room.trackList.length,
        roomState: this.serializeRoomState(room, socket.id)
      });
    } else if (room.status === 'PLAYING') {
      const track = room.trackList[room.currentTrackIndex];
      if (!track) return;
      socket.emit('round_started', {
        roundIndex: room.currentTrackIndex + 1,
        totalRounds: room.trackList.length,
        previewUrl: track.previewUrl,
        artworkUrl: track.artworkUrl,
        duration: room.settings.roundDuration,
        remaining: room.roundTimeRemaining,
        helpTimerSeconds: room.settings.helpTimerSeconds,
        hintsEnabled: room.settings.hintsEnabled,
        startedAt: room.roundStartTime,
        playlistName: room.playlistName,
        roomCode: room.code,
        cue: room.settings.hintsEnabled && room.roundTimeRemaining <= room.settings.helpTimerSeconds
          ? createLastChanceCue(track)
          : null,
        syncId: `${room.id}-${room.currentTrackIndex}-${this.now()}`,
        myState: this.serializeRoomState(room, socket.id).myState
      });
    } else if (room.status === 'REVEALING') {
      socket.emit('round_ended', {
        ...room.revealData,
        duration: room.revealRemaining,
        leaderboard: this.getLeaderboard(room)
      });
    } else if (room.status === 'ENDED') {
      socket.emit('game_ended', {
        leaderboard: this.getLeaderboard(room),
        totalRounds: room.trackList.length,
        history: room.history
      });
    }
  }

  resetRoom(room) {
    this.clearRoomTimers(room);
    room.status = 'LOBBY';
    room.currentTrackIndex = 0;
    room.hostId = null;
    room.trackList = this.selectTracksForGame(room.playlistId, room.settings.rounds, { shuffle: room.settings.shuffle });
    room.history = [];
    room.revealData = null;
    room.revealRemaining = 0;
    room.emptySince = null;
    room.roundTimeRemaining = room.settings.roundDuration;
    for (const player of room.players.values()) {
      player.score = 0;
      player.streak = 0;
      player.streakWeakened = false;
      player.currentRound = { foundArtist: false, foundTitle: false, roundScore: 0, answeredAt: null, passed: false };
    }
    this.broadcastRoomUpdate(room);
  }

  getLeaderboard(room) {
    return Array.from(room.players.values())
      .map(player => ({
        id: player.id,
        nickname: player.nickname,
        avatar: player.avatar,
        score: player.score,
        streak: player.streak || 0,
        streakWeakened: player.streakWeakened || false,
        isHost: player.socketId === room.hostId,
        connected: player.connected,
        foundArtist: player.currentRound.foundArtist,
        foundTitle: player.currentRound.foundTitle,
        roundScore: player.currentRound.roundScore,
        passed: !!player.currentRound.passed
      }))
      .sort((a, b) => b.score - a.score);
  }

  serializeRoomState(room, requestSocketId = null) {
    const myPlayer = requestSocketId ? room.players.get(requestSocketId) : null;
    const host = room.hostId ? room.players.get(room.hostId) : null;
    return {
      id: room.id,
      code: room.code,
      name: room.name,
      playlistId: room.playlistId,
      playlistName: room.playlistName,
      playlistArtworkUrl: room.playlistArtworkUrl,
      status: room.status,
      hostId: room.hostId,
      hostPlayerId: host?.id || null,
      hostNickname: host?.nickname || null,
      isHost: room.hostId === requestSocketId,
      isDefault: room.isDefault,
      isPublic: room.isPublic,
      settings: room.settings,
      maxPlayers: room.settings.maxPlayers,
      maxPlayersAllowed: this.maxPlayersPerRoom,
      currentTrackIndex: room.currentTrackIndex,
      totalTracks: room.settings.rounds,
      totalCatalogTracks: this.getCatalogTrackCount(room.playlistId),
      availableTracks: this.getAvailableTracksCount(room.playlistId),
      countdownValue: room.countdownValue,
      roundTimeRemaining: room.roundTimeRemaining,
      preparation: room.preparation,
      players: Array.from(room.players.values()).map(player => ({
        id: player.id,
        nickname: player.nickname,
        avatar: player.avatar,
        score: player.score,
        streak: player.streak || 0,
        streakWeakened: player.streakWeakened || false,
        isHost: player.socketId === room.hostId,
        connected: player.connected,
        foundArtist: player.currentRound.foundArtist,
        foundTitle: player.currentRound.foundTitle
      })),
      leaderboard: this.getLeaderboard(room),
      myPlayerId: myPlayer?.id || null,
      myState: myPlayer ? {
        foundArtist: myPlayer.currentRound.foundArtist,
        foundTitle: myPlayer.currentRound.foundTitle,
        score: myPlayer.score,
        streak: myPlayer.streak || 0,
        streakWeakened: myPlayer.streakWeakened || false,
        roundScore: myPlayer.currentRound.roundScore,
        passed: !!myPlayer.currentRound.passed
      } : null,
      createdAt: room.createdAt
    };
  }

  startPhaseTimer(room, tick) {
    const phase = room.status;
    const run = () => {
      room.timer = null;
      tick();
      if (room.status === phase) room.timer = setTimeout(run, 1000);
      room.timer?.unref?.();
    };
    room.timer = setTimeout(run, 1000);
    room.timer?.unref?.();
  }

  clearRoomTimers(room) {
    if (room.timer) {
      clearTimeout(room.timer);
      room.timer = null;
    }
  }

  broadcastRoomUpdate(room) {
    for (const socketId of room.players.keys()) {
      this.io.to(socketId).emit('room_update', this.serializeRoomState(room, socketId));
    }
  }

  broadcastRoomsList() {
    this.io.emit('rooms_list', this.getPublicRooms());
  }

  deleteRoom(room, reason = 'deleted') {
    this.clearRoomTimers(room);
    for (const player of room.players.values()) {
      if (player.disconnectTimer) clearTimeout(player.disconnectTimer);
      const socket = this.io?.sockets?.sockets?.get?.(player.socketId);
      socket?.leave?.(room.id);
    }
    this.rooms.delete(room.id);
    this.codeToRoomId.delete(room.code);
    if (!this.isPlaylistInUse(room.playlistId)) {
      this.playlistHistories.delete(room.playlistId);
      this.playlistPlayed.delete(room.playlistId);
    }
    this.broadcastRoomsList();
  }

  expireRoom(room, reason = 'expired') {
    if (!this.rooms.has(room.id)) return;
    const tombstone = {
      id: room.id,
      code: room.code,
      name: room.name,
      playlistName: room.playlistName,
      status: 'EXPIRED',
      reason,
      expiredAt: this.now(),
      playerCount: 0,
      maxPlayers: room.settings.maxPlayers,
      isDefault: room.isDefault
    };
    this.io.to(room.id).emit('room_closed', {
      roomId: room.id,
      reason,
      message: reason === 'inactive'
        ? 'This room was closed after a period of inactivity.'
        : 'This room has expired. Ask the host for a new invitation link.'
    });
    this.deleteRoom(room, reason);
    this.expiredRooms.set(tombstone.id, tombstone);
  }

  isPlaylistInUse(playlistId) {
    for (const room of this.rooms.values()) {
      if (room.playlistId === playlistId) return true;
    }
    return false;
  }

  cleanup() {
    const now = this.now();
    this.registry.cleanup();

    for (const room of [...this.rooms.values()]) {
      if (room.isDefault) continue;
      const hasConnected = [...room.players.values()].some(player => player.connected);
      const emptySince = room.emptySince ?? (hasConnected ? null : room.lastActivityAt);
      if (!hasConnected && emptySince && now - emptySince >= this.emptyRoomTtlMs) {
        this.expireRoom(room, 'inactive');
      } else if (now - room.lastActivityAt >= this.roomTtlMs) {
        this.expireRoom(room, 'expired');
      }
    }

    for (const [id, tombstone] of this.expiredRooms.entries()) {
      if (now - tombstone.expiredAt > TOMBSTONE_TTL_MS) this.expiredRooms.delete(id);
    }
  }

  stop() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    for (const room of this.rooms.values()) {
      this.clearRoomTimers(room);
      for (const player of room.players.values()) {
        if (player.disconnectTimer) clearTimeout(player.disconnectTimer);
      }
    }
  }
}
