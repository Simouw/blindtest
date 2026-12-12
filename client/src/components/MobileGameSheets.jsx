import React, { useEffect, useRef } from 'react';
import { Check, Link, LogOut, MessageCircle, Settings2, Users, Volume2, VolumeX, X } from 'lucide-react';
import Leaderboard from './Leaderboard';
import RoomChat from './RoomChat';
import { lockDialogScroll, releaseDialogScroll, unlockDialogScroll } from '../lib/dialog';
import { setSoundMuted, useSoundMuted } from './ui/sound';

/** Bottom-sheet scoreboard + chat for the mobile game shell. */
export function GameRoomSheet({
  open, onClose, tab = 'scores', onTabChange,
  players, currentUserId, playing, messages, onSendMessage, disabled
}) {
  const dialog = useRef(null);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) {
      lockDialogScroll();
      node.showModal();
    } else if (!open && node.open) {
      node.close();
    }
  }, [open]);

  useEffect(() => () => releaseDialogScroll(), []);

  const close = () => { if (dialog.current?.open) dialog.current.close(); };

  return <dialog
    ref={dialog}
    className="room-sheet game-room-sheet"
    aria-labelledby="game-room-sheet-title"
    onClose={() => { unlockDialogScroll(); onClose?.(); }}
    onClick={event => { if (event.target === dialog.current) close(); }}
  >
    <div className="sheet-head">
      <span className="sheet-grabber" aria-hidden="true" />
      <div className="sheet-heading">
        <div>
          <span className="eyebrow">ROOM</span>
          <h2 id="game-room-sheet-title">Everyone here</h2>
        </div>
        <button type="button" className="icon-button" data-slot="dialog-close" aria-label="Close room panel" onClick={close}><X size={20} /></button>
      </div>
      <div className="sheet-tabs" role="tablist" aria-label="Room panels" onKeyDown={event => {
        const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
        if (!keys.includes(event.key)) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 'scores' : event.key === 'End' ? 'chat' : tab === 'scores' ? 'chat' : 'scores';
        onTabChange(next);
        event.currentTarget.querySelector(`[aria-controls="room-panel-${next}"]`)?.focus();
      }}>
        <button
          type="button"
          role="tab"
          id="room-tab-scores"
          aria-selected={tab === 'scores'}
          aria-controls="room-panel-scores"
          className={tab === 'scores' ? 'active' : ''}
          onClick={() => onTabChange('scores')}
        ><Users size={16} />Scores<span className="tab-count">{players.length}</span></button>
        <button
          type="button"
          role="tab"
          id="room-tab-chat"
          aria-selected={tab === 'chat'}
          aria-controls="room-panel-chat"
          className={tab === 'chat' ? 'active' : ''}
          onClick={() => onTabChange('chat')}
        ><MessageCircle size={16} />Chat<span className="tab-count">{messages.length}</span></button>
      </div>
    </div>
    <div className="sheet-body">
      <div role="tabpanel" id="room-panel-scores" aria-labelledby="room-tab-scores" hidden={tab !== 'scores'}>
        <Leaderboard players={players} currentUserId={currentUserId} playing={playing} />
      </div>
      <div role="tabpanel" id="room-panel-chat" aria-labelledby="room-tab-chat" hidden={tab !== 'chat'} className="sheet-chat">
        <RoomChat messages={messages} onSendMessage={onSendMessage} disabled={disabled} />
      </div>
    </div>
  </dialog>;
}

/** Mobile room controls: invitation, music volume, UI sounds, settings, leave. */
export function GameRoomMenu({
  open, onClose, onInvite, inviteStatus,
  volume, isMuted, onVolumeChange, onToggleMute,
  settingsEditable, onOpenSettings, onLeave
}) {
  const dialog = useRef(null);
  const muted = useSoundMuted();

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) {
      lockDialogScroll();
      node.showModal();
    } else if (!open && node.open) {
      node.close();
    }
  }, [open]);

  useEffect(() => () => releaseDialogScroll(), []);

  const close = () => { if (dialog.current?.open) dialog.current.close(); };
  const copied = inviteStatus === 'Copied';

  return <dialog
    ref={dialog}
    className="room-sheet room-menu-sheet"
    aria-labelledby="room-menu-title"
    onClose={() => { unlockDialogScroll(); onClose?.(); }}
    onClick={event => { if (event.target === dialog.current) close(); }}
  >
    <div className="sheet-head">
      <span className="sheet-grabber" aria-hidden="true" />
      <div className="sheet-heading">
        <div>
          <span className="eyebrow">ROOM CONTROLS</span>
          <h2 id="room-menu-title">Sound &amp; invitation</h2>
        </div>
        <button type="button" className="icon-button" data-slot="dialog-close" aria-label="Close room menu" onClick={close}><X size={20} /></button>
      </div>
    </div>
    <div className="sheet-body menu-body">
      <button type="button" className="menu-row" data-sound="copy" onClick={onInvite}>
        <span className="menu-row-icon">{copied ? <Check size={18} /> : <Link size={18} />}</span>
        <span className="menu-row-copy"><strong>{copied ? 'Invite link copied' : 'Copy invite link'}</strong><small>Friends join with one tap</small></span>
      </button>

      <div className="menu-volume">
        <div className="menu-volume-heading">
          <span><Volume2 size={16} />Music volume</span>
          <strong>{isMuted || volume === 0 ? 'Muted' : `${Math.round(volume * 100)}%`}</strong>
        </div>
        <div className="menu-volume-control">
          <button type="button" className="icon-button" aria-label={isMuted || volume === 0 ? 'Unmute music' : 'Mute music'} aria-pressed={isMuted || volume === 0} onClick={onToggleMute}>
            {isMuted || volume === 0 ? <VolumeX size={19} /> : <Volume2 size={19} />}
          </button>
          <input
            aria-label="Music volume"
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={isMuted ? 0 : volume}
            onChange={event => onVolumeChange(Number(event.target.value))}
          />
        </div>
      </div>

      <button type="button" className="menu-row" role="switch" aria-checked={!muted} onClick={() => setSoundMuted(!muted)}>
        <span className="menu-row-icon">{muted ? <VolumeX size={18} /> : <Volume2 size={18} />}</span>
        <span className="menu-row-copy"><strong>Interface sounds</strong><small>Button taps and feedback cues</small></span>
        <span className={'menu-switch' + (muted ? '' : ' on')} aria-hidden="true"><i /></span>
      </button>

      {settingsEditable && <button type="button" className="menu-row" onClick={onOpenSettings}>
        <span className="menu-row-icon"><Settings2 size={18} /></span>
        <span className="menu-row-copy"><strong>Game settings</strong><small>Only the host can change these</small></span>
      </button>}

      <button type="button" className="menu-row danger" onClick={onLeave}>
        <span className="menu-row-icon"><LogOut size={18} /></span>
        <span className="menu-row-copy"><strong>Leave room</strong><small>Your seat closes for this game</small></span>
      </button>
    </div>
  </dialog>;
}
