# Blindtest Live

A real-time multiplayer music quiz. Everyone in a room hears the same
30-second clip at the same time, types the artist and the title, and races for
points. Built with Node.js, Socket.io, React and Vite.

- **Three built-in playlists** — Rap US, 2000s Pop, Emo & Alt — with 250 tracks each.
- **Temporary private rooms** with unpredictable invitation links, short codes and host-configurable game settings.
- **Guest identity only** — a nickname is enough; there are no accounts.
- **Custom track lists** — paste `Artist - Title` lines, drop an Exportify CSV, or import your Spotify playlists (metadata only); playback still uses licensed Apple previews.
- **Spotify import** — read-only OAuth, playlist search/selection, paginated metadata import and the existing preview pipeline; guests never need Spotify.
- **6-second hint window by default** — the last-chance artist/title/year clue can be configured or disabled in private rooms.
- **10 rounds per game** by default (or all playable tracks for a short custom list), 30 seconds each, with a 4-second reveal.
- **Typo-tolerant answers** using Levenshtein distance.
- **Artist and title score separately**, with a combo bonus for finding both.
- **Spoiler-free by design**: clients never receive the answer key before the reveal.

## What changed in this version

The game engine is unchanged in spirit but now supports multiple independent
rooms and playlist snapshots. The main additions are:

| Area | Change |
| --- | --- |
| Identity | Opaque player ids with per-seat resume tokens; remembered nickname/avatar; duplicate names auto-suffixed |
| Rooms | Private rooms are unlisted by default, have unpredictable ids, a short code, a host and their own timers/scores |
| Invitations | `/room/<id>` links work on direct navigation and refresh; the room page shows status before asking for a nickname |
| Custom playlists | Generic track-list/CSV import validated against Apple and Deezer previews, with deduplication, partial-import recovery and an import summary |
| Reliability | Seats survive temporary disconnects, hosts transfer after a grace period, inactive rooms expire, timers are cleaned up |
| Security | Server-authoritative actions, resume-token identity, bounded payloads, allow-listed audio hosts, rate limits |

## Guest identity

There is no registration, password, email or permanent profile.

1. A visitor enters a nickname (and optionally picks an avatar).
2. The server issues an opaque `playerId` and a random resume token for that
   room seat. The token is stored only in the player's browser.
3. Nicknames are 1–20 characters. Control characters and angle brackets are
   stripped; a duplicate name in the same room becomes `Alex (2)` automatically.
4. If the connection drops, the seat, score and host role are held for
   `RECONNECT_GRACE_MS` (60 seconds by default). Reconnecting in the same tab
   or after a refresh uses the resume token.
5. Changing the nickname in the lobby affects the next game. It does not
   silently rename a seat that is already in a room.

A resume token is never broadcast, never written to logs, and never included in
room state. A stale token is rejected instead of being allowed to impersonate a
new seat.

## Temporary rooms and invitations

Public rooms (`RAP US`, `POP 2000`, `EMO & ALT`) are always available and are
listed on the lobby. A host can also create a temporary private room:

- The room id is 10 characters of cryptographic randomness (~50 bits) and is
  used in the invitation URL: `https://blindtest.c-mo.fr/room/DXEEW2XXLD`.
- The short code is 6 characters for verbal sharing. It is a convenience, not a
  security credential; code attempts are rate-limited.
- Private rooms are unlisted. `GET /api/rooms` returns only the three public
  rooms.
- The invitation page resolves the room over HTTP before asking for a nickname.
  It handles missing, expired, full, already-started and finished rooms.
- Joining requires no Spotify or other provider authorization.

### Private room settings

The host configures a private room during creation and can edit it while the
lobby is waiting (or between games). Guests see the current settings in the
lobby and invitation page but cannot change them. Settings synchronize over the
existing room sockets and lock while `COUNTDOWN`, `PLAYING` or `REVEALING`.

