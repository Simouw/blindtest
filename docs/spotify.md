# Spotify feasibility and decision record

Status: **not integrated**. This document explains why, what was audited, and
what a compliant custom-playlist path looks like in Blindtest.

Research date: December 2026. Policies and API behaviour can change; re-check the
linked sources before revisiting this decision.

## Decision

Blindtest does not use Spotify OAuth, the Spotify Web API, Spotify audio
previews, the Web Playback SDK, Spotify marks, or any Spotify Content. There is
no “Connect Spotify” button, no hidden OAuth flow, and no import endpoint that
calls Spotify.

Instead, a host supplies an independent track list and the server resolves
licensed 30-second previews from Apple's public iTunes Search API — the same
audio source already used by the built-in catalogs. This keeps the game
account-free and avoids presenting an unsupported integration as functional.

## Evidence

### 1. Spotify's Developer Policy prohibits games and quizzes

The [Spotify Developer Policy](https://developer.spotify.com/policy), effective
15 May 2025, says in section III (“Some prohibited applications”):

> 2. Do not create a game, including trivia quizzes.

This is a policy prohibition, not a technical limitation. A blindtest is
unambiguously a trivia quiz. Requesting OAuth scopes, using public playlist
metadata, or only importing a playlist before gameplay does not change the
nature of the product. Spotify's community threads repeatedly confirm the same
reading for Hitster-style and private-room music-guessing games.

A request for an exception would need to come from Spotify in writing; none is
assumed here.

### 2. Spotify policy restricts audio previews and streaming

[Section V of the Developer Policy](https://developer.spotify.com/policy#v-widgets-and-audio-preview-clips)
limits Audio Preview Clips to promoting the underlying content. They may not be
offered as a standalone service or used for “personalization or messaging
products.” Section IV.1 requires Spotify Premium for streaming sound
recordings; only Widgets and Audio Preview Clips can be available to free users,
to the extent the platform offers them.

A game that plays clips to a room is not a promotional preview widget, and a
streaming implementation would require every participant to have Premium and
authenticate. That directly conflicts with the requirement that invited players
need no Spotify account.

### 3. New Web API applications lost 30-second preview URLs

Spotify's [“Introducing some changes to our Web API”](https://developer.spotify.com/blog/2024-11-27-changes-to-the-web-api)
(27 November 2024) removed several fields and endpoints for new applications,
including 30-second preview URLs in multi-get responses. The current
[Get Playlist reference](https://developer.spotify.com/documentation/web-api/reference/get-playlist)
marks `preview_url` as deprecated and nullable. Even if a host authorized an
import, a newly registered app cannot rely on Spotify to supply playable clips.

Existing apps with extended access predating the change are not a viable design
for a new open-source deployment: the access is app-specific and cannot be
transferred.

### 4. Development mode is not a launch path

Spotify development/sandbox mode limits an app to a small allow-list of users and
requires the app owner to manage testers. Moving beyond it requires Spotify
review and quota approval. An app whose core use case is a prohibited game would
not pass that review. Building the feature “just for development mode” would
still violate the policy and would not deliver the intended public flow.

### 5. Direct public-playlist URL import is not a compliant workaround

Technically, public playlist metadata can be read with an app access token
(Client Credentials) or a user token, subject to pagination and market rules.
But:

- the request is still Spotify Platform use in a game, which section III.2
  prohibits;
- playlist items can be `null`, local, region-restricted or episodes;
- `preview_url` is not available to new apps;
- Spotify audio cannot be distributed to room participants;
- a public playlist URL alone does not provide licensed playable audio.

Implementing it would add policy risk and still fail the actual gameplay
requirement. It was therefore not implemented.

## What was studied

### Blindtest

The existing application already separated metadata from playback:

- `server/src/data/playlists.js` stores curated metadata plus Apple preview URLs;
- `server/src/gameEngine.js` selects 10 tracks and sends only a `previewUrl` and
  artwork during a round, never title/artist before reveal;
- `client/src/components/AudioPlayer.jsx` plays and re-syncs a 30-second media
  element;
- `server/src/fuzzyMatch.js` handles artist/title matching.

The extension reuses that model: imported metadata becomes a playlist snapshot,
previews are resolved once, and the existing engine consumes both built-in and
imported playlists identically.

### Exportify (MIT)

Exportify was inspected for its actual implementation, not just its README:

- `src/auth.ts`: Authorization Code with PKCE, code verifier/challenge, token
  expiry margin, refresh-token rotation and a single in-flight refresh.
- `src/helpers.ts`: one request limiter, bounded retries for network errors,
  honouring `Retry-After` on 429, backoff for 5xx, and redaction of tokens in
  error reports.
- `src/components/data/PlaylistsData.ts`: offset/limit pagination with
  placeholders for unloaded entries and a search filter.
- `src/components/data/TracksBaseData.ts`: playlist-item pagination, filtering
  null tracks, excluding local/unavailable entries, and normalizing title,
  artist, album, release date, artwork and ISRC.

Blindtest's server importer reuses the **approach** (bounded pages, Retry-After,
server-side normalization, explicit unavailable/duplicate counts) but not
Spotify-specific client code or OAuth. Exportify's MIT notice is preserved in
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

## The compliant path implemented instead

1. The host pastes an independent track list or CSV, or imports a file they
   already own.
2. The server parses and deduplicates up to `MAX_IMPORT_TRACKS` entries.
3. Each candidate is matched to an Apple iTunes Search result. The match must
   have an acceptable title/artist similarity and an HTTPS preview URL on an
   allow-listed Apple preview host.
4. Unavailable tracks are excluded and counted. Fewer than five playable tracks
   rejects the import with a summary.
5. The playable set becomes an immutable room-scoped snapshot. Gameplay performs
   no provider calls.
6. No Spotify account, token, client secret or participant authorization is
   involved.

This is not a claim that every track in the world is available. Apple preview
availability varies by storefront and time; the UI reports that honestly.

## If Spotify integration is required later

Do not implement it without a written policy exception or a different licensed
agreement. A compliant revisit would need, at minimum:

1. **Spotify's written approval** for a music-quiz/game use case, or a separate
   commercial agreement that covers it.
2. **Playback rights** for the territory and audience, not merely metadata API
   access. The Web Playback SDK only streams for authenticated Premium users;
   any alternative must be separately licensed.
3. **A revised identity model** if Spotify accounts become mandatory, which
   conflicts with the current account-free requirement. At most, Spotify could
   remain an optional host-only import step; guests must still join with a
   nickname.
4. **A policy-compliant attribution/design review** covering Spotify marks,
   links back to content, artwork/metadata display and data retention.
5. **A safe token architecture**: server-side Authorization Code with PKCE or a
   server-held refresh token, never client secrets or tokens in URLs/logs, and
   never distribution of tokens to other room participants.
6. **Tests against real credentials** in a dedicated non-production app, plus
   mocked tests. Until that exists, documentation must say “not validated with
   Spotify.”

Alternative compliant sources to evaluate for a richer catalog:

- licensed 30-second preview APIs with terms that permit games;
- a commercial music-licensing provider;
- self-hosted clips the operator has explicit rights to use;
- community/independent catalogs with per-track playback permission.

## Sources

- Spotify Developer Policy (effective 15 May 2025): <https://developer.spotify.com/policy>
- Web API changes, 27 November 2024: <https://developer.spotify.com/blog/2024-11-27-changes-to-the-web-api>
- Get Playlist (deprecated `preview_url`): <https://developer.spotify.com/documentation/web-api/reference/get-playlist>
- Spotify Developer Terms: <https://developer.spotify.com/terms>
- Spotify compliance tips: <https://developer.spotify.com/compliance-tips>
- Exportify source and MIT license: <https://github.com/watsonbox/exportify>
