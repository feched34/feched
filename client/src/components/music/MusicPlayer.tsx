import React, { useState, useRef, useEffect, useCallback, useMemo, memo } from 'react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Slider } from '../ui/slider';
import { toast } from '../../hooks/use-toast';
import { useMusicSync } from '../../hooks/use-music-sync';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  Shuffle,
  Repeat,
  Repeat1,
  Search,
  Loader2,
  Music,
  X,
  Plus
} from 'lucide-react';
import { apiRequest } from '../../lib/queryClient';
import { looksLikeUrl, parseYouTubeLink } from '@shared/youtube-link';

const MAX_QUEUE_SONGS = 500;

// YouTube Iframe API yükleyici - komponentin dışında tanımla
const loadYouTubeIframeAPI = () => {
  if ((window as any).YT) return Promise.resolve((window as any).YT);
  return new Promise(resolve => {
    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    (window as any).onYouTubeIframeAPIReady = () => resolve((window as any).YT);
    document.body.appendChild(tag);
  });
};

// Şarkı tipi
export type Song = {
  id: string;
  title: string;
  artist: string;
  video_id: string;
  thumbnail: string;
  duration: string;
  queue_position: number;
};

interface MusicPlayerProps {
  currentUser: { full_name: string } | null;
  isMuted?: boolean;
  isDeafened?: boolean;
  roomId?: string;
  userId?: string;
}

