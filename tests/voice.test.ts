import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Replace devices and the network only; exercise the real VoiceChatService.
const result = await build({
  entryPoints: ['client/src/lib/livekit.ts'], bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'fake-devices', setup(build) {
    build.onResolve({ filter: /^(livekit-client|@livekit\/krisp-noise-filter)$/ }, args => ({ path: args.path, namespace: 'fake' }));
    build.onLoad({ filter: /.*/, namespace: 'fake' }, args => ({ contents: args.path === 'livekit-client' ? `
      export class RemoteParticipant {}
      export const Track = { Kind: { Audio: 'audio' } };
      export const ConnectionState = { Connected: 'connected' };
      export const RoomEvent = Object.fromEntries(['ParticipantConnected','ParticipantDisconnected','ConnectionStateChanged','Reconnecting','Reconnected','TrackSubscribed','TrackUnsubscribed','AudioPlaybackStatusChanged','TrackMuted','TrackUnmuted','Disconnected'].map(key => [key,key]));
      export class Room {
        handlers = new Map(); remoteParticipants = new Map();
        localParticipant = { publishTrack: async () => {}, unpublishTrack: async () => {}, setMicrophoneEnabled: async () => {} };
        on(event, handler) { this.handlers.set(event, handler); }
        removeAllListeners() { this.handlers.clear(); }
        async connect() {} async disconnect() {} async startAudio() {}
        async switchActiveDevice(kind, deviceId) { this.output = { kind, deviceId }; return true; }
      }
      export async function createLocalAudioTrack() {
        return { isMuted: false, stopped: false, async mute() { this.isMuted = true; }, async unmute() { this.isMuted = false; }, async restartTrack(options) { this.deviceId = options.deviceId; }, stop() { this.stopped = true; } };
      }
    ` : `export const isKrispNoiseFilterSupported = () => false; export const KrispNoiseFilter = () => ({});`, loader: 'js' }));
  } }],
});
const { VoiceChatService } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));

test('changing microphone preserves mute and output selection uses the room', async () => {
  const service = new VoiceChatService();
  await service.connect({ token: 'fake', wsUrl: 'ws://test' });
  await service.publishAudio();
  await service.setMicrophoneEnabled(false);
  await service.switchAudioDevice('new-microphone');
  assert.equal(service.isMuted(), true);
  await service.switchOutputDevice('headphones');
  assert.deepEqual(service.room.output, { kind: 'audiooutput', deviceId: 'headphones' });
  const track = service.audioTrack;
  await service.disconnect();
  assert.equal(track.stopped, true);
});

test('a saved 200 percent volume boosts through gain and survives deafen', async () => {
  const globals = globalThis as any;
  const original = { document: globals.document, AudioContext: globals.AudioContext, MediaStream: globals.MediaStream, localStorage: globals.localStorage };
  const gains: any[] = [];
  const node = () => ({ connect() {}, disconnect() {} });
  globals.document = { body: { appendChild() {} } };
  globals.MediaStream = class {};
  globals.localStorage = { getItem: () => JSON.stringify({ ali: 200 }), setItem() {} };
  globals.AudioContext = class {
    state = 'running'; destination = {};
    createDynamicsCompressor() { return { ...node(), threshold: {}, ratio: {} }; }
    createMediaStreamSource() { return node(); }
    createGain() { const gain = { ...node(), gain: { value: 1 } }; gains.push(gain); return gain; }
    async resume() {} async close() {}
  };
  try {
    const service = new VoiceChatService();
    await service.connect({ token: 'fake', wsUrl: 'ws://test' });
    const element: any = { style: {}, muted: false };
    let volume = -1;
    const track: any = { kind: 'audio', mediaStreamTrack: {}, attachedElements: [] as any[], setVolume(value: number) { volume = value; }, attach() { this.attachedElements.push(element); return element; }, detach() { return []; } };
    service.room.handlers.get('TrackSubscribed')(track, {}, { identity: 'Ali_1' });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(volume, 1);
    assert.equal(gains[0].gain.value, 2);
    assert.equal(element.muted, true);

    service.room.remoteParticipants.set('Ali_1', { identity: 'Ali_1', trackPublications: new Map([['t', { track, kind: 'audio' }]]) });
    service.setAllParticipantsMuted(true);
    assert.equal(volume, 0);
    assert.equal(element.muted, false);

    service.setAllParticipantsMuted(false);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(volume, 1);
    assert.equal(element.muted, true);
    await service.disconnect();
  } finally { Object.assign(globals, original); }
});

test('deafening also mutes audio tracks subscribed later', async () => {
  const original = globalThis.document;
  globalThis.document = { body: { appendChild() {} } } as any;
  try {
    const service = new VoiceChatService();
    await service.connect({ token: 'fake', wsUrl: 'ws://test' });
    service.setAllParticipantsMuted(true);
    let volume = -1;
    service.room.handlers.get('TrackSubscribed')({ kind: 'audio', setVolume(value: number) { volume = value; }, attach: () => ({ style: {} }) });
    assert.equal(volume, 0);
    await service.disconnect();
  } finally { globalThis.document = original; }
});
