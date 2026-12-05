export function createFakeIo() {
  const events = [];
  const sockets = new Map();
  const deliver = (target, event, data) => {
    events.push({ target, event, data });
    const socket = sockets.get(target);
    if (socket) socket.received.push({ event, data });
  };
  return {
    events,
    sockets: { sockets },
    to(target) { return { emit: (event, data) => deliver(target, event, data) }; },
    emit(event, data) { deliver('*', event, data); }
  };
}

export function createSocket(io, id) {
  const received = [];
  const socket = {
    id,
    roomId: null,
    playerId: null,
    playerToken: null,
    received,
    join() {},
    leave() {},
    emit(event, data) { received.push({ event, data }); }
  };
  io.sockets.sockets.set(id, socket);
  return socket;
}

export function lastEvent(io, event, target) {
  return [...io.events].reverse().find(entry => entry.event === event && (target === undefined || entry.target === target));
}

export function lastReceived(socket, event) {
  return [...socket.received].reverse().find(entry => entry.event === event)?.data;
}

export function makePlayableTracks(count = 8, prefix = 'track') {
  return Array.from({ length: count }, (_, index) => ({
    artist: `Artist ${index + 1}`,
    title: `Song ${index + 1}`,
    previewUrl: `https://audio-ssl.itunes.apple.com/preview/${prefix}-${index + 1}.m4a`,
    artworkUrl: `https://is1-ssl.mzstatic.com/image/${prefix}-${index + 1}.jpg`,
    year: String(2000 + index)
  }));
}

export function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
