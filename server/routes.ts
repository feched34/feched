import type { Express } from "express";
import { createServer, type Server } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { storage } from "./storage";
import { type ChatMessage, type LiveKitTokenResponse } from "@shared/schema";
import { AccessToken, RoomServiceClient, TrackType } from "livekit-server-sdk";
import multer from "multer";
import path from "path";
import fs from "fs";
import rateLimit from "express-rate-limit";
import { v2 as cloudinary } from "cloudinary";
import { Readable } from "stream";
import { z } from 'zod';
import { parseYouTubeLink } from "@shared/youtube-link";
import { MAX_PLAYLIST_SONGS, resolveYouTubeLink, YouTubeResolveError } from "./youtube";
import { cleanFileName, createSessionToken, displayNameOf, hashOwnerKey, hashPassword, isAllowedOrigin, isAudioFile, isImageFile, newOwnerKey, ownerKeyMatches, requireSession, verifyPassword, verifySessionToken, type Session } from "./security";
import type { Sound } from "@shared/schema";

const MAX_QUEUE_SONGS = 500;
const MAX_SOUNDS_PER_ROOM = 50;
const WS_MESSAGES_PER_WINDOW = 60;
const WS_WINDOW_MS = 10_000;
const YOUTUBE_IMAGE = /^https:\/\/([a-z0-9-]+\.)*(ytimg\.com|ggpht\.com)\//i;
const roomIdSchema = z.string().trim().min(1).max(100).transform(value => value.toLowerCase());
// Kuyruk diğer tarayıcılarda gösterildiği için şarkı alanları sınırlandırılır;
// kapak yalnızca YouTube'dan yüklenir, böylece kimse başkasının IP'sini yabancı bir adrese düşüremez.
const songSchema = z.object({
  id: z.string().min(1).max(100),
  title: z.string().max(500),
  artist: z.string().max(500).optional(),
  video_id: z.string().min(1).max(100).optional(),
  thumbnail: z.string().max(2048).optional(),
  duration: z.string().max(50).optional(),
  queue_position: z.number().finite().optional(),
}).transform(song => {
  const videoId = song.video_id || song.id;
  return {
    id: song.id,
    title: song.title,
    artist: song.artist ?? '',
    video_id: videoId,
    thumbnail: song.thumbnail && YOUTUBE_IMAGE.test(song.thumbnail) ? song.thumbnail : `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`,
    duration: song.duration ?? 'Unknown',
    queue_position: song.queue_position ?? 0,
  };
});
const songBatchSchema = z.array(songSchema).min(1).max(MAX_PLAYLIST_SONGS);
const musicStateSchema = z.object({
  queue: z.array(songSchema).max(MAX_QUEUE_SONGS).optional(),
  currentSong: songSchema.nullable().optional(),
  isPlaying: z.boolean().optional(),
  repeatMode: z.enum(['none', 'all', 'one']).optional(),
  isShuffled: z.boolean().optional(),
});
const videoStateSchema = z.object({
  isPlaying: z.boolean(),
  currentTime: z.number().finite().min(0).default(0),
  duration: z.number().finite().min(0).default(0),
  videoId: z.string().max(100).nullish(),
});
const playSchema = z.object({ videoId: z.string().min(1).max(100), currentTime: z.number().finite().min(0).default(0) });
const soundIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const chatInputSchema = z.object({ content: z.string().trim().min(1).max(4000) });
const nicknameSchema = z.string().trim().min(1).max(32).regex(/^[^\p{C}<>]+$/u);

const passwordSchema = z.string().min(1).max(100);
const kickBans = new Map<string, number>(); // "oda|takma ad" -> yasağın bittiği an
const KICK_BAN_MS = 15 * 60 * 1000;

function formatChatMessage(message: ChatMessage) {
  return {
    id: 'm' + message.id,
    user: { id: message.userId, name: message.userName, avatar: '/logo.png' },
    content: message.content,
    createdAt: new Date(message.createdAt).toISOString(),
    editedAt: message.editedAt ? new Date(message.editedAt).toISOString() : null,
    type: message.messageType === 'image' ? 'image' as const : 'text' as const,
    ...(message.messageType === 'image' && message.mediaUrl ? { mediaUrl: message.mediaUrl } : {}),
  };
}

function formatSound(sound: Sound) {
  return {
    id: sound.id, name: sound.name, filename: sound.name, path: sound.url, uploadedBy: sound.uploadedBy,
    uploadedAt: new Date(sound.uploadedAt).toISOString(), size: sound.size, mimetype: sound.mimetype,
  };
}

