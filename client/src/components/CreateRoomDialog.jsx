import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, Check, ExternalLink, FileText, Loader2, Music2, Search, Settings2, Sparkles, Upload, X } from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import { nicknameError } from '../lib/identity';
import {
  SETTINGS_LIMITS,
  clampSettings,
  defaultSettingsForPlaylist,
  loadPrivateSettings,
  maxRoundsForPlaylist,
  savePrivateSettings,
  settingsChips,
  validateClientSettings
} from '../lib/roomSettings';
import { RoomSettingsFields } from './RoomSettingsFields';
import SpotifyImportPanel from './SpotifyImportPanel';
import { lockDialogScroll, releaseDialogScroll, skipNextScrollRestore, unlockDialogScroll } from '../lib/dialog';
import { clearSpotifyDraft, loadSpotifyDraft, saveSpotifyDraft, startSpotifyAuth, EXPORTIFY_URL, SPOTIFY_IMPORT_UI_ENABLED } from '../lib/spotify';

export const BUILT_IN_OPTIONS = [
  { id: 'rap_us', title: 'Rap US', subtitle: 'Classics & current', theme: 'rap' },
  { id: 'pop_2000', title: '2000s Pop', subtitle: 'The songs you grew up on', theme: 'pop' },
  { id: 'emo_alt', title: 'Emo & Alt', subtitle: 'From goth to new gen', theme: 'emo' }
];

const COVERS = {
  rap_us: <>RAP<br />US<span>CLASSICS / CURRENT</span></>,
  pop_2000: <>POP<br /><i>00s</i><span>THE THROWBACK COLLECTION</span></>,
  emo_alt: <>EMO<br />ALT<span>OLD / NEW / LOUD</span></>
};

function fileText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('That file could not be read.'));
    reader.readAsText(file);
  });
}

function Summary({ summary }) {
  if (!summary) return null;
  const items = [
    ['Tracks', summary.unique ?? summary.discovered],
    ['Ready now', summary.playable],
    ['No preview', summary.unavailable],
    ['Duplicates', summary.duplicatesRemoved]
  ];
  if (summary.checked !== undefined) items.push(['Checked', summary.checked]);
  if (summary.notChecked > 0) items.push(['Not checked', summary.notChecked]);
  const partialNote = summary.partial
    ? 'One preview provider was unavailable, so the rest of the list was left unchecked. Import it again later to add the remaining tracks.'
    : null;
  return <>
    <div className="import-summary" aria-label="Import summary">
      {items.map(([label, value]) => <div key={label} className={label === 'Ready now' ? 'summary-playable' : ''}><strong>{value ?? 0}</strong><span>{label}</span></div>)}
    </div>
    {partialNote ? <p className="import-help">{partialNote}</p> : null}
  </>;
}

