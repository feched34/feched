import { test } from 'node:test';
import assert from 'node:assert/strict';
import { looksLikeUrl, parseYouTubeLink } from '../shared/youtube-link';
import { parsePlaylistPage, resolveYouTubeLink, YouTubeResolveError } from '../server/youtube';

const VIDEO = 'dQw4w9WgXcQ';
const LIST = 'PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI';

test('video links are recognized in every common form', () => {
  for (const url of [
    `https://www.youtube.com/watch?v=${VIDEO}`,
    `https://youtube.com/watch?v=${VIDEO}&t=42s`,
    `https://m.youtube.com/watch?v=${VIDEO}`,
    `https://music.youtube.com/watch?v=${VIDEO}`,
    `https://youtu.be/${VIDEO}?si=abc`,
    `https://www.youtube.com/shorts/${VIDEO}`,
    `https://www.youtube.com/embed/${VIDEO}`,
    `https://www.youtube.com/live/${VIDEO}`,
    `youtube.com/watch?v=${VIDEO}`,
    `  youtu.be/${VIDEO}  `,
  ]) assert.deepEqual(parseYouTubeLink(url), { kind: 'video', videoId: VIDEO }, url);
});

test('playlist links keep the playlist and the optional video', () => {
  assert.deepEqual(parseYouTubeLink(`https://www.youtube.com/playlist?list=${LIST}`), { kind: 'playlist', playlistId: LIST });
  assert.deepEqual(parseYouTubeLink(`https://www.youtube.com/watch?v=${VIDEO}&list=${LIST}&index=3`), { kind: 'playlist', playlistId: LIST, videoId: VIDEO });
});

test('automatic mixes play as a single video instead of a playlist', () => {
  assert.deepEqual(parseYouTubeLink(`https://www.youtube.com/watch?v=${VIDEO}&list=RD${VIDEO}`), { kind: 'video', videoId: VIDEO });
  assert.equal(parseYouTubeLink('https://www.youtube.com/playlist?list=WL'), null);
});

test('other sites, lookalike hosts and malformed ids are rejected', () => {
  for (const url of [
    'https://open.spotify.com/track/abc',
    `https://evilyoutube.com/watch?v=${VIDEO}`,
    `https://youtube.com.evil.test/watch?v=${VIDEO}`,
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/@channel',
    'tarkan kuzu kuzu',
  ]) assert.equal(parseYouTubeLink(url), null, url);
});

test('search text is not mistaken for a link', () => {
  for (const text of ['tarkan kuzu kuzu', 'feat.artist', 'ac/dc', 'mr.brightside']) assert.equal(looksLikeUrl(text), false, text);
  for (const text of [`https://youtu.be/${VIDEO}`, `youtube.com/watch?v=${VIDEO}`, 'https://open.spotify.com/track/abc']) assert.equal(looksLikeUrl(text), true, text);
});

function lockup(id: string, title: string, artist: string) {
  return {
    lockupViewModel: {
      contentId: id,
      contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
      metadata: { lockupMetadataViewModel: { title: { content: title }, metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: artist } }] }] } } } },
    },
  };
}

function page(items: unknown[]) {
  const data = { metadata: { playlistMetadataRenderer: { title: 'Liste' } }, contents: items };
  return `<script>var ytInitialData = ${JSON.stringify(data)};</script><script>other()</script>`;
}

