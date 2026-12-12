import React, { useEffect, useState } from 'react';
import { RefreshCw, WifiOff, X } from 'lucide-react';
import { SocketProvider, useSocket } from './context/SocketContext';
import Lobby from './components/Lobby';
import GameRoom from './components/GameRoom';
import InviteRoom from './components/InviteRoom';
import ConnectingScreen from './components/ConnectingScreen';
import { SoundEffects } from './components/ui/sound';
import { readStoredAvatar, readStoredNickname, saveNickname, sanitizeNickname } from './lib/identity';
import { getLegacyRoomId, getRoomIdFromPath, roomPath } from './lib/roomLink';

function MainApp() {
  const { currentRoom, connected, reconnecting, resuming, error, clearError } = useSocket();
  const [nickname, setNickname] = useState(readStoredNickname);
  const [avatar, setAvatar] = useState(readStoredAvatar);
  const [legacyRoomId, setLegacyRoomId] = useState(getLegacyRoomId);

  useEffect(() => { saveNickname(nickname); }, [nickname]);
  useEffect(() => {
    try { window.localStorage.setItem('blindtest_avatar', avatar); } catch { /* private mode */ }
  }, [avatar]);
  useEffect(() => {
    if (legacyRoomId && !getRoomIdFromPath()) window.history.replaceState({}, '', roomPath(legacyRoomId));
  }, [legacyRoomId]);
  useEffect(() => {
    // Expose the virtual keyboard / browser chrome inset to CSS. On Android the
    // viewport is resized (inset stays 0); on iOS the layout viewport does not
    // shrink, so fixed controls need to be lifted above the keyboard.
    const viewport = window.visualViewport;
    if (!viewport) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const inset = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
        document.documentElement.style.setProperty('--kb-offset', `${inset}px`);
        document.documentElement.style.setProperty('--vvh', `${Math.round(viewport.height)}px`);
        document.documentElement.classList.toggle('keyboard-open', inset > 120);
      });
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    window.addEventListener('orientationchange', update);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);
  useEffect(() => {
    if (currentRoom) setLegacyRoomId(null);
  }, [currentRoom]);

  const routeRoomId = getRoomIdFromPath() || legacyRoomId;
  const isPreview = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('preview') === 'connecting';

  if (!connected || (resuming && !currentRoom)) {
    return <ConnectingScreen isPreview={isPreview} reconnecting={reconnecting || resuming} />;
  }

  return <div className="app-shell">
    {reconnecting && currentRoom && <div className="connection-banner" role="status"><WifiOff size={15} /><span>Reconnecting. Your seat and score are held.</span></div>}
    {error && <div className="error-banner" role="alert"><span>{error}</span>{reconnecting && <button className="text-button" onClick={() => window.location.reload()}><RefreshCw size={14} />Reload</button>}<button className="icon-button" onClick={clearError} aria-label="Dismiss error"><X size={18} /></button></div>}
    {currentRoom
      ? <GameRoom />
      : routeRoomId
        ? <InviteRoom roomId={routeRoomId} {...{ nickname, setNickname: value => setNickname(sanitizeNickname(value)), avatar, setAvatar }} />
        : <Lobby {...{ nickname, setNickname: value => setNickname(sanitizeNickname(value)), avatar, setAvatar }} />}
  </div>;
}

export default function App() {
  return <SoundEffects><SocketProvider><MainApp /></SocketProvider></SoundEffects>;
}
