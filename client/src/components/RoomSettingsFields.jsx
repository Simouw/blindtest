import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { RotateCcw, Settings2, X } from 'lucide-react';
import {
  DEFAULT_PRIVATE_SETTINGS,
  MAX_PLAYER_OPTIONS,
  ROUND_DURATION_OPTIONS,
  defaultSettingsForPlaylist,
  helpTimerOptions,
  roundOptions,
  settingsChips,
  validateClientSettings
} from '../lib/roomSettings';
import { lockDialogScroll, releaseDialogScroll, unlockDialogScroll } from '../lib/dialog';

export function RoomSettingsFields({
  settings,
  onChange,
  maxRounds,
  maxPlayers = 16,
  currentPlayers = 1,
  disabled = false,
  onReset = null
}) {
  const update = patch => onChange({ ...settings, ...patch });
  const durations = [...new Set([...ROUND_DURATION_OPTIONS, settings.roundDuration])].sort((a, b) => a - b);
  const helpOptions = [...new Set([...helpTimerOptions(settings.roundDuration), settings.helpTimerSeconds])].filter(value => value < settings.roundDuration).sort((a, b) => a - b);
  const playerOptions = [...new Set([...MAX_PLAYER_OPTIONS, settings.maxPlayers, currentPlayers])]
    .filter(value => value >= Math.max(2, currentPlayers) && value <= maxPlayers)
    .sort((a, b) => a - b);

  return <div className={'settings-fields' + (disabled ? ' is-disabled' : '')}>
    <div className="settings-grid">
      <label className="setting-field">
        <span>Songs in the game</span>
        <select value={settings.rounds} disabled={disabled} onChange={event => update({ rounds: Number(event.target.value) })}>
          {roundOptions(maxRounds).map(value => <option key={value} value={value}>{value} songs</option>)}
        </select>
        <small>Up to {maxRounds} playable tracks in this playlist.</small>
      </label>
      <label className="setting-field">
        <span>Round length</span>
        <select value={settings.roundDuration} disabled={disabled} onChange={event => {
          const roundDuration = Number(event.target.value);
          update({ roundDuration, helpTimerSeconds: Math.min(settings.helpTimerSeconds, roundDuration - 1) });
        }}>
          {durations.map(value => <option key={value} value={value}>{value} seconds</option>)}
        </select>
        <small>Previews are 30 seconds, so rounds cannot exceed that.</small>
      </label>
      <label className="setting-field">
        <span>Player limit</span>
        <select value={settings.maxPlayers} disabled={disabled} onChange={event => update({ maxPlayers: Number(event.target.value) })}>
          {playerOptions.map(value => <option key={value} value={value}>{value} players</option>)}
        </select>
        <small>The room closes to new players once full.</small>
      </label>
      <label className={'setting-field' + (settings.hintsEnabled ? '' : ' is-muted')}>
        <span>Hint timing</span>
        <select value={settings.helpTimerSeconds} disabled={disabled || !settings.hintsEnabled} onChange={event => update({ helpTimerSeconds: Number(event.target.value) })}>
          {helpOptions.map(value => <option key={value} value={value}>{value} seconds left</option>)}
        </select>
        <small>{settings.hintsEnabled ? 'Artist initial, title word count and year.' : 'Hints are turned off for this room.'}</small>
      </label>
    </div>

    <div className="setting-toggles" role="group" aria-label="Game options">
      <button type="button" role="switch" aria-checked={settings.hintsEnabled} disabled={disabled} className={'setting-toggle' + (settings.hintsEnabled ? ' on' : '')} onClick={() => update({ hintsEnabled: !settings.hintsEnabled })}>
        <span className="toggle-track" aria-hidden="true"><i /></span>
        <span><strong>Hints</strong><small>Show the last-chance clue near the end of each round.</small></span>
      </button>
      <button type="button" role="switch" aria-checked={settings.shuffle} disabled={disabled} className={'setting-toggle' + (settings.shuffle ? ' on' : '')} onClick={() => update({ shuffle: !settings.shuffle })}>
        <span className="toggle-track" aria-hidden="true"><i /></span>
        <span><strong>Shuffle songs</strong><small>{settings.shuffle ? 'Random order each game.' : 'Follow the playlist order.'}</small></span>
      </button>
      <button type="button" role="switch" aria-checked={settings.allowLateJoin} disabled={disabled} className={'setting-toggle' + (settings.allowLateJoin ? ' on' : '')} onClick={() => update({ allowLateJoin: !settings.allowLateJoin })}>
        <span className="toggle-track" aria-hidden="true"><i /></span>
        <span><strong>Late joining</strong><small>{settings.allowLateJoin ? 'Friends can join a round already in progress.' : 'The player list locks when the game starts.'}</small></span>
      </button>
    </div>

    {onReset && <button type="button" className="text-button settings-reset" disabled={disabled} onClick={onReset}><RotateCcw size={14} />Reset to defaults</button>}
  </div>;
}

