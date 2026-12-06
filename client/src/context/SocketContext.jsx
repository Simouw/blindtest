import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { getGuestId, clearRoomSession, readRoomSession, saveRoomSession } from '../lib/identity';
import { getLegacyRoomId, getRoomIdFromPath, roomPath } from '../lib/roomLink';
import { serverUrl } from '../lib/api';
import { captureSpotifyCallback, clearSpotifySession, readSpotifySession, saveSpotifySession } from '../lib/spotify';

const SocketContext = createContext(null);
const emptyPlayer = { foundArtist: false, foundTitle: false, score: 0, roundScore: 0, passed: false };

export function SocketProvider({ children }) {
  const socketRef = useRef(null);
  const pendingTimer = useRef(null);
  const currentRoomRef = useRef(null);
  const pendingSession = useRef(null);
  const resumeSession = useRef(null);
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [rooms, setRooms] = useState([]);
  const [currentRoom, setCurrentRoom] = useState(null);
  const [gameStatus, setGameStatus] = useState('LOBBY');
  const [countdown, setCountdown] = useState(null);
  const [remainingTime, setRemainingTime] = useState(30);
  const [revealRemaining, setRevealRemaining] = useState(0);
  const [roundData, setRoundData] = useState(null);
  const [roundCue, setRoundCue] = useState(null);
  const [revealedTrack, setRevealedTrack] = useState(null);
  const [leaderboard, setLeaderboard] = useState([]);
  const [myPlayerState, setMyPlayerState] = useState(emptyPlayer);
  const [chatMessages, setChatMessages] = useState([]);
  const [lastFeedback, setLastFeedback] = useState(null);
  const [gameEndedData, setGameEndedData] = useState(null);
  const [error, setError] = useState('');
  const [preparation, setPreparation] = useState(null);
  const [pending, setPending] = useState(false);
  const [pendingAction, setPendingAction] = useState('');
  const [spotifySession, setSpotifySession] = useState(() => {
    const captured = captureSpotifyCallback();
    if (captured.session) saveSpotifySession(captured.session);
    return captured.session || readSpotifySession();
  });

  const reset = () => {
    currentRoomRef.current = null;
    setCurrentRoom(null); setGameStatus('LOBBY'); setRoundData(null); setRoundCue(null);
    setRevealedTrack(null); setGameEndedData(null); setCountdown(null);
    setMyPlayerState(emptyPlayer); setLastFeedback(null); setChatMessages([]);
    setRemainingTime(30); setRevealRemaining(0); setPreparation(null);
  };
  const finishRequest = () => { clearTimeout(pendingTimer.current); setPending(false); setPendingAction(''); };

  const setRoom = room => {
    currentRoomRef.current = room;
    setCurrentRoom(room);
  };

  useEffect(() => {
    const socket = io(serverUrl, {
      reconnectionDelay: 700, reconnectionDelayMax: 4000
    });
    socketRef.current = socket;

    const routeRoom = getRoomIdFromPath() || getLegacyRoomId();

    const attemptResume = () => {
      const activeRoom = currentRoomRef.current;
      const fallback = readRoomSession();
      const session = activeRoom
        ? readRoomSession(activeRoom.id)
        : routeRoom
          ? readRoomSession(routeRoom)
          : fallback && Date.now() - (fallback.savedAt || 0) < 2 * 60 * 1000
            ? fallback
            : null;
      if (!session) { setResuming(false); return; }
      resumeSession.current = session;
      setResuming(true);
      socket.emit('resume_room', { roomId: session.roomId, playerToken: session.playerToken });
    };

    socket.on('connect', () => {
      setConnected(true);
      setReconnecting(false);
      attemptResume();
    });
    socket.on('disconnect', () => {
      setConnected(false);
      finishRequest();
      if (currentRoomRef.current) {
        setReconnecting(true);
        setError('Connection interrupted. Your seat is being held while we reconnect.');
      }
    });
    socket.on('connect_error', () => {
      setConnected(false);
    });

    socket.on('rooms_list', setRooms);

    const reportError = ({ message }) => { finishRequest(); setPreparation(null); setResuming(false); setError(message); };
    socket.on('game_error', reportError);
    socket.on('error', reportError);

    socket.on('session_issued', session => {
      pendingSession.current = session;
      saveRoomSession(session);
    });

    socket.on('room_joined', room => {
      const session = pendingSession.current?.roomId === room.id ? pendingSession.current : readRoomSession(room.id);
      if (session) saveRoomSession(session);
      pendingSession.current = null;
      resumeSession.current = null;
      finishRequest(); setError(''); setResuming(false); setReconnecting(false);
      reset();
      setRoom(room);
      setGameStatus(room.status); setLeaderboard(room.leaderboard || []);
      setMyPlayerState(room.myState || emptyPlayer);
      if (getRoomIdFromPath() !== room.id) window.history.replaceState({}, '', roomPath(room.id));
    });

    socket.on('resume_failed', ({ message }) => {
      const session = resumeSession.current;
      resumeSession.current = null;
      if (session) clearRoomSession(session.roomId);
      setResuming(false); setReconnecting(false);
      reset();
      setError(message || 'Your seat expired. Join the room again.');
    });

    socket.on('room_update', room => {
      setRoom(room); setGameStatus(room.status); setLeaderboard(room.leaderboard || []);
      if (room.myState) setMyPlayerState(room.myState);
      if (room.preparation) setPreparation(room.preparation);
      else if (room.status !== 'PREPARING') setPreparation(null);
    });
    socket.on('game_preparing', data => {
      setGameStatus('PREPARING'); setPreparation(data); setError('');
    });
    socket.on('leaderboard_update', ({ leaderboard }) => setLeaderboard(leaderboard));
    socket.on('settings_updated', ({ settings }) => {
      finishRequest();
      setCurrentRoom(previous => {
        if (!previous) return previous;
        const next = { ...previous, settings, totalTracks: settings.rounds, maxPlayers: settings.maxPlayers };
        currentRoomRef.current = next;
        return next;
      });
    });
    socket.on('chat_message', msg => setChatMessages(prev => [...prev.slice(-79), msg]));
    socket.on('countdown_started', ({ countdown, roomState }) => {
      finishRequest(); setPreparation(null); setGameStatus('COUNTDOWN'); setCountdown(countdown);
      setGameEndedData(null); setRevealedTrack(null); setRoundData(null); setLastFeedback(null);
      setMyPlayerState(emptyPlayer);
      if (roomState) {
        setCurrentRoom(previous => {
          const merged = previous
            ? { ...previous, ...roomState, isHost: previous.isHost, myPlayerId: previous.myPlayerId, myState: previous.myState }
            : roomState;
          currentRoomRef.current = merged;
          return merged;
        });
        setLeaderboard(roomState.leaderboard || []);
      }
    });
    socket.on('countdown_tick', ({ countdown }) => setCountdown(countdown));
    socket.on('round_started', data => {
      setPreparation(null);
      setGameStatus('PLAYING'); setCountdown(null); setRoundData(data);
      setRoundCue(data.cue || null);
      setRemainingTime(data.remaining ?? data.duration); setRevealedTrack(null); setLastFeedback(null);
      if (data.myState) setMyPlayerState(data.myState);
      else setMyPlayerState(prev => ({ ...prev, foundArtist: false, foundTitle: false, roundScore: 0, passed: false }));
    });
    socket.on('timer_tick', ({ remaining }) => setRemainingTime(remaining));
    socket.on('last_chance_cue', setRoundCue);
    socket.on('reveal_tick', ({ remaining }) => setRevealRemaining(remaining));
    socket.on('guess_feedback', feedback => {
      setLastFeedback({ ...feedback, feedbackId: `${Date.now()}-${Math.random()}` });
      if (feedback.correct) setMyPlayerState(prev => ({ ...prev,
        foundArtist: feedback.foundArtist, foundTitle: feedback.foundTitle,
        score: feedback.totalScore, roundScore: prev.roundScore + feedback.pointsAwarded
      }));
    });
    socket.on('round_ended', data => {
      setGameStatus('REVEALING'); setRevealedTrack(data); setRevealRemaining(data.duration);
      setLeaderboard(data.leaderboard || []);
      setCurrentRoom(previous => previous ? { ...previous, status: 'REVEALING' } : previous);
    });
    socket.on('game_ended', data => {
      setPreparation(null);
      setGameStatus('ENDED'); setGameEndedData(data); setLeaderboard(data.leaderboard || []);
      setRoundData(null);
      setCurrentRoom(previous => {
        const next = previous ? { ...previous, status: 'ENDED' } : previous;
        currentRoomRef.current = next;
        return next;
      });
    });
    socket.on('room_closed', ({ message }) => {
      const roomId = currentRoomRef.current?.id;
      if (roomId) clearRoomSession(roomId);
      finishRequest(); reset(); setResuming(false); setReconnecting(false);
      setError(message || 'This room has closed.');
      window.history.replaceState({}, '', '/');
    });
    socket.on('session_replaced', ({ message }) => {
      reset(); setResuming(false); setReconnecting(false);
      setError(message || 'This player opened the room in another tab.');
      window.history.replaceState({}, '', '/');
    });

    return () => {
      clearTimeout(pendingTimer.current);
      socket.close();
    };
    // A socket instance lives for the whole app session; route changes must not
    // tear it down or drop a live seat.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const emit = (event, data) => {
    if (!socketRef.current?.connected) return false;
    socketRef.current.emit(event, data); return true;
  };
  const request = (event, data, timeoutMs = 10000) => {
    if (pending || !socketRef.current?.connected) return;
    setError(''); setPending(true); emit(event, data);
    setPendingAction(event);
    clearTimeout(pendingTimer.current);
    pendingTimer.current = setTimeout(() => { setPending(false); setPendingAction(''); setError('That took too long. Please try again.'); }, timeoutMs);
  };

  const leaveRoom = () => {
    const roomId = currentRoomRef.current?.id;
    emit('leave_room'); finishRequest(); reset(); setError('');
    if (roomId) clearRoomSession(roomId);
    if (getRoomIdFromPath()) window.history.replaceState({}, '', '/');
  };

  const guestId = getGuestId();

  const fetchRoomInfo = async roomId => {
    const response = await fetch(`${serverUrl}/api/rooms/${encodeURIComponent(roomId)}`, {
      headers: { accept: 'application/json' }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || 'This room is not available.');
      error.code = data.code || 'room_not_found';
      error.status = response.status;
      throw error;
    }
    return data;
  };

  const pollImportJob = async (jobId, onProgress = () => {}) => {
    onProgress?.({ phase: 'starting', processed: 0, total: 0, playable: 0 });
    const startedAt = Date.now();
    while (Date.now() - startedAt < 150_000) {
      await new Promise(resolve => setTimeout(resolve, 450));
      const statusResponse = await fetch(`${serverUrl}/api/imports/${encodeURIComponent(jobId)}`, {
        headers: { accept: 'application/json' }
      });
      const job = await statusResponse.json().catch(() => ({}));
      if (!statusResponse.ok) {
        const error = new Error(job.error || 'The import job is no longer available.');
        error.code = job.code || 'job_not_found';
        error.status = statusResponse.status;
        throw error;
      }
      if (job.progress) onProgress?.(job.progress);
      if (job.status === 'done') return job.result;
      if (job.status === 'error') {
        const error = new Error(job.error?.error || job.error?.message || 'The playlist could not be imported.');
        error.code = job.error?.code || 'import_failed';
        error.details = job.error || null;
        error.status = job.error?.status || 422;
        throw error;
      }
    }
    const error = new Error('The import is taking too long. Try a smaller playlist.');
    error.code = 'import_timeout';
    throw error;
  };

  const importPlaylist = async ({ name, text, tracks, tracksNeeded }, onProgress = () => {}) => {
    const response = await fetch(`${serverUrl}/api/playlists/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ name, text, tracks, guestId, tracksNeeded, async: true })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || 'The playlist could not be imported.');
      error.code = data.code || 'import_failed';
      error.details = data;
      error.status = response.status;
      throw error;
    }
    if (!data.jobId) return data;
    return pollImportJob(data.jobId, onProgress);
  };

  const spotifyHeaders = (withJson = false) => ({
    accept: 'application/json',
    ...(withJson ? { 'content-type': 'application/json' } : {}),
    ...(spotifySession ? { authorization: `Bearer ${spotifySession}` } : {})
  });

  const handleSpotifyError = (response, data) => {
    if (response.status === 401) {
      clearSpotifySession();
      setSpotifySession(null);
    }
    const error = new Error(data.error || 'Spotify request failed.');
    error.code = data.code || 'spotify_error';
    error.details = data;
    error.status = response.status;
    return error;
  };

  const spotifyStatus = async () => {
    const response = await fetch(`${serverUrl}/api/spotify/status`, { headers: spotifyHeaders() });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw handleSpotifyError(response, data);
    if (!data.authenticated && spotifySession) { clearSpotifySession(); setSpotifySession(null); }
    return data;
  };

  const spotifyPlaylists = async (query = '') => {
    const response = await fetch(`${serverUrl}/api/spotify/playlists${query ? `?q=${encodeURIComponent(query)}` : ''}`, { headers: spotifyHeaders() });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw handleSpotifyError(response, data);
    return data;
  };

  const importSpotifyPlaylist = async (playlistId, tracksNeeded, onProgress = () => {}) => {
    const response = await fetch(`${serverUrl}/api/spotify/import`, {
      method: 'POST',
      headers: spotifyHeaders(true),
      body: JSON.stringify({ playlistId, guestId, tracksNeeded, async: true })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw handleSpotifyError(response, data);
    if (!data.jobId) return data;
    return pollImportJob(data.jobId, onProgress);
  };

  const disconnectSpotify = async () => {
    try {
      await fetch(`${serverUrl}/api/spotify/logout`, { method: 'POST', headers: spotifyHeaders() });
    } catch {
      // The local session is cleared even if logout is offline.
    }
    clearSpotifySession();
    setSpotifySession(null);
  };

  const startGame = () => request('start_game', undefined, 120000);
  const joinRoom = (roomId, nickname, avatar) => request('join_room', { roomId, nickname, avatar });
  const joinByCode = (code, nickname, avatar) => request('join_room', { code, nickname, avatar });
  const createRoom = (name, playlistId, nickname, avatar, settings) => request('create_room', {
    name, playlistId, nickname, avatar, settings, guestId
  });
  const updateRoomSettings = settings => request('update_room_settings', { settings });
  const resetRoomSettings = () => request('reset_room_settings');

  return <SocketContext.Provider value={{
    socket: socketRef.current, connected, reconnecting, resuming, rooms, currentRoom, gameStatus, countdown, remainingTime,
    revealRemaining, roundData, roundCue, revealedTrack, leaderboard, myPlayerState, chatMessages,
    lastFeedback, gameEndedData, error, pending, pendingAction, preparation, clearError: () => setError(''),
    guestId, joinRoom, joinByCode, createRoom, leaveRoom, startGame,
    updateRoomSettings, resetRoomSettings,
    spotifySession, spotifyStatus, spotifyPlaylists, importSpotifyPlaylist, disconnectSpotify,
    submitGuess: guess => emit('submit_guess', { guess }),
    sendChatMessage: text => emit('send_chat_message', { text }),
    passRound: () => emit('pass_round'), nextRound: () => emit('next_round'),
    fetchRoomInfo, importPlaylist
  }}>{children}</SocketContext.Provider>;
}

export const useSocket = () => useContext(SocketContext);
