import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Check, ExternalLink, Loader2, LogOut, Music2, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import {
  EXPORTIFY_URL,
  SPOTIFY_IMPORT_UI_ENABLED,
  SPOTIFY_SUBSCRIPTION_MESSAGE,
  takeSpotifyError
} from '../lib/spotify';

function progressCopy(progress) {
  if (!progress) return 'Preparing the Spotify import.';
  if (progress.phase === 'tracks') {
    return `Reading Spotify playlist — ${progress.processed || 0} of ${progress.total || '?'} pages.`;
  }
  if (progress.phase === 'previews') {
    return `Matching previews — ${progress.processed || 0} of ${progress.total || '?'} checked${progress.playable ? ` · ${progress.playable} playable` : ''}.`;
  }
  return 'Starting the import.';
}

export default function SpotifyImportPanel({ imported, onImported, onConnect, onSelect, onUseCsv, tracksNeeded = 10, disabled = false }) {
  const { spotifySession, spotifyStatus, spotifyPlaylists, importSpotifyPlaylist, disconnectSpotify } = useSocket();
  const [status, setStatus] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState(!SPOTIFY_IMPORT_UI_ENABLED);
  const [playlists, setPlaylists] = useState([]);
  const [loadingPlaylists, setLoadingPlaylists] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(() => takeSpotifyError());

  useEffect(() => {
    if (!SPOTIFY_IMPORT_UI_ENABLED) { setLoadingStatus(false); return; }
    let active = true;
    setLoadingStatus(true);
    spotifyStatus()
      .then(next => { if (active) { setStatus(next); setError(''); } })
      .catch(loadError => { if (active) { setStatus({ configured: true, authenticated: false }); setError(loadError.message); } })
      .finally(() => { if (active) setLoadingStatus(false); });
    return () => { active = false; };
    // Spotify methods are scoped to the current opaque session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spotifySession]);

  useEffect(() => {
    if (!status?.authenticated) { setPlaylists([]); return; }
    let active = true;
    setLoadingPlaylists(true);
    spotifyPlaylists()
      .then(result => { if (active) setPlaylists(result.playlists || []); })
      .catch(loadError => {
        if (!active) return;
        setError(loadError.message);
        if (loadError.code === 'spotify_reconnect') setStatus(previous => ({ ...previous, authenticated: false }));
      })
      .finally(() => { if (active) setLoadingPlaylists(false); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status?.authenticated, spotifySession]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return playlists;
    return playlists.filter(playlist =>
      playlist.name.toLocaleLowerCase().includes(needle) ||
      playlist.ownerName.toLocaleLowerCase().includes(needle)
    );
  }, [playlists, query]);

  const selected = playlists.find(playlist => playlist.id === selectedId);
  const reconnect = () => { setError(''); onConnect(); };
  const importSelected = async () => {
    if (!selected || importing || disabled) return;
    setImporting(true); setError(''); setProgress(null);
    try {
      const result = await importSpotifyPlaylist(selected.id, tracksNeeded, setProgress);
      onImported(result.playlist, result);
    } catch (importError) {
      setError(importError.message || 'The Spotify playlist could not be imported.');
      if (importError.code === 'spotify_reconnect') setStatus(previous => ({ ...previous, authenticated: false }));
    } finally {
      setImporting(false);
    }
  };

  if (!SPOTIFY_IMPORT_UI_ENABLED) {
    return <div className="spotify-state spotify-state-warning spotify-unavailable">
      <AlertCircle size={20} />
      <div>
        <strong>{SPOTIFY_SUBSCRIPTION_MESSAGE}</strong>
        <p>Spotify import is temporarily unavailable. Use Exportify to export your playlist as a CSV, then import it below.</p>
        <div className="spotify-unavailable-actions">
          <a className="button secondary" href={EXPORTIFY_URL} target="_blank" rel="noreferrer"><ExternalLink size={14} />Open Exportify</a>
          <button type="button" className="button primary" onClick={onUseCsv}>Use CSV import</button>
        </div>
      </div>
    </div>;
  }

  if (loadingStatus) {
    return <div className="spotify-state" role="status"><Loader2 className="spin" size={18} /><div><strong>Checking Spotify connection…</strong></div></div>;
  }

  if (!status?.configured) {
    return <div className="spotify-state spotify-state-warning">
      <AlertCircle size={18} />
      <div>
        <strong>Spotify import is not configured on this server.</strong>
        <p>Add `SPOTIFY_CLIENT_ID` and `SPOTIFY_REDIRECT_URI` on the backend, then restart it. The full setup is in the README.</p>
        {status?.missingConfiguration?.length > 0 && <span>Missing: {status.missingConfiguration.join(', ')}</span>}
        {status?.redirectUri && <span>Redirect URI currently: {status.redirectUri}</span>}
      </div>
    </div>;
  }

  if (!status?.authenticated) {
    return <div className="spotify-state">
      <span className="spotify-mark" aria-hidden="true"><Music2 size={20} /></span>
      <div>
        <strong>Connect Spotify to choose a playlist.</strong>
        <p>Read-only access to your playlists. Blindtest never receives your password or plays Spotify audio.</p>
        <button type="button" className="button spotify-connect" disabled={disabled} onClick={reconnect}><Music2 size={15} />Connect Spotify</button>
        <span className="spotify-privacy"><ShieldCheck size={12} />Only playlist metadata is read. Guests never need Spotify.</span>
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
    </div>;
  }

  return <div className="spotify-panel">
    <div className="spotify-connected">
      <span><span className="status-dot ready" />Connected to Spotify{status.displayName ? ` as ${status.displayName}` : ''}</span>
      <button type="button" className="text-button" onClick={async () => { await disconnectSpotify(); setStatus({ configured: true, authenticated: false }); setPlaylists([]); }}><LogOut size={13} />Disconnect</button>
    </div>

    {!playlists.length && loadingPlaylists
      ? <div className="spotify-state" role="status"><Loader2 className="spin" size={18} /><div><strong>Loading your playlists…</strong><p>Pagination is bounded so very large libraries stay fast.</p></div></div>
      : <>
        <label className="import-search spotify-search"><Search size={14} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search your Spotify playlists" aria-label="Search Spotify playlists" /></label>
        {loadingPlaylists && <p className="spotify-meta"><Loader2 className="spin" size={12} />Refreshing playlists…</p>}
        {!filtered.length && <div className="spotify-state"><div><strong>{query ? 'No playlists match that search.' : 'No playlists found.'}</strong><p>Try another search, or use the CSV option instead.</p></div></div>}
        <div className="spotify-playlists" role="listbox" aria-label="Spotify playlists">
          {filtered.slice(0, 120).map(playlist => <button type="button" role="option" aria-selected={selectedId === playlist.id} key={playlist.id} className={'spotify-playlist' + (selectedId === playlist.id ? ' selected' : '')} onClick={() => { setSelectedId(playlist.id); onSelect?.(); }}>
            <span className="spotify-playlist-art">{playlist.artworkUrl ? <img src={playlist.artworkUrl} alt="" loading="lazy" /> : <Music2 size={16} />}</span>
            <span className="spotify-playlist-copy"><strong>{playlist.name}</strong><small>{playlist.ownerName || 'Spotify'}{playlist.trackCount ? ` · ${playlist.trackCount} tracks` : ''}</small></span>
            {selectedId === playlist.id && <Check size={16} />}
          </button>)}
        </div>
        {filtered.length > 120 && <p className="spotify-meta">Showing the first 120 matches. Narrow the search to find more.</p>}
      </>}

    <div className="spotify-import-actions">
      <button type="button" className="button primary" disabled={!selected || importing || disabled} onClick={importSelected}>{importing ? <><Loader2 className="spin" size={15} />Importing…</> : <>Import {selected ? `“${selected.name}”` : 'playlist'} <Check size={15} /></>}</button>
      {imported && <span className="spotify-imported"><Check size={14} />{imported.summary?.playable ?? imported.tracks?.length ?? 0} playable tracks ready</span>}
    </div>

    {importing && <div className="import-progress" role="status">
      <span className="import-progress-track"><i style={{ width: progress?.total ? `${Math.max(4, Math.round((progress.processed / progress.total) * 100))}%` : '38%' }} /></span>
      <span>{progressCopy(progress)}</span>
    </div>}

    {error && <div className="import-error" role="alert"><AlertCircle size={16} /><div><strong>Spotify import failed</strong><p>{error}</p><span>Reconnect or choose another playlist.</span></div></div>}
    <p className="spotify-privacy"><ShieldCheck size={12} />Playlist metadata comes from Spotify. Audio previews come from Apple and guests do not need Spotify.</p>
    {playlists.length > 0 && <span className="spotify-external"><ExternalLink size={12} />Playlists stay in Spotify; Blindtest only reads them.</span>}
    <button type="button" className="text-button" onClick={() => { setError(''); onConnect(); }} disabled={disabled}><RefreshCw size={12} />Reconnect Spotify</button>
  </div>;
}
