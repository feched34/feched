export type YouTubeLink =
  | { kind: 'video'; videoId: string }
  | { kind: 'playlist'; playlistId: string; videoId?: string };

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const PLAYLIST_ID = /^[A-Za-z0-9_-]{2,64}$/;
// Otomatik mix (RD) ve kişisel listeler (LL, WL) herkese açık bir liste olarak okunamaz.
const UNREADABLE_PLAYLIST = /^(RD|LL$|WL$)/;

export function isVideoId(value: unknown): value is string {
  return typeof value === 'string' && VIDEO_ID.test(value);
}

function toUrl(input: string): URL | null {
  const value = input.trim();
  if (!value || /\s/.test(value)) return null;
  const withProtocol = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    return new URL(withProtocol);
  } catch {
    return null;
  }
}

// Arama metni ile linki ayırır: "feat. artist" gibi metinler link sayılmaz.
export function looksLikeUrl(input: string): boolean {
  const value = input.trim();
  if (/\s/.test(value)) return false;
  return /^https?:\/\//i.test(value) || /^([\w-]+\.)+[a-z]{2,}\//i.test(value) || /^(www\.)?(youtube\.com|youtu\.be)$/i.test(value);
}

export function parseYouTubeLink(input: string): YouTubeLink | null {
  const url = toUrl(input);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split('/').filter(Boolean);

  let videoId: string | null = null;
  if (host === 'youtu.be') {
    videoId = segments[0] ?? null;
  } else if (YOUTUBE_HOSTS.has(host)) {
    if (segments[0] === 'watch') videoId = url.searchParams.get('v');
    else if (['shorts', 'embed', 'live', 'v'].includes(segments[0])) videoId = segments[1] ?? null;
    else if (segments[0] !== 'playlist') return null;
  } else {
    return null;
  }

  const validVideoId = isVideoId(videoId) ? videoId : undefined;
  const playlistId = url.searchParams.get('list');
  if (playlistId && PLAYLIST_ID.test(playlistId) && !UNREADABLE_PLAYLIST.test(playlistId)) {
    return validVideoId ? { kind: 'playlist', playlistId, videoId: validVideoId } : { kind: 'playlist', playlistId };
  }
  return validVideoId ? { kind: 'video', videoId: validVideoId } : null;
}