export default forwardRef(function CreateRoomDialog({ nickname, avatar, rooms = [] }, ref) {
  const { createRoom, importPlaylist, pending } = useSocket();
  const dialog = useRef(null);
  const roomInput = useRef(null);
  const fileInput = useRef(null);
  const [roomName, setRoomName] = useState('Friday night');
  const [selected, setSelected] = useState('rap_us');
  const [importName, setImportName] = useState('');
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [importError, setImportError] = useState('');
  const [importErrorDetails, setImportErrorDetails] = useState(null);
  const [imported, setImported] = useState(null);
  const [importedSource, setImportedSource] = useState('');
  const [spotifyMeta, setSpotifyMeta] = useState(null);
  const [filter, setFilter] = useState('');
  const [touched, setTouched] = useState(false);
  const [settings, setSettings] = useState(loadPrivateSettings);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsError, setSettingsError] = useState('');

  useImperativeHandle(ref, () => ({
    open(options = {}) {
      setTouched(false);
      const draft = loadSpotifyDraft();
      if (draft) {
        if (draft.roomName) setRoomName(draft.roomName);
        if (draft.settings) setSettings(prev => clampSettings({ ...prev, ...draft.settings }, maxRounds));
        setSelected('spotify');
        clearSpotifyDraft();
      } else if (options.select) {
        setSelected(options.select);
      }
      lockDialogScroll();
      dialog.current?.showModal();
      if (window.matchMedia('(min-width: 901px) and (pointer: fine)').matches) {
        requestAnimationFrame(() => { roomInput.current?.focus(); roomInput.current?.select(); });
      }
    },
    close() { dialog.current?.close(); }
  }));

  useEffect(() => () => releaseDialogScroll(), []);

  const resetImport = () => {
    setImported(null); setImportedSource(''); setImportError(''); setImportErrorDetails(null); setFilter('');
  };

  const changeText = value => { setImportText(value); if (importedSource === 'import') resetImport(); };

  const runImport = async event => {
    event.preventDefault();
    if (importing || !importText.trim()) return;
    setImporting(true); setImportError(''); setImportErrorDetails(null); setImported(null); setImportProgress(null);
    try {
      const result = await importPlaylist(
        { name: importName.trim() || `${nickname || 'Host'}'s playlist`, text: importText, tracksNeeded: effectiveSettings.rounds },
        progress => setImportProgress(progress)
      );
      setImported(result.playlist);
      setImportedSource('import');
      setSelected('import');
    } catch (error) {
      setImportError(error.message || 'The playlist could not be imported.');
      setImportErrorDetails(error.details || null);
    } finally {
      setImporting(false); setImportProgress(null);
    }
  };

  const chooseFile = async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 8_000_000) {
      setImportError('That file is too large. Use a text or CSV file under 8 MB.');
      event.target.value = '';
      return;
    }
    try {
      const text = await fileText(file);
      changeText(text);
      if (!importName) setImportName(file.name.replace(/\.[^.]+$/, '').slice(0, 60));
    } catch (error) {
      setImportError(error.message);
    } finally {
      event.target.value = '';
    }
  };

  const dropFile = async event => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    if (file.size > 8_000_000) {
      setImportError('That file is too large. Use a text or CSV file under 8 MB.');
      return;
    }
    try {
      const text = await fileText(file);
      changeText(text);
      if (!importName) setImportName(file.name.replace(/\.[^.]+$/, '').slice(0, 60));
    } catch (error) {
      setImportError(error.message);
    }
  };

  const submit = event => {
    event.preventDefault();
    setTouched(true);
    const playlistId = (selected === 'import' || selected === 'spotify') ? activeImported?.id : selected;
    const validation = validateClientSettings(effectiveSettings, { maxRounds, currentPlayers: 1 });
    if (validation) { setSettingsError(validation); setShowSettings(true); return; }
    setSettingsError('');
    if (!playlistId || nicknameError(nickname) || !roomName.trim() || pending) return;
    savePrivateSettings(effectiveSettings);
    createRoom(roomName.trim(), playlistId, nickname.trim(), avatar, effectiveSettings);
    skipNextScrollRestore();
    dialog.current?.close();
  };

  const nameIsValid = !nicknameError(nickname);
  const activeImported = (selected === 'import' && importedSource === 'import') || (selected === 'spotify' && importedSource === 'spotify')
    ? imported
    : null;
  const playlistReady = !['import', 'spotify'].includes(selected) || Boolean(activeImported);
  const visibleTracks = activeImported?.tracks?.filter(track =>
    !filter.trim() || `${track.artist} ${track.title}`.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase())
  ).slice(0, 40) || [];

  const selectedRoom = rooms.find(candidate => candidate.playlistId === selected && candidate.isDefault);
  const playlistTrackCount = ['import', 'spotify'].includes(selected)
    ? (activeImported?.summary?.unique || activeImported?.summary?.playable || activeImported?.tracks?.length || SETTINGS_LIMITS.rounds.max)
    : (selectedRoom?.totalCatalogTracks || 250);
  const maxRounds = maxRoundsForPlaylist(playlistTrackCount);
  const effectiveSettings = clampSettings(settings, maxRounds);

  useEffect(() => {
    setSettings(previous => clampSettings(previous, maxRounds));
  }, [maxRounds]);

  return <dialog ref={dialog} className="room-dialog create-room-dialog" aria-labelledby="create-room-title" onClose={unlockDialogScroll} onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}>
    <form onSubmit={submit}>
      <div className="section-heading"><div><span className="eyebrow">NEW PRIVATE ROOM</span><h2 id="create-room-title">Make it a music night.</h2></div><button type="button" className="icon-button" data-slot="dialog-close" aria-label="Close create room" onClick={() => dialog.current.close()}><X size={20} /></button></div>
      <p className="dialog-lead">Choose a playlist, share one link, and start when everyone is in. Rooms are unlisted and invitation-only.</p>

      <label htmlFor="room-name">Room name</label>
      <input ref={roomInput} id="room-name" value={roomName} onChange={event => setRoomName(event.target.value)} maxLength={40} required placeholder="Friday night" />

      <fieldset className="playlist-choice">
        <legend>Playlist</legend>
        <div className="playlist-choice-grid">
          {BUILT_IN_OPTIONS.map(option => {
            const room = rooms.find(candidate => candidate.playlistId === option.id && candidate.isDefault);
            return <button type="button" key={option.id} className={'choice-card ' + option.theme + (selected === option.id ? ' selected' : '')} aria-pressed={selected === option.id} onClick={() => { setSelected(option.id); }}>
              <span className="choice-cover" aria-hidden="true"><span>{COVERS[option.id]}</span></span>
              <span className="choice-copy"><strong>{option.title}</strong><small>{option.subtitle}</small><em>{room?.totalCatalogTracks ? `${room.totalCatalogTracks} tracks` : 'Built in'}</em></span>
              {selected === option.id && <Check className="choice-check" size={16} />}
            </button>;
          })}
          <button type="button" className={'choice-card spotify-choice' + (selected === 'spotify' ? ' selected' : '')} aria-pressed={selected === 'spotify'} onClick={() => setSelected('spotify')}>
            <span className="choice-cover spotify-cover" aria-hidden="true"><Music2 size={25} /></span>
            <span className="choice-copy"><strong>Import from Spotify</strong><small>{SPOTIFY_IMPORT_UI_ENABLED ? 'Browse your personal playlists' : 'Temporarily unavailable — use CSV'}</small><em>{importedSource === 'spotify' && imported ? `${imported.summary.playable} playable tracks` : 'Spotify metadata'}</em></span>
            {selected === 'spotify' && <Check className="choice-check" size={16} />}
          </button>
          <button type="button" className={'choice-card import-choice' + (selected === 'import' ? ' selected' : '')} aria-pressed={selected === 'import'} onClick={() => setSelected('import')}>
            <span className="choice-cover import-cover" aria-hidden="true">{importedSource === 'import' && imported?.tracks?.[0]?.artworkUrl ? <img src={imported.tracks[0].artworkUrl} alt="" /> : <Upload size={25} />}</span>
            <span className="choice-copy"><strong>CSV or track list</strong><small>Paste a list or Exportify CSV</small><em>{importedSource === 'import' && imported ? `${imported.summary.playable} playable tracks` : 'Import tracks'}</em></span>
            {selected === 'import' && <Check className="choice-check" size={16} />}
          </button>
        </div>
      </fieldset>

      {selected === 'spotify' && <section className="import-panel spotify-import-panel" aria-labelledby="spotify-heading">
        <div className="import-panel-heading"><div><span className="eyebrow">SPOTIFY METADATA</span><h3 id="spotify-heading">Import from Spotify</h3></div>{activeImported && <span className="import-ready"><Check size={13} />Ready</span>}</div>
        <SpotifyImportPanel
          imported={activeImported}
          disabled={pending}
          tracksNeeded={effectiveSettings.rounds}
          onConnect={() => {
            saveSpotifyDraft({ roomName, settings: effectiveSettings, selected: 'spotify' });
            startSpotifyAuth();
          }}
          onImported={(playlist, result) => {
            setImported(playlist);
            setImportedSource('spotify');
            setSpotifyMeta(result?.spotify || null);
            setSelected('spotify');
          }}
          onSelect={() => {
            if (importedSource === 'spotify') { setImported(null); setImportedSource(''); }
            setSpotifyMeta(null);
          }}
          onUseCsv={() => setSelected('import')}
        />
        {activeImported && <>
          <Summary summary={activeImported.summary} />
          {activeImported.summary?.unique > activeImported.summary?.playable && <p className="import-more">{activeImported.summary.unique} tracks in this playlist · {activeImported.summary.playable} previews ready now. More previews are fetched when a game starts.</p>}
          {spotifyMeta?.truncated && <p className="import-more">Spotify reported {spotifyMeta.sourceTrackCount} tracks; sampled {spotifyMeta.fetchedTracks} metadata entries to keep the import bounded.</p>}
          {activeImported.summary?.stoppedEarly && <p className="import-more">Large playlist: checked {activeImported.summary.checked} tracks and stopped after finding enough playable previews. {activeImported.summary.notChecked} entries were not checked.</p>}
          {activeImported.tracks?.length > 0 && <div className="import-tracks-preview">
            <div className="import-tracks-tools"><strong>{activeImported.name}</strong><label className="import-search"><Search size={14} /><input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Search imported tracks" aria-label="Search imported tracks" /></label></div>
            <ul>{visibleTracks.map(track => <li key={track.id}><span className="import-track-art">{track.artworkUrl ? <img src={track.artworkUrl} alt="" loading="lazy" /> : <Music2 size={13} />}</span><span><strong>{track.title}</strong><small>{track.artist}{track.year ? ` · ${track.year}` : ''}</small></span></li>)}</ul>
            {activeImported.tracks.length > visibleTracks.length && <p className="import-more">Showing {visibleTracks.length} of {activeImported.tracks.length} tracks.</p>}
          </div>}
        </>}
      </section>}

      {selected === 'import' && <section className="import-panel" aria-labelledby="import-heading">
        <div className="import-panel-heading"><div><span className="eyebrow">CUSTOM TRACK LIST</span><h3 id="import-heading">Bring your own songs</h3></div>{activeImported && <span className="import-ready"><Check size={13} />Ready</span>}</div>
        <div className="exportify-callout">
          <div><span className="eyebrow">SPOTIFY PLAYLIST → CSV</span><strong>Export it with Exportify, then drop the CSV here.</strong><p>Exportify opens in a new tab and gives you a CSV Blindtest can read automatically.</p></div>
          <a className="button secondary" href={EXPORTIFY_URL} target="_blank" rel="noreferrer"><ExternalLink size={15} />Open Exportify</a>
        </div>
        <p className="import-help">One song per line as <code>Artist - Title</code>, or a CSV with <code>Track Name</code> and <code>Artist Name(s)</code> columns. We validate each track against licensed 30-second previews.</p>
        <div className={`import-dropzone ${dragging ? 'is-dragging' : ''}`} onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={dropFile}>
          <FileText size={18} />
          <div><strong>Drop an Exportify CSV here</strong><span>…or paste a track list below. Exportify column names are detected automatically.</span></div>
          <button type="button" className="button secondary" onClick={() => fileInput.current?.click()}><Upload size={15} />Choose file</button>
          <input ref={fileInput} type="file" accept=".csv,.txt,text/csv,text/plain" onChange={chooseFile} hidden />
        </div>
        <div className="import-name-row">
          <label htmlFor="import-name">Playlist name</label>
          <input id="import-name" value={importName} onChange={event => setImportName(event.target.value)} maxLength={60} placeholder="My Friday mix" />
        </div>
        <label htmlFor="import-tracks">Track list</label>
        <textarea id="import-tracks" value={importText} onChange={event => changeText(event.target.value)} rows={6} placeholder={'Daft Punk - One More Time\nNelly - Hot in Herre\n...'} spellCheck={false} />
        <div className="import-actions">
          <button type="button" className="button secondary" onClick={runImport} disabled={importing || !importText.trim()}>{importing ? <><Loader2 className="spin" size={15} />Checking previews…</> : <><Sparkles size={15} />Validate tracks</>}</button>
        </div>
        {importing && <div className="import-progress" role="status">
          <span className="import-progress-track"><i style={{ width: importProgress?.total ? `${Math.max(4, Math.round((importProgress.processed / importProgress.total) * 100))}%` : '38%' }} /></span>
          <span>{importProgress?.processed ? `Checked ${importProgress.processed} of ${importProgress.total}${importProgress.playable ? ` · ${importProgress.playable} playable` : ''}` : 'Parsing the list and preparing preview checks. Large playlists are sampled across the whole list.'}</span>
        </div>}
        {importError && <div className="import-error" role="alert"><AlertCircle size={16} /><div><strong>Import failed</strong><p>{importError}</p><span>Adjust the list or choose one of the built-in playlists above.</span>{importErrorDetails?.summary && <Summary summary={importErrorDetails.summary} />}</div></div>}
        {activeImported && <>
          <Summary summary={activeImported.summary} />
          {activeImported.summary?.unique > activeImported.summary?.playable && <p className="import-more">{activeImported.summary.unique} tracks in this playlist · {activeImported.summary.playable} previews ready now. More previews are fetched when a game starts.</p>}
          {activeImported.summary?.stoppedEarly && <p className="import-more">Large playlist: checked {activeImported.summary.checked} tracks and stopped after finding enough playable previews. {activeImported.summary.notChecked} entries were not checked.</p>}
          {activeImported.tracks?.length > 0 && <div className="import-tracks-preview">
            <div className="import-tracks-tools"><strong>{activeImported.name}</strong><label className="import-search"><Search size={14} /><input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Search imported tracks" aria-label="Search imported tracks" /></label></div>
            <ul>{visibleTracks.map(track => <li key={track.id}><span className="import-track-art">{track.artworkUrl ? <img src={track.artworkUrl} alt="" loading="lazy" /> : <Music2 size={13} />}</span><span><strong>{track.title}</strong><small>{track.artist}{track.year ? ` · ${track.year}` : ''}</small></span></li>)}</ul>
            {activeImported.tracks.length > visibleTracks.length && <p className="import-more">Showing {visibleTracks.length} of {activeImported.tracks.length} tracks.</p>}
          </div>}
        </>}
        <details className="import-policy"><summary>Importing from Spotify</summary><p>Direct Spotify login is not available: Spotify's Developer Policy prohibits games, including trivia quizzes, and that applies even to metadata-only use. Export the playlist with <a href="https://github.com/watsonbox/exportify" target="_blank" rel="noreferrer">Exportify</a>, then drop its CSV here. Importing your own exported file is the compliant path; playback still uses Apple's licensed previews.</p></details>
      </section>}

      <section className="create-settings" aria-labelledby="create-settings-heading">
        <div className="create-settings-heading">
          <div><span className="eyebrow">GAME SETTINGS</span><h3 id="create-settings-heading">Shape the game</h3></div>
          <button type="button" className="text-button" aria-expanded={showSettings} onClick={() => setShowSettings(value => !value)}><Settings2 size={14} />{showSettings ? 'Hide options' : 'Customize'}</button>
        </div>
        <div className="settings-chips" aria-label="Current game settings">
          {settingsChips(effectiveSettings).map(chip => <span key={chip.key}>{chip.label}</span>)}
        </div>
        {showSettings && <RoomSettingsFields
          settings={effectiveSettings}
          onChange={value => { setSettings(value); setSettingsError(''); }}
          maxRounds={maxRounds}
          maxPlayers={16}
          currentPlayers={1}
          disabled={pending}
          onReset={() => { setSettings(defaultSettingsForPlaylist(maxRounds)); setSettingsError(''); }}
        />}
        {settingsError && <p className="field-error" role="alert">{settingsError}</p>}
      </section>

      {!nameIsValid && <p className="field-error">{nicknameError(nickname)}</p>}
      {touched && ['import', 'spotify'].includes(selected) && !activeImported && <p className="field-error">{selected === 'spotify' ? 'Import a Spotify playlist before creating the room.' : 'Validate a track list before creating the room.'}</p>}
      <div className="dialog-submit-bar">
        <button className="button primary full-width dialog-submit" disabled={!nameIsValid || !roomName.trim() || !playlistReady || pending}>{pending ? <><Loader2 className="spin" size={16} />Creating…</> : <>Create and enter <ArrowRight size={16} /></>}</button>
      </div>
    </form>
  </dialog>;
});