| Setting | Default | Range / behaviour |
| --- | --- | --- |
| Songs in the game | 10, capped by playlist size | 1–50, never more than eligible tracks |
| Round length | 30 s | 10–30 s, never above the 30-second Apple preview |
| Hint timing | 6 s left | 1 s to one second before round end |
| Hints | on | disabled means no last-chance cue |
| Shuffle | on | off follows playlist order while preserving rotation |
| Late joining | on | off rejects new seats once the game starts; reconnects still work |
| Player limit | 16 | 2–16, cannot be lowered below connected players |

Public rooms use the defaults and cannot be edited. Private defaults are
remembered in the host's browser (`blindtest_private_settings`); the creation
and lobby dialogs both offer **Reset to defaults**. Validation is repeated on
the server, including playlist-size, round/help relationships, types, ranges,
host identity and the active-game lock.

### Late joining and refresh

- Joining during `LOBBY` or `COUNTDOWN` starts the player at zero points.
- Joining during `PLAYING` or `REVEALING` synchronizes the current clip, the
  remaining time, the player list and the scoreboard. The late player starts at
  zero points and can answer from that moment.
- Joining an `ENDED` room is allowed so the group can replay; the host can start
  another game.
- A browser refresh at `/room/<id>` attempts a resume first. If the seat
  expired, the invitation page is shown again with a clear message.

The SPA uses the History API. `client/vite.config.js` relies on Vite's SPA
fallback in development, and `vercel.json` rewrites every path to `index.html`
in production. Any other static host must do the same (see Deployment).

### Lifecycle and expiry

Room states are `LOBBY → COUNTDOWN → PLAYING → REVEALING → ENDED`, plus
`EXPIRED`. A room can be replayed from `ENDED`.

Defaults, all configurable:

| Setting | Default | Behaviour |
| --- | --- | --- |
| `RECONNECT_GRACE_MS` | 60 s | A disconnected player keeps their seat/score; then the seat is released and host ownership transfers |
| `EMPTY_ROOM_TTL_MS` | 10 min | A private room with nobody connected is closed |
| `ROOM_TTL_MS` | 6 h | A private room is closed even if active |
| `ROOM_CLEANUP_INTERVAL_MS` | 30 s | Sweeper cadence |

When a room expires, connected sockets receive `room_closed`, timers and
listeners are cleared, and a short-lived tombstone lets the invitation page say
“this room has expired” instead of showing a generic 404.

**Storage:** rooms are in memory. They do **not** survive a server restart, and a
multi-instance deployment behind a round-robin load balancer would split rooms
across processes. The current deployment target is one long-running Node
process. A restart or a multi-instance setup would require a shared store and
sticky WebSocket sessions; that infrastructure is intentionally not introduced
here.

## Playlists

### Built-in catalogs

`server/src/data/playlists.js` contains three curated catalogs of 250 tracks.
Each track has a title, artist, year, artwork, an Apple 30-second preview URL and
answer aliases. Preview URLs are external and can expire; run
`npm run check:urls --prefix server` to check them.

### Custom track lists

Choose **Create a game → Your playlist**. Supported input:

- One `Artist - Title` pair per line.
- Tab or `|` separated columns.
- CSV with a header containing `Track Name`/`Title` and `Artist Name(s)`/
  `Artist`; optional `Album Name`, `Album Release Date`/`Year` and `ISRC`.
- Headerless two-column CSV, interpreted as `Artist,Title`.

The server parses, sanitizes and deduplicates the supplied list. The full unique
track metadata is kept for the room, while only a small preview pool is resolved
at import time. Additional previews are resolved lazily when a game starts, so a
large playlist gives many song choices without trying to resolve everything at
once.

The import summary shows track, ready-preview, unavailable, duplicate and
checked/not-checked counts. A game needs at least **5** playable tracks; an
import is rejected with a clear summary if fewer survive.

Large playlists are bounded and sampled rather than blindly walked:

- up to **10,000** track metadata entries (`MAX_IMPORT_ENTRIES`);
- an initial preview pool of roughly **2 × selected rounds**, capped by
  `MAX_IMPORT_TRACKS` (60 by default);
- at most **`MAX_IMPORT_CHECKS`** initial preview checks, with small batches,
  delays and retries to avoid provider throttling;
- when a later game needs more tracks, only the missing previews are resolved
  from the full playlist, excluding songs already played in the current cycle.

