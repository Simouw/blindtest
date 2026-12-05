export const DEFAULT_PRIVATE_SETTINGS = Object.freeze({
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
  roundDuration: { min: 10, max: 30 },
  helpTimerSeconds: { min: 1, max: 29 },
  maxPlayers: { min: 2, max: 16 }
});

export const ROUND_DURATION_OPTIONS = [15, 20, 25, 30];
export const HELP_TIMER_OPTIONS = [3, 4, 5, 6, 8, 10, 12, 15];
export const MAX_PLAYER_OPTIONS = [2, 4, 6, 8, 12, 16];
const STORAGE_KEY = 'blindtest_private_settings';

function safeGet(key) {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function safeSet(key, value) {
  try { window.localStorage.setItem(key, value); } catch { /* private mode */ }
}

export function maxRoundsForPlaylist(trackCount) {
  return Math.max(1, Math.min(SETTINGS_LIMITS.rounds.max, Number(trackCount) || 0));
}

export function defaultSettingsForPlaylist(trackCount, { maxPlayers = SETTINGS_LIMITS.maxPlayers.max } = {}) {
  return {
    ...DEFAULT_PRIVATE_SETTINGS,
    rounds: Math.max(1, Math.min(DEFAULT_PRIVATE_SETTINGS.rounds, maxRoundsForPlaylist(trackCount))),
    maxPlayers: Math.min(DEFAULT_PRIVATE_SETTINGS.maxPlayers, maxPlayers)
  };
}

export function roundOptions(maxRounds) {
  const max = Math.max(1, Math.min(SETTINGS_LIMITS.rounds.max, maxRounds));
  const values = [3, 5, 8, 10, 12, 15, 20, 25, 30, 40, 50].filter(value => value <= max);
  if (!values.includes(max)) values.push(max);
  if (max >= 1 && values.length === 0) values.push(1);
  return [...new Set(values)].sort((a, b) => a - b);
}

export function helpTimerOptions(roundDuration) {
  const values = HELP_TIMER_OPTIONS.filter(value => value < roundDuration);
  if (values.length === 0) values.push(Math.max(1, roundDuration - 1));
  return [...new Set(values)].sort((a, b) => a - b);
}

export function clampSettings(settings, maxRounds, { maxPlayers = SETTINGS_LIMITS.maxPlayers.max } = {}) {
  const rounds = Math.max(1, Math.min(SETTINGS_LIMITS.rounds.max, maxRounds, Number(settings?.rounds) || DEFAULT_PRIVATE_SETTINGS.rounds));
  const roundDuration = Math.max(
    SETTINGS_LIMITS.roundDuration.min,
    Math.min(SETTINGS_LIMITS.roundDuration.max, Number(settings?.roundDuration) || DEFAULT_PRIVATE_SETTINGS.roundDuration)
  );
  const helpTimerSeconds = Math.max(
    SETTINGS_LIMITS.helpTimerSeconds.min,
    Math.min(roundDuration - 1, Number(settings?.helpTimerSeconds) || DEFAULT_PRIVATE_SETTINGS.helpTimerSeconds)
  );
  return {
    rounds,
    roundDuration,
    helpTimerSeconds,
    hintsEnabled: settings?.hintsEnabled !== false,
    shuffle: settings?.shuffle !== false,
    allowLateJoin: settings?.allowLateJoin !== false,
    maxPlayers: Math.max(
      SETTINGS_LIMITS.maxPlayers.min,
      Math.min(maxPlayers, Number(settings?.maxPlayers) || DEFAULT_PRIVATE_SETTINGS.maxPlayers)
    )
  };
}

export function validateClientSettings(settings, { maxRounds, currentPlayers = 1, maxPlayers = SETTINGS_LIMITS.maxPlayers.max } = {}) {
  if (!Number.isInteger(settings?.rounds) || settings.rounds < 1 || settings.rounds > maxRounds) {
    return `Choose between 1 and ${maxRounds} songs for this playlist.`;
  }
  if (!Number.isInteger(settings.roundDuration) || settings.roundDuration < SETTINGS_LIMITS.roundDuration.min || settings.roundDuration > SETTINGS_LIMITS.roundDuration.max) {
    return `Rounds must last ${SETTINGS_LIMITS.roundDuration.min}–${SETTINGS_LIMITS.roundDuration.max} seconds.`;
  }
  if (!Number.isInteger(settings.helpTimerSeconds) || settings.helpTimerSeconds < 1 || settings.helpTimerSeconds >= settings.roundDuration) {
    return 'The hint must appear before the round ends.';
  }
  if (!Number.isInteger(settings.maxPlayers) || settings.maxPlayers < Math.max(2, currentPlayers) || settings.maxPlayers > maxPlayers) {
    return `Choose a player limit between ${Math.max(2, currentPlayers)} and ${maxPlayers}.`;
  }
  return '';
}

export function loadPrivateSettings() {
  const raw = safeGet(STORAGE_KEY);
  if (!raw) return { ...DEFAULT_PRIVATE_SETTINGS };
  try {
    const parsed = JSON.parse(raw);
    return clampSettings(parsed, SETTINGS_LIMITS.rounds.max);
  } catch {
    return { ...DEFAULT_PRIVATE_SETTINGS };
  }
}

export function savePrivateSettings(settings) {
  safeSet(STORAGE_KEY, JSON.stringify(settings));
}

export function settingsChips(settings) {
  if (!settings) return [];
  return [
    { label: `${settings.rounds} songs`, key: 'rounds' },
    { label: `${settings.roundDuration}s rounds`, key: 'duration' },
    { label: settings.hintsEnabled ? `Hint at ${settings.helpTimerSeconds}s` : 'No hints', key: 'hints' },
    { label: settings.shuffle ? 'Shuffled' : 'Playlist order', key: 'shuffle' },
    { label: settings.allowLateJoin ? 'Late join on' : 'Late join off', key: 'late' },
    { label: `Up to ${settings.maxPlayers} players`, key: 'players' }
  ];
}
