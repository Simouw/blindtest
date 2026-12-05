const ROOM_PATH = /^\/room\/([A-Za-z0-9_-]{6,48})\/?$/;

export function getRoomIdFromPath(pathname = window.location.pathname) {
  const match = String(pathname || '').match(ROOM_PATH);
  return match ? match[1] : null;
}

export function getLegacyRoomId(search = window.location.search) {
  try {
    const value = new URLSearchParams(search).get('room');
    return value && /^[A-Za-z0-9_-]{1,48}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

export function roomPath(roomId) {
  return `/room/${encodeURIComponent(roomId)}`;
}

export function roomInviteUrl(roomId, origin = window.location.origin) {
  return `${origin}${roomPath(roomId)}`;
}

export function normalizeRoomCode(value) {
  return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

export function isValidRoomCode(value) {
  return /^[A-Z0-9]{4,8}$/.test(normalizeRoomCode(value));
}
