import { useState, useEffect, useMemo, useCallback, useRef, memo, type ReactNode } from 'react';
import { LocalParticipant, RemoteParticipant, ConnectionQuality, type Participant } from 'livekit-client';
import { useVoiceChat } from '@/hooks/use-voice-chat';
import ChatBox from '@/components/ChatBox';
import MusicPlayer from '@/components/music/MusicPlayer';
import SoundManager from '@/components/SoundManager';
import VoiceControls from '@/components/VoiceControls';
import { DesktopAppCard, DesktopAppButton } from '@/components/DesktopAppPromo';
import VideoStage from '@/components/VideoStage';
import { PasswordPrompt, RoomSettings } from '@/components/RoomDialogs';
import { LoadingOverlay } from '@/components/ui/loading-overlay';
import { ErrorModal } from '@/components/ui/error-modal';
import { Volume2, Mic, MicOff, VolumeX, Headphones, LogOut, MessageCircle, Music, Users, Server, X, ChevronRight, ChevronDown, Link2, Check, Crown, UserX, Lock, Video, VideoOff, MonitorUp, MonitorX } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { toast } from '@/hooks/use-toast';
import { DEFAULT_PARTICIPANT_VOLUME, MAX_PARTICIPANT_VOLUME, savedVolume } from '@/lib/volume';

// localStorage helper
const STORAGE_KEY = 'goccord_user';
const INVITE_PARAM = 'oda';

interface SavedUser {
  nickname: string;
  lastRoom: string;
  rooms: string[];
}

function getSavedUser(): SavedUser | null {
  try {
    const data = localStorage.getItem(STORAGE_KEY);
    return data ? JSON.parse(data) : null;
  } catch {
    return null;
  }
}

function saveUser(nickname: string, room: string) {
  try {
    const normalizedRoom = room.trim().toLowerCase();
    const existing = getSavedUser();
    const rooms = existing?.rooms || [];
    // Kayıtta lowercase kullan
    if (!rooms.some(r => r.toLowerCase() === normalizedRoom)) rooms.push(normalizedRoom);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ nickname, lastRoom: normalizedRoom, rooms }));
  } catch {}
}

// identity'den _timestamp kısmını kaldır: "Feched_1234567890" → "Feched"
function displayName(identity: string | undefined): string {
  if (!identity) return 'Anonim';
  const idx = identity.lastIndexOf('_');
  if (idx > 0) return identity.substring(0, idx);
  return identity;
}

function clearSavedUser() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {}
}

function inviteRoomFromUrl(): string {
  return new URLSearchParams(window.location.search).get(INVITE_PARAM)?.trim().slice(0, 30) ?? '';
}

// Giriş ekranlarının ortak kartı
function AuthCard({ logoSize, children }: { logoSize: 'lg' | 'md'; children: ReactNode }) {
  const size = logoSize === 'lg' ? 'w-24 h-24' : 'w-16 h-16';
  return (
    <div className="min-h-[100dvh] flex flex-col items-center justify-center p-4">
      <main className="gc-panel w-full max-w-md p-6 sm:p-8 flex flex-col items-center shadow-2xl">
        <div className={`${size} rounded-full overflow-hidden mb-4 ring-1 ring-[#2ec8fa55] flex-shrink-0`}>
          <img src="/logo.png" alt="Goccord" className="w-full h-full object-cover scale-125" />
        </div>
        {children}
      </main>
      <DesktopAppCard />
      <a href="/gizlilik" className="mt-4 text-xs text-[#9aa7d0] hover:text-[#2ec8fa]">Gizlilik Politikası</a>
    </div>
  );
}

function isRoomOwner(participant: Participant): boolean {
  try { return Boolean(participant.metadata && JSON.parse(participant.metadata).owner); } catch { return false; }
}

// Bağlantı kalitesi: LiveKit'in paket kaybı ve gecikme ölçümünden üç çubuk.
const QUALITY: Record<string, { bars: number; color: string; label: string }> = {
  [ConnectionQuality.Excellent]: { bars: 3, color: 'bg-green-400', label: 'Bağlantı çok iyi' },
  [ConnectionQuality.Good]: { bars: 2, color: 'bg-[#eac073]', label: 'Bağlantı iyi' },
  [ConnectionQuality.Poor]: { bars: 1, color: 'bg-red-400', label: 'Bağlantı zayıf' },
  [ConnectionQuality.Lost]: { bars: 0, color: 'bg-red-400', label: 'Bağlantı koptu' },
};

