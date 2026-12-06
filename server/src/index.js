import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { createBlindtestServer } from './server.js';
import { PLAYLISTS } from './data/playlists.js';

// Load the repository-level .env first, then a server-local one if present.
dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });
dotenv.config();

const port = process.env.PORT || 3001;
const { start, spotify } = createBlindtestServer();

const address = await start(port);
const actualPort = typeof address === 'object' && address ? address.port : port;
console.log(`[Server] Blindtest started on http://localhost:${actualPort}`);
console.log(`[Playlists] Loaded: RAP US (${PLAYLISTS.rap_us?.tracks?.length || 0} tracks), POP 2000 (${PLAYLISTS.pop_2000?.tracks?.length || 0} tracks) & EMO ALT (${PLAYLISTS.emo_alt?.tracks?.length || 0} tracks)`);
console.log(`[Spotify] Metadata import ${spotify.configured ? 'enabled' : 'not configured (set SPOTIFY_CLIENT_ID and SPOTIFY_REDIRECT_URI)'}`);
