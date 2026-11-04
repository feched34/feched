import { isVideoId, type YouTubeLink } from "@shared/youtube-link";

export const MAX_PLAYLIST_SONGS = 200;

export type ResolvedSong = {
  id: string;
  title: string;
  artist: string;
  video_id: string;
  thumbnail: string;
  duration: string;
  queue_position: number;
};

export type ResolvedLink = {
  kind: 'video' | 'playlist';
  title: string;
  songs: ResolvedSong[];
  truncated: boolean;
};

export class YouTubeResolveError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type FetchLike = typeof fetch;

const UNAVAILABLE_TITLES = new Set(['Deleted video', 'Private video', '[Deleted video]', '[Private video]']);

function toSong(videoId: string, title: string | undefined, artist: string | undefined, position: number): ResolvedSong {
  return {
    id: videoId,
    title: title || 'YouTube videosu',
    artist: artist || 'Bilinmeyen Sanatçı',
    video_id: videoId,
    thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    duration: 'Unknown',
    queue_position: position,
  };
}

async function resolveVideo(videoId: string, fetchImpl: FetchLike): Promise<ResolvedLink> {
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  let response: Response;
  try {
    response = await fetchImpl(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl)}`, { signal: AbortSignal.timeout(5000) });
  } catch {
    // Başlık alınamasa da video oynatılabilir.
    const song = toSong(videoId, undefined, undefined, 0);
    return { kind: 'video', title: song.title, songs: [song], truncated: false };
  }
  if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404) {
    throw new YouTubeResolveError(404, 'Bu video bulunamadı veya burada oynatılmasına izin verilmiyor.');
  }
  const data: any = response.ok ? await response.json().catch(() => null) : null;
  const song = toSong(videoId, data?.title, data?.author_name, 0);
  return { kind: 'video', title: song.title, songs: [song], truncated: false };
}

async function readPlaylistFromApi(playlistId: string, apiKey: string, fetchImpl: FetchLike): Promise<ResolvedLink | null> {
  const songs = new Map<string, ResolvedSong>();
  let pageToken = '';
  let hasMore = false;
  do {
    const url = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=50&playlistId=${playlistId}&key=${apiKey}${pageToken ? `&pageToken=${pageToken}` : ''}`;
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    const data: any = await response.json();
    for (const item of data.items ?? []) {
      const videoId = item.snippet?.resourceId?.videoId;
      if (!isVideoId(videoId) || UNAVAILABLE_TITLES.has(item.snippet?.title) || songs.size >= MAX_PLAYLIST_SONGS) continue;
      if (!songs.has(videoId)) songs.set(videoId, toSong(videoId, item.snippet.title, item.snippet.videoOwnerChannelTitle, songs.size));
    }
    pageToken = data.nextPageToken ?? '';
    hasMore = Boolean(pageToken);
  } while (hasMore && songs.size < MAX_PLAYLIST_SONGS);

  if (songs.size === 0) return null;
  let title = 'YouTube playlist';
  try {
    const response = await fetchImpl(`https://www.googleapis.com/youtube/v3/playlists?part=snippet&id=${playlistId}&key=${apiKey}`, { signal: AbortSignal.timeout(5000) });
    if (response.ok) title = (await response.json() as any).items?.[0]?.snippet?.title || title;
  } catch { /* Liste adı olmadan da şarkılar eklenebilir. */ }
  return { kind: 'playlist', title, songs: Array.from(songs.values()), truncated: hasMore };
}

// YouTube playlist sayfasındaki ilk şarkıları (yaklaşık 100) API anahtarı olmadan okur.
export function parsePlaylistPage(html: string): { title: string; songs: ResolvedSong[] } | null {
  const match = html.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
  if (!match) return null;
  let data: unknown;
  try {
    data = JSON.parse(match[1]);
  } catch {
    return null;
  }

  const songs = new Map<string, ResolvedSong>();
  let title = 'YouTube playlist';
  const add = (videoId: unknown, songTitle?: string, artist?: string) => {
    if (!isVideoId(videoId) || (songTitle && UNAVAILABLE_TITLES.has(songTitle)) || songs.has(videoId) || songs.size >= MAX_PLAYLIST_SONGS) return;
    songs.set(videoId, toSong(videoId, songTitle, artist, songs.size));
  };
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    for (const [key, value] of Object.entries<any>(node)) {
      if (key === 'lockupViewModel' && value?.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO') {
        const metadata = value.metadata?.lockupMetadataViewModel;
        add(value.contentId, metadata?.title?.content, metadata?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content);
      } else if (key === 'playlistVideoRenderer') {
        if (value?.isPlayable !== false) add(value?.videoId, value?.title?.runs?.[0]?.text, value?.shortBylineText?.runs?.[0]?.text);
      } else if (key === 'playlistMetadataRenderer' && value?.title) {
        title = value.title;
      }
      walk(value);
    }
  };
  walk(data);
  return songs.size > 0 ? { title, songs: Array.from(songs.values()) } : null;
}

async function readPlaylistFromPage(playlistId: string, fetchImpl: FetchLike): Promise<ResolvedLink | null> {
  const response = await fetchImpl(`https://www.youtube.com/playlist?list=${playlistId}`, {
    signal: AbortSignal.timeout(8000),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
      Cookie: 'CONSENT=YES+1',
    },
  });
  if (!response.ok) return null;
  const parsed = parsePlaylistPage(await response.text());
  if (!parsed) return null;
  return { kind: 'playlist', title: parsed.title, songs: parsed.songs, truncated: parsed.songs.length >= 100 };
}

export async function resolveYouTubeLink(link: YouTubeLink, apiKey: string | undefined, fetchImpl: FetchLike = fetch): Promise<ResolvedLink> {
  if (link.kind === 'video') return resolveVideo(link.videoId, fetchImpl);

  if (apiKey) {
    try {
      const result = await readPlaylistFromApi(link.playlistId, apiKey, fetchImpl);
      if (result) return result;
    } catch { /* Sayfadan okumayı dene. */ }
  }
  try {
    const result = await readPlaylistFromPage(link.playlistId, fetchImpl);
    if (result) return result;
  } catch { /* Aşağıdaki sonuçlara düş. */ }

  // Playlist okunamadıysa ama linkte video da varsa en azından o çalsın.
  if (link.videoId) return resolveVideo(link.videoId, fetchImpl);
  throw new YouTubeResolveError(404, 'Playlist okunamadı. Herkese açık olduğundan emin ol.');
}