const MusicPlayer: React.FC<MusicPlayerProps> = memo(({ currentUser, isMuted = false, isDeafened = false, roomId, userId }) => {
  const [queue, setQueue] = useState<Song[]>([]);
  const [currentSong, setCurrentSong] = useState<Song | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(60);
  const [isReady, setIsReady] = useState(false);
  const [search, setSearch] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [repeatMode, setRepeatMode] = useState<'none' | 'all' | 'one'>('none');
  const [isShuffled, setIsShuffled] = useState(false);
  const playerRef = useRef<any>(null);
  const ytPlayer = useRef<any>(null);
  const currentSongRef = useRef(currentSong);
  currentSongRef.current = currentSong;
  const songEndRef = useRef<() => void>(() => {});

  // Müzik senkronizasyonu
  const { sendPlayCommand, sendPauseCommand, sendAddToQueueCommand, sendAddBatchToQueueCommand, sendShuffleCommand, sendRepeatCommand, sendStateUpdate, sendVideoStateUpdate } = useMusicSync({
    roomId: roomId || 'default-room',
    userId: userId || 'anonymous',
    onPlay: (videoId, userId, currentTime) => {
      console.log(`🎬 Remote play command from ${userId}:`, videoId, 'at time:', currentTime);
      // Remote play komutunu işle
      const song = queue.find(s => s.video_id === videoId);
      if (song) {
        setCurrentSong(song);
        setIsPlaying(true);
        if (ytPlayer.current && isReady) {
          // Video'yu belirtilen zamana ayarla ve oynat
          if (currentTime && currentTime > 0) {
            ytPlayer.current.seekTo(currentTime, true);
          }
          ytPlayer.current.playVideo();
        }
      }
    },
    onPause: (userId, currentTime) => {
      console.log(`🎬 Remote pause command from ${userId} at time:`, currentTime);
      setIsPlaying(false);
      if (ytPlayer.current && isReady) {
        ytPlayer.current.pauseVideo();
        // Video'yu belirtilen zamana ayarla
        if (currentTime && currentTime > 0) {
          ytPlayer.current.seekTo(currentTime, true);
        }
      }
    },
    onAddToQueue: (song, senderId) => {
      console.log(`Remote add to queue from ${senderId}:`, song);
      // Kendi gönderdiğimiz mesajları işleme
      if (senderId === (userId || 'anonymous')) return;
      setQueue(prev => prev.some(item => item.id === song.id) ? prev : [...prev, song]);
      setCurrentSong(prev => prev || song);
      toast({
        title: "Şarkı eklendi",
        description: `${song.title} - ${senderId} tarafından eklendi`,
      });
    },
    onAddBatchToQueue: (songs, senderId) => {
      if (senderId === (userId || 'anonymous')) return;
      setQueue(prev => {
        const known = new Set(prev.map(item => item.id));
        return [...prev, ...songs.filter(song => !known.has(song.id))];
      });
      setCurrentSong(prev => prev || songs[0]);
      toast({
        title: "Playlist eklendi",
        description: `${songs.length} şarkı - ${senderId} tarafından eklendi`,
      });
    },
    onShuffle: (isShuffled, senderId) => {
      console.log(`Remote shuffle command from ${senderId}:`, isShuffled);
      // Kendi gönderdiğimiz mesajları işleme
      if (senderId === (userId || 'anonymous')) return;
      setIsShuffled(isShuffled);
    },
    onRepeat: (repeatMode, senderId) => {
      console.log(`Remote repeat command from ${senderId}:`, repeatMode);
      // Kendi gönderdiğimiz mesajları işleme
      if (senderId === (userId || 'anonymous')) return;
      setRepeatMode(repeatMode as 'none' | 'all' | 'one');
    },
    onStateUpdate: (state) => {
      console.log('Received music state update:', state);
      // State'i güncelle — queue geliyorsa her zaman uygula (yeni katılan kullanıcılar için)
      if (Array.isArray(state.queue)) {
        setQueue(state.queue);
      }
      if ('currentSong' in state && state.currentSong?.id !== currentSong?.id) {
        setCurrentSong(state.currentSong);
      }
      if (state.isPlaying !== undefined && state.isPlaying !== isPlaying) {
        setIsPlaying(state.isPlaying);
      }
      if (state.repeatMode && state.repeatMode !== repeatMode) {
        setRepeatMode(state.repeatMode);
      }
      if (state.isShuffled !== undefined && state.isShuffled !== isShuffled) {
        setIsShuffled(state.isShuffled);
      }
    },
    onVideoStateUpdate: (videoState) => {
      console.log('🎬 Received video state update:', videoState);

      // Video state'ini zorla güncelle
      if (videoState.currentVideoId && videoState.currentVideoId !== currentSong?.video_id) {
        const song = queue.find(s => s.video_id === videoState.currentVideoId);
        if (song) {
          setCurrentSong(song);
        }
      }

      // Video durumunu zorla güncelle
      if (ytPlayer.current && isReady) {
        if (videoState.isPlaying) {
          ytPlayer.current.playVideo();
          setIsPlaying(true);
        } else {
          ytPlayer.current.pauseVideo();
          setIsPlaying(false);
        }

        // Video zamanını senkronize et
        if (videoState.currentTime > 0) {
          const currentPlayerTime = ytPlayer.current.getCurrentTime();
          const timeDifference = Math.abs(currentPlayerTime - videoState.currentTime);

          // Eğer zaman farkı 2 saniyeden fazlaysa senkronize et
          if (timeDifference > 2) {
            console.log(`🎬 Syncing video time from ${currentPlayerTime} to ${videoState.currentTime}`);
            ytPlayer.current.seekTo(videoState.currentTime, true);
          }
        }
      }
    }
  });

  // YouTube player'ı başlat - useCallback ile optimize et
  const initializePlayer = useCallback(async () => {
    if (ytPlayer.current) return;

    try {
      const YT = await loadYouTubeIframeAPI();
      ytPlayer.current = new YT.Player(playerRef.current, {
        height: '180',
        width: '320',
        playerVars: {
          playsinline: 1,
          controls: 0,
          showinfo: 0,
          rel: 0,
          origin: window.location.origin,
          enablejsapi: 1,
          fs: 0,
          modestbranding: 1,
          iv_load_policy: 3,
          disablekb: 1,
          autoplay: 0,
        },
        events: {
          onReady: (e: any) => {
            console.log('YouTube player ready');
            e.target.setVolume(volume);
            setIsReady(true);
          },
          onStateChange: (e: any) => {
            console.log('YouTube player state changed:', e.data);
            const currentSong = currentSongRef.current;
            if (e.data === YT.PlayerState.ENDED) songEndRef.current();
            if (e.data === YT.PlayerState.PLAYING) {
              setIsPlaying(true);
              // Video state güncellemesi gönder
              if (roomId && userId && currentSong && ytPlayer.current) {
                const currentTime = ytPlayer.current.getCurrentTime();
                sendVideoStateUpdate({
                  isPlaying: true,
                  currentVideoId: currentSong.video_id || currentSong.id,
                  currentTime,
                  duration: ytPlayer.current.getDuration() || 0,
                  lastUpdate: Date.now()
                });
              }
            }
            if (e.data === YT.PlayerState.PAUSED) {
              setIsPlaying(false);
              // Video state güncellemesi gönder
              if (roomId && userId && currentSong && ytPlayer.current) {
                const currentTime = ytPlayer.current.getCurrentTime();
                sendVideoStateUpdate({
                  isPlaying: false,
                  currentVideoId: currentSong.video_id || currentSong.id,
                  currentTime,
                  duration: ytPlayer.current.getDuration() || 0,
                  lastUpdate: Date.now()
                });
              }
            }
            if (e.data === YT.PlayerState.BUFFERING) { /* do nothing */ }
          },
          onError: (e: any) => {
            console.error('YouTube player error:', e.data);
            // Silinmiş veya gömülmesi kapalı şarkıda playlist durmasın, sıradakine geçsin.
            toast({
              title: "Şarkı açılamadı, atlanıyor",
              description: currentSongRef.current?.title,
              variant: "destructive",
            });
            songEndRef.current();
          }
        },
      });
    } catch (error) {
      console.error('Failed to initialize YouTube player:', error);
    }
  }, []);

  useEffect(() => {
    initializePlayer();

    return () => {
      if (ytPlayer.current) {
        try {
           ytPlayer.current.destroy();
        } catch (e) {
          console.error("Error destroying player", e);
        }
        ytPlayer.current = null;
      }
    };
  }, [initializePlayer]);

  // Şarkı değişince oynat
  useEffect(() => {
    if (ytPlayer.current && isReady && currentSong) {
      console.log('Loading video:', currentSong.video_id);
      // Eğer aynı video zaten yüklüyse sadece oynat
      try {
        const currentVideoId = ytPlayer.current.getVideoData()?.video_id;
        if (currentVideoId === (currentSong.video_id || currentSong.id)) {
          if (isPlaying) {
            ytPlayer.current.playVideo();
          }
        } else {
          ytPlayer.current.loadVideoById({ videoId: currentSong.video_id || currentSong.id });
        }
      } catch (error) {
        console.error('Error checking current video:', error);
        ytPlayer.current.loadVideoById({ videoId: currentSong.video_id || currentSong.id });
      }
    }
  }, [currentSong?.video_id, isReady]); // Sadece video_id değişince tetikle

  // Ses değişince uygula - debounce ile optimize et
  useEffect(() => {
    if (ytPlayer.current && isReady) {
      const timeoutId = setTimeout(() => {
        try {
          ytPlayer.current.setVolume(volume);
          console.log('Volume set to:', volume);
        } catch (error) {
          console.error('Error setting volume:', error);
        }
      }, 100);

      return () => clearTimeout(timeoutId);
    }
  }, [volume, isReady]);

  // Susturma durumunu takip et - sadece deafen için ses kontrolü
  useEffect(() => {
    if (ytPlayer.current && isReady) {
      try {
        // Deafen durumunda sadece sesi kapat
        if (isDeafened) {
          ytPlayer.current.setVolume(0);
        } else {
          ytPlayer.current.setVolume(volume);
        }
      } catch (error) {
        console.error('Error handling deafen state:', error);
      }
    }
  }, [isDeafened, isReady, volume]);

  // Şarkı bitince ne olacak - useCallback ile optimize et
  const handleSongEnd = useCallback(() => {
    if (repeatMode === 'one' && currentSong) {
      ytPlayer.current.seekTo(0);
      ytPlayer.current.playVideo();
      return;
    }
    if (isShuffled && queue.length > 0) {
      const nextIndex = Math.floor(Math.random() * queue.length);
      setCurrentSong(queue[nextIndex]);
      return;
    }
    const idx = queue.findIndex(s => s.id === currentSong?.id);
    if (idx === -1) return;

    if (repeatMode === 'all') {
      const nextIndex = (idx + 1) % queue.length;
      setCurrentSong(queue[nextIndex]);
    } else if (idx < queue.length - 1) {
      setCurrentSong(queue[idx + 1]);
    } else {
      setIsPlaying(false);
      setCurrentSong(null);
    }
  }, [repeatMode, currentSong, queue, isShuffled]);
  songEndRef.current = handleSongEnd;

  // Oynat/duraklat - useCallback ile optimize et
  const togglePlayPause = useCallback(() => {
    if (!currentSong || !isReady || !ytPlayer.current) {
      console.log('Cannot toggle play/pause:', { currentSong: !!currentSong, isReady, player: !!ytPlayer.current });
      return;
    }

    try {
      const newIsPlaying = !isPlaying;
      const currentTime = ytPlayer.current.getCurrentTime();

      setIsPlaying(newIsPlaying);

      if (isPlaying) {
        console.log('🎬 Pausing video at time:', currentTime);
        ytPlayer.current.pauseVideo();
        // Senkronizasyon için pause komutu gönder
        if (roomId && userId) {
          sendPauseCommand(currentTime);
          // Video state güncellemesi gönder
          sendVideoStateUpdate({
            isPlaying: false,
            currentVideoId: currentSong?.video_id || currentSong?.id || '',
            currentTime,
            duration: ytPlayer.current.getDuration() || 0,
            lastUpdate: Date.now()
          });
          // State güncellemesi gönder
          sendStateUpdate({
            queue,
            currentSong,
            isPlaying: false,
            repeatMode,
            isShuffled
          });
        }
      } else {
        console.log('🎬 Playing video at time:', currentTime);
        ytPlayer.current.playVideo();
        // Senkronizasyon için play komutu gönder
        if (roomId && userId && currentSong) {
          const videoIdToPlay = currentSong.video_id || currentSong.id;
          if (videoIdToPlay) {
            sendPlayCommand(videoIdToPlay, currentTime);
            // Video state güncellemesi gönder
            sendVideoStateUpdate({
              isPlaying: true,
              currentVideoId: videoIdToPlay,
              currentTime,
              duration: ytPlayer.current.getDuration() || 0,
              lastUpdate: Date.now()
            });
            // State güncellemesi gönder
            sendStateUpdate({
              queue,
              currentSong,
              isPlaying: true,
              repeatMode,
              isShuffled
            });
          }
        }
      }
    } catch (error: any) {
      console.error('Error toggling play/pause:', error);
    }
  }, [currentSong, isReady, isPlaying, roomId, userId, sendPlayCommand, sendPauseCommand, sendStateUpdate, sendVideoStateUpdate, queue, repeatMode, isShuffled]);

  // Kuyrukta ileri/geri - useCallback ile optimize et
  const nextSong = useCallback(() => {
    if (!currentSong) return;
    const idx = queue.findIndex(s => s.id === currentSong.id);
    let nextSong: Song | null = null;

    if (isShuffled) {
        const nextIndex = Math.floor(Math.random() * queue.length);
        nextSong = queue[nextIndex];
    } else if (idx < queue.length - 1) {
      nextSong = queue[idx + 1];
    } else if (repeatMode === 'all') {
        nextSong = queue[0];
    }

    if (nextSong) {
      setCurrentSong(nextSong);
      // Senkronizasyon için play komutu gönder
      if (roomId && userId) {
        const videoIdToPlay = nextSong.video_id || nextSong.id;
        if (videoIdToPlay) sendPlayCommand(videoIdToPlay);
        // State güncellemesi gönder
        sendStateUpdate({
          queue,
          currentSong: nextSong,
          isPlaying: true,
          repeatMode,
          isShuffled
        });
      }
    }
  }, [currentSong, queue, isShuffled, repeatMode, roomId, userId, sendPlayCommand, sendStateUpdate, isPlaying]);

  const prevSong = useCallback(() => {
    if (!currentSong) return;
    const idx = queue.findIndex(s => s.id === currentSong.id);
    let prevSong: Song | null = null;

    if (idx > 0) {
      prevSong = queue[idx - 1];
    } else if (repeatMode === 'all') {
        prevSong = queue[queue.length - 1];
    }

    if (prevSong) {
      setCurrentSong(prevSong);
      // Senkronizasyon için play komutu gönder
      if (roomId && userId) {
        const videoIdToPlay = prevSong.video_id || prevSong.id;
        if (videoIdToPlay) sendPlayCommand(videoIdToPlay);
        // State güncellemesi gönder
        sendStateUpdate({
          queue,
          currentSong: prevSong,
          isPlaying: true,
          repeatMode,
          isShuffled
        });
      }
    }
  }, [currentSong, queue, repeatMode, roomId, userId, sendPlayCommand, sendStateUpdate, isPlaying]);

  // Kuyruğa şarkı ekle - useCallback ile optimize et
  const addSong = useCallback((song: Song) => {
    if (queue.find(s => s.id === song.id)) return;
    const newQueue = [...queue, { ...song, queue_position: queue.length }];
    setQueue(newQueue);
    if (!currentSong) setCurrentSong(song);

    // Senkronizasyon için kuyruk ekleme komutu gönder
    if (roomId && userId) {
      sendAddToQueueCommand(song);
      // State güncellemesi gönder - sadece önemli değişikliklerde
      sendStateUpdate({
        queue: newQueue,
        currentSong: currentSong || song,
        isPlaying,
        repeatMode,
        isShuffled
      });
    }
  }, [queue, currentSong, roomId, userId, sendAddToQueueCommand, sendStateUpdate, isPlaying, repeatMode, isShuffled]);

  // Linkten gelen şarkıları kuyruğa ekle; startPlaying ise ilkini hemen başlat
  const addSongs = useCallback(async (songs: Song[], startPlaying: boolean) => {
    const known = new Set(queue.map(s => s.id));
    const fresh = songs
      .filter(s => !known.has(s.id))
      .slice(0, Math.max(0, MAX_QUEUE_SONGS - queue.length))
      .map((song, index) => ({ ...song, queue_position: queue.length + index }));
    const newQueue = [...queue, ...fresh];
    const startSong = startPlaying ? newQueue.find(s => s.id === songs[0]?.id) ?? null : null;
    const newCurrentSong = startSong || currentSong || fresh[0] || null;

    setQueue(newQueue);
    setCurrentSong(newCurrentSong);
    if (startSong) {
      setIsPlaying(true);
      // Aynı video duraklatılmışsa video_id değişmez, oynatma efekti tetiklenmez
      if (startSong.id === currentSong?.id && ytPlayer.current && isReady) ytPlayer.current.playVideo();
    }

    if (roomId && userId) {
      sendStateUpdate({
        queue: newQueue,
        currentSong: newCurrentSong,
        isPlaying: startSong ? true : isPlaying,
        repeatMode,
        isShuffled
      });
      // Play komutu diğerlerine şarkıdan sonra ulaşmalı, yoksa kuyrukta bulamazlar
      if (fresh.length === 1) await sendAddToQueueCommand(fresh[0]);
      else if (fresh.length > 1) await sendAddBatchToQueueCommand(fresh);
      if (startSong) sendPlayCommand(startSong.video_id || startSong.id);
    }
    return fresh.length;
  }, [queue, currentSong, isReady, roomId, userId, sendStateUpdate, sendAddToQueueCommand, sendAddBatchToQueueCommand, sendPlayCommand, isPlaying, repeatMode, isShuffled]);

  // YouTube video veya playlist linkini çöz ve kuyruğa ekle
  const addFromLink = useCallback(async (input: string) => {
    if (!parseYouTubeLink(input)) {
      toast({
        title: "Link desteklenmiyor",
        description: "Şimdilik yalnızca YouTube video ve playlist linkleri çalınabiliyor.",
        variant: "destructive",
      });
      return;
    }

    setIsSearching(true);
    try {
      const response = await apiRequest('GET', `/api/youtube/resolve?url=${encodeURIComponent(input)}`);
      const data = await response.json();
      const added = await addSongs(data.songs, !isPlaying);
      setSearch('');

      if (data.kind === 'playlist') {
        toast({
          title: added > 0 ? "Playlist eklendi" : "Playlist zaten kuyrukta",
          description: `${data.title}: ${added} şarkı eklendi${data.truncated ? ` (listenin ilk ${data.songs.length} şarkısı alındı)` : ''}`,
        });
      } else {
        toast({
          title: added > 0 ? "Şarkı eklendi" : "Şarkı zaten kuyrukta",
          description: `${data.songs[0].title} - ${data.songs[0].artist}`,
        });
      }
    } catch (error: any) {
      console.error('YouTube link error:', error);
      let description = "Link açılamadı";
      try {
        description = JSON.parse(String(error?.message).replace(/^\d+:\s*/, '')).message || description;
      } catch { /* Sunucu JSON dönmediyse genel mesajı göster */ }
      toast({
        title: "Link hatası",
        description,
        variant: "destructive",
      });
    } finally {
      setIsSearching(false);
    }
  }, [addSongs, isPlaying]);

  // Kuyruktan şarkı sil - useCallback ile optimize et
  const removeSong = useCallback((id: string) => {
    const songToRemove = queue.find(s => s.id === id);
    if (!songToRemove) return;

    const newQueue = queue.filter(s => s.id !== id);
    setQueue(newQueue);

    let newCurrentSong = currentSong;
    let newIsPlaying = isPlaying;

    if (currentSong?.id === id) {
      const nextSongInQueue = newQueue.find(s => s.queue_position > songToRemove.queue_position);
      newCurrentSong = nextSongInQueue || newQueue[0] || null;
      setCurrentSong(newCurrentSong);

      if (!newCurrentSong) {
        newIsPlaying = false;
        setIsPlaying(false);
        if (ytPlayer.current && isReady) {
          ytPlayer.current.stopVideo();
        }
        if (roomId && userId) {
          sendPauseCommand(0);
          sendVideoStateUpdate({
            isPlaying: false,
            currentVideoId: '',
            currentTime: 0,
            duration: 0,
            lastUpdate: Date.now()
          });
        }
      } else if (roomId && userId) {
        const videoIdToPlay = newCurrentSong.video_id || newCurrentSong.id;
        sendPlayCommand(videoIdToPlay);
      }
    }

    // State güncellemesi gönder - sadece önemli değişikliklerde
    if (roomId && userId) {
      sendStateUpdate({
        queue: newQueue,
        currentSong: newCurrentSong,
        isPlaying: newIsPlaying,
        repeatMode,
        isShuffled
      });
    }
  }, [queue, currentSong, roomId, userId, sendStateUpdate, isPlaying, repeatMode, isShuffled, isReady, sendPauseCommand, sendPlayCommand, sendVideoStateUpdate]);

  // Tüm kuyruğu temizle ve çalmayı durdur
  const clearQueue = useCallback(() => {
    setQueue([]);
    setCurrentSong(null);
    setIsPlaying(false);
    if (ytPlayer.current && isReady) ytPlayer.current.stopVideo();
    if (roomId && userId) {
      sendPauseCommand(0);
      sendVideoStateUpdate({ isPlaying: false, currentVideoId: '', currentTime: 0, duration: 0, lastUpdate: Date.now() });
      sendStateUpdate({ queue: [], currentSong: null, isPlaying: false, repeatMode, isShuffled }, true);
    }
  }, [isReady, roomId, userId, sendPauseCommand, sendVideoStateUpdate, sendStateUpdate, repeatMode, isShuffled]);

  // YouTube arama - useCallback ile optimize et
  const searchYouTube = useCallback(async (query: string) => {
    if (!query.trim()) return;

    setIsSearching(true);
    try {
      const response = await apiRequest('GET', `/api/youtube/search?q=${encodeURIComponent(query)}`);
      const data = await response.json();

      if (data.items && data.items.length > 0) {
        const video = data.items[0];
        const song: Song = {
          id: video.id.videoId,
          title: video.snippet.title,
          artist: video.snippet.channelTitle,
          video_id: video.id.videoId,
          thumbnail: video.snippet.thumbnails.medium.url,
          duration: 'Unknown',
          queue_position: queue.length,
        };
        addSong(song);
        toast({
          title: "Şarkı eklendi",
          description: `${song.title} - ${song.artist}`,
        });
      }
    } catch (error) {
      console.error('YouTube search error:', error);
      toast({
        title: "Arama hatası",
        description: "Şarkı bulunamadı",
        variant: "destructive",
      });
    } finally {
      setIsSearching(false);
    }
  }, [addSong, queue.length]);

  // Search submit handler - useCallback ile optimize et
  const handleSearchSubmit = useCallback((e: React.FormEvent) => {
    e.preventDefault();
    if (looksLikeUrl(search)) addFromLink(search.trim());
    else searchYouTube(search);
  }, [search, searchYouTube, addFromLink]);

  // Search input change handler - useCallback ile optimize et
  const handleSearchChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setSearch(e.target.value);
  }, []);

  // Volume change handler - useCallback ile optimize et
  const handleVolumeChange = useCallback((value: number[]) => {
    const newVolume = value[0];
    console.log('Volume change requested:', newVolume);
    setVolume(newVolume);
  }, []);

  // Repeat mode toggle - useCallback ile optimize et
  const toggleRepeatMode = useCallback(() => {
    setRepeatMode(prev => {
      const newMode = prev === 'none' ? 'all' : prev === 'all' ? 'one' : 'none';
      // Senkronizasyon için repeat mode değişikliğini gönder
      if (roomId && userId) {
        sendRepeatCommand(newMode);
        // State güncellemesi gönder
        sendStateUpdate({
          queue,
          currentSong,
          isPlaying,
          repeatMode: newMode,
          isShuffled
        });
      }
      return newMode;
    });
  }, [roomId, userId, sendRepeatCommand, sendStateUpdate, queue, currentSong, isPlaying, isShuffled]);

  // Shuffle toggle - useCallback ile optimize et
  const toggleShuffle = useCallback(() => {
    setIsShuffled(prev => {
      const newShuffle = !prev;
      // Senkronizasyon için shuffle değişikliğini gönder
      if (roomId && userId) {
        sendShuffleCommand(newShuffle);
        // State güncellemesi gönder
        sendStateUpdate({
          queue,
          currentSong,
          isPlaying,
          repeatMode,
          isShuffled: newShuffle
        });
      }
      return newShuffle;
    });
  }, [roomId, userId, sendShuffleCommand, sendStateUpdate, queue, currentSong, isPlaying, repeatMode]);

  // Queue'yu memoize et
  const sortedQueue = useMemo(() => {
    return [...queue].sort((a, b) => a.queue_position - b.queue_position);
  }, [queue]);

  return (
    <section className="gc-panel p-3 sm:p-4 w-full h-full min-h-0 flex flex-col relative" aria-label="Müzik çalar">
      {/* Header */}
      <div className="relative z-10 mb-3 flex-shrink-0">
        <h3 className="gc-panel-title">
          <Music size={15} aria-hidden="true" />
          Müzik Çalar
        </h3>
      </div>

      {/* Arama */}
      <form onSubmit={handleSearchSubmit} className="relative z-10 mb-3 flex-shrink-0">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Input
              className="w-full bg-[#0b0e1aaa] text-[#e8ecff] border-[#2ec8fa33] placeholder-[#9aa7d0] focus:border-[#2ec8fa] focus:ring-[#2ec8fa22] rounded-lg h-9 pl-3 pr-10 backdrop-blur-sm transition-all duration-300 text-sm"
              placeholder="Şarkı ara veya link yapıştır"
              aria-label="Şarkı ara veya YouTube linki yapıştır"
              value={search}
              onChange={handleSearchChange}
              disabled={isSearching}
            />
            {isSearching && (
              <div className="absolute right-2 top-1/2 transform -translate-y-1/2">
                <Loader2 className="h-4 w-4 animate-spin text-[#2ec8fa]" />
              </div>
            )}
          </div>
          <Button
            type="submit"
            disabled={isSearching || !search.trim()}
            aria-label="Ekle"
            className="gc-primary h-9 px-3 text-sm"
          >
            {isSearching ? (
              <div className="flex items-center gap-1">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>Ara</span>
              </div>
            ) : (
              <Search className="h-4 w-4" />
            )}
          </Button>
        </div>
      </form>

      {/* Player */}
      <div className="relative z-10 mb-3 flex-shrink-0">
        {/* YouTube Player Container - gizli, sadece ses çalar */}
        <div className="relative mb-3">
          <div
            ref={playerRef}
            style={{ position: 'absolute', opacity: 0, width: '1px', height: '1px', pointerEvents: 'none', zIndex: -1 }}
          ></div>

          {/* Görsel: Albüm kapağı stili */}
          {currentSong ? (
            <div className="relative rounded-xl overflow-hidden shadow-lg border border-[#2ec8fa22] bg-[#0b0e1a] p-4">
              <div className="flex items-center gap-4">
                <div className="relative flex-shrink-0">
                  <img
                    src={currentSong.thumbnail}
                    alt={currentSong.title}
                    className="w-20 h-20 rounded-lg object-cover shadow-md"
                  />
                  {isPlaying && (
                    <div className="absolute inset-0 bg-[#2ec8fa22] rounded-lg flex items-center justify-center">
                      <div className="flex items-center gap-0.5">
                        <div className="w-1 h-4 bg-[#2ec8fa] rounded-full animate-pulse" style={{animationDelay: '0ms'}}></div>
                        <div className="w-1 h-6 bg-[#2ec8fa] rounded-full animate-pulse" style={{animationDelay: '150ms'}}></div>
                        <div className="w-1 h-3 bg-[#2ec8fa] rounded-full animate-pulse" style={{animationDelay: '300ms'}}></div>
                        <div className="w-1 h-5 bg-[#2ec8fa] rounded-full animate-pulse" style={{animationDelay: '100ms'}}></div>
                      </div>
                    </div>
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-[#e8ecff] font-medium text-sm truncate">{currentSong.title}</p>
                  <p className="text-[#c3cdee] text-xs truncate mt-1">{currentSong.artist}</p>
                  <div className="flex items-center gap-2 mt-2">
                    <div className={`w-1.5 h-1.5 rounded-full ${isPlaying ? 'bg-[#2ec8fa] animate-pulse' : 'bg-[#9aa7d0]'}`}></div>
                    <span className="text-[#9aa7d0] text-xs">{isPlaying ? 'Çalıyor' : 'Duraklatıldı'}</span>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-[#2ec8fa22] bg-[#0b0e1a] p-6 text-center">
              <Music className="h-8 w-8 mx-auto mb-2 text-[#2ec8fa] opacity-50" />
              <p className="text-[#c3cdee] text-sm">Şarkı ara veya YouTube video ya da playlist linki yapıştır</p>
            </div>
          )}

          {!isReady && (
            <div className="absolute inset-0 bg-[#0b0e1acc] backdrop-blur-sm rounded-xl flex items-center justify-center">
              <div className="text-center">
                <Loader2 className="h-8 w-8 animate-spin text-[#2ec8fa] mx-auto mb-2" />
                <p className="text-[#c3cdee] text-sm">Yükleniyor...</p>
              </div>
            </div>
          )}
        </div>



        {/* Kontroller */}
        <div className="flex items-center justify-center gap-4 mb-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={prevSong}
            aria-label="Önceki şarkı"
            className="w-10 h-10 rounded-full bg-[#0b0e1aaa] text-[#e8ecff] hover:bg-[#2ec8fa22] hover:text-[#2ec8fa] border border-[#2ec8fa22] transition-all duration-300 backdrop-blur-sm"
          >
            <SkipBack className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={togglePlayPause}
            aria-label={isPlaying ? 'Duraklat' : 'Oynat'}
            className="w-12 h-12 rounded-full bg-[#2ec8fa] text-[#07101c] hover:bg-[#5ad4fb] hover:text-[#07101c] transition-colors"
          >
            {isPlaying ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5 ml-0.5" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={nextSong}
            aria-label="Sonraki şarkı"
            className="w-10 h-10 rounded-full bg-[#0b0e1aaa] text-[#e8ecff] hover:bg-[#2ec8fa22] hover:text-[#2ec8fa] border border-[#2ec8fa22] transition-all duration-300 backdrop-blur-sm"
          >
            <SkipForward className="h-4 w-4" />
          </Button>
        </div>

        {/* Ses ve Mod Kontrolleri */}
        <div className="flex items-center gap-4 mb-3">
          <div className="flex items-center gap-2 flex-1">
            <Volume2 className="h-4 w-4 text-[#2ec8fa]" />
            <Slider
              value={[volume]}
              max={100}
              step={1}
              className="flex-1"
              aria-label="Müzik ses seviyesi"
              onValueChange={handleVolumeChange}
            />
            <span className="text-[#c3cdee] text-xs font-mono w-8 text-center">{volume}%</span>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleShuffle}
              aria-label="Karıştır"
              aria-pressed={isShuffled}
              className={`w-8 h-8 rounded-full transition-all duration-300 backdrop-blur-sm ${
                isShuffled
                  ? 'bg-[#2ec8fa22] text-[#2ec8fa] border border-[#2ec8fa]'
                  : 'bg-[#0b0e1aaa] text-[#c3cdee] border border-[#2ec8fa22] hover:bg-[#2ec8fa11]'
              }`}
            >
              <Shuffle className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleRepeatMode}
              aria-label={repeatMode === 'one' ? 'Tekrar: tek şarkı' : repeatMode === 'all' ? 'Tekrar: tüm kuyruk' : 'Tekrar kapalı'}
              className={`w-8 h-8 rounded-full transition-all duration-300 backdrop-blur-sm ${
                repeatMode !== 'none'
                  ? 'bg-[#2ec8fa22] text-[#2ec8fa] border border-[#2ec8fa]'
                  : 'bg-[#0b0e1aaa] text-[#c3cdee] border border-[#2ec8fa22] hover:bg-[#2ec8fa11]'
              }`}
            >
              {repeatMode === 'one' ? <Repeat1 className="h-3.5 w-3.5" /> : <Repeat className="h-3.5 w-3.5" />}
            </Button>
          </div>
        </div>
      </div>

      {/* Kuyruk */}
      <div className="relative z-10 flex-1 min-h-[12rem] flex flex-col">
        <div className="flex items-center justify-between mb-2 flex-shrink-0">
          <h4 className="gc-panel-title">
            Kuyruk
            <span className="gc-badge">{queue.length}</span>
          </h4>
          {queue.length > 1 && (
            <button type="button" onClick={clearQueue} className="text-xs text-[#9aa7d0] hover:text-red-300 transition-colors">
              Temizle
            </button>
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin rounded-lg border border-[#262c47] bg-[#0b0e1a]">
          <div className="p-3 space-y-2">
            {sortedQueue.length === 0 ? (
              <div className="text-center py-6">
                <Music className="h-8 w-8 mx-auto mb-2 text-[#2ec8fa]" />
                <p className="text-[#c3cdee] text-sm">Kuyruk boş</p>
                <p className="text-[#9aa7d0] text-xs">Şarkı veya playlist ekle</p>
              </div>
            ) : (
              sortedQueue.map((song, index) => (
                <div
                  key={song.id}
                  className={`flex items-center gap-3 p-2 rounded-lg border transition-all duration-300 backdrop-blur-sm ${
                    currentSong?.id === song.id
                      ? 'bg-[#2ec8fa22] border-[#2ec8fa] shadow-[#2ec8fa22]'
                      : 'bg-[#0b0e1aaa] border-[#2ec8fa22] hover:bg-[#2ec8fa11] hover:border-[#2ec8fa44]'
                  }`}
                >
                  {/* Thumbnail - Sabit boyut */}
                  <div className="relative flex-shrink-0">
                    <img
                      src={song.thumbnail}
                      alt=""
                      loading="lazy"
                      className="w-10 h-10 rounded-lg object-cover shadow-md"
                    />
                    {currentSong?.id === song.id && (
                      <div className="absolute inset-0 bg-[#2ec8fa22] rounded-lg flex items-center justify-center">
                        <div className="w-1.5 h-1.5 rounded-full bg-[#2ec8fa] animate-pulse"></div>
                      </div>
                    )}
                  </div>

                  {/* Şarkı Bilgileri - Responsive */}
                  <div className="flex-1 min-w-0 overflow-hidden">
                    <p className="text-[#e8ecff] font-medium text-sm leading-tight break-words line-clamp-2">
                      {song.title}
                    </p>
                    <p className="text-[#c3cdee] text-xs leading-tight break-words line-clamp-1 mt-0.5">
                      {song.artist}
                    </p>
                    <div className="flex items-center gap-2 mt-1">
                      <span className="text-[#9aa7d0] text-xs flex-shrink-0">#{song.queue_position + 1}</span>
                      {currentSong?.id === song.id && (
                        <span className="text-[#2ec8fa] text-xs font-medium flex-shrink-0">Çalıyor</span>
                      )}
                    </div>
                  </div>

                  {/* Silme Butonu - Sabit boyut */}
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => removeSong(song.id)}
                    aria-label={`${song.title} kuyruktan çıkar`}
                    className="w-6 h-6 rounded-full bg-[#ff475722] text-red-400 hover:bg-[#ff475744] hover:text-red-300 transition-all duration-300 flex-shrink-0"
                  >
                    <X className="h-3 w-3" />
                  </Button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </section>
  );
});

MusicPlayer.displayName = "MusicPlayer";

export default MusicPlayer;
