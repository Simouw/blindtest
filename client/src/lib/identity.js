const NICKNAME_MAX = 20;
const NICKNAME_PATTERN = /^[\p{L}\p{N}\p{Extended_Pictographic}][\p{L}\p{N}\p{Extended_Pictographic} ._'’-]*$/u;
const SESSION_KEY = 'blindtest_room_session';
const SESSION_PREFIX = 'blindtest_room_session:';
const GUEST_KEY = 'blindtest_guest_id';
let guestIdCache = null;

function safeGet(key) {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function safeSet(key, value) {
  try { window.localStorage.setItem(key, value); } catch { /* private mode */ }
}

function safeRemove(key) {
  try { window.localStorage.removeItem(key); } catch { /* private mode */ }
}

export function createGuestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return `g_${crypto.randomUUID()}`;
  return `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export function getGuestId() {
  if (guestIdCache) return guestIdCache;
  const existing = safeGet(GUEST_KEY);
  if (existing) { guestIdCache = existing; return existing; }
  guestIdCache = createGuestId();
  safeSet(GUEST_KEY, guestIdCache);
  return guestIdCache;
}

export function sanitizeNickname(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[<>]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, NICKNAME_MAX + 1);
}

export function nicknameError(value) {
  const nickname = sanitizeNickname(value);
  if (!nickname) return 'Enter a nickname before joining.';
  if ([...nickname].length > NICKNAME_MAX) return `Nicknames are ${NICKNAME_MAX} characters or fewer.`;
  if (!NICKNAME_PATTERN.test(nickname)) return 'Use letters, numbers, spaces, emoji, or . _ - \' characters.';
  return '';
}

export function readStoredNickname() {
  return sanitizeNickname(safeGet('blindtest_nickname') || '');
}

export function readStoredAvatar() {
  return safeGet('blindtest_avatar') || 'headphones';
}

export function saveNickname(value) {
  const nickname = sanitizeNickname(value);
  if (nickname) safeSet('blindtest_nickname', nickname);
  else safeRemove('blindtest_nickname');
}

export function readRoomSession(roomId = null) {
  const raw = safeGet(roomId ? SESSION_PREFIX + roomId : SESSION_KEY) || (roomId ? safeGet(SESSION_KEY) : null);
  if (!raw) return null;
  try {
    const session = JSON.parse(raw);
    if (!session?.roomId || !session?.playerToken || !session?.playerId) return null;
    if (roomId && session.roomId !== roomId) return null;
    return session;
  } catch {
    return null;
  }
}

export function saveRoomSession(session) {
  if (!session?.roomId || !session?.playerToken) return;
  const value = JSON.stringify({
    roomId: session.roomId,
    playerId: session.playerId,
    playerToken: session.playerToken,
    savedAt: Date.now()
  });
  safeSet(SESSION_PREFIX + session.roomId, value);
  safeSet(SESSION_KEY, value);
}

export function clearRoomSession(roomId = null) {
  const current = readRoomSession();
  if (roomId) {
    safeRemove(SESSION_PREFIX + roomId);
    if (current?.roomId === roomId) safeRemove(SESSION_KEY);
  } else {
    safeRemove(SESSION_KEY);
  }
}
