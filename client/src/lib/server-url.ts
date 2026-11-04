let sessionToken = '';

export function setSessionToken(token: string): void {
  sessionToken = token;
}

export function getSessionToken(): string {
  return sessionToken;
}

export function getServerUrl(): string {
  return (import.meta.env.VITE_SERVER_URL || window.location.origin).replace(/\/+$/, '');
}

export function getWebSocketUrl(roomId: string, userId: string): string {
  const url = new URL(`${getServerUrl()}/ws`);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('roomId', roomId.trim().toLowerCase());
  url.searchParams.set('userId', userId);
  url.searchParams.set('token', sessionToken);
  return url.toString();
}