const imageUpload = multer({
  storage: multer.memoryStorage(),
  fileFilter: (_req: any, file: Express.Multer.File, cb: any) => {
    if (['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(file.mimetype)) cb(null, true);
    else cb(new Error('Sadece resim (JPG, PNG, GIF, WEBP) gönderilebilir'));
  },
  limits: { fileSize: 8 * 1024 * 1024 },
});

function uploadImageToCloudinary(buffer: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream({ resource_type: 'image', folder: 'chat' }, (error, result) => {
      if (error) return reject(error);
      resolve(result!.secure_url);
    });
    Readable.from(buffer).pipe(stream);
  });
}

const hasCloudinary = () => Boolean(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);

interface ExtendedWebSocket extends WebSocket {
  roomId?: string;
  session?: Session;
  isAlive?: boolean;
  lastPing?: number;
  reconnectAttempts?: number;
  messageCount?: number;
  windowStart?: number;
}

// Oda bazlı soundboard state'ini memory'de tutmak için
// Video state'ini daha detaylı tutmak için
type VideoState = {
  isPlaying: boolean;
  currentVideoId: string | null;
  currentTime: number;
  duration: number;
  lastUpdate: number;
};

const roomVideoState: Record<string, VideoState> = Object.create(null);

// Cloudinary yapılandırması
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true,
});

// Multer — dosyayı diske değil memory'e al (Cloudinary'e stream edeceğiz)
const upload = multer({
  storage: multer.memoryStorage(),
  fileFilter: (req: any, file: Express.Multer.File, cb: any) => {
    const allowedTypes = ['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/ogg', 'audio/mp3', 'audio/m4a', 'audio/x-m4a', 'audio/mp4', 'audio/aac', 'audio/flac'];
    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Sadece ses dosyaları yüklenebilir'));
    }
  },
  limits: {
    fileSize: 10 * 1024 * 1024 // 10MB limit
  }
});

// Buffer'ı Cloudinary'e stream olarak yükle
function uploadToCloudinary(buffer: Buffer, filename: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const slug = filename.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
    const publicId = `sounds/${Date.now()}-${slug}`;
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        resource_type: 'video', // Cloudinary ses dosyaları için 'video' kullanır
        public_id: publicId,
        folder: 'soundboard',
      },
      (error, result) => {
        if (error) return reject(error);
        resolve(result!.secure_url);
      }
    );
    Readable.from(buffer).pipe(uploadStream);
  });
}

