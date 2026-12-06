/**
 * Spotify metadata-only integration.
 *
 * Spotify is used exclusively for playlist discovery and track metadata. Audio
 * always comes from the existing Apple preview pipeline. Provider tokens never
 * leave the server: the browser receives only an opaque, short-lived import
 * session id.
 *
 * The PKCE helpers and the retry/backoff shape are adapted from Exportify
 * (MIT). See THIRD_PARTY_NOTICES.md.
 */

import { createHash, randomBytes } from 'node:crypto';

const ACCOUNTS_URL = 'https://accounts.spotify.com';
const API_URL = 'https://api.spotify.com/v1';
const STATE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const DEFAULT_MAX_PLAYLISTS = 500;
const DEFAULT_MAX_TRACKS = 2000;
const MAX_RETRY_AFTER_MS = 10_000;
const DEFAULT_TIMEOUT_MS = 12_000;

export const SPOTIFY_SCOPES = [
  'playlist-read-private',
  'playlist-read-collaborative'
];

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'https://blindtest.c-mo.fr'
];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export class SpotifyError extends Error {
  constructor(message, code = 'spotify_error', status = 502, details = {}) {
    super(message);
    this.name = 'SpotifyError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function base64url(buffer) {
  return Buffer.from(buffer).toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

function codeVerifier() {
  return base64url(randomBytes(64));
}

async function codeChallenge(verifier) {
  return base64url(createHash('sha256').update(verifier).digest());
}

function originList(value, fallback) {
  const fromEnv = typeof value === 'string'
    ? value.split(',').map(item => item.trim()).filter(Boolean)
    : [];
  return [...new Set([...fallback, ...fromEnv])];
}

function safeRedirectTarget(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return '/';
  return path.slice(0, 300);
}

function isAllowedImageHost(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    return url.hostname.endsWith('.scdn.co') ||
      url.hostname === 'scdn.co' ||
      url.hostname.endsWith('.spotifycdn.com') ||
      url.hostname === 'spotifycdn.com';
  } catch {
    return false;
  }
}

export function normalizeSpotifyPlaylist(raw) {
  if (!raw || typeof raw.id !== 'string') return null;
  const image = Array.isArray(raw.images) && raw.images[0]?.url && isAllowedImageHost(raw.images[0].url)
    ? raw.images[0].url
    : null;
  return {
    id: raw.id,
    name: typeof raw.name === 'string' ? raw.name.slice(0, 200) : 'Spotify playlist',
    description: typeof raw.description === 'string' ? raw.description.slice(0, 500) : '',
    artworkUrl: image,
    trackCount: Number(raw.items?.total ?? raw.tracks?.total ?? 0),
    ownerName: typeof raw.owner?.display_name === 'string' ? raw.owner.display_name.slice(0, 120) : '',
    public: raw.public ?? null,
    collaborative: Boolean(raw.collaborative),
    externalUrl: typeof raw.external_urls?.spotify === 'string' ? raw.external_urls.spotify : null
  };
}

export function normalizeSpotifyTrack(entry) {
  const item = entry?.item ?? entry?.track ?? null;
  if (!item || item.type !== 'track' || item.is_local || entry?.is_local) return null;
  if (item.is_playable === false) return null;
  const title = typeof item.name === 'string' ? item.name.trim() : '';
  const artists = Array.isArray(item.artists)
    ? item.artists.map(artist => typeof artist?.name === 'string' ? artist.name.trim() : '').filter(Boolean)
    : [];
  if (!title || artists.length === 0) return null;
  const album = item.album || {};
  const yearMatch = typeof album.release_date === 'string' ? album.release_date.match(/\b(19|20)\d{2}\b/) : null;
  const artwork = Array.isArray(album.images) && album.images[0]?.url && isAllowedImageHost(album.images[0].url)
    ? album.images[0].url
    : null;
  return {
    artist: artists[0],
    artists,
    title,
    album: typeof album.name === 'string' ? album.name : '',
    year: yearMatch ? yearMatch[0] : '',
    artworkUrl: artwork,
    isrc: typeof item.external_ids?.isrc === 'string' ? item.external_ids.isrc : '',
    source: 'spotify',
    sourceId: typeof item.id === 'string' ? item.id : '',
    durationMs: Number(item.duration_ms || 0),
    explicit: Boolean(item.explicit)
  };
}

export class SpotifyService {
  constructor({
    clientId = process.env.SPOTIFY_CLIENT_ID,
    clientSecret = process.env.SPOTIFY_CLIENT_SECRET,
    redirectUri = process.env.SPOTIFY_REDIRECT_URI || (!process.env.RENDER && process.env.NODE_ENV !== 'production' ? 'http://localhost:3001/api/spotify/callback' : ''),
    allowedOrigins = process.env.SPOTIFY_ALLOWED_ORIGINS,
    fetchImpl = globalThis.fetch,
    now = Date.now,
    sessionTtlMs = Number(process.env.SPOTIFY_SESSION_TTL_MS) || DEFAULT_SESSION_TTL_MS,
    maxPlaylists = Number(process.env.SPOTIFY_MAX_PLAYLISTS) || DEFAULT_MAX_PLAYLISTS,
    maxTracks = Number(process.env.SPOTIFY_MAX_TRACKS) || DEFAULT_MAX_TRACKS,
    retryDelayMs = 500,
    timeoutMs = DEFAULT_TIMEOUT_MS
  } = {}) {
    this.clientId = typeof clientId === 'string' && clientId.trim() ? clientId.trim() : '';
    this.clientSecret = typeof clientSecret === 'string' && clientSecret.trim() ? clientSecret.trim() : '';
    this.redirectUri = typeof redirectUri === 'string' && redirectUri.trim() ? redirectUri.trim() : '';
    this.allowedOrigins = originList(allowedOrigins, DEFAULT_ALLOWED_ORIGINS);
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.sessionTtlMs = sessionTtlMs;
    this.maxPlaylists = Math.max(1, Math.min(2000, maxPlaylists));
    this.maxTracks = Math.max(1, Math.min(5000, maxTracks));
    this.retryDelayMs = retryDelayMs;
    this.timeoutMs = timeoutMs;
    this.states = new Map();
    this.sessions = new Map();
  }

  get configured() {
    return Boolean(this.clientId && this.redirectUri);
  }

  get missingConfiguration() {
    const missing = [];
    if (!this.clientId) missing.push('SPOTIFY_CLIENT_ID');
    if (!this.redirectUri) missing.push('SPOTIFY_REDIRECT_URI');
    return missing;
  }

  cleanup() {
    const now = this.now();
    for (const [state, entry] of this.states.entries()) {
      if (now - entry.createdAt > STATE_TTL_MS) this.states.delete(state);
    }
    for (const [key, session] of this.sessions.entries()) {
      if (now - session.lastUsedAt > this.sessionTtlMs) this.sessions.delete(key);
    }
  }

  async startAuth({ origin, returnPath = '/' } = {}) {
    if (!this.configured) {
      throw new SpotifyError(
        'Spotify import is not configured on this server.',
        'spotify_not_configured',
        503,
        { missing: this.missingConfiguration }
      );
    }
    if (!this.allowedOrigins.includes(origin)) {
      throw new SpotifyError('That frontend origin is not allowed to start Spotify authorization.', 'spotify_origin_invalid', 400);
    }
    this.cleanup();
    const state = randomToken(24);
    const verifier = codeVerifier();
    this.states.set(state, {
      verifier,
      origin,
      returnPath: safeRedirectTarget(returnPath),
      createdAt: this.now()
    });
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId,
      scope: SPOTIFY_SCOPES.join(' '),
      redirect_uri: this.redirectUri,
      state,
      code_challenge_method: 'S256',
      code_challenge: await codeChallenge(verifier),
      show_dialog: 'false'
    });
    return `${ACCOUNTS_URL}/authorize?${params.toString()}`;
  }

  async handleCallback({ code, state, error, errorDescription } = {}) {
    const entry = this.states.get(state);
    if (entry) this.states.delete(state);
    if (error || !entry) {
      const origin = entry?.origin || this.allowedOrigins[0];
      const reason = encodeURIComponent(error || 'invalid_state');
      return { redirectUrl: `${origin}/?spotify=error&reason=${reason}` };
    }
    if (this.now() - entry.createdAt > STATE_TTL_MS) {
      return { redirectUrl: `${entry.origin}/?spotify=error&reason=expired_state` };
    }
    if (!code) {
      return { redirectUrl: `${entry.origin}/?spotify=error&reason=missing_code` };
    }

    try {
      const tokens = await this.exchangeCode(code, entry.verifier);
      const accessToken = tokens.access_token;
      let profile = null;
      try {
        profile = await this.apiRequestWithToken(accessToken, '/me');
      } catch {
        // Profile is display-only; missing it must not block playlist access.
      }
      const sessionId = randomToken(32);
      const session = {
        accessToken,
        refreshToken: tokens.refresh_token || '',
        expiresAt: this.now() + (Number(tokens.expires_in) || 3600) * 1000,
        scope: tokens.scope || SPOTIFY_SCOPES.join(' '),
        tokenType: tokens.token_type || 'Bearer',
        profile: profile ? {
          id: profile.id,
          displayName: profile.display_name || profile.id || 'Spotify user'
        } : null,
        createdAt: this.now(),
        lastUsedAt: this.now(),
        refreshPromise: null,
        playlistCache: null
      };
      this.sessions.set(this.sessionKey(sessionId), session);
      return {
        sessionId,
        redirectUrl: `${entry.origin}${entry.returnPath}?spotify=connected#spotify_session=${encodeURIComponent(sessionId)}`
      };
    } catch (error) {
      const reason = encodeURIComponent(error.code || 'auth_failed');
      return { redirectUrl: `${entry.origin}/?spotify=error&reason=${reason}` };
    }
  }

  sessionKey(sessionId) {
    return sha256(String(sessionId));
  }

  sessionFromHeader(header) {
    if (typeof header !== 'string') return null;
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    this.cleanup();
    const key = this.sessionKey(match[1]);
    const session = this.sessions.get(key);
    if (!session) return null;
    if (this.now() - session.lastUsedAt > this.sessionTtlMs) {
      this.sessions.delete(key);
      return null;
    }
    session.lastUsedAt = this.now();
    session.key = key;
    return session;
  }

  statusFor(session) {
    if (!session) return { configured: this.configured, authenticated: false };
    return {
      configured: this.configured,
      authenticated: true,
      displayName: session.profile?.displayName || null,
      spotifyUserId: session.profile?.id || null,
      expiresAt: new Date(session.expiresAt).toISOString(),
      scopes: session.scope.split(/\s+/).filter(Boolean)
    };
  }

  disconnect(session) {
    if (session?.key) this.sessions.delete(session.key);
  }

  async exchangeCode(code, verifier) {
    return this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri,
      code_verifier: verifier
    });
  }

  async refreshSession(session) {
    if (!session.refreshToken) throw new SpotifyError('The Spotify session has expired. Connect again.', 'spotify_reconnect', 401);
    if (session.refreshPromise) return session.refreshPromise;
    session.refreshPromise = this.tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: session.refreshToken
    }).then(tokens => {
      session.accessToken = tokens.access_token;
      if (tokens.refresh_token) session.refreshToken = tokens.refresh_token;
      session.expiresAt = this.now() + (Number(tokens.expires_in) || 3600) * 1000;
      session.scope = tokens.scope || session.scope;
      session.lastUsedAt = this.now();
      return session;
    }).catch(error => {
      if (session.key) this.sessions.delete(session.key);
      throw error instanceof SpotifyError
        ? error
        : new SpotifyError('The Spotify session could not be refreshed. Connect again.', 'spotify_reconnect', 401);
    }).finally(() => { session.refreshPromise = null; });
    return session.refreshPromise;
  }

  async tokenRequest(params) {
    const body = new URLSearchParams({ ...params });
    const headers = {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json'
    };
    if (this.clientSecret) {
      headers.authorization = `Basic ${Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64')}`;
    } else {
      body.set('client_id', this.clientId);
    }
    const response = await this.fetchWithTimeout(`${ACCOUNTS_URL}/api/token`, {
      method: 'POST',
      headers,
      body: body.toString()
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new SpotifyError(
        data.error_description || data.error || 'Spotify rejected the authorization.',
        'spotify_auth_failed',
        response.status === 400 ? 401 : response.status,
        { providerError: data.error || null }
      );
    }
    if (!data.access_token) {
      throw new SpotifyError('Spotify returned no access token.', 'spotify_auth_failed', 502);
    }
    return data;
  }

  async ensureAccessToken(session) {
    if (this.now() >= session.expiresAt - 60_000) {
      await this.refreshSession(session);
    }
    return session.accessToken;
  }

  async apiRequest(session, path, { attempt = 0 } = {}) {
    await this.ensureAccessToken(session);
    const response = await this.fetchWithTimeout(`${API_URL}${path}`, {
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        accept: 'application/json'
      }
    });

    if (response.status === 401 && attempt < 1) {
      await this.refreshSession(session);
      return this.apiRequest(session, path, { attempt: attempt + 1 });
    }
    if (response.status === 429 && attempt < 2) {
      const retryAfter = Number(response.headers?.get?.('retry-after') || 1);
      await sleep(Math.min(MAX_RETRY_AFTER_MS, Math.max(0, retryAfter * 1000)) + this.retryDelayMs);
      return this.apiRequest(session, path, { attempt: attempt + 1 });
    }
    if (response.status >= 500 && attempt < 2) {
      await sleep(this.retryDelayMs * 2 ** attempt);
      return this.apiRequest(session, path, { attempt: attempt + 1 });
    }
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const code = response.status === 401 ? 'spotify_reconnect'
        : response.status === 403 ? 'spotify_forbidden'
          : response.status === 404 ? 'spotify_not_found'
            : response.status === 429 ? 'spotify_rate_limited'
              : 'spotify_api_error';
      throw new SpotifyError(
        data.error?.message || data.error_description || 'Spotify rejected the request.',
        code,
        response.status,
        { providerError: data.error?.message || null }
      );
    }
    if (response.status === 204) return null;
    return response.json();
  }

  async apiRequestWithToken(accessToken, path) {
    const response = await this.fetchWithTimeout(`${API_URL}${path}`, {
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new SpotifyError(data.error?.message || 'Spotify profile request failed.', 'spotify_api_error', response.status);
    }
    return data;
  }

  async listPlaylists(session, { query = '' } = {}) {
    if (session.playlistCache && this.now() - session.playlistCache.at < 60_000) {
      return this.filterPlaylists(session.playlistCache.value, query);
    }
    const playlists = [];
    let offset = 0;
    let total = 0;
    let truncated = false;
    const limit = 50;
    while (offset < this.maxPlaylists) {
      const page = await this.apiRequest(session, `/me/playlists?limit=${limit}&offset=${offset}`);
      total = Number(page.total || 0);
      for (const raw of page.items || []) {
        const playlist = normalizeSpotifyPlaylist(raw);
        if (playlist) playlists.push(playlist);
        if (playlists.length >= this.maxPlaylists) break;
      }
      offset += limit;
      if (offset >= total || !page.next) break;
    }
    if (total > playlists.length) truncated = true;
    const value = { playlists, total, truncated };
    session.playlistCache = { at: this.now(), value };
    return this.filterPlaylists(value, query);
  }

  filterPlaylists(value, query) {
    const needle = String(query || '').trim().toLocaleLowerCase();
    if (!needle) return value;
    return {
      ...value,
      playlists: value.playlists.filter(playlist =>
        playlist.name.toLocaleLowerCase().includes(needle) ||
        playlist.ownerName.toLocaleLowerCase().includes(needle)
      )
    };
  }

  async getPlaylist(session, playlistId) {
    if (!/^[A-Za-z0-9]{1,64}$/.test(playlistId || '')) {
      throw new SpotifyError('That playlist id is invalid.', 'spotify_playlist_invalid', 400);
    }
    const raw = await this.apiRequest(session, `/playlists/${playlistId}`);
    const playlist = normalizeSpotifyPlaylist(raw);
    if (!playlist) throw new SpotifyError('That Spotify playlist could not be read.', 'spotify_playlist_invalid', 404);
    return playlist;
  }

  async getPlaylistTracks(session, playlistId, { onProgress = () => {} } = {}) {
    const playlist = await this.getPlaylist(session, playlistId);
    let total = playlist.trackCount;
    const pageSize = 100;
    const pagesNeeded = Math.max(1, Math.ceil(Math.min(total || pageSize, this.maxTracks) / pageSize));
    const totalPages = Math.max(1, Math.ceil((total || pageSize) / pageSize));
    const offsets = [];
    if (total > 0) {
      if (totalPages <= pagesNeeded) {
        for (let page = 0; page < pagesNeeded; page++) offsets.push(page * pageSize);
      } else {
        for (let index = 0; index < pagesNeeded; index++) {
          const offset = Math.floor(index * Math.max(0, total - pageSize) / Math.max(1, pagesNeeded - 1));
          offsets.push(Math.max(0, Math.min(total - 1, offset)));
        }
      }
    } else {
      offsets.push(0);
    }

    const tracks = [];
    let skipped = 0;
    let fetched = 0;
    const totalUnknown = total === 0;
    for (let index = 0; index < offsets.length; index++) {
      const offset = offsets[index];
      let page;
      try {
        page = await this.apiRequest(session, `/playlists/${playlistId}/items?limit=${pageSize}&offset=${offset}`);
      } catch (error) {
        if (error.code === 'spotify_not_found' && index === 0) {
          page = await this.apiRequest(session, `/playlists/${playlistId}/tracks?limit=${pageSize}&offset=${offset}`);
        } else {
          throw error;
        }
      }
      if (totalUnknown && !total && Number(page.total) > 0) total = Number(page.total);
      for (const entry of page.items || []) {
        const track = normalizeSpotifyTrack(entry);
        if (track) tracks.push(track);
        else skipped++;
      }
      fetched += page.items?.length || 0;
      if (totalUnknown && total > 0) {
        while (offsets.length < Math.ceil(Math.min(total, this.maxTracks) / pageSize)) {
          offsets.push(offsets.length * pageSize);
        }
      }
      onProgress({
        phase: 'tracks',
        processed: index + 1,
        total: offsets.length,
        sourceTotal: total,
        tracksFound: tracks.length
      });
      if (tracks.length >= this.maxTracks) break;
    }

    return {
      playlist: { ...playlist, trackCount: total || playlist.trackCount },
      tracks: tracks.slice(0, this.maxTracks),
      skipped,
      fetched,
      total,
      truncated: total > tracks.length || (fetched < total && total > 0)
    };
  }

  async fetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, { ...options, signal: controller.signal });
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new SpotifyError('Spotify did not respond in time.', 'spotify_timeout', 504);
      }
      if (error instanceof SpotifyError) throw error;
      throw new SpotifyError('Could not reach Spotify.', 'spotify_unreachable', 502);
    } finally {
      clearTimeout(timer);
    }
  }
}
