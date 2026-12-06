/**
 * Fuzzy matching and string normalization for Blindtest answers.
 */

/**
 * Normalizes a string:
 * - Lowercases
 * - Strips accents (diacritics)
 * - Removes special characters and punctuation
 * - Collapses repeated whitespace
 * - Drops common suffixes (feat, ft, remaster, etc.)
 */
export function normalizeString(str) {
  if (!str || typeof str !== 'string') return '';

  let normalized = str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, ''); // Strip accents

  // Remove the content of parentheses or brackets such as (feat. xxx) or [Remix]
  normalized = normalized.replace(/\([^\)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ');

  // Drop "feat.", "ft.", "featuring" and everything that follows
  normalized = normalized.replace(/\b(feat\.?|ft\.?|featuring)\b.*$/i, ' ');

  // Remove non-alphanumeric characters (keep letters and digits)
  normalized = normalized.replace(/[^a-z0-9\s]/g, ' ');

  // Drop common leading articles to make matching more forgiving
  normalized = normalized.replace(/^(the|a|an|le|la|les|l)\s+/i, '');

  // Collapse repeated whitespace
  return normalized.trim().replace(/\s+/g, ' ');
}

/**
 * Computes the Levenshtein distance between two strings
 */
export function levenshteinDistance(a, b) {
  const m = a.length;
  const n = b.length;

  if (m === 0) return n;
  if (n === 0) return m;

  const matrix = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));

  for (let i = 0; i <= m; i++) matrix[i][0] = i;
  for (let j = 0; j <= n; j++) matrix[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,      // Deletion
        matrix[i][j - 1] + 1,      // Insertion
        matrix[i - 1][j - 1] + cost // Substitution
      );
    }
  }

  return matrix[m][n];
}

/**
 * Returns a similarity ratio between 0 and 1
 */
export function similarityRatio(s1, s2) {
  if (s1 === s2) return 1.0;
  const maxLen = Math.max(s1.length, s2.length);
  if (maxLen === 0) return 1.0;
  const dist = levenshteinDistance(s1, s2);
  return 1 - dist / maxLen;
}

/**
 * Checks whether a guess matches the target or one of its aliases,
 * tolerating spelling mistakes (Levenshtein distance).
 *
 * @param {string} guess - What the player typed
 * @param {string} target - The official name or title
 * @param {string[]} aliases - Accepted aliases
 * @returns {{ match: boolean, similarity: number, target: string }}
 */
export function checkMatch(guess, target, aliases = []) {
  const normGuess = normalizeString(guess);
  if (!normGuess || normGuess.length < 2) {
    return { match: false, similarity: 0, target };
  }

  const targets = [target, ...aliases];

  let bestSim = 0;
  let isMatch = false;

  for (const t of targets) {
    const normTarget = normalizeString(t);
    if (!normTarget) continue;

    // Exact match after normalization
    if (normGuess === normTarget) {
      return { match: true, similarity: 1.0, target: t };
    }

    const dist = levenshteinDistance(normGuess, normTarget);
    const maxLen = Math.max(normGuess.length, normTarget.length);
    const sim = 1 - dist / maxLen;

    if (sim > bestSim) bestSim = sim;

    // Adaptive acceptance thresholds based on target length:
    // - Length 2 to 4: exact match, or distance <= 1 once the target is 4+ characters
    // - Length 5 to 8: 1 mistake tolerated, or similarity >= 0.85
    // - Length > 8: 2 mistakes tolerated, or similarity >= 0.80
    if (normTarget.length <= 4) {
      if (dist === 0 || (dist === 1 && normTarget.length >= 4)) {
        isMatch = true;
        break;
      }
    } else if (normTarget.length <= 8) {
      if (dist <= 1 || sim >= 0.85) {
        isMatch = true;
        break;
      }
    } else {
      if (dist <= 2 || sim >= 0.80) {
        isMatch = true;
        break;
      }
    }

    // Handles the case where the player types the main word
    // (e.g. "toxic" inside a longer title)
    if (normTarget.split(' ').includes(normGuess) && normGuess.length >= 4) {
      isMatch = true;
      break;
    }
  }

  return {
    match: isMatch,
    similarity: bestSim,
    target
  };
}

/**
 * Returns the artist names that should be accepted for a track. Streaming and
 * CSV imports often keep only the primary artist in `artist` while the full
 * list lives in `artists`; comma/feat separators must still be searchable.
 */