export function RoomSettingsSummary({ settings, onEdit = null, canEdit = false, editDisabled = false }) {
  if (!settings) return null;
  return <div className="settings-summary">
    <div className="settings-chips" aria-label="Current game settings">
      {settingsChips(settings).map(chip => <span key={chip.key}>{chip.label}</span>)}
    </div>
    {canEdit && onEdit && <button type="button" className="text-button settings-edit" disabled={editDisabled} onClick={onEdit}><Settings2 size={14} />Game settings</button>}
  </div>;
}

export default forwardRef(function RoomSettingsDialog({ room, onSave, pending = false }, ref) {
  const dialog = useRef(null);
  const [draft, setDraft] = useState(room?.settings || DEFAULT_PRIVATE_SETTINGS);
  const [error, setError] = useState('');
  const maxRounds = Math.max(1, Math.min(50, room?.totalCatalogTracks || 1));
  const currentPlayers = room?.players?.length || 1;
  const maxPlayers = room?.maxPlayersAllowed || 16;

  useImperativeHandle(ref, () => ({
    open() {
      setDraft(room?.settings || defaultSettingsForPlaylist(room?.totalCatalogTracks || 1, { maxPlayers }));
      setError('');
      lockDialogScroll();
      dialog.current?.showModal();
      if (window.matchMedia('(min-width: 901px) and (pointer: fine)').matches) {
        requestAnimationFrame(() => dialog.current?.querySelector('select')?.focus());
      }
    },
    close() { dialog.current?.close(); }
  }));

  React.useEffect(() => () => releaseDialogScroll(), []);

  const save = event => {
    event.preventDefault();
    const validation = validateClientSettings(draft, { maxRounds, currentPlayers, maxPlayers });
    if (validation) { setError(validation); return; }
    onSave(draft);
    dialog.current?.close();
  };

  return <dialog ref={dialog} className="room-dialog settings-dialog" aria-labelledby="room-settings-title" onClose={unlockDialogScroll} onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}>
    <form onSubmit={save}>
      <div className="section-heading"><div><span className="eyebrow">HOST CONTROLS</span><h2 id="room-settings-title">Game settings</h2></div><button type="button" className="icon-button" aria-label="Close game settings" onClick={() => dialog.current?.close()}><X size={20} /></button></div>
      <p className="dialog-lead">Changes sync to everyone in the lobby. Settings lock when the game starts and unlock before a rematch.</p>
      <RoomSettingsFields
        settings={draft}
        onChange={setDraft}
        maxRounds={maxRounds}
        maxPlayers={maxPlayers}
        currentPlayers={currentPlayers}
        disabled={pending}
        onReset={() => { setDraft(defaultSettingsForPlaylist(maxRounds, { maxPlayers })); setError(''); }}
      />
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="settings-dialog-actions">
        <button type="button" className="button secondary" onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="submit" className="button primary" disabled={pending}>{pending ? 'Saving…' : 'Save settings'}</button>
      </div>
    </form>
  </dialog>;
});