export async function registerRoutes(app: Express): Promise<Server> {
  const httpServer = createServer(app);

  app.param('roomId', (req, res, next, value) => {
    const result = roomIdSchema.safeParse(value);
    if (!result.success) return res.status(400).json({ message: 'Invalid room ID' });
    req.params.roomId = result.data;
    next();
  });
  app.use('/api', (req, res, next) => {
    if (req.body?.roomId !== undefined) {
      const result = roomIdSchema.safeParse(req.body.roomId);
      if (!result.success) return res.status(400).json({ message: 'Invalid room ID' });
      req.body.roomId = result.data;
    }
    next();
  });

  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    perMessageDeflate: false,
    maxPayload: 1024 * 1024,
    clientTracking: true,
    verifyClient: ({ origin, req }: { origin?: string; req: { url?: string; headers: { host?: string } } }) => {
      // Başka sitelerin ziyaretçinin tarayıcısı üzerinden bağlanmasını engeller.
      if (origin && !isAllowedOrigin(origin, req.headers.host)) return false;
      const token = new URL(req.url || '', 'http://localhost').searchParams.get('token');
      return verifySessionToken(token) !== null;
    },
  });

  // LiveKit configuration
  const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY;
  const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET;
  const LIVEKIT_WS_URL = process.env.LIVEKIT_WS_URL;

  if (!LIVEKIT_API_KEY || !LIVEKIT_API_SECRET || !LIVEKIT_WS_URL) {
    console.warn("⚠️  Missing required LiveKit environment variables");
  }

  // Oda bazlı müzik state'ini memory'de tutmak için
  const roomMusicState: Record<string, any> = Object.create(null);

  // Rate limiting
  const authLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: parseInt(process.env.AUTH_RATE_LIMIT || '15'),
    message: { message: "Çok fazla istek. Lütfen bekleyin." }
  });
  const youtubeLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    message: { message: "Çok fazla arama isteği. Lütfen bekleyin." }
  });
  const chatLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 40,
    message: { message: "Çok hızlı mesaj gönderiyorsun. Biraz bekle." }
  });
  const uploadLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 10,
    message: { message: "Çok fazla dosya yükledin. Biraz bekle." }
  });
  app.use('/api', rateLimit({
    windowMs: 60 * 1000,
    max: 1200,
    message: { message: "Çok fazla istek. Lütfen bekleyin." }
  }));

  // ─── SES DOSYASI YÜKLEME — Cloudinary ───────────────────────────────────────
  app.post("/api/sound/upload", requireSession, uploadLimiter, upload.single('sound'), async (req, res) => {
    try {
      const { soundId } = req.body;
      const { room: roomId, identity: userId } = res.locals.session as Session;
      const file = req.file;

      if (!file) {
        return res.status(400).json({ message: "Sound file is required" });
      }
      if (!isAudioFile(file.buffer)) {
        return res.status(400).json({ message: 'Bu dosya geçerli bir ses dosyası değil' });
      }
      if ((await storage.getSounds(roomId)).length >= MAX_SOUNDS_PER_ROOM) {
        return res.status(400).json({ message: `Bir odada en fazla ${MAX_SOUNDS_PER_ROOM} ses paylaşılabilir` });
      }
      if (soundId !== undefined && (typeof soundId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(soundId))) {
        return res.status(400).json({ message: 'Invalid sound ID' });
      }
      if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_KEY || !process.env.CLOUDINARY_API_SECRET) {
        return res.status(503).json({ message: 'Ses paylaşımı için Cloudinary ayarları gerekli' });
      }

      // Cloudinary'e yükle
      const fileName = cleanFileName(file.originalname);
      let cloudinaryUrl: string;
      try {
        cloudinaryUrl = await uploadToCloudinary(file.buffer, fileName);
      } catch (cloudErr) {
        console.error('Cloudinary upload error:', cloudErr);
        return res.status(500).json({ message: "Ses dosyası yüklenemedi" });
      }

      const saved = await storage.addSound({
        id: soundId || `sound_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
        roomId,
        name: fileName,
        url: cloudinaryUrl,
        uploadedBy: userId,
        size: file.size,
        mimetype: file.mimetype,
      });
      const soundData = formatSound(saved);
      await broadcastSoundboard(roomId);

      res.json({
        success: true,
        sound: soundData,
        message: "Ses dosyası başarıyla yüklendi"
      });
    } catch (error) {
      console.error("Sound upload error:", error);
      res.status(500).json({ message: "Failed to upload sound file" });
    }
  });

  // Artık /uploads/sounds static endpoint'i gerekmez — URL direkt Cloudinary'den gelir

  // Generate LiveKit token
  app.post("/api/auth", authLimiter, async (req, res) => {
    try {
      if (!LIVEKIT_API_KEY || !LIVEKIT_API_SECRET || !LIVEKIT_WS_URL) {
        return res.status(503).json({
          message: "Voice chat service is temporarily unavailable.",
          error: "LIVEKIT_NOT_CONFIGURED"
        });
      }

      const input = z.object({
        nickname: nicknameSchema,
        roomName: roomIdSchema,
        password: passwordSchema.optional(),
        ownerKey: z.string().max(100).optional(),
      }).safeParse(req.body);
      if (!input.success) {
        return res.status(400).json({ message: "Geçerli bir takma ad ve sunucu adı gir" });
      }
      const { nickname, roomName, password, ownerKey } = input.data;

      // Oda adını normalize et — büyük/küçük harf duyarsızlığı için lowercase
      const normalizedRoom = roomName.trim().toLowerCase();

      // Oda ilk kez açılıyorsa açan kişi sahibi olur; isterse şifre koyar.
      let room = await storage.getRoom(normalizedRoom);
      let issuedOwnerKey: string | undefined;
      if (!room) {
        issuedOwnerKey = newOwnerKey();
        room = await storage.createRoom({
          roomId: normalizedRoom,
          passwordHash: password ? hashPassword(password) : null,
          ownerKeyHash: hashOwnerKey(issuedOwnerKey),
        });
      }
      const isOwner = Boolean(issuedOwnerKey) || ownerKeyMatches(ownerKey, room.ownerKeyHash);

      if (!isOwner) {
        const banKey = `${normalizedRoom}|${nickname.toLowerCase()}`;
        const bannedUntil = kickBans.get(banKey);
        if (bannedUntil && bannedUntil > Date.now()) {
          return res.status(403).json({ message: 'Bu odadan çıkarıldın. Biraz sonra tekrar dene.', error: 'KICKED' });
        }
        if (room.passwordHash && !(password && verifyPassword(password, room.passwordHash))) {
          return res.status(401).json({ message: password ? 'Oda şifresi yanlış.' : 'Bu oda şifreli. Şifreyi gir.', error: 'PASSWORD_REQUIRED' });
        }
      }

      const identity = `${nickname}_${Date.now()}`;
      const token = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
        identity,
        ttl: '4h',
        metadata: JSON.stringify({ owner: isOwner }),
      });

      token.addGrant({
        room: normalizedRoom,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
        canPublishData: true,
      });

      const jwt = await token.toJwt();

      const response: LiveKitTokenResponse = {
        token: jwt,
        wsUrl: LIVEKIT_WS_URL!,
        sessionToken: createSessionToken(identity, normalizedRoom, Date.now(), isOwner),
        ...(issuedOwnerKey ? { ownerKey: issuedOwnerKey } : {}),
        isOwner,
        hasPassword: Boolean(room.passwordHash),
      };
      res.json(response);
    } catch (error) {
      console.error("Error generating token:", error);
      res.status(500).json({ message: "Failed to generate token" });
    }
  });

  // YouTube arama endpoint
  app.get("/api/youtube/search", requireSession, youtubeLimiter, async (req, res) => {
    try {
      const { q } = req.query;
      if (!q || typeof q !== 'string') {
        return res.status(400).json({ message: "Query parameter 'q' is required" });
      }

      const youtubeKey = process.env.YOUTUBE_API_KEY || process.env.VITE_YOUTUBE_API_KEY;
      if (youtubeKey) {
        try {
          const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&maxResults=1&q=${encodeURIComponent(q)}&type=video&key=${youtubeKey}`;
          const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
          if (response.ok) return res.json(await response.json());
        } catch { /* Try the alternative search services below. */ }
      }

      const invidiousInstances = [
        'https://vid.puffyan.us',
        'https://invidious.fdn.fr',
        'https://invidious.privacyredirect.com',
        'https://iv.ggtyler.dev',
        'https://invidious.protokolla.fi',
      ];

      let lastError: any = null;
      for (const instance of invidiousInstances) {
        try {
          const url = `${instance}/api/v1/search?q=${encodeURIComponent(q)}&type=video&sort_by=views`;
          const response = await fetch(url, { signal: AbortSignal.timeout(2500), headers: { 'Accept': 'application/json' } });
          if (!response.ok) throw new Error(`Invidious API error: ${response.status}`);
          const results = await response.json();
          if (results && Array.isArray(results) && results.length > 0) {
            const video = results.find((r: any) => r.type === 'video');
            if (!video) throw new Error('No video results found');
            return res.json({
              items: [{
                id: { videoId: video.videoId },
                snippet: {
                  title: video.title,
                  channelTitle: video.author || 'Bilinmeyen Sanatçı',
                  thumbnails: { medium: { url: video.videoThumbnails?.[0]?.url || `https://i.ytimg.com/vi/${video.videoId}/mqdefault.jpg` } }
                }
              }]
            });
          }
        } catch (instanceError: any) {
          lastError = instanceError;
          continue;
        }
      }

      throw lastError || new Error('All search instances failed');
    } catch (error) {
      res.status(502).json({ message: "Şarkı aranamadı. Linkini yapıştırmayı dene." });
    }
  });

  // YouTube video veya playlist linkini şarkı listesine çevirir
  app.get("/api/youtube/resolve", requireSession, youtubeLimiter, async (req, res) => {
    const { url } = req.query;
    const link = typeof url === 'string' && url.length <= 2048 ? parseYouTubeLink(url) : null;
    if (!link) return res.status(400).json({ message: "Geçerli bir YouTube linki değil." });
    try {
      res.json(await resolveYouTubeLink(link, process.env.YOUTUBE_API_KEY || process.env.VITE_YOUTUBE_API_KEY));
    } catch (error) {
      if (error instanceof YouTubeResolveError) return res.status(error.status).json({ message: error.message });
      res.status(502).json({ message: "YouTube'a şu an ulaşılamıyor." });
    }
  });

  // Ping
  app.get("/api/ping", (_req, res) => {
    res.json({ success: true, timestamp: Date.now(), message: "pong" });
  });

  // Müzik kontrol endpoint'leri
  app.post("/api/music/play", requireSession, async (req, res) => {
    try {
      const { roomId, userId } = req.body;
      const input = playSchema.safeParse(req.body);
      if (!input.success) return res.status(400).json({ message: "Video ID is required" });
      const { videoId, currentTime } = input.data;
      if (!roomVideoState[roomId]) roomVideoState[roomId] = { isPlaying: false, currentVideoId: null, currentTime: 0, duration: 0, lastUpdate: Date.now() };
      roomVideoState[roomId] = { ...roomVideoState[roomId], isPlaying: true, currentVideoId: videoId, currentTime, lastUpdate: Date.now() };
      broadcastVideoState(roomId, roomVideoState[roomId]);
      broadcastMusicControl(roomId, { type: 'play', videoId, userId, currentTime, timestamp: Date.now() });
      if (!roomMusicState[roomId]) roomMusicState[roomId] = { isPlaying: false, currentVideoId: null };
      roomMusicState[roomId].isPlaying = true;
      roomMusicState[roomId].currentVideoId = videoId;
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to play music" });
    }
  });

  app.post("/api/music/pause", requireSession, async (req, res) => {
    try {
      const { roomId, userId } = req.body;
      const currentTime = Number.isFinite(req.body.currentTime) ? req.body.currentTime : 0;
      if (roomVideoState[roomId]) {
        roomVideoState[roomId].isPlaying = false;
        roomVideoState[roomId].currentTime = currentTime;
        roomVideoState[roomId].lastUpdate = Date.now();
        broadcastVideoState(roomId, roomVideoState[roomId]);
      }
      broadcastMusicControl(roomId, { type: 'pause', userId, currentTime, timestamp: Date.now() });
      if (roomMusicState[roomId]) roomMusicState[roomId].isPlaying = false;
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to pause music" });
    }
  });

  app.post("/api/music/stop", requireSession, async (req, res) => {
    try {
      const { roomId, userId } = req.body;
      if (roomVideoState[roomId]) {
        roomVideoState[roomId].isPlaying = false;
        roomVideoState[roomId].currentVideoId = null;
        roomVideoState[roomId].currentTime = 0;
        roomVideoState[roomId].lastUpdate = Date.now();
        broadcastVideoState(roomId, roomVideoState[roomId]);
      }
      broadcastMusicControl(roomId, { type: 'stop', userId, timestamp: Date.now() });
      if (roomMusicState[roomId]) {
        roomMusicState[roomId].isPlaying = false;
        roomMusicState[roomId].currentVideoId = null;
      }
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to stop music" });
    }
  });

  app.post("/api/music/queue", requireSession, async (req, res) => {
    try {
      const { roomId, userId } = req.body;
      const parsed = songSchema.safeParse(req.body.song);
      if (!parsed.success) return res.status(400).json({ message: 'Invalid song' });
      const song = parsed.data;
      const state = roomMusicState[roomId] ||= { isPlaying: false, currentVideoId: null, queue: [] };
      state.queue ||= [];
      if (state.queue.length >= MAX_QUEUE_SONGS) return res.status(400).json({ message: 'Kuyruk dolu' });
      if (!state.queue.some((item: any) => item.id === song.id)) state.queue.push(song);
      state.currentSong ||= song;
      broadcastMusicControl(roomId, { type: 'add_to_queue', song, userId, timestamp: Date.now() });
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to add to queue" });
    }
  });

  // Playlist gibi çok şarkılı eklemeler tek istekte yapılır
  app.post("/api/music/queue/batch", requireSession, async (req, res) => {
    try {
      const { roomId, songs, userId } = req.body;
      const parsed = songBatchSchema.safeParse(songs);
      if (!parsed.success) return res.status(400).json({ message: "Songs are required" });
      const state = roomMusicState[roomId] ||= { isPlaying: false, currentVideoId: null, queue: [] };
      state.queue ||= [];
      const known = new Set(state.queue.map((item: any) => item.id));
      const added = parsed.data.filter(song => !known.has(song.id)).slice(0, Math.max(0, MAX_QUEUE_SONGS - state.queue.length));
      state.queue.push(...added);
      state.currentSong ||= added[0];
      broadcastMusicControl(roomId, { type: 'add_batch_to_queue', songs: added, userId, timestamp: Date.now() });
      res.json({ success: true, added: added.length });
    } catch (error) {
      res.status(500).json({ message: "Failed to add to queue" });
    }
  });

  app.post("/api/music/shuffle", requireSession, async (req, res) => {
    try {
      const { roomId, userId, isShuffled } = req.body;
      if (typeof isShuffled !== 'boolean') return res.status(400).json({ message: "Shuffle state is required" });
      (roomMusicState[roomId] ||= {}).isShuffled = isShuffled;
      broadcastMusicControl(roomId, { type: 'shuffle', isShuffled, userId, timestamp: Date.now() });
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to toggle shuffle" });
    }
  });

  app.post("/api/music/repeat", requireSession, async (req, res) => {
    try {
      const { roomId, userId, repeatMode } = req.body;
      if (!['none', 'all', 'one'].includes(repeatMode)) return res.status(400).json({ message: "Repeat mode is required" });
      (roomMusicState[roomId] ||= {}).repeatMode = repeatMode;
      broadcastMusicControl(roomId, { type: 'repeat', repeatMode, userId, timestamp: Date.now() });
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to set repeat mode" });
    }
  });

  // Ses kontrol endpoint'leri
  app.post("/api/sound/play", requireSession, async (req, res) => {
    try {
      const { roomId, soundId, userId } = req.body;
      if (!soundIdSchema.safeParse(soundId).success) return res.status(400).json({ message: "Sound ID is required" });
      broadcastSoundControl(roomId, { type: 'play_sound', soundId, userId, timestamp: Date.now() });
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to play sound" });
    }
  });

  app.post("/api/sound/stop", requireSession, async (req, res) => {
    try {
      const { roomId, soundId, userId } = req.body;
      if (!soundIdSchema.safeParse(soundId).success) return res.status(400).json({ message: "Sound ID is required" });
      broadcastSoundControl(roomId, { type: 'stop_sound', soundId, userId, timestamp: Date.now() });
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to stop sound" });
    }
  });

  // Video state güncelleme
  app.post("/api/video/state", requireSession, async (req, res) => {
    try {
      const { roomId } = req.body;
      const input = videoStateSchema.safeParse(req.body);
      if (!input.success) return res.status(400).json({ message: "Invalid video state" });
      const { isPlaying, currentTime, duration, videoId } = input.data;
      roomVideoState[roomId] = { isPlaying, currentTime, duration, currentVideoId: videoId ?? null, lastUpdate: Date.now() };
      broadcastVideoState(roomId, roomVideoState[roomId]);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to update video state" });
    }
  });

  // Chat messages
  app.get("/api/chat/:roomId/messages", requireSession, async (req, res) => {
    try {
      const { roomId } = req.params;
      const limitInput = z.coerce.number().int().min(1).max(200).safeParse(req.query.limit ?? 50);
      if (!limitInput.success) return res.status(400).json({ message: 'Limit must be between 1 and 200' });
      const limit = limitInput.data;
      res.json(await storage.getChatMessagesByRoom(roomId, limit));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch chat messages" });
    }
  });

  app.post("/api/chat/:roomId/messages", requireSession, chatLimiter, async (req, res) => {
    try {
      const { roomId } = req.params;
      const input = chatInputSchema.safeParse(req.body);
      if (!input.success) return res.status(400).json({ message: 'Invalid chat message (maximum 4000 characters)' });
      const { identity } = res.locals.session as Session;

      const message = await storage.createChatMessage({
        roomId, userId: identity, userName: displayNameOf(identity), userAvatar: null, content: input.data.content, messageType: 'text', mediaUrl: null,
      });
      const chatMessage = formatChatMessage(message);

      // WebSocket üzerinden broadcast
      wss.clients.forEach((client: any) => {
        if (client.readyState === WebSocket.OPEN && client.roomId === roomId) {
          client.send(JSON.stringify({ type: 'chat_message', message: chatMessage }));
        }
      });

      res.json({ success: true, message, chatMessage });
    } catch (error) {
      res.status(500).json({ message: "Failed to create chat message" });
    }
  });

  const broadcastRoom = (roomId: string, payload: unknown) => {
    const text = JSON.stringify(payload);
    wss.clients.forEach((client: ExtendedWebSocket) => {
      if (client.readyState === WebSocket.OPEN && client.roomId === roomId) client.send(text);
    });
  };

  async function broadcastSoundboard(roomId: string) {
    broadcastRoom(roomId, { type: 'soundboard_state_broadcast', state: { sounds: (await storage.getSounds(roomId)).map(formatSound) } });
  }

  // Mesajı yalnızca yazan kişi ya da oda sahibi değiştirebilir.
  async function ownMessage(req: any, res: any) {
    const session = res.locals.session as Session;
    const id = Number(String(req.params.messageId).replace(/^m/, ''));
    if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ message: 'Geçersiz mesaj' }); return null; }
    const message = await storage.getChatMessage(id);
    if (!message || message.roomId !== session.room) { res.status(404).json({ message: 'Mesaj bulunamadı' }); return null; }
    return { message, session, canModerate: session.owner === true, isAuthor: message.userId === session.identity };
  }

  app.patch("/api/chat/:roomId/messages/:messageId", requireSession, chatLimiter, async (req, res) => {
    try {
      const found = await ownMessage(req, res);
      if (!found) return;
      if (!found.isAuthor || found.message.messageType !== 'text') return res.status(403).json({ message: 'Bu mesajı düzenleyemezsin' });
      const input = chatInputSchema.safeParse(req.body);
      if (!input.success) return res.status(400).json({ message: 'Geçersiz mesaj' });
      const updated = await storage.editChatMessage(found.message.id, input.data.content);
      if (updated) broadcastRoom(found.session.room, { type: 'chat_message_edited', message: formatChatMessage(updated) });
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: 'Mesaj düzenlenemedi' });
    }
  });

  app.delete("/api/chat/:roomId/messages/:messageId", requireSession, chatLimiter, async (req, res) => {
    try {
      const found = await ownMessage(req, res);
      if (!found) return;
      if (!found.isAuthor && !found.canModerate) return res.status(403).json({ message: 'Bu mesajı silemezsin' });
      await storage.deleteChatMessage(found.message.id);
      broadcastRoom(found.session.room, { type: 'chat_message_deleted', id: 'm' + found.message.id });
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: 'Mesaj silinemedi' });
    }
  });

  app.post("/api/chat/:roomId/image", requireSession, uploadLimiter, imageUpload.single('image'), async (req, res) => {
    try {
      const { identity, room } = res.locals.session as Session;
      const file = req.file;
      if (!file || !isImageFile(file.buffer)) return res.status(400).json({ message: 'Geçerli bir resim seç' });
      if (!hasCloudinary()) return res.status(503).json({ message: 'Resim paylaşımı için Cloudinary ayarları gerekli' });
      const url = await uploadImageToCloudinary(file.buffer);
      const message = await storage.createChatMessage({
        roomId: room, userId: identity, userName: displayNameOf(identity), userAvatar: null,
        content: '', messageType: 'image', mediaUrl: url,
      });
      const chatMessage = formatChatMessage(message);
      broadcastRoom(room, { type: 'chat_message', message: chatMessage });
      res.json({ success: true, chatMessage });
    } catch (error) {
      console.error('Image upload error:', error);
      res.status(500).json({ message: 'Resim gönderilemedi' });
    }
  });

  app.delete("/api/sound/:soundId", requireSession, async (req, res) => {
    try {
      const session = res.locals.session as Session;
      const soundId = soundIdSchema.safeParse(req.params.soundId);
      if (!soundId.success) return res.status(400).json({ message: 'Invalid sound ID' });
      const sounds = await storage.getSounds(session.room);
      const sound = sounds.find(s => s.id === soundId.data);
      if (!sound) return res.status(404).json({ message: 'Ses bulunamadı' });
      if (sound.uploadedBy !== session.identity && !session.owner) return res.status(403).json({ message: 'Bu sesi yalnızca yükleyen ya da oda sahibi silebilir' });
      await storage.deleteSound(session.room, sound.id);
      // Cloudinary'deki dosya da silinir ki depolama dolmasın.
      const publicId = sound.url.match(/\/upload\/(?:v\d+\/)?(.+)\.[a-z0-9]+$/i)?.[1];
      if (publicId && hasCloudinary()) cloudinary.uploader.destroy(publicId, { resource_type: 'video' }).catch(() => {});
      await broadcastSoundboard(session.room);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: 'Ses silinemedi' });
    }
  });

  // ─── MODERASYON (yalnızca oda sahibi) ─────────────────────────────────────
  const roomService = () => {
    if (!LIVEKIT_API_KEY || !LIVEKIT_API_SECRET || !LIVEKIT_WS_URL) return null;
    return new RoomServiceClient(LIVEKIT_WS_URL.replace(/^ws/, 'http'), LIVEKIT_API_KEY, LIVEKIT_API_SECRET);
  };
  const requireOwner = (_req: any, res: any, next: any) => {
    if ((res.locals.session as Session).owner !== true) return res.status(403).json({ message: 'Bunu yalnızca oda sahibi yapabilir' });
    next();
  };
  const targetSchema = z.object({ identity: z.string().min(1).max(100) });

  app.post("/api/room/kick", requireSession, requireOwner, async (req, res) => {
    const input = targetSchema.safeParse(req.body);
    const service = roomService();
    if (!input.success) return res.status(400).json({ message: 'Kişi seçilmedi' });
    if (!service) return res.status(503).json({ message: 'Ses sunucusu ayarlı değil' });
    const { room, identity } = res.locals.session as Session;
    if (input.data.identity === identity) return res.status(400).json({ message: 'Kendini atamazsın' });
    try {
      kickBans.set(`${room}|${displayNameOf(input.data.identity).toLowerCase()}`, Date.now() + KICK_BAN_MS);
      await service.removeParticipant(room, input.data.identity);
      broadcastRoom(room, { type: 'participant_kicked', identity: input.data.identity });
      res.json({ success: true });
    } catch (error) {
      res.status(404).json({ message: 'Kişi odada bulunamadı' });
    }
  });

  app.post("/api/room/mute", requireSession, requireOwner, async (req, res) => {
    const input = targetSchema.safeParse(req.body);
    const service = roomService();
    if (!input.success) return res.status(400).json({ message: 'Kişi seçilmedi' });
    if (!service) return res.status(503).json({ message: 'Ses sunucusu ayarlı değil' });
    const { room } = res.locals.session as Session;
    try {
      const participant = await service.getParticipant(room, input.data.identity);
      const audio = participant.tracks.filter(track => track.type === TrackType.AUDIO);
      await Promise.all(audio.map(track => service.mutePublishedTrack(room, input.data.identity, track.sid, true)));
      res.json({ success: true, muted: audio.length });
    } catch (error) {
      res.status(404).json({ message: 'Kişi odada bulunamadı' });
    }
  });

  app.post("/api/room/password", requireSession, requireOwner, async (req, res) => {
    const input = z.object({ password: passwordSchema.nullable() }).safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Şifre 1-100 karakter olmalı' });
    const { room } = res.locals.session as Session;
    await storage.setRoomPassword(room, input.data.password ? hashPassword(input.data.password) : null);
    res.json({ success: true, hasPassword: Boolean(input.data.password) });
  });

  // WebSocket connection handling
  wss.on('connection', (ws: ExtendedWebSocket, request) => {
    const url = new URL(request.url || '', 'http://localhost');
    const session = verifySessionToken(url.searchParams.get('token'));
    if (!session) { ws.close(1008, 'Invalid session'); return; }
    ws.session = session;
    ws.roomId = session.room;
    ws.messageCount = 0;
    ws.windowStart = Date.now();
    ws.isAlive = true;
    ws.lastPing = Date.now();
    ws.reconnectAttempts = 0;

    ws.on('pong', () => { ws.isAlive = true; ws.lastPing = Date.now(); });
    ws.on('error', (error) => { console.error('🎯 WebSocket error:', error.message); });

    ws.on('message', async (message: Buffer) => {
      try {
        const now = Date.now();
        if (now - ws.windowStart! > WS_WINDOW_MS) { ws.windowStart = now; ws.messageCount = 0; }
        if (++ws.messageCount! > WS_MESSAGES_PER_WINDOW) return;

        const data = JSON.parse(message.toString());
        if (!data || typeof data !== 'object' || Array.isArray(data)) return;

        if (data.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
          return;
        }

        if (data.type === 'join_room') {
          const room = roomIdSchema.safeParse(data.roomId);
          if (!room.success || room.data !== ws.session!.room) {
            ws.close(1008, 'Geçersiz roomId');
            return;
          }
          data.roomId = room.data;
          if (roomMusicState[data.roomId]) ws.send(JSON.stringify({ type: 'music_state_broadcast', state: roomMusicState[data.roomId] }));
          if (roomVideoState[data.roomId]) ws.send(JSON.stringify({ type: 'video_state_broadcast', state: roomVideoState[data.roomId] }));
          try {
            const roomSounds = await storage.getSounds(data.roomId);
            if (roomSounds.length > 0) ws.send(JSON.stringify({ type: 'soundboard_state_broadcast', state: { sounds: roomSounds.map(formatSound) } }));
          } catch (e) { console.error('Error fetching sounds:', e); }
          try {
            const msgs = await storage.getChatMessagesByRoom(data.roomId, 50);
            if (msgs.length > 0) {
              ws.send(JSON.stringify({ type: 'chat_history', messages: msgs.map(formatChatMessage) }));
            }
          } catch (e) { console.error('Error fetching chat history:', e); }
        }

        if (data.type === 'music_state_update' && ws.roomId) {
          // Queue dahil tüm state'i merge ederek sakla (yeni katılan kullanıcılar için)
          const musicRoomKey = ws.roomId;
          const state = musicStateSchema.safeParse(data.state);
          if (!state.success) return;
          roomMusicState[musicRoomKey] = {
            ...roomMusicState[musicRoomKey],
            ...state.data,
            queue: state.data.queue || roomMusicState[musicRoomKey]?.queue || [],
          };
          wss.clients.forEach((client: ExtendedWebSocket) => {
            if (client.readyState === WebSocket.OPEN && client.roomId === musicRoomKey)
              client.send(JSON.stringify({ type: 'music_state_broadcast', state: roomMusicState[musicRoomKey] }));
          });
        }

      } catch (error) {
        console.error('WebSocket message error:', error);
      }
    });

    ws.on('close', () => { console.log('WebSocket client disconnected from room:', ws.roomId); });
  });

  // Heartbeat — 30s
  const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((ws: ExtendedWebSocket) => {
      if (ws.isAlive === false) return ws.terminate();
      ws.isAlive = false;
      ws.ping();
    });
  }, 30000);

  wss.on('close', () => clearInterval(heartbeatInterval));

  function broadcastMusicControl(roomId: string, musicControl: any) {
    wss.clients.forEach((client: ExtendedWebSocket) => {
      if (client.readyState === WebSocket.OPEN && client.roomId === roomId)
        client.send(JSON.stringify({ ...musicControl, action: musicControl.type, type: 'music_control' }));
    });
  }

  function broadcastSoundControl(roomId: string, soundControl: any) {
    wss.clients.forEach((client: ExtendedWebSocket) => {
      if (client.readyState === WebSocket.OPEN && client.roomId === roomId)
        client.send(JSON.stringify({ ...soundControl, action: soundControl.type, type: 'sound_control' }));
    });
  }

  function broadcastVideoState(roomId: string, videoState: VideoState) {
    wss.clients.forEach((client: ExtendedWebSocket) => {
      if (client.readyState === WebSocket.OPEN && client.roomId === roomId)
        client.send(JSON.stringify({ type: 'video_state_broadcast', state: videoState, timestamp: Date.now() }));
    });
  }

  return httpServer;
}
