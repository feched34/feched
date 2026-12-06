import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { VoiceChatService, type VideoTile } from '@/lib/livekit';
import { savedNoiseMode, saveNoiseMode, type NoiseMode } from '@/lib/noise-processor';
import { desktopAPI } from '@/lib/desktop';
import { apiRequest } from '@/lib/queryClient';
import { setSessionToken, getServerUrl } from '@/lib/server-url';
import { roomAccess, saveRoomAccess, forgetRoomPassword } from '@/lib/room-access';

const apiUrl = (path: string) => getServerUrl() + path;
import { toast } from '@/hooks/use-toast';
import type { LiveKitTokenResponse } from '@shared/schema';
import { RemoteParticipant, LocalParticipant } from 'livekit-client';

export interface UseVoiceChatOptions {
  nickname: string;
  roomName?: string;
}

export interface VoiceChatState {
  isConnecting: boolean;
  isConnected: boolean;
  isReconnecting: boolean;
  participants: Array<LocalParticipant | RemoteParticipant>;
  isMuted: boolean;
  isDeafened: boolean;
  isPTTActive: boolean;
  pttEnabled: boolean;
  pttKey: string;
  connectionError: string | null;
  roomDuration: string;
  audioDevices: MediaDeviceInfo[];
  audioOutputDevices: MediaDeviceInfo[];
  selectedAudioDevice: string;
  selectedOutputDevice: string;
  noiseMode: NoiseMode;
  isOwner: boolean;
  hasPassword: boolean;
  passwordRequired: boolean;
  videoTiles: VideoTile[];
  cameraOn: boolean;
  screenOn: boolean;
}

// Tarayıcı ve sunucu hatalarını kullanıcının anlayacağı dile çevirir.
export function describeConnectionError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  const serverMessage = message.match(/^\d+:\s*(\{.*\})$/s)?.[1];
  if (serverMessage) {
    try {
      const parsed = JSON.parse(serverMessage).message;
      if (typeof parsed === 'string' && !/temporarily unavailable/i.test(parsed)) return parsed;
    } catch { /* Genel mesaja düş. */ }
  }
  if (/^503:/.test(message)) return 'Ses sunucusu şu an ayarlı değil. Biraz sonra tekrar dene.';
  if (/^429:/.test(message)) return 'Çok fazla deneme yapıldı. Bir dakika bekleyip tekrar dene.';
  if (/quota|limit|exceeded/i.test(message)) return 'Ses sunucusunun kullanım kotası dolmuş olabilir.';
  if (/signal connection|failed to fetch|networkerror|load failed/i.test(message)) return 'Ses sunucusuna ulaşılamadı. İnternetini kontrol edip tekrar dene.';
  return 'Bağlantı kurulamadı. Lütfen tekrar dene.';
}

function isMicrophoneError(error: unknown): boolean {
  return error instanceof Error && ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError', 'SecurityError'].includes(error.name);
}