The room-scoped snapshot keeps the validated metadata and grows its playable
preview cache as games are started. A round itself never calls the provider.
Snapshots expire after twelve hours and are bound to the importing browser
session for room creation.

Songs already played in the current cycle are excluded from future games. Once
every known playable track has been used, a new cycle starts; small playlists
repeat only when they cannot provide another unique set.

Exportify CSV files are detected automatically. Drop the file (or choose it)
and the `Track Name`, `Artist Name(s)`, `Album Name`, `Album Release Date` and
`ISRC` columns are mapped into the same model.

### Spotify playlist import

Spotify is used **only as a playlist metadata provider**. Audio always uses the
existing Apple iTunes preview resolver; no Spotify audio, preview URL or
playback SDK is involved, and invited players never connect Spotify.

The flow is: private room creation → “Import from Spotify” → read-only OAuth →
playlist search/selection → paginated track metadata → existing normalized
import job and preview resolution → configured private room.

Implementation details:

- Authorization Code with PKCE, state nonce and optional server-side client
  secret; scopes are only `playlist-read-private playlist-read-collaborative`.
- Spotify access and refresh tokens are kept in server memory. The browser only
  receives an opaque, short-lived import session in the URL fragment, which is
  moved into `sessionStorage` and removed from the address bar.
- Access tokens refresh automatically. Playlist and track endpoints are
  paginated; 429/5xx/401 responses are retried/refreshed with bounds.
- Playlist metadata is bounded (`SPOTIFY_MAX_PLAYLISTS`, `SPOTIFY_MAX_TRACKS`)
  and then passes through the same 180-preview-check sampling and snapshot
  pipeline as CSV imports.
- OAuth cancellation, expiry, invalid state, missing configuration, unavailable
  tracks and provider errors all return to the creation dialog with a message.

#### Spotify Developer Dashboard setup

1. Create an app at <https://developer.spotify.com/dashboard>.
2. Add these **Redirect URIs** exactly:
   - Local: `http://localhost:3001/api/spotify/callback`
   - Production: `https://blindtest-3oj0.onrender.com/api/spotify/callback`
3. Request only `playlist-read-private` and `playlist-read-collaborative`.
4. Add the Spotify account that will test the app to the development-mode user
   allow-list, or request whatever provider access your deployment requires.
5. Set the backend environment:
   - `SPOTIFY_CLIENT_ID`
   - `SPOTIFY_CLIENT_SECRET` (recommended; PKCE works without it)
   - `SPOTIFY_REDIRECT_URI` (must match the dashboard exactly)
   - `SPOTIFY_ALLOWED_ORIGINS` (e.g. `http://localhost:5173,https://blindtest.c-mo.fr`)
6. Restart/redeploy the backend. No Spotify variables are needed on Vercel.

Brief provider note: Spotify's Developer Policy restricts using the platform in
games and can require written approval for this use case. The integration is
implemented against the official API and scopes; confirm account/application
eligibility with Spotify before relying on it in production. See
[docs/spotify.md](docs/spotify.md) for the short operational note.

Spotify's MIT-licensed Exportify source informed the PKCE, pagination,
Retry-After and normalization approach. See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). CSV import remains available as
an independent fallback.

## Tech stack

| Layer | Tools |
| --- | --- |
| Server | Node.js 20+, Express, Socket.io |
| Client | React 19, Vite 6, Tailwind CSS 4 |
| Audio | Apple iTunes 30-second previews |
| Identity | Browser-local guest id + server-issued opaque resume token |
| Tests | `node:test`, a socket integration harness, mocked provider responses |

## Quick start

Requires Node.js 20 or newer.

```bash
# 1. Install dependencies for the root, server/ and client/
npm run install:all

# 2. Copy the environment template and adjust if needed
cp .env.example .env

# 3. Run the server and the client together
npm run dev
```

- Frontend: <http://localhost:5173>
- Backend (HTTP + WebSocket): <http://localhost:3001>

In development, Vite proxies `/api` and `/socket.io` to the backend, so leaving
`VITE_SERVER_URL` empty works out of the box. The server loads the repository
`.env` file (and an optional `server/.env`).

