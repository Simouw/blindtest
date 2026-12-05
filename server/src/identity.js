/**
 * Guest identity helpers.
 *
 * Blindtest never creates accounts. A player is an opaque server-generated id
 * plus a per-seat resume token that lives only in the player's browser. The
 * nickname is a display label, never an identifier.
 */

import { randomBytes, randomUUID } from 'node:crypto';

export const NICKNAME_MAX_LENGTH = 20;
export const ROOM_NAME_MAX_LENGTH = 40;
export const AVATAR_MAX_LENGTH = 20;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;
const NICKNAME_PATTERN = /^[\p{L}\p{N}\p{Extended_Pictographic}][\p{L}\p{N}\p{Extended_Pictographic} ._'’-]*$/u;

/**
 * Normalizes text that will be displayed in the UI. React escapes text, but we
 * also strip control characters and angle brackets so no consumer can
 * accidentally treat a nickname or playlist title as markup.
 */
export function sanitizeDisplayText(value, maxLength = 120) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFKC')
    .replace(CONTROL_CHARS, ' ')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[<>]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, maxLength);
}

export function validateNickname(value) {
  const nickname = sanitizeDisplayText(value, NICKNAME_MAX_LENGTH + 1);
  if (!nickname) {
    return { ok: false, error: 'Enter a nickname.', code: 'nickname_required' };
  }
  if ([...nickname].length > NICKNAME_MAX_LENGTH) {
    return { ok: false, error: `Nicknames are ${NICKNAME_MAX_LENGTH} characters or fewer.`, code: 'nickname_too_long' };
  }
  if (!NICKNAME_PATTERN.test(nickname)) {
    return {
      ok: false,
      error: 'Use letters, numbers, spaces, emoji, or . _ - \' characters.',
      code: 'nickname_invalid'
    };
  }
  return { ok: true, nickname };
}

export function sanitizeRoomName(value) {
  const name = sanitizeDisplayText(value, ROOM_NAME_MAX_LENGTH + 1);
  return [...name].slice(0, ROOM_NAME_MAX_LENGTH).join('');
}

export function sanitizeAvatar(value) {
  if (typeof value !== 'string') return 'headphones';
  const avatar = value.normalize('NFKC').replace(CONTROL_CHARS, '').replace(/[<>]/g, '').trim();
  return [...avatar].slice(0, AVATAR_MAX_LENGTH).join('') || 'headphones';
}

export function createPlayerId() {
  return `p_${randomUUID()}`;
}

export function createPlayerToken() {
  return randomBytes(32).toString('base64url');
}

export function addNicknameSuffix(nickname, attempt) {
  const suffix = ` (${attempt})`;
  const base = [...nickname].slice(0, Math.max(1, NICKNAME_MAX_LENGTH - suffix.length)).join('');
  return `${base}${suffix}`;
}

/**
 * Returns a nickname that is unique within the room, case-insensitively.
 * Auto-suffixing keeps joining frictionless while still showing both players.
 */
export function uniqueNickname(room, desired) {
  const taken = new Set(
    [...room.players.values()].map(player => player.nickname.toLocaleLowerCase())
  );
  if (!taken.has(desired.toLocaleLowerCase())) return desired;
  for (let attempt = 2; attempt < 100; attempt++) {
    const candidate = addNicknameSuffix(desired, attempt);
    if (!taken.has(candidate.toLocaleLowerCase())) return candidate;
  }
  return addNicknameSuffix(desired, Math.floor(Math.random() * 900 + 100));
}
