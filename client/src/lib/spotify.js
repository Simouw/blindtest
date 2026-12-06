import { serverUrl } from './api.js';

const SESSION_KEY = 'blindtest_spotify_session';
const DRAFT_KEY = 'blindtest_spotify_draft';
const OPEN_FLAG = 'blindtest_open_spotify_import';
const ERROR_KEY = 'blindtest_spotify_error';

// Temporary UX switch: the development-mode Spotify app cannot read playlists
// without the owner's Premium subscription. Keep the backend integration in
// place, but route users to the CSV path until the Spotify account is eligible.
export const SPOTIFY_IMPORT_UI_ENABLED = false;
export const EXPORTIFY_URL = 'https://exportify.app/';
export const SPOTIFY_SUBSCRIPTION_MESSAGE = 'broke ass mf didnt pay for his spotify subscription';

function sessionStore() {
  try { return window.sessionStorage; } catch { return null; }
}

export function readSpotifySession() {
  return sessionStore()?.getItem(SESSION_KEY) || null;
}

export function saveSpotifySession(session) {
  if (!session) return;
  sessionStore()?.setItem(SESSION_KEY, session);
}

export function clearSpotifySession() {
  sessionStore()?.removeItem(SESSION_KEY);
}

export function saveSpotifyDraft(draft) {
  try {
    sessionStore()?.setItem(DRAFT_KEY, JSON.stringify({ ...draft, savedAt: Date.now() }));
  } catch {
    // Draft persistence is a convenience; a full sessionStorage must not block OAuth.
  }
}

export function loadSpotifyDraft() {
  const raw = sessionStore()?.getItem(DRAFT_KEY);
  if (!raw) return null;
  try {
    const draft = JSON.parse(raw);
    if (!draft || Date.now() - (draft.savedAt || 0) > 30 * 60 * 1000) return null;
    return draft;
  } catch {
    return null;
  }
}

export function clearSpotifyDraft() {
  sessionStore()?.removeItem(DRAFT_KEY);
}

export function requestSpotifyImportOpen() {
  sessionStore()?.setItem(OPEN_FLAG, '1');
}

export function takeSpotifyImportOpen() {
  const store = sessionStore();
  if (!store) return false;
  const value = store.getItem(OPEN_FLAG) === '1';
  store.removeItem(OPEN_FLAG);
  return value;
}

export function setSpotifyError(message) {
  sessionStore()?.setItem(ERROR_KEY, message);
}

export function takeSpotifyError() {
  const store = sessionStore();
  if (!store) return '';
  const value = store.getItem(ERROR_KEY) || '';
  store.removeItem(ERROR_KEY);
  return value;
}

const ERROR_COPY = {
  access_denied: 'Spotify authorization was cancelled.',
  expired_state: 'The Spotify connection timed out. Try again.',
  invalid_state: 'The Spotify connection could not be verified. Start again.',
  missing_code: 'Spotify did not return an authorization code.',
  spotify_not_configured: 'Spotify import is not configured on this server yet.',
  spotify_auth_failed: 'Spotify rejected the authorization. Check the app configuration and try again.',
  auth_failed: 'The Spotify connection failed. Try again.'
};

function spotifyErrorMessage(reason) {
  return ERROR_COPY[reason] || 'The Spotify connection failed. Try again.';
}

function removeQueryKeys(keys) {
  const url = new URL(window.location.href);
  for (const key of keys) url.searchParams.delete(key);
  url.hash = '';
  window.history.replaceState({}, '', url.pathname + (url.search || ''));
}

/**
 * Reads the fragment/query returned by the server callback. The opaque import
 * session moves into sessionStorage and disappears from the address bar; real
 * Spotify tokens never reach the browser.
 */
export function captureSpotifyCallback() {
  if (typeof window === 'undefined') return {};
  const params = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const session = hashParams.get('spotify_session');
  const spotifyStatus = params.get('spotify');
  const reason = params.get('reason') || '';
  let error = '';

  if (session) {
    saveSpotifySession(session);
    requestSpotifyImportOpen();
    removeQueryKeys(['spotify', 'reason']);
  } else if (spotifyStatus === 'error') {
    error = spotifyErrorMessage(reason);
    setSpotifyError(error);
    requestSpotifyImportOpen();
    removeQueryKeys(['spotify', 'reason']);
  } else if (spotifyStatus === 'connected') {
    requestSpotifyImportOpen();
    removeQueryKeys(['spotify']);
  }

  return { session, spotifyStatus, reason, error };
}

export function startSpotifyAuth() {
  const origin = window.location.origin;
  const returnPath = '/';
  window.location.assign(`${serverUrl}/api/spotify/authorize?origin=${encodeURIComponent(origin)}&returnPath=${encodeURIComponent(returnPath)}`);
}