export function artistAliases(track = {}) {
  const values = [
    track.artist,
    ...(Array.isArray(track.aliasesArtist) ? track.aliasesArtist : []),
    ...(Array.isArray(track.artists) ? track.artists : [])
  ].filter(value => typeof value === 'string' && value.trim());
  const aliases = new Set(values.map(value => value.trim()));
  for (const value of values) {
    const featured = value.split(/\s+(?:feat\.?|ft\.?|featuring)\s+/i);
    for (const part of featured) {
      const trimmed = part.trim();
      if (trimmed) aliases.add(trimmed);
      for (const commaPart of trimmed.split(/\s*,\s*/)) {
        if (commaPart.trim()) aliases.add(commaPart.trim());
      }
    }
  }
  return [...aliases];
}

/**
 * Returns title variants without changing the displayed title. A long suffix
 * such as " - Coca-Cola Celebration", " - Remastered" or a colon subtitle should
 * not prevent the base song title from being accepted.
 */
export function titleAliases(track = {}) {
  const values = [
    track.title,
    ...(Array.isArray(track.aliasesTitle) ? track.aliasesTitle : [])
  ].filter(value => typeof value === 'string' && value.trim());
  const aliases = new Set(values.map(value => value.trim()));
  for (const value of values) {
    const dashParts = value.split(/\s+[–—-]\s+/).map(part => part.trim()).filter(Boolean);
    if (dashParts.length > 1) {
      aliases.add(dashParts[0]);
    }
    const colonParts = value.split(/\s*:\s*/).map(part => part.trim()).filter(Boolean);
    if (colonParts.length > 1 && colonParts[0].length >= 2) aliases.add(colonParts[0]);
  }
  return [...aliases];
}

/**
 * Evaluates a player's submission against the current track.
 * Detects whether the player found the artist, the title, or both.
 */
export function evaluateSubmission(guess, track, alreadyFound = { artist: false, title: false }) {
  const result = {
    foundArtist: false,
    foundTitle: false,
    foundBoth: false,
    matched: false,
    feedback: ''
  };

  if (!guess || typeof guess !== 'string') return result;

  const artists = artistAliases(track);
  const titles = titleAliases(track);

  // Only test the artist if this player has not found it yet
  if (!alreadyFound.artist) {
    const artistMatch = checkMatch(guess, track.artist, artists.filter(alias => alias !== track.artist));
    if (artistMatch.match) {
      result.foundArtist = true;
      result.matched = true;
    }
  }

  // Only test the title if this player has not found it yet
  if (!alreadyFound.title) {
    const titleMatch = checkMatch(guess, track.title, titles.filter(alias => alias !== track.title));
    if (titleMatch.match) {
      result.foundTitle = true;
      result.matched = true;
    }
  }

  // Handles "Artist - Title" or "Title - Artist" entered in one submission
  if (!result.matched && (!alreadyFound.artist || !alreadyFound.title)) {
    // Split on a spaced dash or a comma only (so "Jay-Z" is not cut in two)
    const parts = guess.includes(' - ')
      ? guess.split(/\s+[-–—]\s+/)
      : (guess.includes(',') ? guess.split(/\s*,\s*/) : guess.split(/\s+[-–—/:]+\s+/));

    if (parts.length >= 2) {
      const part1Artist = checkMatch(parts[0], track.artist, artists.filter(alias => alias !== track.artist));
      const part2Title = checkMatch(parts.slice(1).join(' - '), track.title, titles.filter(alias => alias !== track.title));
      const part1Title = checkMatch(parts[0], track.title, titles.filter(alias => alias !== track.title));
      const part2Artist = checkMatch(parts.slice(1).join(' - '), track.artist, artists.filter(alias => alias !== track.artist));

      if (part1Artist.match && part2Title.match) {
        if (!alreadyFound.artist) result.foundArtist = true;
        if (!alreadyFound.title) result.foundTitle = true;
        result.matched = true;
      } else if (part1Title.match && part2Artist.match) {
        if (!alreadyFound.artist) result.foundArtist = true;
        if (!alreadyFound.title) result.foundTitle = true;
        result.matched = true;
      }
    }
  }

  // Check whether the player now has both parts
  const willHaveArtist = alreadyFound.artist || result.foundArtist;
  const willHaveTitle = alreadyFound.title || result.foundTitle;
  result.foundBoth = willHaveArtist && willHaveTitle;

  return result;
}