export function useVoiceChat({ nickname, roomName = 'default-room' }: UseVoiceChatOptions) {
  const [state, setState] = useState<VoiceChatState>({
    isConnecting: false,
    isConnected: false,
    isReconnecting: false,
    participants: [],
    isMuted: false,
    isDeafened: false,
    isPTTActive: false,
    pttEnabled: false,
    pttKey: localStorage.getItem('goccord_ptt_key') || 'Space',
    connectionError: null,
    roomDuration: '00:00',
    audioDevices: [],
    audioOutputDevices: [],
    selectedAudioDevice: '',
    selectedOutputDevice: '',
    noiseMode: savedNoiseMode(),
    isOwner: false,
    hasPassword: false,
    passwordRequired: false,
    videoTiles: [],
    cameraOn: false,
    screenOn: false,
  });

  const voiceChatRef = useRef<VoiceChatService | null>(null);
  const startTimeRef = useRef<Date | null>(null);
  const durationIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pttKeyRef = useRef<string>(localStorage.getItem('goccord_ptt_key') || 'Space');
  const isPTTKeyDownRef = useRef<boolean>(false);

  const updateParticipants = useCallback(() => {
    if (voiceChatRef.current) {
      const participants = voiceChatRef.current.getParticipants();
      setState(prev => ({ ...prev, participants: [...participants] }));

      // Speaking event listener'larını düzgün ayarla
      voiceChatRef.current.setupSpeakingListeners(() => {
        const updatedParticipants = voiceChatRef.current?.getParticipants() || [];
        setState(prev => ({ ...prev, participants: [...updatedParticipants] }));
      });
    }
  }, []);

  const updateVideo = useCallback(() => {
    const service = voiceChatRef.current;
    if (!service) return;
    const videoTiles = service.getVideoTiles();
    setState(prev => ({
      ...prev,
      videoTiles,
      cameraOn: videoTiles.some(t => t.isLocal && t.source === 'camera'),
      screenOn: videoTiles.some(t => t.isLocal && t.source === 'screen'),
    }));
  }, []);

  const startDurationTimer = useCallback(() => {
    if (durationIntervalRef.current) return;
    startTimeRef.current = new Date();
    durationIntervalRef.current = setInterval(() => {
      if (startTimeRef.current) {
        const elapsed = Date.now() - startTimeRef.current.getTime();
        const minutes = Math.floor(elapsed / 60000);
        const seconds = Math.floor((elapsed % 60000) / 1000);
        setState(prev => ({
          ...prev,
          roomDuration: `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`
        }));
      }
    }, 1000);
  }, []);

  const stopDurationTimer = useCallback(() => {
    if (durationIntervalRef.current) {
      clearInterval(durationIntervalRef.current);
      durationIntervalRef.current = null;
    }
    startTimeRef.current = null;
  }, []);

  // Ses cihazlarını yükle
  const loadAudioDevices = useCallback(async () => {
    try {
      const inputDevices = await VoiceChatService.getAudioDevices();
      const outputDevices = await VoiceChatService.getAudioOutputDevices();
      setState(prev => ({
        ...prev,
        audioDevices: inputDevices,
        audioOutputDevices: outputDevices,
        selectedAudioDevice: prev.selectedAudioDevice || (inputDevices[0]?.deviceId || ''),
        selectedOutputDevice: prev.selectedOutputDevice || (outputDevices[0]?.deviceId || ''),
      }));
    } catch (error) {
      console.error('Error loading audio devices:', error);
    }
  }, []);

  const connect = useCallback(async (password?: string) => {
    if (state.isConnecting || state.isConnected) return;

    setState(prev => ({ ...prev, isConnecting: true, connectionError: null, passwordRequired: false }));

    try {
      const access = roomAccess(roomName);
      const usedPassword = password ?? access.password;
      const response = await fetch(apiUrl('/api/auth'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname, roomName, password: usedPassword || undefined, ownerKey: access.ownerKey }),
      });
      if (response.status === 401) {
        // Şifreli oda: sayfa şifre sorar; kayıtlı şifre artık geçmiyorsa unutulur.
        forgetRoomPassword(roomName);
        const body = await response.json().catch(() => ({}));
        setState(prev => ({ ...prev, isConnecting: false, passwordRequired: true, connectionError: body.message || 'Bu oda şifreli.' }));
        return;
      }
      if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
      const { token, wsUrl, sessionToken, ownerKey, isOwner, hasPassword }: LiveKitTokenResponse = await response.json();
      saveRoomAccess(roomName, { ...(ownerKey ? { ownerKey } : {}), ...(usedPassword && hasPassword ? { password: usedPassword } : {}) });
      setState(prev => ({ ...prev, isOwner, hasPassword }));
      setSessionToken(sessionToken);

      voiceChatRef.current = new VoiceChatService();

      await voiceChatRef.current.connect({
        token,
        wsUrl,
        onParticipantConnected: () => updateParticipants(),
        onParticipantDisconnected: () => updateParticipants(),
        onConnectionStateChanged: (connectionState) => {
          const isConnected = connectionState === 'connected';
          setState(prev => ({ ...prev, isConnected }));
          if (connectionState === 'disconnected') {
            stopDurationTimer();
            // Bilinçli çıkışta dinleyiciler önce kaldırıldığı için buraya yalnızca kopmada gelinir.
            setState(prev => ({ ...prev, isReconnecting: false, participants: [], videoTiles: [], cameraOn: false, screenOn: false, connectionError: 'Ses bağlantısı koptu. Tekrar bağlanabilirsin.' }));
          }
          if (isConnected) {
            startDurationTimer();
            updateParticipants();
          }
        },
        onReconnecting: () => {
          setState(prev => ({ ...prev, isReconnecting: true }));
        },
        onReconnected: () => {
          setState(prev => ({ ...prev, isReconnecting: false }));
          updateParticipants();
        },
        onTrackMuteChanged: () => {
          // Diger kisiler mic actığında/kapattığında katılımcı listesini güncelle
          updateParticipants();
        },
        onVideoChanged: () => updateVideo(),
        onConnectionQualityChanged: () => updateParticipants(),
        onKicked: () => {
          stopDurationTimer();
          setState(prev => ({ ...prev, isConnected: false, isReconnecting: false, participants: [], videoTiles: [], cameraOn: false, screenOn: false, connectionError: 'Oda sahibi seni odadan çıkardı.' }));
        },
        onError: (error) => {
          setState(prev => ({ ...prev, connectionError: describeConnectionError(error), isConnecting: false }));
        },
      });

      if (voiceChatRef.current) {
        try {
          await voiceChatRef.current.publishAudio(state.selectedAudioDevice || undefined);
        } catch (error) {
          // Mikrofon yoksa da odaya girilebilsin; dinleyip yazışabilir.
          if (!isMicrophoneError(error)) throw error;
          toast({
            title: 'Mikrofon kullanılamıyor',
            description: 'Odaya dinleyici olarak girdin. Konuşmak için tarayıcıdan mikrofon izni verip yeniden gir.',
            variant: 'destructive',
          });
        }
        updateParticipants();
      }

      // Ses cihazlarını yükle
      await loadAudioDevices();

      setState(prev => ({
        ...prev,
        isConnecting: false,
        isMuted: voiceChatRef.current?.isMuted() ?? false,
      }));

    } catch (error) {
      await voiceChatRef.current?.disconnect().catch(console.error);
      voiceChatRef.current = null;
      stopDurationTimer();
      setSessionToken('');
      setState(prev => ({ ...prev, isConnecting: false, isConnected: false, isReconnecting: false, participants: [], videoTiles: [], cameraOn: false, screenOn: false, connectionError: describeConnectionError(error) }));
    }
  }, [nickname, roomName, state.isConnecting, state.isConnected, state.selectedAudioDevice, updateParticipants, startDurationTimer, stopDurationTimer, loadAudioDevices, updateVideo]);

  const disconnect = useCallback(async () => {
    if (voiceChatRef.current) {
      try {
        await voiceChatRef.current.disconnect();
      } catch (error) {
        console.error('Error disconnecting:', error);
      }
      voiceChatRef.current = null;
    }

    stopDurationTimer();
    setSessionToken('');

    setState(prev => ({
      ...prev,
      isConnected: false,
      isConnecting: false,
      isReconnecting: false,
      isMuted: false,
      isDeafened: false,
      isPTTActive: false,
      pttEnabled: false,
      participants: [], videoTiles: [], cameraOn: false, screenOn: false,
      connectionError: null
    }));
  }, [stopDurationTimer]);

  const toggleMute = useCallback(async () => {
    if (!voiceChatRef.current || state.isDeafened || state.pttEnabled) return;

    try {
      const newMutedState = !voiceChatRef.current.isMuted();
      await voiceChatRef.current.setMicrophoneEnabled(!newMutedState);
      setState(prev => ({ ...prev, isMuted: newMutedState }));
    } catch (error) {
      console.error('Error toggling mute:', error);
    }
  }, [state.isDeafened, state.pttEnabled]);

  const toggleDeafen = useCallback(async () => {
    if (!voiceChatRef.current) return;

    try {
      const newDeafenedState = !state.isDeafened;
      voiceChatRef.current.setAllParticipantsMuted(newDeafenedState);

      if (newDeafenedState) {
        await voiceChatRef.current.setMicrophoneEnabled(false);
        setState(prev => ({ ...prev, isMuted: true, isDeafened: true }));
      } else {
        setState(prev => ({ ...prev, isDeafened: false }));
      }
    } catch (error) {
      console.error('Error toggling deafen:', error);
    }
  }, [state.isDeafened]);

  // Push-to-Talk
  const togglePTT = useCallback(async () => {
    const pttEnabled = !state.pttEnabled;
    const muted = pttEnabled || state.isDeafened;
    try {
      await voiceChatRef.current?.setMicrophoneEnabled(!muted);
      isPTTKeyDownRef.current = false;
      setState(prev => ({ ...prev, pttEnabled, isMuted: muted, isPTTActive: false }));
    } catch (error) {
      console.error('Error toggling push-to-talk:', error);
    }
  }, [state.pttEnabled, state.isDeafened]);

  // PTT tuş dinleyicileri
  useEffect(() => {
    if (!state.pttEnabled || !state.isConnected) return;

    const handleKeyDown = async (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (state.isDeafened || target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.code === pttKeyRef.current && !isPTTKeyDownRef.current) {
        e.preventDefault();
        isPTTKeyDownRef.current = true;
        if (voiceChatRef.current) {
          await voiceChatRef.current.setMicrophoneEnabled(true);
          setState(prev => ({ ...prev, isMuted: false, isPTTActive: true }));
        }
      }
    };

    const handleKeyUp = async (e: KeyboardEvent) => {
      if (e.code === pttKeyRef.current && isPTTKeyDownRef.current) {
        e.preventDefault();
        isPTTKeyDownRef.current = false;
        if (voiceChatRef.current) {
          await voiceChatRef.current.setMicrophoneEnabled(false);
          setState(prev => ({ ...prev, isMuted: true, isPTTActive: false }));
        }
      }
    };

    // Pencere odağı kaybedince PTT'yi otomatik bırak
    // (tarayıcı dışındayken keyup event'i gelmez, mikrofon takılı kalabilir)
    const releasePTT = async () => {
      if (isPTTKeyDownRef.current) {
        isPTTKeyDownRef.current = false;
        if (voiceChatRef.current) {
          await voiceChatRef.current.setMicrophoneEnabled(false);
          setState(prev => ({ ...prev, isMuted: true, isPTTActive: false }));
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('keyup', handleKeyUp, true);

    // Masaüstü uygulamasında pencere arkadayken (oyundayken) de tuş dinlenir.
    const desktop = desktopAPI();
    const setMic = async (pressed: boolean) => {
      if (pressed === isPTTKeyDownRef.current || (pressed && state.isDeafened)) return;
      isPTTKeyDownRef.current = pressed;
      if (voiceChatRef.current) {
        await voiceChatRef.current.setMicrophoneEnabled(pressed);
        setState(prev => ({ ...prev, isMuted: !pressed, isPTTActive: pressed }));
      }
    };
    const unsubscribeGlobal = desktop?.onGlobalPTT?.((pressed) => { void setMic(pressed); });
    void desktop?.setGlobalPTT?.(state.pttKey);

    // Pencere odağı kaybı — alt+tab, başka uygulama vb.
    window.addEventListener('blur', releasePTT);
    // Sekme gizlenince (minimize, sekme değiştirme)
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') releasePTT();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('blur', releasePTT);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      unsubscribeGlobal?.();
      void desktop?.setGlobalPTT?.(null);
      void releasePTT();
    };
  }, [state.pttEnabled, state.isConnected, state.isDeafened, state.pttKey]);

  // Ses cihazı değiştirme
  const switchAudioDevice = useCallback(async (deviceId: string) => {
    if (voiceChatRef.current) {
      try {
        await voiceChatRef.current.switchAudioDevice(deviceId);
        setState(prev => ({ ...prev, selectedAudioDevice: deviceId }));
      } catch (error) {
        console.error('Error switching audio device:', error);
      }
    }
  }, []);

  // Gürültü engelleme modu; görüşme dışında da seçilebilir, sonraki bağlantıda uygulanır.
  const setNoiseMode = useCallback(async (mode: NoiseMode) => {
    setState(prev => ({ ...prev, noiseMode: mode }));
    if (!voiceChatRef.current) {
      saveNoiseMode(mode);
      return;
    }
    try {
      const applied = await voiceChatRef.current.setNoiseMode(mode);
      if (applied !== mode) {
        setState(prev => ({ ...prev, noiseMode: applied }));
        toast({ title: 'Gürültü engelleme yüklenemedi', description: 'Şimdilik standart filtre kullanılıyor.' });
      }
    } catch (error) {
      console.error('Error switching noise mode:', error);
    }
  }, []);

  // Kamera ve ekran paylaşımı. Kullanıcı ekran seçimini iptal ederse sessizce geçilir.
  const toggleVideo = useCallback(async (kind: 'camera' | 'screen') => {
    const service = voiceChatRef.current;
    if (!service) return;
    try {
      if (kind === 'camera') await service.setCameraEnabled(!state.cameraOn);
      else await service.setScreenShareEnabled(!state.screenOn);
    } catch (error) {
      if (!(error instanceof Error && error.name === 'NotAllowedError' && kind === 'screen')) {
        toast({ title: kind === 'camera' ? 'Kamera açılamadı' : 'Ekran paylaşılamadı', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
      }
    }
    updateVideo();
  }, [state.cameraOn, state.screenOn, updateVideo]);
  const toggleCamera = useCallback(() => toggleVideo('camera'), [toggleVideo]);
  const toggleScreenShare = useCallback(() => toggleVideo('screen'), [toggleVideo]);

  // Oda sahibi işlemleri: atma, susturma, şifre değiştirme.
  const moderate = useCallback(async (path: string, body: object, success: string) => {
    try {
      await apiRequest('POST', path, body);
      toast({ title: success });
      return true;
    } catch (error) {
      toast({ title: 'İşlem yapılamadı', description: describeConnectionError(error), variant: 'destructive' });
      return false;
    }
  }, []);
  const kickParticipant = useCallback((identity: string) => moderate('/api/room/kick', { identity }, 'Kişi odadan çıkarıldı'), [moderate]);
  const muteParticipant = useCallback((identity: string) => moderate('/api/room/mute', { identity }, 'Kişinin mikrofonu kapatıldı'), [moderate]);
  const setRoomPassword = useCallback(async (password: string | null) => {
    const ok = await moderate('/api/room/password', { password }, password ? 'Oda şifresi ayarlandı' : 'Oda şifresi kaldırıldı');
    if (ok) {
      saveRoomAccess(roomName, { password: password ?? undefined });
      setState(prev => ({ ...prev, hasPassword: Boolean(password) }));
    }
  }, [moderate, roomName]);

  // Çıkış cihazı değiştirme
  const switchOutputDevice = useCallback(async (deviceId: string) => {
    try {
      await voiceChatRef.current?.switchOutputDevice(deviceId);
      setState(prev => ({ ...prev, selectedOutputDevice: deviceId }));
    } catch (error) {
      console.error('Error switching output device:', error);
    }
  }, []);

  // PTT tuşu değiştirme
  const setPTTKey = useCallback((keyCode: string) => {
    pttKeyRef.current = keyCode;
    localStorage.setItem('goccord_ptt_key', keyCode);
    setState(prev => ({ ...prev, pttKey: keyCode }));
  }, []);

  const setParticipantVolume = useCallback((participantIdentity: string, volume: number) => {
    if (voiceChatRef.current) {
      voiceChatRef.current.setParticipantVolume(participantIdentity, volume);
    }
  }, []);

  useEffect(() => {
    return () => {
      disconnect();
    };
  }, [disconnect]);

  // Cihaz değişikliklerini dinle
  useEffect(() => {
    const handler = () => loadAudioDevices();
    navigator.mediaDevices?.addEventListener('devicechange', handler);
    return () => {
      navigator.mediaDevices?.removeEventListener('devicechange', handler);
    };
  }, [loadAudioDevices]);

  const returnValue = useMemo(() => ({
    ...state,
    connect,
    disconnect,
    toggleMute,
    toggleDeafen,
    togglePTT,
    setPTTKey,
    switchAudioDevice,
    switchOutputDevice,
    setNoiseMode,
    setParticipantVolume,
    loadAudioDevices,
    kickParticipant,
    muteParticipant,
    setRoomPassword,
    toggleCamera,
    toggleScreenShare,
    getService: () => voiceChatRef.current,
  }), [state, connect, disconnect, toggleMute, toggleDeafen, togglePTT, setPTTKey, switchAudioDevice, switchOutputDevice, setNoiseMode, setParticipantVolume, loadAudioDevices, kickParticipant, muteParticipant, setRoomPassword, toggleCamera, toggleScreenShare]);

  return returnValue;
}
