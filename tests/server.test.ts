import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';

let server: ChildProcess;
let base = '';
const sockets: WebSocket[] = [];
const tokens = new Map<string, string>();

function startServer(env: Record<string, string>) {
  const child = spawn(process.execPath, ['dist/index.js'], {
    env: { ...process.env, NODE_ENV: 'production', PORT: '0', AUTH_RATE_LIMIT: '1000', ...env },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const ready = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server startup timed out')), 15000);
    let output = '';
    child.stdout!.on('data', chunk => {
      output += chunk.toString();
      const match = output.match(/serving on port (\d+)/);
      if (match) { clearTimeout(timer); resolve(`http://127.0.0.1:${match[1]}`); }
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited: ${code}`)); });
  });
  return { child, ready };
}

async function stopServer(child: ChildProcess) {
  if (child.exitCode === null) {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
}

before(async () => {
  const started = startServer({ LIVEKIT_API_KEY: 'test-key', LIVEKIT_API_SECRET: 'test-secret-with-enough-length-0123456789', LIVEKIT_WS_URL: 'ws://127.0.0.1:7880' });
  server = started.child;
  base = await started.ready;
});

after(async () => {
  sockets.forEach(ws => ws.terminate());
  if (server) await stopServer(server);
});

async function sessionFor(room: string, nickname = 'Test') {
  const key = `${nickname}:${room}`;
  if (!tokens.has(key)) {
    const response = await fetch(base + '/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nickname, roomName: room }) });
    assert.equal(response.status, 200);
    tokens.set(key, (await response.json()).sessionToken);
  }
  return tokens.get(key)!;
}

function identityOf(token: string): string {
  return JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString()).identity;
}

function post(path: string, body: unknown, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
}

async function connect(room: string, nickname = 'Test') {
  const token = await sessionFor(room, nickname);
  const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws?token=' + encodeURIComponent(token));
  sockets.push(ws);
  await once(ws, 'open');
  return ws;
}

function nextMessage(ws: WebSocket, type: string) {
  return new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => { ws.off('message', handler); reject(new Error(`No ${type} received`)); }, 3000);
    function handler(raw: WebSocket.RawData) {
      const message = JSON.parse(raw.toString());
      if (message.type === type) { clearTimeout(timer); ws.off('message', handler); resolve(message); }
    }
    ws.on('message', handler);
  });
}

function rejected(url: string, options?: WebSocket.ClientOptions) {
  return new Promise<boolean>(resolve => {
    const ws = new WebSocket(url, options);
    ws.once('open', () => { ws.terminate(); resolve(false); });
    ws.once('error', () => resolve(true));
  });
}

test('malformed JSON returns 400 and the server remains alive', async () => {
  const response = await fetch(base + '/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(response.status, 400);
  assert.equal((await fetch(base + '/api/ping')).status, 200);
});

test('unknown API returns JSON 404; server bundle is not served', async () => {
  const response = await fetch(base + '/api/missing');
  assert.equal(response.status, 404);
  assert.match(response.headers.get('content-type')!, /json/);
  const script = await fetch(base + '/index.js');
  assert.doesNotMatch(await script.text(), /registerRoutes|LIVEKIT_API_SECRET/);
});

test('missing voice service configuration returns a controlled response', async () => {
  const started = startServer({ LIVEKIT_API_KEY: '', LIVEKIT_API_SECRET: '', LIVEKIT_WS_URL: '' });
  try {
    const url = await started.ready;
    const response = await fetch(url + '/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nickname: 'Test', roomName: 'test' }) });
    assert.equal(response.status, 503);
  } finally { await stopServer(started.child); }
});

test('nicknames with markup or control characters are rejected', async () => {
  for (const nickname of ['<script>', 'a\u0000b', 'x'.repeat(33)]) {
    assert.equal((await post('/api/auth', { nickname, roomName: 'names' })).status, 400, nickname);
  }
});

test('room actions require a valid session for that room', async () => {
  for (const [path, body] of [
    ['/api/music/play', { roomId: 'guarded', userId: 'x', videoId: 'abcdefghijk' }],
    ['/api/music/queue', { roomId: 'guarded', userId: 'x', song: { id: 's', title: 's' } }],
    ['/api/sound/play', { roomId: 'guarded', userId: 'x', soundId: 'sound' }],
    ['/api/chat/guarded/messages', { content: 'merhaba' }],
    ['/api/sound/upload', {}],
  ] as const) {
    assert.equal((await post(path, body)).status, 401, path);
    assert.equal((await post(path, body, 'forged.signature')).status, 401, path);
  }
  const token = await sessionFor('guarded');
  const tampered = Buffer.from(JSON.stringify({ identity: 'Admin_1', room: 'guarded', exp: Date.now() + 60000 })).toString('base64url') + '.' + token.split('.')[1];
  assert.equal((await post('/api/chat/guarded/messages', { content: 'x' }, tampered)).status, 401);

  const otherRoom = await sessionFor('other-guarded');
  assert.equal((await post('/api/music/play', { roomId: 'guarded', videoId: 'abcdefghijk' }, otherRoom)).status, 403);
  assert.equal((await post('/api/chat/guarded/messages', { content: 'x' }, otherRoom)).status, 403);
  assert.equal((await fetch(base + '/api/chat/guarded/messages')).status, 401);
  assert.equal((await fetch(base + '/api/youtube/search?q=test')).status, 401);
});

test('removed endpoints no longer allow anonymous changes', async () => {
  assert.equal((await fetch(base + '/api/chat/guarded/messages', { method: 'DELETE' })).status, 404);
  assert.equal((await fetch(base + '/api/participants/1', { method: 'DELETE' })).status, 404);
  assert.equal((await fetch(base + '/api/participants/1/mute', { method: 'PATCH' })).status, 404);
  assert.equal((await fetch(base + '/api/rooms/guarded/participants')).status, 404);
  assert.equal((await fetch(base + '/api/chat/guarded/events')).status, 404);
});

test('WebSocket requires a session and rejects foreign origins', async () => {
  const url = base.replace('http:', 'ws:') + '/ws';
  assert.equal(await rejected(url), true);
  assert.equal(await rejected(url + '?token=forged.signature'), true);
  const token = await sessionFor('sockets');
  assert.equal(await rejected(`${url}?token=${encodeURIComponent(token)}`, { origin: 'https://evil.example' }), true);
  assert.equal(await rejected(`${url}?token=${encodeURIComponent(token)}`, { origin: base }), false);
});

test('a socket cannot move to another room', async () => {
  const ws = await connect('sockets');
  const closed = once(ws, 'close');
  ws.send(JSON.stringify({ type: 'join_room', roomId: 'other-guarded' }));
  const [code] = await closed;
  assert.equal(code, 1008);
});

test('chat identity comes from the session, not from the request', async () => {
  const first = await connect('test-room');
  const second = await connect('test-room', 'Second');
  const other = await connect('other-room');
  const unexpected: unknown[] = [];
  other.on('message', raw => unexpected.push(JSON.parse(raw.toString())));
  const received1 = nextMessage(first, 'chat_message');
  const received2 = nextMessage(second, 'chat_message');
  const token = await sessionFor('test-room');
  const response = await post('/api/chat/TEST-ROOM/messages', {
    userId: 'victim', userName: 'Kurban', userAvatar: 'https://evil.example/x.png', content: 'Merhaba', messageType: 'image', mediaUrl: 'https://evil.example/x.png',
  }, token);
  assert.equal(response.status, 200);
  const body = await response.json();
  const message = (await received1).message;
  assert.equal(message.id, body.chatMessage.id);
  assert.equal(message.user.name, 'Test');
  assert.equal(message.user.id, identityOf(token));
  assert.equal(message.user.avatar, '/logo.png');
  assert.equal(message.type, 'text');
  assert.equal(message.mediaUrl, undefined);
  assert.ok(!Number.isNaN(Date.parse(message.createdAt)));
  assert.equal((await received2).message.content, 'Merhaba');
  const history = await (await fetch(base + '/api/chat/test-room/messages', { headers: { Authorization: `Bearer ${token}` } })).json();
  assert.equal(history.at(-1).content, 'Merhaba');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(unexpected.filter((item: any) => item.type === 'chat_message').length, 0);
});

test('music and sound commands preserve their envelope and action', async () => {
  const ws = await connect('controls');
  const token = await sessionFor('controls');
  for (const [path, body, type, action] of [
    ['/api/music/play', { videoId: 'abcdefghijk' }, 'music_control', 'play'],
    ['/api/music/pause', {}, 'music_control', 'pause'],
    ['/api/music/queue', { song: { id: 'song', title: 'Song' } }, 'music_control', 'add_to_queue'],
    ['/api/music/shuffle', { isShuffled: true }, 'music_control', 'shuffle'],
    ['/api/music/repeat', { repeatMode: 'all' }, 'music_control', 'repeat'],
    ['/api/sound/play', { soundId: 'sound' }, 'sound_control', 'play_sound'],
    ['/api/sound/stop', { soundId: 'sound' }, 'sound_control', 'stop_sound'],
  ] as const) {
    const received = nextMessage(ws, type);
    assert.equal((await post(path, { roomId: 'CONTROLS', userId: 'spoofed', ...body }, token)).status, 200);
    const message = await received;
    assert.equal(message.action, action);
    assert.equal(message.userId, identityOf(token));
  }
});

test('song thumbnails only load from YouTube', async () => {
  const ws = await connect('thumbs');
  const token = await sessionFor('thumbs');
  const received = nextMessage(ws, 'music_control');
  await post('/api/music/queue', { song: { id: 'abcdefghijk', title: 'x', thumbnail: 'https://evil.example/track.png' } }, token);
  assert.equal((await received).song.thumbnail, 'https://i.ytimg.com/vi/abcdefghijk/mqdefault.jpg');

  const state = nextMessage(ws, 'music_state_broadcast');
  ws.send(JSON.stringify({ type: 'music_state_update', state: { queue: [{ id: 'q', title: 't', thumbnail: 'https://evil.example/2.png' }], evil: true } }));
  const broadcast = (await state).state;
  assert.equal(broadcast.queue[0].thumbnail, 'https://i.ytimg.com/vi/q/mqdefault.jpg');
  assert.equal(broadcast.evil, undefined);
});

test('uploads reject files that are not really audio', async () => {
  const token = await sessionFor('uploads');
  const form = new FormData();
  form.append('sound', new Blob(['<html>not audio at all</html>'], { type: 'audio/mpeg' }), 'fake.mp3');
  const response = await fetch(base + '/api/sound/upload', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
  assert.equal(response.status, 400);
});

test('song batches are deduplicated, broadcast and kept for late joiners', async () => {
  const song = (id: string, index: number) => ({ id, title: id, artist: 'a', video_id: id, thumbnail: '', duration: 'Unknown', queue_position: index });
  const ws = await connect('batch');
  const token = await sessionFor('batch');
  const received = nextMessage(ws, 'music_control');
  await post('/api/music/queue', { song: song('first', 0) }, token);
  await received;
  const broadcast = nextMessage(ws, 'music_control');
  const response = await post('/api/music/queue/batch', { roomId: 'BATCH', songs: [song('first', 0), song('second', 1), song('third', 2)] }, token);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).added, 2);
  const message = await broadcast;
  assert.equal(message.action, 'add_batch_to_queue');
  assert.deepEqual(message.songs.map((item: any) => item.id), ['second', 'third']);

  const state = nextMessage(ws, 'music_state_broadcast');
  ws.send(JSON.stringify({ type: 'join_room', roomId: 'batch' }));
  assert.deepEqual((await state).state.queue.map((item: any) => item.id), ['first', 'second', 'third']);

  assert.equal((await post('/api/music/queue/batch', { songs: [] }, token)).status, 400);
  assert.equal((await post('/api/music/queue/batch', { songs: [{ id: 'x' }] }, token)).status, 400);
  const full = Array.from({ length: 200 }, (_, index) => song(`song-${index}`.padEnd(40, 'x'), index)).map(item => ({ ...item, title: 'ş'.repeat(100), thumbnail: 'https://i.ytimg.com/vi/aaaaaaaaaaa/mqdefault.jpg' }));
  assert.equal((await post('/api/music/queue/batch', { songs: full }, await sessionFor('batch-full'))).status, 200);
});

test('link resolving rejects anything that is not a YouTube link', async () => {
  const token = await sessionFor('links');
  for (const url of ['', 'https://open.spotify.com/track/abc', 'http://127.0.0.1:5050/api/ping']) {
    const response = await fetch(base + '/api/youtube/resolve?url=' + encodeURIComponent(url), { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 400, url);
    assert.match(response.headers.get('content-type')!, /json/);
  }
});

test('invalid messages and history limits are rejected', async () => {
  const token = await sessionFor('test');
  for (const content of [' ', 'a'.repeat(4001), { invalid: true }]) {
    assert.equal((await post('/api/chat/test/messages', { content }, token)).status, 400);
  }
  const auth = { headers: { Authorization: `Bearer ${token}` } };
  assert.equal((await fetch(base + '/api/chat/test/messages?limit=-1', auth)).status, 400);
  assert.equal((await fetch(base + '/api/chat/test/messages?limit=999999', auth)).status, 400);
  const ws = await connect('__proto__');
  ws.send('null');
  const received = nextMessage(ws, 'pong');
  ws.send(JSON.stringify({ type: 'ping' }));
  await received;
});

test('spoofed chat over WebSocket is ignored', async () => {
  const ws = await connect('ws-chat');
  const messages: any[] = [];
  ws.on('message', raw => messages.push(JSON.parse(raw.toString())));
  ws.send(JSON.stringify({ type: 'chat_message', userId: 'victim', userName: 'Kurban', message: 'sahte' }));
  ws.send(JSON.stringify({ type: 'soundboard_state_update', state: { sounds: [{ id: 'x', path: 'https://evil.example/a.mp3' }] } }));
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(messages.filter(item => item.type === 'chat_message' || item.type === 'soundboard_state_broadcast').length, 0);
});

test('new participants receive the queue and playback preferences', async () => {
  const token = await sessionFor('late-join');
  await post('/api/music/queue', { song: { id: 'song', title: 'Song' } }, token);
  await post('/api/music/shuffle', { isShuffled: true }, token);
  await post('/api/music/repeat', { repeatMode: 'all' }, token);
  const ws = await connect('late-join');
  const received = nextMessage(ws, 'music_state_broadcast');
  ws.send(JSON.stringify({ type: 'join_room', roomId: 'LATE-JOIN' }));
  const { state } = await received;
  assert.equal(state.queue[0].id, 'song');
  assert.equal(state.isShuffled, true);
  assert.equal(state.repeatMode, 'all');
});

test('repeated login attempts are rate limited', async () => {
  const started = startServer({ AUTH_RATE_LIMIT: '2', LIVEKIT_API_KEY: '', LIVEKIT_API_SECRET: '', LIVEKIT_WS_URL: '' });
  try {
    const url = await started.ready;
    const attempt = () => fetch(url + '/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await attempt();
    await attempt();
    assert.equal((await attempt()).status, 429);
  } finally { await stopServer(started.child); }
});

test('security headers and CORS are set', async () => {
  const page = await fetch(base + '/');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('x-powered-by'), null);
  const csp = page.headers.get('content-security-policy')!;
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /ws:\/\/127\.0\.0\.1:7880/);
  assert.doesNotMatch(await page.text(), /replit/);

  const foreign = await fetch(base + '/api/ping', { headers: { Origin: 'https://evil.example' } });
  assert.equal(foreign.headers.get('access-control-allow-origin'), null);
  const anonymous = await fetch(base + '/api/ping');
  assert.equal(anonymous.headers.get('access-control-allow-origin'), null);
  const allowed = await fetch(base + '/api/ping', { headers: { Origin: 'https://feched.onrender.com' } });
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://feched.onrender.com');
});

test('the first visitor owns the room and can lock it with a password', async () => {
  const auth = (body: object) => post('/api/auth', { roomName: 'locked-room', ...body });
  const first = await (await auth({ nickname: 'Owner', password: 'gizli123' })).json();
  assert.equal(first.isOwner, true);
  assert.equal(first.hasPassword, true);
  assert.ok(typeof first.ownerKey === 'string' && first.ownerKey.length > 20);

  assert.equal((await auth({ nickname: 'Guest' })).status, 401);
  assert.equal((await auth({ nickname: 'Guest', password: 'yanlis' })).status, 401);
  const guest = await (await auth({ nickname: 'Guest', password: 'gizli123' })).json();
  assert.equal(guest.isOwner, false);
  assert.equal(guest.ownerKey, undefined);

  // Sahip anahtarıyla şifresiz döner; şifreyi kaldırınca herkes girer.
  const back = await (await auth({ nickname: 'Owner', ownerKey: first.ownerKey })).json();
  assert.equal(back.isOwner, true);
  assert.equal((await post('/api/room/password', { password: null }, guest.sessionToken)).status, 403);
  assert.equal((await post('/api/room/password', { password: null }, back.sessionToken)).status, 200);
  assert.equal((await auth({ nickname: 'Guest' })).status, 200);
});

test('only the author edits a message; the author or the owner deletes it', async () => {
  const auth = async (nickname: string, extra = {}) => (await post('/api/auth', { roomName: 'edit-room', nickname, ...extra })).json();
  const owner = await auth('Owner');
  const author = await auth('Author');
  const other = await auth('Other');
  const send = async (token: string) => (await (await post('/api/chat/edit-room/messages', { content: 'ilk' }, token)).json()).chatMessage.id;
  const call = (method: string, id: string, token: string, body?: object) => fetch(`${base}/api/chat/edit-room/messages/${id}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined,
  });

  const id = await send(author.sessionToken);
  assert.equal((await call('PATCH', id, other.sessionToken, { content: 'x' })).status, 403);
  assert.equal((await call('PATCH', id, owner.sessionToken, { content: 'x' })).status, 403);
  assert.equal((await call('PATCH', id, author.sessionToken, { content: 'düzeltildi' })).status, 200);
  const history = await (await fetch(base + '/api/chat/edit-room/messages', { headers: { Authorization: `Bearer ${author.sessionToken}` } })).json();
  assert.equal(history.at(-1).content, 'düzeltildi');
  assert.ok(history.at(-1).editedAt);

  assert.equal((await call('DELETE', id, other.sessionToken)).status, 403);
  assert.equal((await call('DELETE', id, owner.sessionToken)).status, 200);
  const second = await send(author.sessionToken);
  assert.equal((await call('DELETE', second, author.sessionToken)).status, 200);
  assert.equal((await call('DELETE', second, author.sessionToken)).status, 404);
});

test('moderation endpoints are for the room owner only', async () => {
  const owner = await (await post('/api/auth', { roomName: 'mod-room', nickname: 'Owner' })).json();
  const guest = await (await post('/api/auth', { roomName: 'mod-room', nickname: 'Guest' })).json();
  assert.equal((await post('/api/room/kick', { identity: 'x_1' }, guest.sessionToken)).status, 403);
  assert.equal((await post('/api/room/mute', { identity: 'x_1' }, guest.sessionToken)).status, 403);
  // Gerçek LiveKit sunucusu yok; sahibin isteği yetkiden geçip sunucuda kişiyi bulamaz.
  assert.equal((await post('/api/room/kick', { identity: 'x_1' }, owner.sessionToken)).status, 404);
});
