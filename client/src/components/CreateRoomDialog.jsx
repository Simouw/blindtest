import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, Check, FileText, Loader2, Music2, Search, Sparkles, Upload, X } from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import { nicknameError } from '../lib/identity';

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
    ['Found', summary.discovered],
    ['Playable', summary.playable],
    ['No preview', summary.unavailable],
    ['Duplicates', summary.duplicatesRemoved]
  ];
  return <div className="import-summary" aria-label="Import summary">
    {items.map(([label, value]) => <div key={label} className={label === 'Playable' ? 'summary-playable' : ''}><strong>{value ?? 0}</strong><span>{label}</span></div>)}
  </div>;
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
  const [importError, setImportError] = useState('');
  const [importErrorDetails, setImportErrorDetails] = useState(null);
  const [imported, setImported] = useState(null);
  const [filter, setFilter] = useState('');
  const [touched, setTouched] = useState(false);

  useImperativeHandle(ref, () => ({
    open() {
      setTouched(false);
      dialog.current?.showModal();
      requestAnimationFrame(() => { roomInput.current?.focus(); roomInput.current?.select(); });
    },
    close() { dialog.current?.close(); }
  }));

  const resetImport = () => {
    setImported(null); setImportError(''); setImportErrorDetails(null); setFilter('');
  };

  const changeText = value => { setImportText(value); if (imported) resetImport(); };

  const runImport = async event => {
    event.preventDefault();
    if (importing || !importText.trim()) return;
    setImporting(true); setImportError(''); setImportErrorDetails(null); setImported(null);
    try {
      const result = await importPlaylist({ name: importName.trim() || `${nickname || 'Host'}'s playlist`, text: importText });
      setImported(result.playlist);
      setSelected('import');
    } catch (error) {
      setImportError(error.message || 'The playlist could not be imported.');
      setImportErrorDetails(error.details || null);
    } finally {
      setImporting(false);
    }
  };

  const chooseFile = async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 1_000_000) {
      setImportError('That file is too large. Use a text or CSV file under 1 MB.');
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

  const submit = event => {
    event.preventDefault();
    setTouched(true);
    const playlistId = selected === 'import' ? imported?.id : selected;
    if (!playlistId || nicknameError(nickname) || !roomName.trim() || pending) return;
    createRoom(roomName.trim(), playlistId, nickname.trim(), avatar);
    dialog.current?.close();
  };

  const nameIsValid = !nicknameError(nickname);
  const playlistReady = selected !== 'import' || Boolean(imported);
  const visibleTracks = imported?.tracks?.filter(track =>
    !filter.trim() || `${track.artist} ${track.title}`.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase())
  ).slice(0, 40) || [];

  return <dialog ref={dialog} className="room-dialog create-room-dialog" aria-labelledby="create-room-title" onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}>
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
          <button type="button" className={'choice-card import-choice' + (selected === 'import' ? ' selected' : '')} aria-pressed={selected === 'import'} onClick={() => setSelected('import')}>
            <span className="choice-cover import-cover" aria-hidden="true">{imported?.tracks?.[0]?.artworkUrl ? <img src={imported.tracks[0].artworkUrl} alt="" /> : <Upload size={25} />}</span>
            <span className="choice-copy"><strong>Your playlist</strong><small>Paste a track list or CSV</small><em>{imported ? `${imported.summary.playable} playable tracks` : 'Import tracks'}</em></span>
            {selected === 'import' && <Check className="choice-check" size={16} />}
          </button>
        </div>
      </fieldset>

      {selected === 'import' && <section className="import-panel" aria-labelledby="import-heading">
        <div className="import-panel-heading"><div><span className="eyebrow">CUSTOM TRACK LIST</span><h3 id="import-heading">Bring your own songs</h3></div>{imported && <span className="import-ready"><Check size={13} />Ready</span>}</div>
        <p className="import-help">One song per line as <code>Artist - Title</code>, or a CSV with <code>Track Name</code> and <code>Artist Name(s)</code> columns. We validate each track against licensed 30-second previews.</p>
        <div className="import-name-row">
          <label htmlFor="import-name">Playlist name</label>
          <input id="import-name" value={importName} onChange={event => setImportName(event.target.value)} maxLength={60} placeholder="My Friday mix" />
        </div>
        <label htmlFor="import-tracks">Track list</label>
        <textarea id="import-tracks" value={importText} onChange={event => changeText(event.target.value)} rows={6} placeholder={'Daft Punk - One More Time\nNelly - Hot in Herre\n...'} spellCheck={false} />
        <div className="import-actions">
          <button type="button" className="button secondary" onClick={() => fileInput.current?.click()}><FileText size={15} />Choose CSV or TXT</button>
          <input ref={fileInput} type="file" accept=".csv,.txt,text/csv,text/plain" onChange={chooseFile} hidden />
          <button type="button" className="button secondary" onClick={runImport} disabled={importing || !importText.trim()}>{importing ? <><Loader2 className="spin" size={15} />Checking previews…</> : <><Sparkles size={15} />Validate tracks</>}</button>
        </div>
        {importing && <div className="import-progress" role="status"><span className="import-progress-track"><i /></span><span>Matching each song to a playable 30-second preview. Larger lists can take a moment.</span></div>}
        {importError && <div className="import-error" role="alert"><AlertCircle size={16} /><div><strong>Import failed</strong><p>{importError}</p><span>Adjust the list or choose one of the built-in playlists above.</span>{importErrorDetails?.summary && <Summary summary={importErrorDetails.summary} />}</div></div>}
        {imported && <>
          <Summary summary={imported.summary} />
          {imported.tracks?.length > 0 && <div className="import-tracks-preview">
            <div className="import-tracks-tools"><strong>{imported.name}</strong><label className="import-search"><Search size={14} /><input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Search imported tracks" aria-label="Search imported tracks" /></label></div>
            <ul>{visibleTracks.map(track => <li key={track.id}><span className="import-track-art">{track.artworkUrl ? <img src={track.artworkUrl} alt="" loading="lazy" /> : <Music2 size={13} />}</span><span><strong>{track.title}</strong><small>{track.artist}{track.year ? ` · ${track.year}` : ''}</small></span></li>)}</ul>
            {imported.tracks.length > visibleTracks.length && <p className="import-more">Showing {visibleTracks.length} of {imported.tracks.length} tracks.</p>}
          </div>}
        </>}
        <details className="import-policy"><summary>Why is there no Spotify import?</summary><p>Spotify's Developer Policy (effective 15 May 2025) prohibits games, including trivia quizzes, and new API apps no longer receive 30-second preview URLs. Blindtest does not fake that integration. Playback uses Apple's licensed 30-second preview catalog, so any independently supplied track list works without a Spotify account.</p></details>
      </section>}

      {!nameIsValid && <p className="field-error">{nicknameError(nickname)}</p>}
      {touched && selected === 'import' && !imported && <p className="field-error">Validate a track list before creating the room.</p>}
      <button className="button primary full-width dialog-submit" disabled={!nameIsValid || !roomName.trim() || !playlistReady || pending}>{pending ? <><Loader2 className="spin" size={16} />Creating…</> : <>Create and enter <ArrowRight size={16} /></>}</button>
    </form>
  </dialog>;
});