function QualityBars({ quality }: { quality: ConnectionQuality }) {
  const info = QUALITY[quality];
  if (!info) return null;
  return (
    <span className="flex items-end gap-[2px] h-3 flex-shrink-0" title={info.label} role="img" aria-label={info.label}>
      {[1, 2, 3].map(level => (
        <span key={level} className={`w-[3px] rounded-sm ${level <= info.bars ? info.color : 'bg-[#262c47]'}`} style={{ height: `${level * 4}px` }} />
      ))}
    </span>
  );
}

function SpeakerAvatar({ name, isSpeaking, isMuted, isDeafened, tone }: { name: string; isSpeaking: boolean; isMuted: boolean; isDeafened?: boolean; tone: 'self' | 'other' }) {
  return (
    <div className={`relative w-9 h-9 rounded-full flex items-center justify-center font-semibold text-sm flex-shrink-0 transition-shadow ${
      tone === 'self' ? 'bg-[#2ec8fa] text-[#07101c]' : 'bg-[#262c47] text-[#e8ecff]'
    } ${isSpeaking ? 'ring-2 ring-green-400 ring-offset-2 ring-offset-[#12162a]' : ''}`}>
      {name.charAt(0).toUpperCase()}
      <span className={`absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full flex items-center justify-center border-2 border-[#12162a] ${isMuted ? 'bg-red-500' : 'bg-green-500'}`}>
        {isMuted ? <MicOff size={8} className="text-white" aria-hidden="true" /> : <Mic size={8} className="text-white" aria-hidden="true" />}
      </span>
      {isDeafened && (
        <span className="absolute -top-0.5 -right-0.5 w-4 h-4 bg-red-500 rounded-full flex items-center justify-center border-2 border-[#12162a]">
          <VolumeX size={8} className="text-white" aria-hidden="true" />
        </span>
      )}
    </div>
  );
}

interface ParticipantRowProps {
  identity: string;
  isSpeaking: boolean;
  isMuted: boolean;
  quality: ConnectionQuality;
  isOwner: boolean;
  canModerate: boolean;
  onVolumeChange: (identity: string, volume: number) => void;
  onKick: (identity: string) => void;
  onMute: (identity: string) => void;
}

const ParticipantRow = memo(({ identity, isSpeaking, isMuted, quality, isOwner, canModerate, onVolumeChange, onKick, onMute }: ParticipantRowProps) => {
  const name = displayName(identity);
  const [volume, setVolume] = useState(() => savedVolume(identity));

  const change = useCallback((value: number) => {
    setVolume(value);
    onVolumeChange(identity, value);
  }, [identity, onVolumeChange]);

  return (
    <div className="flex flex-col gap-2 p-2.5 bg-[#0b0e1a] rounded-xl border border-[#262c47]">
      <div className="flex items-center gap-2.5 min-w-0">
        <SpeakerAvatar name={name} isSpeaking={isSpeaking} isMuted={isMuted} tone="other" />
        <div className="flex flex-col min-w-0 flex-1">
          <span className="font-medium text-[#e8ecff] text-sm truncate flex items-center gap-1">
            {isOwner && <Crown size={12} className="text-[#eac073] flex-shrink-0" aria-label="Oda sahibi" />}
            <span className="truncate">{name}</span>
          </span>
          {isMuted && <span className="text-[11px] text-red-300">Mikrofon kapalı</span>}
        </div>
        <QualityBars quality={quality} />
        {canModerate && (
          <div className="flex items-center gap-0.5 flex-shrink-0">
            {!isMuted && (
              <button type="button" onClick={() => onMute(identity)} title="Mikrofonunu kapat" aria-label={`${name} mikrofonunu kapat`} className="p-1.5 rounded-md text-[#9aa7d0] hover:text-[#eac073] hover:bg-white/5">
                <MicOff size={13} />
              </button>
            )}
            <button
              type="button"
              onClick={() => { if (window.confirm(`${name} odadan çıkarılsın mı? 15 dakika geri giremez.`)) onKick(identity); }}
              title="Odadan çıkar"
              aria-label={`${name} odadan çıkar`}
              className="p-1.5 rounded-md text-[#9aa7d0] hover:text-red-300 hover:bg-red-500/10"
            >
              <UserX size={13} />
            </button>
          </div>
        )}
      </div>
      <div className="flex items-center gap-2">
        <Volume2 size={13} className="text-[#9aa7d0] flex-shrink-0" aria-hidden="true" />
        <Slider
          value={[volume]}
          max={MAX_PARTICIPANT_VOLUME}
          step={5}
          className="flex-1"
          aria-label={`${name} ses seviyesi`}
          onValueChange={(value) => change(value[0])}
        />
        <button
          type="button"
          onClick={() => change(DEFAULT_PARTICIPANT_VOLUME)}
          title="%100'e döndür"
          aria-label={`${name} ses seviyesini yüzde yüze döndür`}
          className={`w-11 text-right text-xs font-mono flex-shrink-0 rounded hover:underline ${volume > 100 ? 'text-[#eac073] font-semibold' : 'text-[#9aa7d0]'}`}
        >
          %{volume}
        </button>
      </div>
    </div>
  );
});
ParticipantRow.displayName = 'ParticipantRow';

