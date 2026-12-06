import {
  Room,
  RoomEvent,
  RemoteParticipant,
  LocalParticipant,
  LocalAudioTrack,
  createLocalAudioTrack,
  ConnectionState,
  RemoteTrackPublication,
  RemoteTrack,
  Track,
  RemoteAudioTrack,
  DisconnectReason,
  VideoTrack,
  Participant,
} from 'livekit-client';
import { playbackLevels, savedVolume, saveVolume, clampVolume } from './volume';
import { MicProcessor, captureOptions, savedNoiseMode, saveNoiseMode, type NoiseMode } from './noise-processor';

export interface VoiceChatOptions {
  token: string;
  wsUrl: string;
  onParticipantConnected?: (participant: RemoteParticipant) => void;
  onParticipantDisconnected?: (participant: RemoteParticipant) => void;
  onConnectionStateChanged?: (state: string) => void;
  onError?: (error: Error) => void;
  onReconnecting?: () => void;
  onReconnected?: () => void;
  onTrackMuteChanged?: () => void;
  onKicked?: () => void;
  onVideoChanged?: () => void;
  onConnectionQualityChanged?: () => void;
}

export type VideoTile = {
  key: string;
  identity: string;
  name: string;
  isLocal: boolean;
  source: 'camera' | 'screen';
  track: VideoTrack;
};

export class VoiceChatService {
  private room: Room;
  private audioTrack: LocalAudioTrack | null = null;
  private localParticipant: LocalParticipant | null = null;
  private speakingListeners: Map<string, () => void> = new Map();
  private connectOptions: VoiceChatOptions | null = null;
  private audioContext: AudioContext | null = null;
  private noiseGateStream: MediaStream | null = null;
  private deafened = false;
  private unlockAudio: (() => Promise<void>) | null = null;
  private boostContext: AudioContext | null = null;
  private boostLimiter: DynamicsCompressorNode | null = null;
  private boosts: Map<RemoteAudioTrack, { source: MediaStreamAudioSourceNode; gain: GainNode }> = new Map();
  private outputDeviceId: string | null = null;
  private noiseMode: NoiseMode = savedNoiseMode();
  private deviceId: string | undefined;

  constructor() {
    this.room = new Room({
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: captureOptions(savedNoiseMode()),
      publishDefaults: {
        // Konuşma için Discord'un varsayılanı kadar: 64 kbps Opus.
        audioPreset: { maxBitrate: 64_000 },
        dtx: true,      // sessizlikte bandwidth tasarrufu
        red: true,      // paket kaybında ses kalitesi
      },
      reconnectPolicy: {
        nextRetryDelayInMs: (context) => {
          // Exponential backoff: 1s, 2s, 4s, 8s, max 10s
          if (context.retryCount > 7) return null; // 7 denemeden sonra dur
          return Math.min(1000 * Math.pow(2, context.retryCount), 10000);
        }
      }
    });
  }

  async connect(options: VoiceChatOptions): Promise<void> {
    this.connectOptions = options;

    try {
      // Event listener'ları temizle (varsa)
      this.removeAllListeners();

      // Görüntü: kamera ve ekran paylaşımı yayınları değiştiğinde arayüz yenilenir.
      const videoChanged = () => options.onVideoChanged?.();

      // Participant connected/disconnected
      if (options.onParticipantConnected) {
        this.room.on(RoomEvent.ParticipantConnected, options.onParticipantConnected);
      }
      this.room.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
        options.onParticipantDisconnected?.(participant);
        videoChanged();
      });

      // Connection state
      this.room.on(RoomEvent.ConnectionStateChanged, (state: ConnectionState) => {
        options.onConnectionStateChanged?.(state.toString());
        if (state === ConnectionState.Connected) {
          this.localParticipant = this.room.localParticipant;
        }
      });

      // Auto reconnect events
      this.room.on(RoomEvent.Reconnecting, () => {
        console.log('🔄 LiveKit reconnecting...');
        options.onReconnecting?.();
      });

