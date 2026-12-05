# Private room settings

Private rooms are configurable by their host. Public rooms (`RAP US`,
`POP 2000`, `EMO & ALT`) keep the standard rules and cannot be edited.

## Defaults

| Setting | Default | Validation |
| --- | --- | --- |
| Songs in the game (`rounds`) | 10, or the playlist size if smaller | integer 1–50 and ≤ eligible playlist tracks |
| Round length (`roundDuration`) | 30 s | integer 10–30 s; Apple preview clips are 30 s |
| Hint timing (`helpTimerSeconds`) | 6 s left | integer 1 s to `roundDuration − 1` |
| Hints (`hintsEnabled`) | on | boolean; off suppresses the last-chance cue |
| Shuffle (`shuffle`) | on | boolean; off follows playlist order and still respects rotation |
| Late joining (`allowLateJoin`) | on | boolean; off rejects new seats after start, reconnects still work |
| Player limit (`maxPlayers`) | 16 | integer 2–`MAX_PLAYERS_PER_ROOM`, not below current players |

The help timer is the lead time before the round ends. It is not a separate
countdown: the server emits the existing last-chance cue when
`roundTimeRemaining === helpTimerSeconds`, and the client reveals the artist
initial, title word count and year. Scoring is unchanged.

## Lifecycle

- Editable during `LOBBY` and after `ENDED`, before a rematch.
- Locked during `COUNTDOWN`, `PLAYING` and `REVEALING`.
- Only the socket attached to the host seat can update settings.
- Every update is broadcast through the existing `room_update` payload, so all
  connected clients see the same values live.
- A private host's last-used values are stored in browser localStorage under
  `blindtest_private_settings`, restored for the next creation flow, and can be
  reset to defaults.

## Authority

`server/src/roomSettings.js` owns the defaults, limits and validation. The client
mirrors them for UX but the server re-validates every create/update. Invalid
updates return `game_error` with a stable code (`invalid_settings`, `host_only`,
`settings_locked`, `public_room_locked`) and the room state is unchanged.

`server/src/gameEngine.js` consumes only the validated settings object for track
selection, round timers, hint emission, late-join checks and room capacity.