export default function VoiceChat() {
  const [currentScreen, setCurrentScreen] = useState<'join' | 'returning' | 'chat'>('join');
  const [nickname, setNickname] = useState('');
  const [serverName, setServerName] = useState('');
  const [showError, setShowError] = useState(false);
  const [savedUser, setSavedUser] = useState<SavedUser | null>(null);
  const [mobileTab, setMobileTab] = useState<'chat' | 'participants' | 'music'>('chat');
  const [pendingConnect, setPendingConnect] = useState(false);
  const [showServerPanel, setShowServerPanel] = useState(false);
  const [inviteCopied, setInviteCopied] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showRoomSettings, setShowRoomSettings] = useState(false);
  const inviteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const {
    isConnecting,
    isConnected,
    isReconnecting,
    participants,
    isMuted,
    isDeafened,
    isPTTActive,
    pttEnabled,
    pttKey,
    connectionError,
    audioDevices,
    audioOutputDevices,
    selectedAudioDevice,
    selectedOutputDevice,
    connect,
    disconnect,
    toggleMute,
    toggleDeafen,
    togglePTT,
    setPTTKey,
    switchAudioDevice,
    switchOutputDevice,
    noiseMode,
    setNoiseMode,
    setParticipantVolume,
    isOwner,
    hasPassword,
    passwordRequired,
    kickParticipant,
    muteParticipant,
    setRoomPassword,
    videoTiles,
    cameraOn,
    screenOn,
    toggleCamera,
    toggleScreenShare,
    getService,
  } = useVoiceChat({ nickname, roomName: serverName || 'default-room' });

  // Sayfa yüklendiğinde kayıtlı kullanıcıyı ve davet linkini kontrol et.
  // Mikrofon kişi istemeden açılmasın diye odaya otomatik girilmez; tek tıkla girilir.
  useEffect(() => {
    const saved = getSavedUser();
    const invitedRoom = inviteRoomFromUrl();
    if (saved) {
      setSavedUser(saved);
      setNickname(saved.nickname);
    }
    if (invitedRoom) {
      setServerName(invitedRoom);
    } else if (saved?.rooms?.length) {
      setCurrentScreen('returning');
    }
  }, []);

  // Yeni sunucuya giriş
  const handleJoinRoom = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nickname.trim() || !serverName.trim()) return;
    const normalizedServer = serverName.trim().toLowerCase();
    setServerName(normalizedServer);
    saveUser(nickname.trim(), normalizedServer);
    setSavedUser(getSavedUser());
    setPendingConnect(true);
  }, [nickname, serverName]);

  // Geri dönen kullanıcı - mevcut sunucuya giriş
  const handleReturnToRoom = useCallback((room: string) => {
    setServerName(room);
    saveUser(nickname, room);
    setSavedUser(getSavedUser());
    setPendingConnect(true);
  }, [nickname]);

  // pendingConnect flag'i true olduğunda React re-render sonrası connect çağır
  useEffect(() => {
    if (pendingConnect && serverName) {
      setPendingConnect(false);
      connect();
    }
  }, [pendingConnect, serverName, connect]);

  // Geri dönen kullanıcı - yeni sunucu
  const handleNewRoom = useCallback(() => {
    setServerName('');
    setCurrentScreen('join');
  }, []);

  // Odadan çıkış
  const handleLeaveRoom = useCallback(async () => {
    await disconnect();
    setServerName('');
    setCurrentScreen(getSavedUser()?.rooms?.length ? 'returning' : 'join');
  }, [disconnect]);

  // Tamamen çıkış (localStorage temizle)
  const handleFullLogout = useCallback(async () => {
    await disconnect();
    clearSavedUser();
    setSavedUser(null);
    setNickname('');
    setServerName('');
    setCurrentScreen('join');
  }, [disconnect]);

  useEffect(() => {
    if (!connectionError) return;
    // Şifreli odada hata penceresi yerine şifre sorulur.
    if (passwordRequired) { setShowPassword(true); return; }
    setShowError(true);
    // Görüşme koptuysa boş sohbet ekranında bırakma
    setCurrentScreen(prev => (prev === 'chat' ? (getSavedUser()?.rooms?.length ? 'returning' : 'join') : prev));
  }, [connectionError, passwordRequired]);

  useEffect(() => {
    if (isConnected) setCurrentScreen('chat');
  }, [isConnected]);

  useEffect(() => () => {
    if (inviteTimerRef.current) clearTimeout(inviteTimerRef.current);
  }, []);

  const { localParticipant, remoteParticipants } = useMemo(() => {
    const local = participants.find(p => p instanceof LocalParticipant);
    const remote = participants.filter(p => p instanceof RemoteParticipant);
    return { localParticipant: local, remoteParticipants: remote };
  }, [participants]);

  const handleRetry = useCallback(() => {
    setShowError(false);
    connect();
  }, [connect]);

  const handleCloseError = useCallback(() => setShowError(false), []);

  const passwordPrompt = showPassword && passwordRequired && !isConnecting ? (
    <PasswordPrompt
      room={serverName}
      error={connectionError}
      onSubmit={(password) => { setShowPassword(false); void connect(password); }}
      onClose={() => setShowPassword(false)}
    />
  ) : null;
  const getMonitorTrack = useCallback(() => getService()?.getMonitorTrack(), [getService]);
  const canShareScreen = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getDisplayMedia);

  const copyInvite = useCallback(async () => {
    const link = `${window.location.origin}/?${INVITE_PARAM}=${encodeURIComponent(serverName)}`;
    try {
      await navigator.clipboard.writeText(link);
      setInviteCopied(true);
      if (inviteTimerRef.current) clearTimeout(inviteTimerRef.current);
      inviteTimerRef.current = setTimeout(() => setInviteCopied(false), 2000);
      toast({ title: 'Davet linki kopyalandı', description: 'Arkadaşına gönder, bu odaya gelsin.' });
    } catch {
      toast({ title: 'Link kopyalanamadı', description: link, variant: 'destructive' });
    }
  }, [serverName]);

  const currentUser = useMemo(() => ({
    id: localParticipant?.identity || '0',
    name: displayName(localParticipant?.identity),
    avatar: '/logo.png'
  }), [localParticipant?.identity]);

  const users = useMemo(() =>
    participants.map(p => ({ id: p.identity, name: displayName(p.identity), avatar: '/logo.png' })),
    [participants]
  );

  const musicPlayerUser = useMemo(() =>
    localParticipant ? { full_name: displayName(localParticipant.identity) } : null,
    [localParticipant?.identity]
  );

  // ========== GERİ DÖNEN KULLANICI EKRANI ==========
  if (currentScreen === 'returning' && savedUser) {
    return (
      <>
        <AuthCard logoSize="md">
          <h2 className="text-xl font-bold text-[#e8ecff]">Tekrar hoş geldin, <span className="text-[#eac073]">{savedUser.nickname}</span></h2>
          <p className="text-sm text-[#9aa7d0] mt-1 mb-5">Bir sunucuya tıkla, hemen sesli sohbete gir.</p>

          <div className="w-full space-y-2 mb-4 max-h-72 overflow-y-auto scrollbar-thin">
            {savedUser.rooms.map((room) => (
              <button
                key={room}
                onClick={() => handleReturnToRoom(room)}
                className="w-full p-3 bg-[#0b0e1a] border border-[#262c47] rounded-xl text-left hover:border-[#2ec8fa] transition-colors group flex items-center gap-3"
              >
                <span className="w-10 h-10 rounded-full bg-[#262c47] text-[#e8ecff] flex items-center justify-center font-semibold flex-shrink-0" aria-hidden="true">
                  {room.charAt(0).toUpperCase()}
                </span>
                <span className="flex-1 min-w-0 text-[#e8ecff] font-medium truncate group-hover:text-[#2ec8fa]">{room}</span>
                {room === savedUser.lastRoom && (
                  <span className="gc-badge flex-shrink-0">Son</span>
                )}
                <ChevronRight size={16} className="text-[#9aa7d0] flex-shrink-0" aria-hidden="true" />
              </button>
            ))}
          </div>

          <div className="w-full flex gap-2">
            <button onClick={handleNewRoom} className="flex-1 py-2.5 rounded-xl text-[#e8ecff] border border-[#262c47] hover:bg-white/5 transition-colors font-medium">
              Yeni Sunucu
            </button>
            <button onClick={handleFullLogout} className="py-2.5 px-4 rounded-xl text-red-300 border border-[#262c47] hover:bg-red-500/10 transition-colors">
              Çıkış
            </button>
          </div>
        </AuthCard>
        <LoadingOverlay isVisible={isConnecting} />
        <ErrorModal isVisible={showError} message={connectionError || ""} onRetry={handleRetry} onClose={handleCloseError} />
        {passwordPrompt}
      </>
    );
  }

  // ========== GİRİŞ EKRANI ==========
  if (currentScreen === 'join') {
    return (
      <>
        <AuthCard logoSize="lg">
          <h1 className="text-3xl font-bold text-white tracking-tight">Goccord</h1>
          <p className="text-[#9aa7d0] text-sm mt-1 mb-6">Sesli sohbet topluluğuna katıl</p>

          <form className="w-full flex flex-col gap-4" autoComplete="off" onSubmit={handleJoinRoom}>
            <label className="w-full">
              <span className="block text-sm font-medium text-[#c3cdee] mb-1.5">Takma Ad</span>
              <input
                required spellCheck={false} name="nickname" maxLength={22}
                placeholder="Nickini gir"
                className="gc-input"
                autoComplete="off" value={nickname} onChange={e => setNickname(e.target.value)} id="nickname"
              />
            </label>

            <label className="w-full">
              <span className="block text-sm font-medium text-[#c3cdee] mb-1.5">Sunucu Adı</span>
              <input
                required spellCheck={false} name="serverName" maxLength={30}
                placeholder="Sunucu adını gir (örn: Arkadaşlar)"
                className="gc-input"
                autoComplete="off" value={serverName} onChange={e => setServerName(e.target.value)} id="serverName"
              />
              <span className="block text-xs text-[#9aa7d0] mt-1.5">Aynı adı yazan herkes aynı odaya girer. Yoksa yeni oda açılır.</span>
            </label>

            <button type="submit" className="gc-primary w-full py-3 text-base mt-1" disabled={!nickname.trim() || !serverName.trim()}>
              Giriş Yap
            </button>
          </form>

          {savedUser?.rooms?.length ? (
            <button onClick={() => setCurrentScreen('returning')} className="text-sm text-[#9aa7d0] hover:text-[#2ec8fa] mt-4 transition-colors">
              Kayıtlı sunucularıma dön
            </button>
          ) : null}
        </AuthCard>
        <LoadingOverlay isVisible={isConnecting} />
        <ErrorModal isVisible={showError} message={connectionError || ""} onRetry={handleRetry} onClose={handleCloseError} />
        {passwordPrompt}
      </>
    );
  }

  // ========== SOHBET EKRANI ==========
  const roomTabs = [
    { id: 'chat' as const, label: 'Sohbet', icon: MessageCircle },
    { id: 'participants' as const, label: `Kişiler (${participants.length})`, icon: Users },
    { id: 'music' as const, label: 'Müzik', icon: Music },
  ];

  return (
    <div className="h-[100dvh] flex flex-col overflow-hidden">
      {/* Header */}
      <header className="flex items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b border-[#262c47] bg-[#12162a] flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-8 h-8 rounded-full overflow-hidden flex-shrink-0 ring-1 ring-[#2ec8fa55]">
            <img src="/logo.png" alt="Goccord" className="w-full h-full object-cover scale-110" />
          </div>
          <button
            onClick={() => setShowServerPanel(true)}
            aria-label={`Sunucu değiştir, şu an ${serverName}`}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg hover:bg-white/5 transition-colors min-w-0"
          >
            <span className={`w-2 h-2 rounded-full flex-shrink-0 ${isReconnecting ? 'bg-[#eac073] animate-pulse' : 'bg-green-400'}`} aria-hidden="true"></span>
            <span className="text-sm font-semibold text-[#e8ecff] truncate max-w-[110px] sm:max-w-[220px]">{serverName}</span>
            <ChevronDown size={14} className="text-[#9aa7d0] flex-shrink-0" aria-hidden="true" />
          </button>
          {isReconnecting && (
            <span className="text-xs text-[#eac073] whitespace-nowrap" role="status">Yeniden bağlanıyor...</span>
          )}
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          {/* Telefonda kişiler sekmesine geçmeden sustur */}
          <button onClick={toggleMute} disabled={pttEnabled} aria-label={isMuted ? 'Mikrofonu aç' : 'Mikrofonu kapat'} className={`lg:hidden p-2 rounded-lg hover:bg-white/5 ${isMuted ? 'text-red-400' : 'text-[#e8ecff]'}`}>
            {isMuted ? <MicOff size={18} /> : <Mic size={18} />}
          </button>
          <button onClick={toggleDeafen} aria-label={isDeafened ? 'Sesi aç' : 'Sessize al'} className={`lg:hidden p-2 rounded-lg hover:bg-white/5 ${isDeafened ? 'text-red-400' : 'text-[#e8ecff]'}`}>
            {isDeafened ? <VolumeX size={18} /> : <Headphones size={18} />}
          </button>
          {isOwner && (
            <button onClick={() => setShowRoomSettings(true)} className={`p-2 rounded-lg hover:bg-white/5 transition-colors ${hasPassword ? 'text-[#eac073]' : 'text-[#e8ecff]'}`} aria-label="Oda ayarları" title={hasPassword ? 'Oda şifreli · ayarlar' : 'Oda ayarları'}>
              <Lock size={16} aria-hidden="true" />
            </button>
          )}
          <DesktopAppButton />
          <button onClick={copyInvite} className="flex items-center gap-1.5 p-2 sm:px-2.5 rounded-lg text-[#e8ecff] hover:bg-white/5 transition-colors text-sm" aria-label="Davet linkini kopyala">
            {inviteCopied ? <Check size={16} className="text-green-400" aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
            <span className="hidden sm:inline">Davet Et</span>
          </button>
          <span className="hidden md:block text-sm font-medium text-[#eac073] px-2 truncate max-w-[140px]">{nickname}</span>
          <button onClick={handleLeaveRoom} className="flex items-center gap-1.5 p-2 rounded-lg text-[#e8ecff] hover:text-red-300 hover:bg-red-500/10 transition-colors" aria-label="Odadan çık" title="Odadan çık">
            <LogOut size={17} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Sunucu Paneli Overlay */}
      {showServerPanel && (
        <>
          <div className="fixed inset-0 z-40 bg-black/50" onClick={() => setShowServerPanel(false)} />
          <aside className="fixed left-0 top-0 bottom-0 z-50 w-72 max-w-[85vw] bg-[#12162a] border-r border-[#262c47] shadow-2xl flex flex-col animate-slideIn" aria-label="Sunucularım">
            <div className="flex items-center justify-between p-4 border-b border-[#262c47]">
              <h3 className="gc-panel-title"><Server size={14} aria-hidden="true" /> Sunucularım</h3>
              <button onClick={() => setShowServerPanel(false)} aria-label="Kapat" className="text-[#9aa7d0] hover:text-[#e8ecff] transition-colors"><X size={18} /></button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2 scrollbar-thin">
              {(getSavedUser()?.rooms || []).map((room: string) => (
                <button
                  key={room}
                  onClick={async () => {
                    setShowServerPanel(false);
                    if (room !== serverName) {
                      await disconnect();
                      setServerName(room);
                      saveUser(nickname, room);
                      setPendingConnect(true);
                    }
                  }}
                  className={`w-full p-2.5 rounded-xl text-left transition-colors border flex items-center gap-3 ${
                    room === serverName ? 'border-[#2ec8fa66] bg-[#2ec8fa14]' : 'border-[#262c47] bg-[#0b0e1a] hover:border-[#2ec8fa66]'
                  }`}
                >
                  <span className="w-9 h-9 rounded-full bg-[#262c47] text-[#e8ecff] flex items-center justify-center font-semibold text-sm flex-shrink-0" aria-hidden="true">
                    {room.charAt(0).toUpperCase()}
                  </span>
                  <span className="flex flex-col min-w-0">
                    <span className="font-medium text-sm text-[#e8ecff] truncate">{room}</span>
                    {room === serverName && <span className="text-[11px] text-green-400">Bağlı</span>}
                  </span>
                </button>
              ))}
            </div>
            <div className="p-3 border-t border-[#262c47]">
              <button
                onClick={async () => {
                  setShowServerPanel(false);
                  await disconnect();
                  handleNewRoom();
                }}
                className="w-full py-2 rounded-lg text-sm text-[#e8ecff] border border-[#262c47] hover:bg-white/5 transition-colors"
              >
                Yeni Sunucu
              </button>
            </div>
          </aside>
        </>
      )}

      {/* Mobil Tab Bar */}
      <nav className="lg:hidden flex border-b border-[#262c47] bg-[#12162a] flex-shrink-0" aria-label="Bölümler">
        {roomTabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setMobileTab(id)}
            aria-current={mobileTab === id ? 'page' : undefined}
            className={`flex-1 py-2.5 flex items-center justify-center gap-1.5 text-sm font-medium transition-colors border-b-2 ${mobileTab === id ? 'text-[#2ec8fa] border-[#2ec8fa]' : 'text-[#9aa7d0] border-transparent'}`}
          >
            <Icon size={15} aria-hidden="true" /> {label}
          </button>
        ))}
      </nav>

      {localParticipant ? (
        <main className="flex-1 min-h-0 p-2 sm:p-3 lg:grid lg:grid-cols-[290px_minmax(0,1fr)_350px] lg:gap-3 max-w-[1700px] w-full mx-auto">
          {/* Sol Sütun - Katılımcılar + Kontroller */}
          <div className={`flex-col gap-2 h-full min-h-0 ${mobileTab === 'participants' ? 'flex' : 'hidden lg:flex'}`}>
            <section className="gc-panel p-3 flex-1 flex flex-col min-h-0" aria-label="Katılımcılar">
              <h3 className="gc-panel-title mb-3 flex-shrink-0">
                <Users size={15} aria-hidden="true" />
                <span>Katılımcılar</span>
                <span className="gc-badge">{participants.length}</span>
              </h3>
              <div className="space-y-2 flex-1 min-h-0 overflow-y-auto scrollbar-thin pr-0.5">
                {/* Mevcut kullanıcı */}
                <div className="flex items-center gap-2.5 p-2.5 rounded-xl border border-[#2ec8fa44] bg-[#2ec8fa0f]">
                  <SpeakerAvatar name={displayName(localParticipant.identity)} isSpeaking={localParticipant.isSpeaking} isMuted={isMuted} isDeafened={isDeafened} tone="self" />
                  <div className="flex flex-col min-w-0 flex-1">
                    <span className="font-semibold text-sm text-[#e8ecff] truncate flex items-center gap-1">
                      {isOwner && <Crown size={12} className="text-[#eac073] flex-shrink-0" aria-label="Oda sahibi" />}
                      <span className="truncate">{displayName(localParticipant.identity)}</span>
                    </span>
                    {isPTTActive && <span className="text-[11px] text-green-400">Bas-konuş aktif</span>}
                  </div>
                  <QualityBars quality={localParticipant.connectionQuality} />
                  <span className="gc-badge flex-shrink-0">Sen</span>
                </div>

                {/* Diğer katılımcılar */}
                {remoteParticipants.map((p) => (
                  <ParticipantRow
                    key={p.identity}
                    identity={p.identity}
                    isSpeaking={p.isSpeaking}
                    isMuted={!p.isMicrophoneEnabled}
                    quality={p.connectionQuality}
                    isOwner={isRoomOwner(p)}
                    canModerate={isOwner}
                    onVolumeChange={setParticipantVolume}
                    onKick={kickParticipant}
                    onMute={muteParticipant}
                  />
                ))}

                {remoteParticipants.length === 0 && (
                  <div className="text-center py-6 px-2">
                    <p className="text-sm text-[#9aa7d0] mb-3">Odada şimdilik sadece sen varsın.</p>
                    <button onClick={copyInvite} className="text-sm text-[#2ec8fa] hover:underline inline-flex items-center gap-1.5">
                      <Link2 size={14} aria-hidden="true" /> Davet linkini kopyala
                    </button>
                  </div>
                )}
              </div>

              {/* Kontroller - inline dropdownlar VoiceControls içinde */}
              <div className="mt-3 flex-shrink-0 grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={toggleCamera}
                  aria-pressed={cameraOn}
                  className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs border transition-colors ${cameraOn ? 'border-[#2ec8fa66] text-[#2ec8fa] bg-[#2ec8fa14]' : 'border-[#262c47] text-[#e8ecff] hover:bg-white/5'}`}
                >
                  {cameraOn ? <VideoOff size={13} aria-hidden="true" /> : <Video size={13} aria-hidden="true" />}
                  {cameraOn ? 'Kamerayı kapat' : 'Kamera'}
                </button>
                <button
                  type="button"
                  onClick={toggleScreenShare}
                  disabled={!canShareScreen}
                  aria-pressed={screenOn}
                  title={canShareScreen ? undefined : 'Bu cihaz ekran paylaşımını desteklemiyor'}
                  className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs border transition-colors disabled:opacity-40 ${screenOn ? 'border-[#2ec8fa66] text-[#2ec8fa] bg-[#2ec8fa14]' : 'border-[#262c47] text-[#e8ecff] hover:bg-white/5'}`}
                >
                  {screenOn ? <MonitorX size={13} aria-hidden="true" /> : <MonitorUp size={13} aria-hidden="true" />}
                  {screenOn ? 'Paylaşımı durdur' : 'Ekran paylaş'}
                </button>
              </div>
              <div className="mt-1.5 flex-shrink-0">
                <VoiceControls
                  isMuted={isMuted}
                  isDeafened={isDeafened}
                  toggleMute={toggleMute}
                  toggleDeafen={toggleDeafen}
                  pttEnabled={pttEnabled}
                  togglePTT={togglePTT}
                  isPTTActive={isPTTActive}
                  audioDevices={audioDevices}
                  audioOutputDevices={audioOutputDevices}
                  selectedAudioDevice={selectedAudioDevice}
                  selectedOutputDevice={selectedOutputDevice}
                  switchAudioDevice={switchAudioDevice}
                  switchOutputDevice={switchOutputDevice}
                  pttKey={pttKey}
                  setPTTKey={setPTTKey}
                  noiseMode={noiseMode}
                  setNoiseMode={setNoiseMode}
                  getMonitorTrack={getMonitorTrack}
                />
              </div>
            </section>

            {/* Ses Paneli */}
            <div className="flex-shrink-0">
              <SoundManager
                currentUser={musicPlayerUser}
                roomId={serverName || 'default-room'}
                userId={localParticipant.identity}
                isDeafened={isDeafened}
                isOwner={isOwner}
              />
            </div>
          </div>

          {/* Orta Sütun - Chat */}
          <div className={`h-full min-h-0 flex-col ${mobileTab === 'chat' ? 'flex' : 'hidden lg:flex'}`}>
            <VideoStage tiles={videoTiles} />
            <div className="flex-1 min-h-0">
              <ChatBox
                currentUser={currentUser}
                users={users}
                roomId={serverName || 'default-room'}
                isOwner={isOwner}
              />
            </div>
          </div>

          {/* Sağ Sütun - Müzik */}
          <div className={`h-full min-h-0 ${mobileTab === 'music' ? 'block' : 'hidden lg:block'}`}>
            <MusicPlayer
              currentUser={musicPlayerUser}
              isMuted={isMuted}
              isDeafened={isDeafened}
              roomId={serverName || 'default-room'}
              userId={localParticipant.identity}
            />
          </div>
        </main>
      ) : (
        <div className="flex-1" />
      )}

      <LoadingOverlay isVisible={isConnecting || !localParticipant} message="Sunucuya bağlanılıyor" subMessage="Birkaç saniye sürebilir" />
      <ErrorModal isVisible={showError} message={connectionError || ""} onRetry={handleRetry} onClose={handleCloseError} />
      {showRoomSettings && (
        <RoomSettings hasPassword={hasPassword} onSave={setRoomPassword} onClose={() => setShowRoomSettings(false)} />
      )}
    </div>
  );
}