### Running services separately

```bash
npm run server   # backend only, restarts on change
npm run client   # frontend only
```

### Environment variables

| Variable | Where | Default | Description |
| --- | --- | --- | --- |
| `PORT` | server | `3001` | HTTP/WebSocket port |
| `CLIENT_ORIGIN` | server | `*` | Allowed CORS origin; set to the public client origin in production |
| `ITUNES_COUNTRY` | server | `US` | Storefront used for preview resolution |
| `RECONNECT_GRACE_MS` | server | `60000` | Seat hold after disconnect |
| `EMPTY_ROOM_TTL_MS` | server | `600000` | Empty private-room lifetime |
| `ROOM_TTL_MS` | server | `21600000` | Maximum private-room lifetime |
| `ROOM_CLEANUP_INTERVAL_MS` | server | `30000` | Sweeper interval |
| `MAX_ROOMS` | server | `300` | Total concurrent rooms |
| `MAX_PLAYERS_PER_ROOM` | server | `16` | Hard capacity ceiling for private rooms |
| `MAX_IMPORT_TRACKS` | server | `60` | Initial playable preview pool (5–200) |
| `MAX_IMPORT_CHECKS` | server | `180` | Maximum iTunes preview lookups per import |
| `MAX_IMPORT_ENTRIES` | server | `10000` | Maximum CSV/plain entries accepted |
| `IMPORT_RATE_LIMIT` | server | `12` | Imports per IP per hour |
| `CREATE_ROOM_RATE_LIMIT` | server | `15` | Room creations per IP per 10 min |
| `JOIN_RATE_LIMIT` | server | `60` | Join attempts per IP per minute |
| `CODE_RATE_LIMIT` | server | `30` | Code attempts per IP per minute |
| `GUESS_RATE_LIMIT` | server | `80` | Guesses per socket per 10 s |
| `CHAT_RATE_LIMIT` | server | `15` | Chats per socket per 10 s |
| `SETTINGS_RATE_LIMIT` | server | `40` | Settings updates per socket per 10 s |
| `IMPORT_BATCH_SIZE` | server | `3` | Preview-resolution page size |
| `SPOTIFY_CLIENT_ID` | server | empty | Enables the Spotify metadata importer |
| `SPOTIFY_CLIENT_SECRET` | server | empty | Recommended for confidential token exchange |
| `SPOTIFY_REDIRECT_URI` | server | local callback | Must exactly match the Spotify dashboard |
| `SPOTIFY_ALLOWED_ORIGINS` | server | local + production | Comma-separated browser origins allowed through OAuth |
| `SPOTIFY_SESSION_TTL_MS` | server | `7200000` | Unused Spotify import-session lifetime |
| `SPOTIFY_MAX_PLAYLISTS` | server | `500` | Playlist-list pagination cap |
| `SPOTIFY_MAX_TRACKS` | server | `2000` | Metadata track pagination/sampling cap |
| `SPOTIFY_RATE_LIMIT` | server | `90` | Spotify API requests per IP per minute |
| `VITE_SERVER_URL` | client | empty | Socket.io/API origin; empty means same origin |

Spotify secrets belong only in the backend environment. Never add them to
`VITE_*` variables or commit a filled `.env`.

## How a game works

1. A host picks a playlist and starts the game. A 2-second ready cue plays once.
2. Each round plays a preview clip for 30 seconds. Every player hears the same
   clip and sees the same clock.
3. Submitting a guess is validated independently for artist and title:
   - Artist: `300 + 15 × remaining seconds`
   - Title: `400 + 20 × remaining seconds`
   - Both in the same round: `+250` combo bonus
4. With six seconds left by default, a clue appears: the artist's initial, the
   number of words in the title, and the release year. Private hosts can change
   the timing or turn hints off.
5. A 4-second reveal shows the artwork, title, artist and year, then the next
   round starts automatically. The host can skip ahead.
6. Tracks already played in the current cycle are excluded from the next game.
   A new cycle starts only after the known playable tracks are exhausted, so
   large exported playlists do not repeat songs while enough choices remain.

