/**
 * Authoritative private-room settings.
 *
 * Public rooms use the same defaults but cannot be edited. Private rooms can
 * be configured by the host while waiting (and again before a rematch). The
 * server validates every field and relationship; clients only render options.
 */

export const AUDIO_PREVIEW_SECONDS = 30;

export const DEFAULT_ROOM_SETTINGS = Object.freeze({
  rounds: 10,
  roundDuration: 30,
  helpTimerSeconds: 6,
  hintsEnabled: true,
  shuffle: true,
  allowLateJoin: true,
  maxPlayers: 16
});

export const SETTINGS_LIMITS = Object.freeze({
  rounds: { min: 1, max: 50 },
  roundDuration: { min: 10, max: AUDIO_PREVIEW_SECONDS },
  helpTimerSeconds: { min: 1, max: 29 },
  maxPlayers: { min: 2, max: 16 }
});

export class SettingsError extends Error {
  constructor(message, code = 'invalid_settings', details = {}) {
    super(message);
    this.name = 'SettingsError';
    this.code = code;
    this.details = details;
  }
}

function requireInteger(value, name, { min, max }) {
  if (!Number.isInteger(value)) {
    throw new SettingsError(`${name} must be a whole number.`, 'invalid_settings', { field: name });
  }
  if (value < min || value > max) {
    throw new SettingsError(`${name} must be between ${min} and ${max}.`, 'invalid_settings', { field: name, min, max });
  }
  return value;
}

function requireBoolean(value, name) {
  if (typeof value !== 'boolean') {
    throw new SettingsError(`${name} must be true or false.`, 'invalid_settings', { field: name });
  }
  return value;
}

export function defaultSettingsForPlaylist(trackCount = 0, { maxPlayers = SETTINGS_LIMITS.maxPlayers.max } = {}) {
  const rounds = Math.max(1, Math.min(DEFAULT_ROOM_SETTINGS.rounds, Math.max(0, trackCount)));
  return {
    ...DEFAULT_ROOM_SETTINGS,
    rounds,
    maxPlayers: Math.min(DEFAULT_ROOM_SETTINGS.maxPlayers, maxPlayers)
  };
}

/**
 * Validates a full settings object (or merges a partial update over `previous`).
 * The returned object contains only known fields.
 */
export function normalizeRoomSettings(input = {}, {
  trackCount,
  maxPlayers = SETTINGS_LIMITS.maxPlayers.max,
  currentPlayers = 0,
  previous = null
} = {}) {
  if (!Number.isInteger(trackCount) || trackCount < 1) {
    throw new SettingsError('This playlist has no playable tracks.', 'playlist_unavailable');
  }
  const maxPlayerCap = Math.min(SETTINGS_LIMITS.maxPlayers.max, maxPlayers);
  const base = previous || defaultSettingsForPlaylist(trackCount, { maxPlayers: maxPlayerCap });
  const value = { ...base, ...(input || {}) };

  const rounds = requireInteger(value.rounds, 'Number of rounds', {
    min: SETTINGS_LIMITS.rounds.min,
    max: Math.min(SETTINGS_LIMITS.rounds.max, trackCount)
  });
  const roundDuration = requireInteger(value.roundDuration, 'Round duration', SETTINGS_LIMITS.roundDuration);
  const helpTimerSeconds = requireInteger(value.helpTimerSeconds, 'Help timer', {
    min: SETTINGS_LIMITS.helpTimerSeconds.min,
    max: roundDuration - 1
  });
  const hintsEnabled = requireBoolean(value.hintsEnabled, 'Hints');
  const shuffle = requireBoolean(value.shuffle, 'Shuffle');
  const allowLateJoin = requireBoolean(value.allowLateJoin, 'Late joining');
  const roomMaxPlayers = requireInteger(value.maxPlayers, 'Maximum players', {
    min: Math.max(SETTINGS_LIMITS.maxPlayers.min, currentPlayers),
    max: maxPlayerCap
  });

  return Object.freeze({
    rounds,
    roundDuration,
    helpTimerSeconds,
    hintsEnabled,
    shuffle,
    allowLateJoin,
    maxPlayers: roomMaxPlayers
  });
}

export function settingsSummary(settings) {
  if (!settings) return '';
  return [
    `${settings.rounds} songs`,
    `${settings.roundDuration}s rounds`,
    settings.hintsEnabled ? `hint at ${settings.helpTimerSeconds}s` : 'no hints',
    settings.shuffle ? 'shuffled' : 'playlist order',
    settings.allowLateJoin ? 'late join on' : 'late join off',
    `up to ${settings.maxPlayers} players`
  ].join(' · ');
}