test('playlist pages yield songs without duplicates or unavailable videos', () => {
  const parsed = parsePlaylistPage(page([
    lockup('aaaaaaaaaaa', 'Birinci', 'Sanatçı'),
    lockup('aaaaaaaaaaa', 'Birinci', 'Sanatçı'),
    lockup('bbbbbbbbbbb', '[Deleted video]', ''),
    { lockupViewModel: { contentId: 'ccccccccccc', contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST' } },
    { playlistVideoRenderer: { videoId: 'ddddddddddd', title: { runs: [{ text: 'Eski' }] }, shortBylineText: { runs: [{ text: 'Kanal' }] } } },
    { playlistVideoRenderer: { videoId: 'eeeeeeeeeee', isPlayable: false, title: { runs: [{ text: 'Kapalı' }] } } },
  ]));
  assert.equal(parsed?.title, 'Liste');
  assert.deepEqual(parsed?.songs.map(song => [song.id, song.title, song.artist, song.queue_position]), [
    ['aaaaaaaaaaa', 'Birinci', 'Sanatçı', 0],
    ['ddddddddddd', 'Eski', 'Kanal', 1],
  ]);
  assert.equal(parsePlaylistPage('<html>consent</html>'), null);
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

test('videos resolve through oEmbed and report unavailable ones', async () => {
  const ok = await resolveYouTubeLink({ kind: 'video', videoId: VIDEO }, undefined, (async () => json({ title: 'Şarkı', author_name: 'Kanal' })) as typeof fetch);
  assert.equal(ok.songs[0].title, 'Şarkı');
  assert.equal(ok.songs[0].video_id, VIDEO);
  await assert.rejects(
    resolveYouTubeLink({ kind: 'video', videoId: VIDEO }, undefined, (async () => json({}, 401)) as typeof fetch),
    (error: unknown) => error instanceof YouTubeResolveError && error.status === 404,
  );
  const offline = await resolveYouTubeLink({ kind: 'video', videoId: VIDEO }, undefined, (async () => { throw new Error('offline'); }) as typeof fetch);
  assert.equal(offline.songs[0].id, VIDEO);
});

test('playlists use the API key, then the page, then the linked video', async () => {
  const fromApi = await resolveYouTubeLink({ kind: 'playlist', playlistId: LIST }, 'key', (async (url: string) => {
    if (url.includes('playlistItems')) return json({ items: [{ snippet: { title: 'API', videoOwnerChannelTitle: 'Kanal', resourceId: { videoId: 'aaaaaaaaaaa' } } }] });
    return json({ items: [{ snippet: { title: 'API Listesi' } }] });
  }) as typeof fetch);
  assert.equal(fromApi.title, 'API Listesi');
  assert.equal(fromApi.songs[0].title, 'API');

  const fromPage = await resolveYouTubeLink({ kind: 'playlist', playlistId: LIST }, 'bad-key', (async (url: string) => {
    if (url.includes('googleapis')) return json({}, 403);
    return new Response(page([lockup('aaaaaaaaaaa', 'Sayfa', 'Kanal')]));
  }) as typeof fetch);
  assert.equal(fromPage.songs[0].title, 'Sayfa');

  const fromVideo = await resolveYouTubeLink({ kind: 'playlist', playlistId: LIST, videoId: VIDEO }, undefined, (async (url: string) => {
    if (url.includes('oembed')) return json({ title: 'Tek', author_name: 'Kanal' });
    return json({}, 404);
  }) as typeof fetch);
  assert.equal(fromVideo.kind, 'video');

  await assert.rejects(
    resolveYouTubeLink({ kind: 'playlist', playlistId: LIST }, undefined, (async () => json({}, 404)) as typeof fetch),
    YouTubeResolveError,
  );
});

test('long playlists stop at the song limit and report truncation', async () => {
  let requests = 0;
  const result = await resolveYouTubeLink({ kind: 'playlist', playlistId: LIST }, 'key', (async (url: string) => {
    if (!url.includes('playlistItems')) return json({ items: [] });
    requests++;
    const items = Array.from({ length: 50 }, (_, index) => ({ snippet: { title: 'S', resourceId: { videoId: `${String(requests).padStart(5, '0')}${String(index).padStart(6, '0')}` } } }));
    return json({ items, nextPageToken: 'next' });
  }) as typeof fetch);
  assert.equal(result.songs.length, 200);
  assert.equal(result.truncated, true);
  assert.equal(requests, 4);
});
