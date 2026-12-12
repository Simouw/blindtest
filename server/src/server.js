import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import { GameManager, GameError } from './gameEngine.js';
import { PlaylistRegistry } from './playlistRegistry.js';
import { PLAYLISTS } from './data/playlists.js';
import { createPreviewRouter, createAppleProvider, createDeezerProvider } from './import/itunes.js';
import { createPreviewCache } from './import/previewCache.js';
import { buildImportedPlaylist } from './import/service.js';
import { ImportJobStore } from './import/jobs.js';
import { PlaylistImportError, MAX_IMPORT_ENTRIES, MAX_IMPORT_TRACKS, MIN_PLAYABLE_TRACKS } from './import/parsePlaylist.js';
import { clientAddress, clientKey, RateLimiter } from './rateLimiter.js';
import { sanitizeAvatar, sanitizeDisplayText, sanitizeRoomName, validateNickname } from './identity.js';
import { AUDIO_PREVIEW_SECONDS, DEFAULT_ROOM_SETTINGS, SETTINGS_LIMITS } from './roomSettings.js';
import { SPOTIFY_SCOPES, SpotifyError, SpotifyService } from './spotify.js';

function envInt(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function envList(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const values = raw.split(',').map(part => part.trim().toLowerCase()).filter(Boolean);
  return values.length > 0 ? values : fallback;
}

function providerWeights(providerIds) {
  const raw = process.env.PREVIEW_PROVIDER_WEIGHTS;
  if (!raw) return Object.fromEntries(providerIds.map(id => [id, 1]));
  const parts = raw.split(',').map(value => Math.max(0, Number(value) || 0));
  return Object.fromEntries(providerIds.map((id, index) => [id, parts[index] ?? 1]));
}

function requestedOrigin() {
  return process.env.CLIENT_ORIGIN || '*';
}

function publicTrackSummary(track) {
  return {
    id: track.id,
    artist: track.artist,
    title: track.title,
    album: track.album || '',
    year: track.year || '',
    artworkUrl: track.artworkUrl || null,
    isrc: track.isrc || ''
  };
}

function importErrorResponse(error) {
  if (error instanceof PlaylistImportError) {
    const details = error.details || {};
    if (error.code === 'provider_rate_limited') {
      return {
        status: 429,
        body: {
          error: error.message,
          code: error.code,
          ...(Number.isFinite(details.retryAfterMs) ? { retryAfterMs: details.retryAfterMs } : {}),
          ...(details.summary ? { summary: details.summary } : {})
        }
      };
    }
    if (error.code === 'provider_forbidden') {
      return {
        status: 503,
        body: {
          error: error.message,
          code: error.code,
          retryAfterMs: Number.isFinite(details.retryAfterMs) ? details.retryAfterMs : 120_000,
          ...(details.summary ? { summary: details.summary } : {}),
          ...(details.providers ? { providers: details.providers } : {})
        }
      };
    }
    if (['provider_unavailable', 'provider_unreachable', 'provider_invalid_response', 'provider_timeout', 'provider_refused'].includes(error.code)) {
      return { status: 502, body: { error: error.message, code: error.code, ...(details.summary ? { summary: details.summary } : {}) } };
    }
    return {
      status: ['empty_import', 'too_many_tracks', 'insufficient_tracks', 'invalid_tracks'].includes(error.code) ? 400 : 422,
      body: {
        error: error.message,
        code: error.code,
        ...details
      }
    };
  }
  if (error?.name === 'AbortError') {
    return { status: 504, body: { error: 'The preview service timed out. Try again.', code: 'provider_timeout' } };
  }
  return { status: 500, body: { error: 'The playlist could not be imported.', code: 'import_failed' } };
}

/**
 * Builds the Express + Socket.io application without starting it. Tests use
 * this factory to inject a deterministic preview resolver and ephemeral port.
 */
export function createBlindtestServer({
  fetchImpl = globalThis.fetch,
  previewResolver,
  gameManagerOptions = {},
  playlistRegistry,
  spotifyService,
  country = process.env.ITUNES_COUNTRY || 'US',
  importBatchSize = envInt('IMPORT_BATCH_SIZE', 3),
  previewRandom = Math.random,
  logger = console
} = {}) {
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: requestedOrigin(),
      methods: ['GET', 'POST']
    },
    maxHttpBufferSize: 1e6
  });

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'microphone=(), camera=(), geolocation=()');
    next();
  });
  app.use(cors({
    origin: requestedOrigin(),
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
    maxAge: 86400
  }));
  app.use(express.json({ limit: '10mb' }));

  const registry = playlistRegistry || new PlaylistRegistry();
  const gameManager = new GameManager(io, { ...gameManagerOptions, playlistRegistry: registry });

  const providerIds = envList('PREVIEW_PROVIDERS', ['apple', 'deezer']);
  const previewCacheLimit = Math.max(100, envInt('PREVIEW_CACHE_LIMIT', 5000));
  const sharedPreviewCache = createPreviewCache({
    path: process.env.PREVIEW_CACHE_PATH || null,
    limit: previewCacheLimit,
    positiveTtlMs: Math.max(60_000, envInt('PREVIEW_CACHE_TTL_MS', 7 * 24 * 60 * 60 * 1000)),
    logger
  });

  function buildPreviewProviders() {
    const providers = [];
    if (providerIds.includes('apple')) {
      providers.push(createAppleProvider({ fetchImpl, country }));
    }
    if (providerIds.includes('deezer')) {
      providers.push(createDeezerProvider({
        fetchImpl,
        appId: process.env.DEEZER_APP_ID || ''
      }));
    }
    return providers;
  }

  // An injected resolver keeps the tests (and any embedding host) fully in
  // control; the router is only built for the real server.
  const router = previewResolver ? null : (() => {
    const providers = buildPreviewProviders();
    if (providers.length === 0) providers.push(createAppleProvider({ fetchImpl, country }));
    return createPreviewRouter({
      providers,
      weights: providerWeights(providerIds),
      country,
      localLookup: (artist, title) => registry.findBuiltInPreview(artist, title),
      fallbackOnMiss: process.env.PREVIEW_FALLBACK_ON_MISS !== 'false',
      cooldownMs: envInt('PROVIDER_COOLDOWN_MS', 60_000),
      maxCooldownMs: envInt('PROVIDER_MAX_COOLDOWN_MS', 600_000),
      maxInFlight: Math.max(1, envInt('PREVIEW_GLOBAL_CONCURRENCY', 6)),
      cache: sharedPreviewCache,
      random: previewRandom,
      logger: logger
    });
  })();
  const resolver = previewResolver || (track => router.resolve(track));
  const providerStatus = () => (router ? router.status() : []);
  const spotify = spotifyService || new SpotifyService({ fetchImpl });
  const maxImportTracks = Math.max(MIN_PLAYABLE_TRACKS, Math.min(200, envInt('MAX_IMPORT_TRACKS', MAX_IMPORT_TRACKS)));
  const maxImportChecks = Math.max(maxImportTracks, Math.min(1000, envInt('MAX_IMPORT_CHECKS', 180)));
  const maxImportEntries = Math.max(100, Math.min(20000, envInt('MAX_IMPORT_ENTRIES', MAX_IMPORT_ENTRIES)));
  const importJobs = new ImportJobStore();

  async function performImport(body, onProgress = () => {}) {
    const built = await buildImportedPlaylist({
      name: body.name,
      description: body.description,
      text: body.text,
      tracks: body.tracks,
      resolver,
      batchSize: importBatchSize,
      maxPlayableTracks: maxImportTracks,
      maxChecks: maxImportChecks,
      maxEntries: maxImportEntries,
      targetPlayableTracks: body.tracksNeeded,
      onProgress
    });
    const playlist = registry.createImported({
      name: body.name || 'Imported playlist',
      description: body.description || '',
      tracks: built.tracks,
      sourceTracks: built.sourceTracks,
      ownerKey: typeof body.guestId === 'string' ? body.guestId.slice(0, 80) : null
    });
    return {
      playlist: {
        id: playlist.id,
        name: playlist.name,
        summary: built.summary,
        tracks: playlist.tracks.map(publicTrackSummary)
      },
      summary: built.summary,
      unavailable: built.unavailable
    };
  }

  const importLimiter = new RateLimiter({ limit: envInt('IMPORT_RATE_LIMIT', 12), windowMs: 60 * 60 * 1000 });
  const createLimiter = new RateLimiter({ limit: envInt('CREATE_ROOM_RATE_LIMIT', 15), windowMs: 10 * 60 * 1000 });
  const joinLimiter = new RateLimiter({ limit: envInt('JOIN_RATE_LIMIT', 60), windowMs: 60 * 1000 });
  const guessLimiter = new RateLimiter({ limit: envInt('GUESS_RATE_LIMIT', 80), windowMs: 10 * 1000 });
  const chatLimiter = new RateLimiter({ limit: envInt('CHAT_RATE_LIMIT', 15), windowMs: 10 * 1000 });
  const codeLimiter = new RateLimiter({ limit: envInt('CODE_RATE_LIMIT', 30), windowMs: 60 * 1000 });
  const settingsLimiter = new RateLimiter({ limit: envInt('SETTINGS_RATE_LIMIT', 40), windowMs: 10 * 1000 });
  const spotifyLimiter = new RateLimiter({ limit: envInt('SPOTIFY_RATE_LIMIT', 90), windowMs: 60 * 1000 });

  const sweeper = setInterval(() => {
    importLimiter.cleanup();
    createLimiter.cleanup();
    joinLimiter.cleanup();
    guessLimiter.cleanup();
    chatLimiter.cleanup();
    codeLimiter.cleanup();
    settingsLimiter.cleanup();
    spotifyLimiter.cleanup();
    importJobs.cleanup();
    spotify.cleanup();
  }, 5 * 60 * 1000);
  sweeper?.unref?.();

  app.get('/api/health', (req, res) => {
    res.json({
      status: 'ok',
      time: new Date().toISOString(),
      rooms: gameManager.rooms.size,
      previewProviders: providerStatus()
    });
  });

  app.get('/api/features', (req, res) => {
    res.json({
      guestIdentity: true,
      temporaryRooms: true,
      customTrackLists: true,
      spotifyImport: spotify.configured,
      spotifyScopes: SPOTIFY_SCOPES,
      spotifyConfigurationMissing: spotify.missingConfiguration,
      minPlayableTracks: MIN_PLAYABLE_TRACKS,
      maxImportTracks,
      maxImportChecks,
      maxImportEntries,
      audioPreviewSeconds: AUDIO_PREVIEW_SECONDS,
      previewProviders: providerStatus(),
      roomSettings: {
        defaults: DEFAULT_ROOM_SETTINGS,
        limits: SETTINGS_LIMITS
      }
    });
  });

  app.get('/api/playlists', (req, res) => {
    const summary = Object.values(PLAYLISTS).map(playlist => ({
      id: playlist.id,
      name: playlist.name,
      description: playlist.description,
      badge: playlist.badge,
      tracksCount: playlist.tracks.length
    }));
    res.json(summary);
  });

  app.get('/api/rooms', (req, res) => {
    res.json(gameManager.getPublicRooms());
  });

  app.get('/api/rooms/:id', (req, res) => {
    const info = gameManager.getRoomInfo(req.params.id);
    if (!info) {
      return res.status(404).json({ error: 'This room does not exist or has been removed.', code: 'room_not_found' });
    }
    res.json(info);
  });

  app.post('/api/playlists/import', async (req, res) => {
    const ip = clientAddress(req);
    const limit = importLimiter.consume(ip);
    if (!limit.allowed) {
      res.setHeader('Retry-After', Math.ceil(limit.retryAfterMs / 1000));
      return res.status(429).json({ error: 'Too many imports. Wait a few minutes and try again.', code: 'rate_limited' });
    }

    const body = req.body || {};
    if (typeof body.text === 'string' && body.text.length > 8_000_000) {
      return res.status(413).json({
        error: `That track list is too large. The limit is ${maxImportEntries.toLocaleString()} entries or 8 MB of CSV text.`,
        code: 'payload_too_large'
      });
    }
    if (Array.isArray(body.tracks) && body.tracks.length > maxImportEntries) {
      return res.status(413).json({
        error: `That track list is too large. The limit is ${maxImportEntries.toLocaleString()} entries.`,
        code: 'payload_too_large'
      });
    }

    if (body.async === true) {
      const job = importJobs.create(ip);
      res.status(202).json({ jobId: job.id, status: 'running' });
      performImport(body, progress => importJobs.update(job, progress))
        .then(result => importJobs.complete(job, result))
        .catch(error => {
          const { status, body: errorBody } = importErrorResponse(error);
          if (status >= 500) logger.error('[Import] job failure:', error.message);
          importJobs.fail(job, { ...errorBody, status });
        });
      return;
    }

    try {
      res.json(await performImport(body));
    } catch (error) {
      const { status, body: errorBody } = importErrorResponse(error);
      if (status >= 500) logger.error('[Import] unexpected failure:', error.message);
      res.status(status).json(errorBody);
    }
  });

  app.get('/api/imports/:jobId', (req, res) => {
    const job = importJobs.get(req.params.jobId, clientAddress(req));
    res.setHeader('Cache-Control', 'no-store');
    if (!job) {
      return res.status(404).json({ error: 'That import job is no longer available.', code: 'job_not_found' });
    }
    res.json(job);
  });

  function spotifyErrorResponse(error, res) {
    if (error instanceof SpotifyError) {
      return res.status(error.status || 502).json({
        error: error.message,
        code: error.code,
        ...error.details
      });
    }
    const { status, body } = importErrorResponse(error);
    return res.status(status).json(body);
  }

  function requireSpotifySession(req, res) {
    const session = spotify.sessionFromHeader(req.headers.authorization);
    if (!session) {
      res.status(401).json({
        error: 'Connect Spotify to browse and import your playlists.',
        code: 'spotify_reconnect'
      });
      return null;
    }
    return session;
  }

  async function runSpotifyImport(session, body, onProgress = () => {}) {
    const playlistId = typeof body.playlistId === 'string' ? body.playlistId.trim() : '';
    if (!/^[A-Za-z0-9]{1,64}$/.test(playlistId)) {
      throw new SpotifyError('Choose a valid Spotify playlist.', 'spotify_playlist_invalid', 400);
    }
    const spotifyData = await spotify.getPlaylistTracks(session, playlistId, { onProgress });
    if (spotifyData.tracks.length === 0) {
      throw new PlaylistImportError('This Spotify playlist has no readable tracks.', 'insufficient_tracks', { spotify: { playlistId } });
    }
    const built = await buildImportedPlaylist({
      name: spotifyData.playlist.name,
      description: spotifyData.playlist.description,
      tracks: spotifyData.tracks,
      resolver,
      batchSize: importBatchSize,
      maxPlayableTracks: maxImportTracks,
      maxChecks: maxImportChecks,
      maxEntries: maxImportEntries,
      targetPlayableTracks: body.tracksNeeded,
      onProgress: progress => onProgress({ ...progress, phase: 'previews' })
    });
    const playlist = registry.createImported({
      name: spotifyData.playlist.name,
      description: spotifyData.playlist.description,
      artworkUrl: spotifyData.playlist.artworkUrl,
      source: 'spotify',
      ownerKey: typeof body.guestId === 'string' ? body.guestId.slice(0, 80) : null,
      tracks: built.tracks,
      sourceTracks: built.sourceTracks
    });
    return {
      playlist: {
        id: playlist.id,
        name: playlist.name,
        summary: built.summary,
        tracks: playlist.tracks.map(publicTrackSummary)
      },
      summary: built.summary,
      unavailable: built.unavailable,
      spotify: {
        playlistId: spotifyData.playlist.id,
        name: spotifyData.playlist.name,
        externalUrl: spotifyData.playlist.externalUrl,
        artworkUrl: spotifyData.playlist.artworkUrl,
        sourceTrackCount: spotifyData.total,
        fetchedTracks: spotifyData.fetched,
        truncated: spotifyData.truncated,
        skipped: spotifyData.skipped
      }
    };
  }

  app.get('/api/spotify/status', (req, res) => {
    const session = spotify.sessionFromHeader(req.headers.authorization);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...spotify.statusFor(session),
      redirectUri: spotify.redirectUri || null,
      requiredScopes: SPOTIFY_SCOPES,
      missingConfiguration: spotify.missingConfiguration
    });
  });

  app.get('/api/spotify/authorize', async (req, res) => {
    try {
      const origin = typeof req.query.origin === 'string' ? req.query.origin : '';
      const returnPath = typeof req.query.returnPath === 'string' ? req.query.returnPath : '/';
      const url = await spotify.startAuth({ origin, returnPath });
      res.redirect(url);
    } catch (error) {
      spotifyErrorResponse(error, res);
    }
  });

  app.get('/api/spotify/callback', async (req, res) => {
    try {
      const result = await spotify.handleCallback({
        code: typeof req.query.code === 'string' ? req.query.code : '',
        state: typeof req.query.state === 'string' ? req.query.state : '',
        error: typeof req.query.error === 'string' ? req.query.error : '',
        errorDescription: typeof req.query.error_description === 'string' ? req.query.error_description : ''
      });
      res.redirect(result.redirectUrl);
    } catch (error) {
      const origin = spotify.allowedOrigins[0];
      res.redirect(`${origin}/?spotify=error&reason=${encodeURIComponent(error.code || 'auth_failed')}`);
    }
  });

  app.post('/api/spotify/logout', (req, res) => {
    const session = requireSpotifySession(req, res);
    if (!session) return;
    spotify.disconnect(session);
    res.status(204).end();
  });

  app.get('/api/spotify/playlists', async (req, res) => {
    const session = requireSpotifySession(req, res);
    if (!session) return;
    if (!spotifyLimiter.consume(clientAddress(req)).allowed) {
      return res.status(429).json({ error: 'Too many Spotify requests. Wait a moment.', code: 'rate_limited' });
    }
    try {
      res.json(await spotify.listPlaylists(session, { query: typeof req.query.q === 'string' ? req.query.q.slice(0, 120) : '' }));
    } catch (error) {
      spotifyErrorResponse(error, res);
    }
  });

  app.post('/api/spotify/import', async (req, res) => {
    const session = requireSpotifySession(req, res);
    if (!session) return;
    const ip = clientAddress(req);
    const limit = importLimiter.consume(ip);
    if (!limit.allowed) {
      res.setHeader('Retry-After', Math.ceil(limit.retryAfterMs / 1000));
      return res.status(429).json({ error: 'Too many imports. Wait a few minutes and try again.', code: 'rate_limited' });
    }
    const body = req.body || {};

    if (body.async === true) {
      const job = importJobs.create(ip);
      res.status(202).json({ jobId: job.id, status: 'running' });
      runSpotifyImport(session, body, progress => importJobs.update(job, progress))
        .then(result => importJobs.complete(job, result))
        .catch(error => {
          const status = error instanceof SpotifyError ? error.status : error.status || 422;
          importJobs.fail(job, {
            error: error.message || 'The Spotify playlist could not be imported.',
            code: error.code || 'import_failed',
            ...(error.details || {}),
            status
          });
        });
      return;
    }

    try {
      res.json(await runSpotifyImport(session, body));
    } catch (error) {
      spotifyErrorResponse(error, res);
    }
  });

  function emitError(socket, error, fallback = 'Something went wrong. Try again.') {
    if (error instanceof GameError) {
      socket.emit('game_error', { message: error.message, code: error.code, ...error.details });
    } else {
      logger.error('[Socket] Unexpected error:', error);
      socket.emit('game_error', { message: fallback, code: 'unexpected_error' });
    }
  }

  function requireString(value, max = 200) {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
  }

  io.on('connection', socket => {
    logger.log(`[Connect] Player connected: ${socket.id}`);
    socket.emit('rooms_list', gameManager.getPublicRooms());

    socket.on('create_room', payload => {
      try {
        const data = payload || {};
        const ip = clientKey(socket);
        const limit = createLimiter.consume(ip);
        if (!limit.allowed) {
          return socket.emit('game_error', {
            message: 'You have created several rooms recently. Wait a moment or join an existing room.',
            code: 'rate_limited'
          });
        }

        const nicknameCheck = validateNickname(data.nickname);
        if (!nicknameCheck.ok) throw new GameError(nicknameCheck.error, nicknameCheck.code);

        const playlistId = requireString(data.playlistId, 80);
        const playlist = registry.getPlaylist(playlistId);
        if (!playlist) throw new GameError('Choose a playlist before creating a room.', 'playlist_required');
        if (registry.isImported(playlistId) && playlist.ownerKey && playlist.ownerKey !== requireString(data.guestId, 80)) {
          throw new GameError('That imported playlist belongs to another session. Import it again.', 'playlist_forbidden');
        }

        const name = sanitizeRoomName(data.name) || `${nicknameCheck.nickname}'s room`;
        const room = gameManager.createRoom({
          name,
          playlistId,
          creatorSocketId: socket.id,
          isDefault: false,
          isPublic: false,
          importedOwnerKey: playlist.ownerKey || null,
          settings: data.settings
        });
        if (socket.roomId) gameManager.leaveRoom(socket);
        try {
          gameManager.joinRoom(room.id, socket, {
            nickname: nicknameCheck.nickname,
            avatar: sanitizeAvatar(data.avatar)
          });
        } catch (error) {
          gameManager.deleteRoom(room, 'join_failed');
          throw error;
        }
        socket.emit('room_created', {
          roomId: room.id,
          code: room.code,
          invitePath: `/room/${room.id}`,
          playlistName: room.playlistName
        });
      } catch (error) {
        emitError(socket, error, 'The room could not be created.');
      }
    });

    socket.on('join_room', payload => {
      try {
        const data = payload || {};
        const ip = clientKey(socket);
        const joined = joinLimiter.consume(ip);
        if (!joined.allowed) {
          return socket.emit('game_error', {
            message: 'Too many join attempts. Wait a minute and try again.',
            code: 'rate_limited'
          });
        }
        const roomId = requireString(data.roomId, 80);
        const code = requireString(data.code, 12);
        if (!roomId && !code) throw new GameError('That invitation link is incomplete.', 'room_required');
        if (code) {
          const codeLimit = codeLimiter.consume(ip);
          if (!codeLimit.allowed) {
            return socket.emit('game_error', {
              message: 'Too many room-code attempts. Wait a minute and try again.',
              code: 'rate_limited'
            });
          }
          gameManager.joinByCode(code, socket, {
            nickname: data.nickname,
            avatar: sanitizeAvatar(data.avatar)
          });
        } else {
          gameManager.joinRoom(roomId, socket, {
            nickname: data.nickname,
            avatar: sanitizeAvatar(data.avatar)
          });
        }
      } catch (error) {
        emitError(socket, error, 'Unable to join the room.');
      }
    });

    socket.on('resume_room', payload => {
      try {
        const data = payload || {};
        const roomId = requireString(data.roomId, 80);
        const playerToken = requireString(data.playerToken, 128);
        if (!roomId || !playerToken) throw new GameError('Missing room session.', 'session_invalid');
        gameManager.resumeRoom(roomId, socket, playerToken);
      } catch (error) {
        if (error instanceof GameError) {
          socket.emit('resume_failed', { message: error.message, code: error.code });
        } else {
          logger.error('[Socket] Resume failed:', error);
          socket.emit('resume_failed', { message: 'Could not restore your seat.', code: 'unexpected_error' });
        }
      }
    });

    socket.on('leave_room', () => gameManager.leaveRoom(socket));

    socket.on('update_room_settings', payload => {
      try {
        if (!socket.roomId) throw new GameError('Join a room before changing settings.', 'room_required');
        if (!settingsLimiter.consume(socket.id).allowed) {
          return socket.emit('game_error', { message: 'Too many settings changes. Wait a moment.', code: 'rate_limited' });
        }
        const settings = gameManager.updateRoomSettings(socket.roomId, socket.id, payload?.settings || {});
        socket.emit('settings_updated', { settings });
      } catch (error) {
        emitError(socket, error, 'The settings could not be updated.');
      }
    });

    socket.on('reset_room_settings', () => {
      try {
        if (!socket.roomId) throw new GameError('Join a room before changing settings.', 'room_required');
        const settings = gameManager.resetRoomSettings(socket.roomId, socket.id);
        socket.emit('settings_updated', { settings });
      } catch (error) {
        emitError(socket, error, 'The settings could not be reset.');
      }
    });

    socket.on('start_game', async () => {
      if (!socket.roomId) return;
      try {
        const result = await gameManager.prepareAndStartGame(socket.roomId, socket.id, { resolver });
        if (result && result.error) socket.emit('game_error', { message: result.error });
      } catch (error) {
        emitError(socket, error, 'The songs for this game could not be prepared.');
      }
    });

    socket.on('submit_guess', payload => {
      const guess = payload?.guess;
      if (!socket.roomId || typeof guess !== 'string') return;
      if (!guessLimiter.consume(socket.id).allowed) return;
      gameManager.handleGuess(socket.roomId, socket.id, sanitizeDisplayText(guess, 200));
    });

    socket.on('send_chat_message', payload => {
      const text = payload?.text;
      if (!socket.roomId || typeof text !== 'string') return;
      if (!chatLimiter.consume(socket.id).allowed) return;
      gameManager.handlePlayerChat(socket.roomId, socket.id, text);
    });

    socket.on('pass_round', () => {
      if (socket.roomId) gameManager.passRound(socket.roomId, socket.id);
    });
    socket.on('next_round', () => {
      if (socket.roomId) gameManager.nextRound(socket.roomId, socket.id);
    });

    socket.on('disconnect', () => {
      logger.log(`[Disconnect] Player disconnected: ${socket.id}`);
      guessLimiter.clear(socket.id);
      chatLimiter.clear(socket.id);
      gameManager.handleDisconnect(socket);
    });
  });

  function start(port = process.env.PORT || 3001) {
    return new Promise(resolve => {
      httpServer.listen(port, () => resolve(httpServer.address()));
    });
  }

  async function close() {
    clearInterval(sweeper);
    gameManager.stop();
    await new Promise(resolve => io.close(resolve));
    if (httpServer.listening) {
      await new Promise(resolve => httpServer.close(resolve));
    }
  }

  return { app, httpServer, io, gameManager, registry, resolver, spotify, start, close };
}
