import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, KeyRound, Play, Plus, Users } from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import { AVATAR_OPTIONS } from './AvatarIcon';
import BrandMark from './BrandMark';
import CreateRoomDialog, { BUILT_IN_OPTIONS } from './CreateRoomDialog';
import { SoundToggle } from './ui/sound';
import { nicknameError } from '../lib/identity';
import { isValidRoomCode, normalizeRoomCode } from '../lib/roomLink';
import { takeSpotifyImportOpen } from '../lib/spotify';

const COVERS = {
  rap_us: <>RAP<br />US<span>CLASSICS / CURRENT</span></>,
  pop_2000: <>POP<br /><i>00s</i><span>THE THROWBACK COLLECTION</span></>,
  emo_alt: <>EMO<br />ALT<span>OLD / NEW / LOUD</span></>
};

const DESCRIPTIONS = {
  rap_us: 'From Tupac to Kendrick. Know your verses?',
  pop_2000: 'Rihanna, Britney, Gaga. You know the chorus.',
  emo_alt: 'Linkin Park, Deftones, MCR, The Cure, Panchiko. Loud guitars, low moods.'
};

export default function Lobby({ nickname, setNickname, avatar, setAvatar }) {
  const { rooms, connected, pending, joinRoom, joinByCode } = useSocket();
  const [showAvatars, setShowAvatars] = useState(false);
  const [code, setCode] = useState('');
  const [codeTouched, setCodeTouched] = useState(false);
  const dialog = useRef(null);
  const nameInput = useRef(null);
  const selectedAvatar = AVATAR_OPTIONS.find(item => item.id === avatar) || AVATAR_OPTIONS[0];
  const SelectedAvatarIcon = selectedAvatar.icon;
  const nameError = nicknameError(nickname);
  const canPlay = connected && !pending && !nameError;
  const codeError = codeTouched && !isValidRoomCode(code) ? 'Enter the 6-character room code.' : '';

  useEffect(() => { if (!window.location.hash) window.scrollTo(0, 0); }, []);

  useEffect(() => {
    if (!connected) return;
    if (takeSpotifyImportOpen()) {
      dialog.current?.open({ select: 'spotify' });
    }
    // The flag is consumed once per OAuth return.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  const focusName = () => nameInput.current?.focus();

  const join = playlistOrRoomId => {
    if (nameError) { focusName(); return; }
    joinRoom(playlistOrRoomId, nickname.trim(), avatar);
  };

  const openRoomDialog = () => {
    if (nameError) { focusName(); return; }
    dialog.current?.open();
  };

  const submitCode = event => {
    event.preventDefault();
    setCodeTouched(true);
    if (!isValidRoomCode(code) || nameError) { if (nameError) focusName(); return; }
    joinByCode(normalizeRoomCode(code), nickname.trim(), avatar);
  };

  return <div className="page lobby-page">
    <header className="site-header">
      <a className="brand" href="/" aria-label="Blindtest home" data-slot="brand-link"><BrandMark /><span>blindtest<span className="brand-dot">.</span></span></a>
      <div className="header-tools">
        <SoundToggle />
        <a className="quiet-link" href="#how-it-works" data-slot="help-link">How it works <ArrowUpRight size={14} /></a>
      </div>
    </header>

    <main>
      <div className="lobby-dashboard">
        <section className="lobby-hero" aria-labelledby="lobby-title">
          <div className="intro-copy">
            <p className="eyebrow">LIVE MUSIC QUIZ</p>
            <h1 id="lobby-title">Hear it.<br />Name it.</h1>
            <p>Ten songs. Thirty seconds each. Play solo now, join a public room, or bring friends into a private one with one link.</p>
            <div className="hero-rules" aria-label="Game details">
              <span><strong>10</strong> songs</span>
              <span><strong>30</strong> seconds</span>
              <span><strong>2</strong> ways to score</span>
            </div>
          </div>

          <div className="player-card">
            <div className="player-card-heading">
              <div>
                <span className="eyebrow">PLAYERS</span>
                <h2>{nameError ? 'Pick a nickname first.' : 'Ready when you are.'}</h2>
              </div>
              <span className={'connection-state ' + (connected ? 'online' : '')}><i />{connected ? 'Online' : 'Connecting'}</span>
            </div>
            <div className="identity">
              <button
                type="button"
                className="avatar-button"
                data-slot="avatar-trigger"
                aria-label={`Choose avatar. Current: ${selectedAvatar.label}`}
                aria-expanded={showAvatars}
                onClick={() => setShowAvatars(value => !value)}
              ><SelectedAvatarIcon size={26} strokeWidth={1.7} /></button>
              <div className="name-field">
                <label htmlFor="nickname">Playing as</label>
                <input ref={nameInput} id="nickname" value={nickname} onChange={event => setNickname(event.target.value)} maxLength={20} placeholder="Your name" autoComplete="nickname" aria-invalid={!!nameError} aria-describedby={nameError ? 'name-help' : undefined} />
              </div>
              {!nameError && <Check className="identity-check" size={17} aria-hidden="true" />}
            </div>
            {nameError ? <span id="name-help" className="field-error">Add a nickname before choosing a playlist.</span> : <p className="setup-note">Saved on this device. No account needed. Change it any time before your next game.</p>}
            {showAvatars && <div className="avatar-picker" role="group" aria-label="Choose your avatar" onKeyDown={event => { if (event.key === 'Escape') setShowAvatars(false); }}>
              {AVATAR_OPTIONS.map(item => <button type="button" className={'avatar-choice ' + (avatar === item.id ? 'selected' : '')} data-slot="avatar-option" key={item.id} aria-label={item.label} aria-pressed={avatar === item.id} onClick={() => { setAvatar(item.id); setShowAvatars(false); }}><item.icon size={22} /></button>)}
            </div>}
          </div>
          <div className="scoring-preview" aria-label="How scoring works">
            <div className="scoring-title"><span className="eyebrow">HOW POINTS LAND</span><small>Faster answers score more</small></div>
            <div className="score-row"><span><i />Artist found</span><strong>up to 750</strong></div>
            <div className="score-row"><span><i />Title found</span><strong>up to 1,000</strong></div>
            <div className="score-row bonus"><span><i />Both completed</span><strong>+250</strong></div>
          </div>

        </section>

        <div className="lobby-catalog">
          <section aria-labelledby="playlist-heading" className="playlist-section">
            <div className="section-heading"><div><span className="eyebrow">JOIN A PUBLIC ROOM</span><h2 id="playlist-heading">Pick a playlist</h2></div><span>Start instantly</span></div>
            <div className="playlist-grid">
              {BUILT_IN_OPTIONS.map((playlist, index) => {
                const room = rooms.find(candidate => candidate.playlistId === playlist.id && candidate.isDefault) || rooms.filter(candidate => candidate.playlistId === playlist.id)[index];
                const running = room && !['LOBBY', 'ENDED'].includes(room.status);
                return <article className={'playlist-card ' + playlist.theme} key={playlist.id}>
                  <div className="playlist-art" aria-hidden="true"><div className="cover-type">{COVERS[playlist.id]}</div><span className="cover-disc" /></div>
                  <div className="playlist-details">
                    <p className="eyebrow">{playlist.subtitle}</p>
                    <h3>{playlist.title}</h3>
                    <p className="playlist-description">{DESCRIPTIONS[playlist.id]}</p>
                    <div className="room-availability">{running ? <><span className="live-dot" /> Round {room.currentRound} of {room.totalRounds}</> : <><Users size={14} />{room?.playerCount ? `${room.playerCount} in the room` : 'Solo or multiplayer'}</>}</div>
                    <button className="button primary playlist-play" data-slot="button" disabled={!canPlay || !room} onClick={() => join(room?.id || playlist.id)}><Play size={15} fill="currentColor" />{pending ? 'Joining…' : running ? 'Join game' : `Play ${playlist.title}`}<ArrowRight size={16} /></button>
                  </div>
                </article>;
              })}
            </div>
          </section>

          <section className="friends-section" aria-labelledby="friends-heading">
            <div><span className="eyebrow">PRIVATE MULTIPLAYER</span><h2 id="friends-heading">Make it your room.</h2><p>Choose a playlist, import your own track list, share one link, and settle who knows it best.</p></div>
            <button className="button secondary" data-sound="open" disabled={!connected || pending} onClick={openRoomDialog}><Plus size={17} />Create a game</button>
          </section>

          <form className="code-join" onSubmit={submitCode} noValidate>
            <div className="code-join-copy"><KeyRound size={16} /><div><strong>Have an invitation code?</strong><span>Friends can share the short code shown in their lobby.</span></div></div>
            <div className="code-join-field">
              <label className="sr-only" htmlFor="room-code">Room code</label>
              <input id="room-code" value={code} onChange={event => setCode(normalizeRoomCode(event.target.value))} onBlur={() => setCodeTouched(true)} maxLength={8} placeholder="X7K9P2" autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-invalid={!!codeError} />
              <button className="button secondary" disabled={!canPlay || !isValidRoomCode(code)}>Join <ArrowRight size={15} /></button>
            </div>
            {codeError && <p className="field-error">{codeError}</p>}
          </form>
        </div>
      </div>

      <section id="how-it-works" className="how-it-works" aria-label="How to play">
        <div><span>01</span><p><strong>Listen</strong>The clip starts for everyone at once.</p></div>
        <div><span>02</span><p><strong>Type what you know</strong>Artist and title score separately.</p></div>
        <div><span>03</span><p><strong>Be quick</strong>Correct answers are worth more early.</p></div>
      </section>
    </main>

    <footer className="site-footer"><span>Made for the “wait, I know this” moment.</span><BrandMark /></footer>

    <CreateRoomDialog ref={dialog} {...{ nickname, avatar, rooms }} />
  </div>;
}
