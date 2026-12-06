export const serverUrl = (import.meta.env?.VITE_SERVER_URL || '').replace(/\/$/, '') || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3001');

export function apiUrl(path) {
  return `${serverUrl}${path.startsWith('/') ? path : `/${path}`}`;
}

export async function apiFetch(path, options = {}) {
  return fetch(apiUrl(path), options);
}
