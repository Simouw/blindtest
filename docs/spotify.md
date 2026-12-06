# Spotify metadata import

Status: **implemented**, live connection pending Spotify app credentials and
allow-list access. Spotify supplies playlist metadata only; Apple supplies audio.

## Architecture

```
private room creation
  -> Spotify OAuth (Authorization Code + PKCE, optional client secret)
  -> GET /me/playlists (paginated, read-only)
  -> GET /playlists/{id} + /items (paginated track metadata)
  -> normalized Blindtest tracks
  -> existing import job (bounded preview sampling)
  -> existing Apple iTunes preview resolver
  -> PlaylistRegistry snapshot -> GameManager room
```

Invited players never connect Spotify. No Spotify audio, preview URL, Web
Playback SDK or Premium requirement is used.

## Security

- Scopes are only `playlist-read-private` and `playlist-read-collaborative`.
- PKCE verifier and OAuth state stay in server memory; state expires after ten
  minutes and is single-use.
- Access and refresh tokens are held in server memory only. They are never sent
  to the browser, included in room state, logged, or shared with players.
- The callback returns an opaque import-session id in the URL fragment. The
  client moves it to `sessionStorage` and removes it from the address bar.
- Import sessions expire after `SPOTIFY_SESSION_TTL_MS` of inactivity.
- Access tokens refresh automatically. Refresh failure invalidates the session
  and asks the host to reconnect.
- Playlist and track endpoints paginate; 401 refreshes once, 429 honours
  `Retry-After`, and 5xx errors retry with a bounded backoff.
- Full playlist metadata is retained in the room snapshot. Only a small preview
  pool is resolved on import; missing previews are resolved lazily when needed
  for a later game, never during a live round.
- Playlist/import payloads are bounded (`SPOTIFY_MAX_PLAYLISTS`,
  `SPOTIFY_MAX_TRACKS`, existing `MAX_IMPORT_*`).
- OAuth is restricted to `SPOTIFY_ALLOWED_ORIGINS` so an attacker cannot make
  the callback leak a session to an arbitrary site.

## Provider configuration

1. Create an app at <https://developer.spotify.com/dashboard>.
2. Add the exact redirect URIs:
   - local: `http://localhost:3001/api/spotify/callback`
   - production: `https://blindtest-3oj0.onrender.com/api/spotify/callback`
3. Select only:
   - `playlist-read-private`
   - `playlist-read-collaborative`
4. In development mode, add the Spotify account(s) that will test the app to the
   user allow-list. Public/expanded access may require Spotify approval.
5. Configure the backend:
   ```
   SPOTIFY_CLIENT_ID=...
   SPOTIFY_CLIENT_SECRET=...          # recommended
   SPOTIFY_REDIRECT_URI=https://blindtest-3oj0.onrender.com/api/spotify/callback
   SPOTIFY_ALLOWED_ORIGINS=https://blindtest.c-mo.fr
   ```
   Local values use `http://localhost:3001/api/spotify/callback` and
   `http://localhost:5173`.
6. Restart/redeploy the server. `GET /api/spotify/status` reports whether it is
   configured and whether a caller has a valid import session.

No Spotify variables are needed on Vercel. The client calls the Render backend.

## Provider restrictions

Spotify's Developer Policy restricts using the Spotify Platform in games, and
metadata-only use does not necessarily avoid that restriction. Confirm the
application's eligibility or obtain written approval from Spotify before relying
on the integration in production. Blindtest does not bypass access controls and
does not use Spotify audio.

## Validation status

Automated tests cover the authorization URL/state/PKCE, callback cancellation,
token refresh, playlist and track pagination, 429 retries, metadata
normalization, async import jobs, room creation and the complete mocked Spotify
journey. The UI was exercised in a real browser against a local mock Spotify
service. A live Spotify connection has **not** been verified because credentials
and an allow-listed test account are not available in this environment.