      this.room.on(RoomEvent.Reconnected, () => {
        console.log('✅ LiveKit reconnected');
        this.localParticipant = this.room.localParticipant;
        options.onReconnected?.();
      });

      // Audio track auto-attach
      this.room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        if (track.kind === Track.Kind.Audio) {
          this.applyVolume(track as RemoteAudioTrack, participant?.identity);
          const element = track.attach();
          element.style.display = 'none';
          document.body.appendChild(element);
          this.applyVolume(track as RemoteAudioTrack, participant?.identity);
        }
        if (track.kind === Track.Kind.Video) videoChanged();
      });

      this.room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        if (track.kind === Track.Kind.Audio) {
          this.removeBoost(track as RemoteAudioTrack);
          track.detach().forEach(el => el.remove());
        }
        if (track.kind === Track.Kind.Video) videoChanged();
      });

      // Handle browser autoplay policy
      this.room.on(RoomEvent.AudioPlaybackStatusChanged, (status) => {
        if (!status) {
          console.log('Audio playback is blocked by browser. Waiting for user interaction.');
          if (this.unlockAudio) return;
          const unlockAudio = async () => {
            try {
              await this.room.startAudio();
              console.log('Audio unlocked automatically after interaction');
            } catch (err) {
              console.warn('Failed to unlock audio:', err);
            }
            document.removeEventListener('click', unlockAudio);
            document.removeEventListener('touchstart', unlockAudio);
            document.removeEventListener('keydown', unlockAudio);
            this.unlockAudio = null;
          };
          this.unlockAudio = unlockAudio;
          document.addEventListener('click', unlockAudio);
          document.addEventListener('touchstart', unlockAudio);
          document.addEventListener('keydown', unlockAudio);
        }
      });

      // Track mute/unmute - diğer kişiler susturduğunda anlık görünsün
      this.room.on(RoomEvent.TrackMuted, () => {
        options.onTrackMuteChanged?.();
        videoChanged();
      });
      this.room.on(RoomEvent.TrackUnmuted, () => {
        options.onTrackMuteChanged?.();
        videoChanged();
      });

      this.room.on(RoomEvent.LocalTrackPublished, videoChanged);
      this.room.on(RoomEvent.LocalTrackUnpublished, videoChanged);

      this.room.on(RoomEvent.ConnectionQualityChanged, () => options.onConnectionQualityChanged?.());

      // Disconnected event
      this.room.on(RoomEvent.Disconnected, (reason) => {
        console.log('📴 LiveKit disconnected, reason:', reason);
        if (reason === DisconnectReason.PARTICIPANT_REMOVED) options.onKicked?.();
      });

      await this.room.connect(options.wsUrl, options.token);
      this.localParticipant = this.room.localParticipant;

      // Ensure already subscribed tracks (from participants existing in the room) are attached
      this.room.remoteParticipants.forEach((participant) => {
        participant.trackPublications.forEach((pub) => {
          if (pub.isSubscribed && pub.track && pub.track.kind === Track.Kind.Audio) {
            const track = pub.track;
            // Only attach if it's not already attached to avoid playing twice
            if (track.attachedElements.length === 0) {
              const element = track.attach();
              element.style.display = 'none';
              document.body.appendChild(element);
            }
            this.applyVolume(track as RemoteAudioTrack, participant.identity);
          }
        });
      });

      // Try resolving autoplay block immediately if possible
      try {
        await this.room.startAudio();
      } catch (err) {
        console.warn('startAudio failed (autoplay policy):', err);
      }
    } catch (error) {
      console.error('Failed to connect to voice chat:', error);
      options.onError?.(error as Error);
      throw error;
    }
  }

  private removeAllListeners(): void {
    this.cleanupSpeakingListeners();
    if (this.unlockAudio) {
      document.removeEventListener('click', this.unlockAudio);
      document.removeEventListener('touchstart', this.unlockAudio);
      document.removeEventListener('keydown', this.unlockAudio);
      this.unlockAudio = null;
    }
    this.room.removeAllListeners();
    // Speaking listener'ları temizle
    this.speakingListeners.clear();
  }

  async publishAudio(deviceId?: string): Promise<void> {
    try {
      if (!this.localParticipant) {
        await new Promise(resolve => setTimeout(resolve, 200));
        if (!this.localParticipant) {
          console.error('Cannot publish audio: localParticipant is null');
          return;
        }
      }

      // Yankı engeli yakalama sırasında uygulanır; sonradaki işleme zinciri onu bozmaz.
      this.deviceId = deviceId;
      this.audioTrack = await createLocalAudioTrack({
        ...captureOptions(this.noiseMode),
        ...(deviceId ? { deviceId } : {}),
      });
      await this.applyNoiseProcessor();

      await this.localParticipant.publishTrack(this.audioTrack);
    } catch (error) {
      console.error('Failed to publish audio:', error);
      throw error;
    }
  }

  async switchAudioDevice(deviceId: string): Promise<void> {
    // Restart the published track without creating an unmuted replacement.
    if (this.audioTrack) {
      this.deviceId = deviceId;
      await this.audioTrack.restartTrack({ ...captureOptions(this.noiseMode), deviceId });
      return;
    }
    await this.publishAudio(deviceId);
  }

  getNoiseMode(): NoiseMode {
    return this.noiseMode;
  }

  // Görüşme sırasında da değiştirilebilir; yeni ayarla mikrofon yeniden açılır.
  async setNoiseMode(mode: NoiseMode): Promise<NoiseMode> {
    this.noiseMode = mode;
    saveNoiseMode(mode);
    if (!this.audioTrack) return mode;
    await this.audioTrack.stopProcessor();
    await this.audioTrack.restartTrack({
      ...captureOptions(mode),
      ...(this.deviceId ? { deviceId: this.deviceId } : {}),
    });
    return this.applyNoiseProcessor();
  }

  // Filtre yüklenemezse (ör. model indirilemedi) ses kesilmesin diye tarayıcının
  // filtresine geri dönülür. Hangi modun gerçekten çalıştığını döndürür.
  private async applyNoiseProcessor(): Promise<NoiseMode> {
    const track = this.audioTrack;
    if (!track) return this.noiseMode;
    try {
      await track.setProcessor(new MicProcessor(this.noiseMode));
      return this.noiseMode;
    } catch (err) {
      console.warn(`Gürültü engelleme (${this.noiseMode}) başlatılamadı, tarayıcı filtresine geçiliyor:`, err);
      await track.stopProcessor().catch(() => {});
      await track.restartTrack({
        ...captureOptions('browser'),
        ...(this.deviceId ? { deviceId: this.deviceId } : {}),
      });
      await track.setProcessor(new MicProcessor('browser')).catch(() => {});
      return 'browser';
    }
  }

  async switchOutputDevice(deviceId: string): Promise<void> {
    await this.room.switchActiveDevice('audiooutput', deviceId);
    this.outputDeviceId = deviceId;
    await this.applyOutputToBoost();
  }

  private async applyOutputToBoost(): Promise<void> {
    const context = this.boostContext as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (context?.setSinkId && this.outputDeviceId) {
      await context.setSinkId(this.outputDeviceId === 'default' ? '' : this.outputDeviceId).catch(() => {});
    }
  }

  private applyVolume(track: RemoteAudioTrack, identity?: string): void {
    const volume = identity ? savedVolume(identity) : 100;
    const { element, boost } = playbackLevels(volume, this.deafened);
    track.setVolume(element);
    if (boost === null) {
      this.removeBoost(track);
    } else {
      void this.applyBoost(track, boost);
    }
  }

  // %100 üstü için sesi kazanç düğümünden geçirir. Tarayıcının yankı engeli bu yolda
  // çalışmadığından yalnızca gerçekten yükseltilen kişi için kullanılır.
  private async applyBoost(track: RemoteAudioTrack, boost: number): Promise<void> {
    const elements = track.attachedElements ?? [];
    if (!track.mediaStreamTrack || elements.length === 0) return;

    if (!this.boostContext) {
      this.boostContext = new AudioContext();
      // Yükseltilmiş ses patlamasın diye tepe seviyeleri sınırlanır.
      this.boostLimiter = this.boostContext.createDynamicsCompressor();
      this.boostLimiter.threshold.value = -3;
      this.boostLimiter.ratio.value = 20;
      this.boostLimiter.connect(this.boostContext.destination);
      await this.applyOutputToBoost();
    }

    let node = this.boosts.get(track);
    if (!node) {
      const source = this.boostContext.createMediaStreamSource(new MediaStream([track.mediaStreamTrack]));
      const gain = this.boostContext.createGain();
      source.connect(gain);
      gain.connect(this.boostLimiter!);
      node = { source, gain };
      this.boosts.set(track, node);
    }
    node.gain.gain.value = boost;

    await this.boostContext.resume().catch(() => {});
    // Bağlam açılamadıysa (tarayıcı henüz izin vermediyse) sesi tamamen kesmemek için normal öğede kalır.
    if (this.boostContext.state === 'running' && this.boosts.has(track)) {
      track.attachedElements.forEach(el => { el.muted = true; });
    }
  }

  private removeBoost(track: RemoteAudioTrack): void {
    const node = this.boosts.get(track);
    if (!node) return;
    node.source.disconnect();
    node.gain.disconnect();
    this.boosts.delete(track);
    track.attachedElements.forEach(el => { el.muted = false; });
  }



  private cleanupAudioPipeline(): void {
    if (this.noiseGateStream) {
      this.noiseGateStream.getTracks().forEach(t => t.stop());
      this.noiseGateStream = null;
    }
    if (this.audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
  }

  async disconnect(): Promise<void> {
    this.room.remoteParticipants.forEach(participant => {
      participant.trackPublications.forEach(pub => pub.track?.detach().forEach(el => el.remove()));
    });
    this.removeAllListeners();

    if (this.audioTrack) {
      this.audioTrack.stop();
      await this.localParticipant?.unpublishTrack(this.audioTrack);
      this.audioTrack = null;
    }
    this.cleanupAudioPipeline();
    this.boosts.clear();
    if (this.boostContext && this.boostContext.state !== 'closed') {
      this.boostContext.close().catch(() => {});
    }
    this.boostContext = null;
    this.boostLimiter = null;
    await this.room.disconnect();
    this.localParticipant = null;
  }

  // Mikrofon testi için filtreden geçmiş ses (yoksa ham mikrofon).
  getMonitorTrack(): MediaStreamTrack | undefined {
    const processed = (this.audioTrack?.getProcessor() as { processedTrack?: MediaStreamTrack } | undefined)?.processedTrack;
    return processed ?? this.audioTrack?.mediaStreamTrack;
  }

  // Kamera ve ekran paylaşımı. Ekran paylaşımında sistem sesi de gönderilir.
  async setCameraEnabled(enabled: boolean): Promise<boolean> {
    await this.room.localParticipant.setCameraEnabled(enabled, { resolution: { width: 1280, height: 720, frameRate: 30 } });
    return this.room.localParticipant.isCameraEnabled;
  }

  async setScreenShareEnabled(enabled: boolean): Promise<boolean> {
    await this.room.localParticipant.setScreenShareEnabled(enabled, {
      audio: true,
      resolution: { width: 1920, height: 1080, frameRate: 30 },
      contentHint: 'detail',
    });
    return this.room.localParticipant.isScreenShareEnabled;
  }

  getVideoTiles(): VideoTile[] {
    const tiles: VideoTile[] = [];
    const add = (p: Participant, isLocal: boolean) => {
      p.trackPublications.forEach(pub => {
        if (pub.kind !== Track.Kind.Video || !pub.track || pub.isMuted) return;
        tiles.push({
          key: `${p.identity}:${pub.trackSid}`,
          identity: p.identity,
          name: p.name || p.identity,
          isLocal,
          source: pub.source === Track.Source.ScreenShare ? 'screen' : 'camera',
          track: pub.track as VideoTrack,
        });
      });
    };
    add(this.room.localParticipant, true);
    this.room.remoteParticipants.forEach(p => add(p, false));
    // Ekran paylaşımları önce gösterilir.
    return tiles.sort((a, b) => (a.source === b.source ? 0 : a.source === 'screen' ? -1 : 1));
  }

  async setMicrophoneEnabled(enabled: boolean): Promise<void> {
    // Hem LocalParticipant (LiveKit signaling) hem track düzeyinde mute/unmute
    if (this.localParticipant) {
      await this.localParticipant.setMicrophoneEnabled(enabled);
    }
    // audioTrack üzerinden de doğrudan kontrol et (PTT için kritik)
    if (this.audioTrack) {
      if (enabled) {
        await this.audioTrack.unmute();
      } else {
        await this.audioTrack.mute();
      }
    }
  }

  setAllParticipantsMuted(muted: boolean): void {
    this.deafened = muted;
    this.room.remoteParticipants.forEach(p => {
      p.trackPublications.forEach((t: RemoteTrackPublication) => {
        if (t.track && t.kind === Track.Kind.Audio) {
          this.applyVolume(t.track as RemoteAudioTrack, p.identity);
        }
      });
    });
  }

  setParticipantVolume(participantIdentity: string, volume: number): void {
    saveVolume(participantIdentity, clampVolume(volume));
    const participant = this.room.getParticipantByIdentity(participantIdentity);
    if (participant && participant instanceof RemoteParticipant) {
      participant.trackPublications.forEach((t: RemoteTrackPublication) => {
        if (t.track && t.kind === Track.Kind.Audio) {
          this.applyVolume(t.track as RemoteAudioTrack, participantIdentity);
        }
      });
    }
  }

  // Speaking event listener'ları düzgün yönet
  setupSpeakingListeners(onSpeakingChanged: () => void): void {
    // Önce eski listener'ları temizle
    this.cleanupSpeakingListeners();

    // Remote participant'lar için listener ekle
    this.room.remoteParticipants.forEach((p) => {
      const handler = () => onSpeakingChanged();
      p.on('isSpeakingChanged' as any, handler);
      this.speakingListeners.set(p.identity, handler);
    });
  }

  cleanupSpeakingListeners(): void {
    this.room.remoteParticipants.forEach((p) => {
      const handler = this.speakingListeners.get(p.identity);
      if (handler) {
        p.off('isSpeakingChanged' as any, handler);
      }
    });
    this.speakingListeners.clear();
  }

  getParticipants(): Array<LocalParticipant | RemoteParticipant> {
    const participants: Array<LocalParticipant | RemoteParticipant> = [];

    if (this.localParticipant) {
      participants.push(this.localParticipant);
    } else if (this.room.localParticipant) {
      participants.push(this.room.localParticipant);
    }

    participants.push(...Array.from(this.room.remoteParticipants.values()));
    return participants;
  }

  isMuted(): boolean {
    // audioTrack varsa onun durumuna bak, yoksa localParticipant'a bak
    if (this.audioTrack) {
      return this.audioTrack.isMuted;
    }
    return this.localParticipant?.isMicrophoneEnabled === false;
  }

  // Ses cihazlarını listele
  static async getAudioDevices(): Promise<MediaDeviceInfo[]> {
    try {
      // İzin iste (cihaz listesi için gerekli)
      await navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
        stream.getTracks().forEach(t => t.stop());
      });

      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter(d => d.kind === 'audioinput');
    } catch (error) {
      console.error('Error getting audio devices:', error);
      return [];
    }
  }

  // Ses çıkış cihazlarını listele
  static async getAudioOutputDevices(): Promise<MediaDeviceInfo[]> {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter(d => d.kind === 'audiooutput');
    } catch (error) {
      console.error('Error getting audio output devices:', error);
      return [];
    }
  }
}
