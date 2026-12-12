import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Clock3, Crown, Loader2, Lock, Users, X } from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import { AVATAR_OPTIONS } from './AvatarIcon';
import BrandMark from './BrandMark';
import { SoundToggle } from './ui/sound';
import { nicknameError } from '../lib/identity';
import { RoomSettingsSummary } from './RoomSettingsFields';

const COVER_THEME = { rap_us: 'rap', pop_2000: 'pop', emo_alt: 'emo' };
const COVERS = {
  rap_us: <>RAP<br />US<span>CLASSICS / CURRENT</span></>,
  pop_2000: <>POP<br /><i>00s</i><span>THE THROWBACK COLLECTION</span></>,
  emo_alt: <>EMO<br />ALT<span>OLD / NEW / LOUD</span></>
};

function statusCopy(info) {
  if (!info) return '';
  if (info.status === 'LOBBY') return 'Waiting for players';
  if (info.status === 'COUNTDOWN') return 'Starting now';
  if (info.status === 'PREPARING') return 'Preparing songs';
  if (info.status === 'PLAYING' || info.status === 'REVEALING') return 'Game in progress';
  if (info.status === 'ENDED') return 'Game finished';
  return 'Closed';
}

export default function InviteRoom({ roomId, nickname, setNickname, avatar, setAvatar }) {
  const { fetchRoomInfo, joinRoom, pending, connected, error } = useSocket();
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [showAvatars, setShowAvatars] = useState(false);
  const [touched, setTouched] = useState(false);
  const [showJoinBar, setShowJoinBar] = useState(false);
  const joinCard = useRef(null);
  const selectedAvatar = AVATAR_OPTIONS.find(item => item.id === avatar) || AVATAR_OPTIONS[0];
  const SelectedAvatarIcon = selectedAvatar.icon;
  const nameError = nicknameError(nickname);
  const canJoin = connected && !pending && !nameError && info?.canJoin;

  const focusNickname = () => {
    const field = document.getElementById('invite-nickname');
    field?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    field?.focus({ preventScroll: true });
  };

  const joinFromBar = () => {
    if (nameError || !nickname.trim()) { focusNickname(); return; }
    if (!canJoin || pending) return;
    joinRoom(info.id, nickname.trim(), avatar);
  };

  useEffect(() => {
    let active = true;
    let timer = null;
    const load = async () => {
      try {
        const next = await fetchRoomInfo(roomId);
        if (!active) return;
        setInfo(next); setLoadError(null); setLoading(false);
        if (!['EXPIRED', 'ENDED'].includes(next.status)) timer = setTimeout(load, 8000);
      } catch (requestError) {
        if (!active) return;
        setLoadError(requestError); setLoading(false);
      }
    };
    load();
    return () => { active = false; if (timer) clearTimeout(timer); };
    // fetchRoomInfo is stable for the life of the socket provider.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  useEffect(() => {
    const node = joinCard.current;
    if (!node) return;
    if (typeof IntersectionObserver === 'undefined') { setShowJoinBar(true); return; }
    // The sticky join shortcut is only useful while the real form is offscreen.
    const observer = new IntersectionObserver(([entry]) => setShowJoinBar(!entry.isIntersecting && entry.boundingClientRect.top > 0), {
      rootMargin: '0px 0px -90px 0px',
      threshold: 0
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [info?.id, loading]);

  const submit = event => {
    event.preventDefault();
    setTouched(true);
    if (!canJoin) return;
    joinRoom(info.id, nickname.trim(), avatar);
  };

  const theme = COVER_THEME[info?.playlistId] || 'custom';

  return <div className="page invite-page">
    <header className="site-header">
      <a className="brand" href="/" aria-label="Blindtest home"><BrandMark /><span>blindtest<span className="brand-dot">.</span></span></a>
      <div className="header-tools"><SoundToggle /><a className="quiet-link" href="/"><ArrowLeft size={14} />All rooms</a></div>
    </header>

    <main className="invite-main">
      {loading && <div className="invite-state" role="status"><Loader2 className="spin" size={22} /><div><strong>Finding your room…</strong><p>Checking the invitation and who is already inside.</p></div></div>}

      {!loading && loadError && <section className="invite-state invite-state-error" role="alert">
        <span className="invite-state-icon"><X size={22} /></span>
        <div><span className="eyebrow">INVITATION</span><h1>{loadError.status === 404 ? 'This room is no longer available.' : 'We could not open this room.'}</h1><p>{loadError.message || 'Ask the host for a new invitation link.'}</p><a className="button primary" href="/">Browse public rooms <ArrowRight size={16} /></a></div>
      </section>}

      {!loading && !loadError && info?.status === 'EXPIRED' && <section className="invite-state invite-state-error" role="alert">
        <span className="invite-state-icon"><Clock3 size={22} /></span>
        <div><span className="eyebrow">INVITATION EXPIRED</span><h1>This room has closed.</h1><p>Temporary rooms are removed after the game or a period of inactivity. Start a new one and send a fresh link.</p><a className="button primary" href="/">Browse public rooms <ArrowRight size={16} /></a></div>
      </section>}

      {!loading && !loadError && info && info.status !== 'EXPIRED' && <div className="invite-layout">
        <section className="invite-room-card" aria-labelledby="invite-title">
          <div className={'invite-art ' + theme} aria-hidden="true">
            {theme === 'custom' && info.playlistArtworkUrl
              ? <img src={info.playlistArtworkUrl} alt="" />
              : <div className="cover-type">{COVERS[info.playlistId] || <>{info.playlistName}<span>HOST'S PLAYLIST</span></>}</div>}
            {theme !== 'custom' && <span className="cover-disc" />}
          </div>
          <div className="invite-room-copy">
            <div className="invite-status"><span className={'status-dot ' + (info.status === 'LOBBY' ? 'ready' : info.status === 'ENDED' ? 'done' : 'live')} />{statusCopy(info)}</div>
            <span className="eyebrow">{info.isDefault ? 'PUBLIC ROOM' : 'PRIVATE INVITATION'}</span>
            <h1 id="invite-title">{info.name}</h1>
            <p className="invite-playlist">Playing <strong>{info.playlistName}</strong></p>
            <RoomSettingsSummary settings={info.settings} />
            <div className="invite-facts">
              <span><Users size={14} />{info.connectedPlayers} of {info.maxPlayers} connected</span>
              {info.hostNickname && <span><Crown size={14} />Hosted by {info.hostNickname}</span>}
              <span><Lock size={14} />No account needed</span>
            </div>

            {info.players?.length > 0 && <div className="invite-players" aria-label="Players in the room">
              {info.players.slice(0, 8).map((player, index) => <span className="invite-player" key={`${player.nickname}-${index}`}>
                {AVATAR_OPTIONS.some(item => item.id === player.avatar) ? React.createElement((AVATAR_OPTIONS.find(item => item.id === player.avatar) || AVATAR_OPTIONS[0]).icon, { size: 13 }) : null}
                {player.nickname}{player.isHost ? ' · host' : ''}
              </span>)}
              {info.players.length > 8 && <span className="invite-player">+{info.players.length - 8} more</span>}
            </div>}

            <p className="invite-note">
              {info.status === 'PLAYING' || info.status === 'REVEALING'
                ? 'The game is live. You will join the current round with zero points and keep your score from there.'
                : info.status === 'ENDED'
                  ? 'This game has finished. Join the room and wait for the host to start another one.'
                  : 'Enter a nickname and join immediately. Your friends do not need Spotify or any other account.'}
            </p>
          </div>
        </section>

        <section className="invite-join-card" ref={joinCard} aria-labelledby="join-heading">
          <div className="section-heading"><div><span className="eyebrow">ONE STEP</span><h2 id="join-heading">Join the room</h2></div><span className="connection-state online"><i />Online</span></div>
          <form onSubmit={submit} noValidate>
            <div className="identity">
              <button type="button" className="avatar-button" aria-label={`Choose avatar. Current: ${selectedAvatar.label}`} aria-expanded={showAvatars} onClick={() => setShowAvatars(value => !value)}><SelectedAvatarIcon size={26} strokeWidth={1.7} /></button>
              <div className="name-field">
                <label htmlFor="invite-nickname">Your nickname</label>
                <input
                  id="invite-nickname"
                  value={nickname}
                  onChange={event => setNickname(event.target.value)}
                  onBlur={() => setTouched(true)}
                  maxLength={20}
                  placeholder="e.g. Alex"
                  autoComplete="nickname"
                  autoFocus={typeof window !== 'undefined' && window.matchMedia('(pointer: fine) and (min-width: 861px)').matches}
                  aria-invalid={touched && !!nameError}
                  aria-describedby={touched && nameError ? 'invite-name-help' : undefined}
                />
              </div>
              {!nameError && <Check className="identity-check" size={17} aria-hidden="true" />}
            </div>
            {touched && nameError && <p id="invite-name-help" className="field-error">{nameError}</p>}
            {showAvatars && <div className="avatar-picker avatar-picker-inline" role="group" aria-label="Choose your avatar">
              {AVATAR_OPTIONS.map(item => <button type="button" className={'avatar-choice ' + (avatar === item.id ? 'selected' : '')} key={item.id} aria-label={item.label} aria-pressed={avatar === item.id} onClick={() => { setAvatar(item.id); setShowAvatars(false); }}><item.icon size={22} /></button>)}
            </div>}
            <p className="setup-note">Saved on this device. You can change it before your next game.</p>
            {info.isFull && <p className="field-error">This room is full. Ask the host to make space.</p>}
            {!info.canJoin && !info.isFull && info.hasStarted && !info.lateJoinAllowed && <p className="field-error">The host disabled late joining and this game has already started.</p>}
            {info.status === 'COUNTDOWN' && <p className="setup-note">The first clip is about to start — join now to catch it.</p>}
            <button className="button primary large full-width" disabled={!canJoin} type="submit">
              {pending ? <><Loader2 className="spin" size={16} />Joining…</> : <>Join room <ArrowRight size={16} /></>}
            </button>
          </form>
          {error && <p className="field-error" role="alert">{error}</p>}
          <p className="invite-fallback">No invitation? <a href="/">Browse the three public playlists.</a></p>
        </section>
      </div>}

      <footer className="site-footer invite-footer"><span>Made for the “wait, I know this” moment.</span><BrandMark /></footer>
    </main>

    {!loading && !loadError && info?.status !== 'EXPIRED' && info?.canJoin && showJoinBar && <div className="invite-mobile-cta">
      <div className="invite-mobile-cta-copy"><span className="eyebrow">JOINING AS</span><strong>{nickname.trim() || 'Pick a nickname'}</strong></div>
      <button type="button" className="button primary" disabled={pending} onClick={joinFromBar}>
        {pending ? <><Loader2 className="spin" size={16} />Joining…</> : <>Join room <ArrowRight size={16} /></>}
      </button>
    </div>}
  </div>;
}