A round ends early when every connected player has either solved both parts or
passed. Passing keeps the points already earned. Disconnected players do not
block the round. Players who leave explicitly lose their seat; players who
disconnect temporarily keep it for the grace period.

## Tests

```bash
npm test                  # server + client
npm test --prefix server  # server suite
npm test --prefix client  # route/identity helpers
npm run build --prefix client
```

The server suite covers:

- all three built-in playlists and imported playlist rooms;
- invitation id/code joins and guest-only joins;
- nickname validation, duplicate handling and XSS stripping;
- token-based reconnection, stale-token rejection and host transfer;
- multiple concurrent rooms, cross-room isolation and host authorization;
- room expiration/cleanup and timer teardown;
- duplicate score prevention and answer-leakage checks;
- CSV/plain parsing, full Exportify header detection, deduplication, unavailable/insufficient tracks;
- Spotify OAuth state/PKCE, callback cancellation, token refresh, playlist/track pagination, 429 retry, playlist import jobs and the complete Spotify-to-room journey with mocked provider responses;
- large-playlist sampling, preview-check budgets and async import jobs;
- 6-second default and configurable hint timing, disabled hints, round counts/durations, shuffle, late-join and player-limit settings;
- settings validation, host-only updates, real-time synchronization, reset and active-game locking;
- provider retries (`429`/`Retry-After`, `5xx`), missing previews and pagination;
- the existing gameplay regression suite.

Provider responses are mocked in automated tests. The Apple preview resolver
has also been exercised against the live iTunes Search API. Spotify’s live
OAuth/API connection requires the app credentials and allow-listed test user
described above; it has **not** been claimed as live-verified without them.
The Spotify import was exercised through the complete browser flow against a
local mock provider, including playlist selection, async import, settings and
room creation.

### Manual browser check

1. Open the lobby, enter a nickname, join a public room.
2. Create a private room from a built-in playlist; copy the invitation link.
3. Open the link in a second private/incognito window; enter a different
   nickname and join.
4. Start the game from the host window; verify synchronized rounds, typing,
   reveal, scoreboard and chat.
5. Refresh the guest window during play and verify the seat/score resume.
6. Leave and rejoin to verify host transfer and the lobby discovery copy.
7. Create a room from a pasted/Exportify CSV track list; verify the import summary, settings, and that the room refuses fewer than five playable tracks.
8. Edit settings from the host lobby and verify a second client sees the summary update.
9. With Spotify credentials configured, create a private room → Import from Spotify → authorize → search/select a playlist → import → create and start the room.

## Deployment

The client is a static build and the server is a long-running Node process, so
they are deployed separately.

### Client

```bash
npm run build --prefix client
```

Serve `client/dist` from Vercel, Netlify, Cloudflare Pages or any static host.
Set `VITE_SERVER_URL` to the public backend origin at build time.

`vercel.json` configures the install/build/output and rewrites every path to
`index.html`, which is required for `/room/<id>` direct navigation and refresh.
For another host, add the equivalent SPA fallback; otherwise invitation URLs
will 404 before React can resolve the room.

### Server

Deploy `server/` to Render, Railway, Fly.io or any VPS. Set `PORT` if required,
allow WebSocket upgrades, and set `CLIENT_ORIGIN` to the client origin.

Use one instance. In-memory rooms, timers, rate limits and resume tokens are
process-local. A restart closes every room. Horizontal scaling requires a shared
room store, shared rate limiting and sticky Socket.io sessions, none of which are
warranted for the current scale.

## Security and game integrity

- The server owns rooms, scores, timers, track selection and host decisions.
- Host checks use the live socket attached to the host seat, not a client-supplied id.
- Resume tokens are random, per-seat and only sent to their owner. They are not
  part of room snapshots or logs.
- Every socket payload is type-checked and length-bounded; guesses and chat are
  rate-limited.
- Answer keys are never included in `room_joined`, `room_update`,
  `round_started` or leaderboard payloads. Only the reveal phase contains them.
- Imported audio/artwork URLs must be HTTPS and an allow-listed Apple preview
  host; arbitrary external URLs are rejected.
- Playlist imports are bounded (entries, payload size, preview batches) and
  rate-limited per IP; room creation and code joins are also rate-limited.
- Duplicate score submissions are ignored through per-round flags.
- Nicknames and display text have control characters and angle brackets
  stripped, on top of React's output escaping.
- CORS is configurable; set `CLIENT_ORIGIN` in production.

## Project structure

```
blindtest/
├── package.json                 # Root scripts: dev, build, test, install:all
├── .env.example                 # Environment template
├── vercel.json                  # Static client SPA deployment
├── docs/spotify.md              # Feasibility findings and compliant path
├── docs/room-settings.md        # Private-room settings, defaults and lifecycle
├── THIRD_PARTY_NOTICES.md       # Exportify MIT attribution
├── design.md                    # Design decisions and visual system
├── server/
│   ├── src/
│   │   ├── index.js             # Process entry point
│   │   ├── server.js            # Express + Socket.io gateway and REST API
│   │   ├── gameEngine.js        # Rooms, rounds, timers, scoring, reconnection
│   │   ├── identity.js          # Nicknames, guest ids, resume tokens
│   │   ├── roomSettings.js      # Authoritative private-room settings
│   │   ├── playlistRegistry.js  # Built-in + imported playlist snapshots
│   │   ├── rateLimiter.js       # Process-local sliding windows
│   │   ├── spotify.js           # OAuth PKCE, token refresh, playlist metadata
│   │   ├── fuzzyMatch.js        # Normalization and Levenshtein matching
│   │   ├── import/              # Parser, resolver, job store, import service
│   │   └── data/playlists.js    # Three 250-track catalogs
│   └── test/                    # Unit, socket and regression suites
└── client/
    ├── src/
    │   ├── App.jsx              # Connection gate + path router
    │   ├── index.css            # Design tokens and component styles
    │   ├── context/
    │   │   └── SocketContext.jsx
    │   ├── lib/                 # Room links and guest identity helpers
    │   └── components/
    │       ├── Lobby.jsx
    │       ├── CreateRoomDialog.jsx
    │       ├── InviteRoom.jsx
    │       ├── GameRoom.jsx
    │       ├── AudioPlayer.jsx
    │       └── ...
    └── test/                    # Pure helper tests
```

## Data and audio

Built-in metadata and artwork are curated by hand. Imported metadata is supplied
by the host (CSV/track list) or read through the user-authorized Spotify API, then
matched to a licensed 30-second preview. Two preview providers are used — Apple's
iTunes Search API and Deezer's Search API — and the importer splits lookups
between them, falls back to the other provider on a miss, and pauses a provider
that starts refusing requests instead of failing the whole import. A run that is
cut short keeps everything it already resolved; the snapshot is created with
`summary.partial` and the remaining tracks can be resolved later.

No audio files are stored in this repository, and no third-party audio is
scraped or downloaded. Preview URLs are external and may expire or differ by
storefront (`ITUNES_COUNTRY`). Resolved previews are cached in memory and, when
`PREVIEW_CACHE_PATH` is set, in a JSON snapshot so a restart does not re-resolve
them. Playable tracks are snapshotted per room.

## Known limitations

- Spotify live validation requires provider credentials, an exact dashboard
  redirect URI and an allow-listed test user. The integration is implemented and
  tested with mocked Spotify responses, but those credentials are not present in
  this environment, so live access is not claimed.
- Spotify's Developer Policy can restrict game/quiz usage; confirm application
  eligibility with Spotify before production use.
- Apple previews are 30-second AAC clips, not full tracks. Some tracks have no
  preview, may be region-restricted, or may change availability over time.
- Imported playlists are validated against Apple's and Deezer's catalogs. A track
  available on another service may still be missing from both, and either
  provider can rate-limit a shared IP; the importer then keeps what resolved and
  reports a partial result.
- Deezer's public search endpoint has no published quota. Confirm its terms for
  commercial use before relying on it in production.
- Room state is in memory; restarts and multi-instance deployments are not
  supported without a shared store.
- The client tests cover routing and identity helpers; the multiplayer path is
  covered at the socket level rather than by a browser automation suite.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Blindtest is [MIT](LICENSE). Exportify attribution is in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
