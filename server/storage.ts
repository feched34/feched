import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import { chatMessages, rooms, sounds, type ChatMessage, type InsertChatMessage, type Room, type Sound } from "@shared/schema";

const MAX_MESSAGES_PER_ROOM = 500;

export interface IStorage {
  getRoom(roomId: string): Promise<Room | undefined>;
  createRoom(room: { roomId: string; passwordHash: string | null; ownerKeyHash: string }): Promise<Room>;
  setRoomPassword(roomId: string, passwordHash: string | null): Promise<void>;

  getChatMessagesByRoom(roomId: string, limit?: number): Promise<ChatMessage[]>;
  getChatMessage(id: number): Promise<ChatMessage | undefined>;
  createChatMessage(message: InsertChatMessage): Promise<ChatMessage>;
  editChatMessage(id: number, content: string): Promise<ChatMessage | undefined>;
  deleteChatMessage(id: number): Promise<void>;

  getSounds(roomId: string): Promise<Sound[]>;
  addSound(sound: Omit<Sound, 'uploadedAt'>): Promise<Sound>;
  deleteSound(roomId: string, id: string): Promise<Sound | undefined>;
}

// Veritabanı yokken (yerelde, testlerde) her şey bellekte tutulur.
export class MemStorage implements IStorage {
  private rooms = new Map<string, Room>();
  private messages = new Map<number, ChatMessage>();
  private sounds = new Map<string, Sound>();
  private nextMessageId = 1;

  async getRoom(roomId: string) { return this.rooms.get(roomId); }
  async createRoom(room: { roomId: string; passwordHash: string | null; ownerKeyHash: string }) {
    const existing = this.rooms.get(room.roomId);
    if (existing) return existing;
    const created: Room = { ...room, createdAt: new Date() };
    this.rooms.set(room.roomId, created);
    return created;
  }
  async setRoomPassword(roomId: string, passwordHash: string | null) {
    const room = this.rooms.get(roomId);
    if (room) room.passwordHash = passwordHash;
  }

  async getChatMessagesByRoom(roomId: string, limit = 50) {
    return Array.from(this.messages.values()).filter(m => m.roomId === roomId).sort((a, b) => a.id - b.id).slice(-limit);
  }
  async getChatMessage(id: number) { return this.messages.get(id); }
  async createChatMessage(insert: InsertChatMessage) {
    const message: ChatMessage = {
      ...insert,
      id: this.nextMessageId++,
      userAvatar: insert.userAvatar || null,
      messageType: insert.messageType || 'text',
      mediaUrl: insert.mediaUrl || null,
      createdAt: new Date(),
      editedAt: null,
    };
    this.messages.set(message.id, message);
    const roomMessages = Array.from(this.messages.values()).filter(m => m.roomId === message.roomId);
    roomMessages.slice(0, Math.max(0, roomMessages.length - MAX_MESSAGES_PER_ROOM)).forEach(m => this.messages.delete(m.id));
    return message;
  }
  async editChatMessage(id: number, content: string) {
    const message = this.messages.get(id);
    if (!message) return undefined;
    message.content = content;
    message.editedAt = new Date();
    return message;
  }
  async deleteChatMessage(id: number) { this.messages.delete(id); }

  async getSounds(roomId: string) { return Array.from(this.sounds.values()).filter(s => s.roomId === roomId); }
  async addSound(sound: Omit<Sound, 'uploadedAt'>) {
    const created: Sound = { ...sound, uploadedAt: new Date() };
    this.sounds.set(sound.id, created);
    return created;
  }
  async deleteSound(roomId: string, id: string) {
    const sound = this.sounds.get(id);
    if (!sound || sound.roomId !== roomId) return undefined;
    this.sounds.delete(id);
    return sound;
  }
}

// Neon Postgres (DATABASE_URL). Tablolar ilk açılışta yoksa oluşturulur.
export class DbStorage implements IStorage {
  private ready: Promise<void>;
  private db!: any;

  constructor(url: string) {
    this.ready = this.init(url);
  }

  private async init(url: string) {
    // Neon adresine HTTP sürücüsüyle, diğer Postgres'lere (ör. Render) normal bağlantıyla gidilir.
    if (/\.neon\.tech/i.test(url)) {
      const { neon } = await import('@neondatabase/serverless');
      const { drizzle } = await import('drizzle-orm/neon-http');
      this.db = drizzle(neon(url));
    } else {
      const { default: pg } = await import('pg');
      const { drizzle } = await import('drizzle-orm/node-postgres');
      const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
      // Render'ın iç adresleri (dpg-xxx) SSL istemez; dış adresler ister.
      const internal = /@dpg-[^.@/]+(:\d+)?\//.test(url);
      this.db = drizzle(new pg.Pool({ connectionString: url, max: 5, ssl: local || internal ? false : { rejectUnauthorized: false } }));
    }
    await this.db.execute(sql`CREATE TABLE IF NOT EXISTS rooms (
      room_id text PRIMARY KEY, password_hash text, owner_key_hash text NOT NULL, created_at timestamp NOT NULL DEFAULT now())`);
    await this.db.execute(sql`CREATE TABLE IF NOT EXISTS chat_messages (
      id serial PRIMARY KEY, room_id text NOT NULL, user_id text NOT NULL, user_name text NOT NULL, user_avatar text,
      content text NOT NULL, message_type text NOT NULL DEFAULT 'text', media_url text,
      created_at timestamp NOT NULL DEFAULT now(), edited_at timestamp)`);
    await this.db.execute(sql`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS edited_at timestamp`);
    await this.db.execute(sql`CREATE INDEX IF NOT EXISTS chat_messages_room_idx ON chat_messages (room_id, id)`);
    await this.db.execute(sql`CREATE TABLE IF NOT EXISTS sounds (
      id text PRIMARY KEY, room_id text NOT NULL, name text NOT NULL, url text NOT NULL, uploaded_by text NOT NULL,
      size integer NOT NULL, mimetype text NOT NULL, uploaded_at timestamp NOT NULL DEFAULT now())`);
  }

  whenReady(): Promise<void> { return this.ready; }

  private async q() { await this.ready; return this.db; }

  async getRoom(roomId: string) {
    const [room] = await (await this.q()).select().from(rooms).where(eq(rooms.roomId, roomId));
    return room;
  }
  async createRoom(room: { roomId: string; passwordHash: string | null; ownerKeyHash: string }) {
    const db = await this.q();
    await db.insert(rooms).values(room).onConflictDoNothing();
    return (await this.getRoom(room.roomId))!;
  }
  async setRoomPassword(roomId: string, passwordHash: string | null) {
    await (await this.q()).update(rooms).set({ passwordHash }).where(eq(rooms.roomId, roomId));
  }

  async getChatMessagesByRoom(roomId: string, limit = 50) {
    const rows = await (await this.q()).select().from(chatMessages).where(eq(chatMessages.roomId, roomId)).orderBy(desc(chatMessages.id)).limit(limit);
    return rows.reverse();
  }
  async getChatMessage(id: number) {
    const [row] = await (await this.q()).select().from(chatMessages).where(eq(chatMessages.id, id));
    return row;
  }
  async createChatMessage(insert: InsertChatMessage) {
    const db = await this.q();
    const [message] = await db.insert(chatMessages).values(insert).returning();
    // Oda başına son 500 mesaj tutulur.
    const [cutoff] = await db.select({ id: chatMessages.id }).from(chatMessages)
      .where(eq(chatMessages.roomId, insert.roomId)).orderBy(desc(chatMessages.id)).offset(MAX_MESSAGES_PER_ROOM).limit(1);
    if (cutoff) await db.delete(chatMessages).where(and(eq(chatMessages.roomId, insert.roomId), lt(chatMessages.id, cutoff.id + 1)));
    return message;
  }
  async editChatMessage(id: number, content: string) {
    const [row] = await (await this.q()).update(chatMessages).set({ content, editedAt: new Date() }).where(eq(chatMessages.id, id)).returning();
    return row;
  }
  async deleteChatMessage(id: number) {
    await (await this.q()).delete(chatMessages).where(eq(chatMessages.id, id));
  }

  async getSounds(roomId: string) {
    return (await this.q()).select().from(sounds).where(eq(sounds.roomId, roomId)).orderBy(asc(sounds.uploadedAt));
  }
  async addSound(sound: Omit<Sound, 'uploadedAt'>) {
    const [row] = await (await this.q()).insert(sounds).values(sound).returning();
    return row;
  }
  async deleteSound(roomId: string, id: string) {
    const [row] = await (await this.q()).delete(sounds).where(and(eq(sounds.roomId, roomId), eq(sounds.id, id))).returning();
    return row;
  }
}

// Veritabanına bağlanılamazsa site çökmesin: bellekte tutmaya geçilir ve günlüğe yazılır.
function resilient(db: DbStorage): IStorage {
  let active: IStorage = db;
  db.whenReady().catch(error => {
    console.error('Veritabanına bağlanılamadı, veriler bellekte tutulacak:', error);
    active = new MemStorage();
  });
  return new Proxy({} as IStorage, {
    get: (_target, key: keyof IStorage) => async (...args: any[]) => {
      await db.whenReady().catch(() => {});
      return (active[key] as (...a: any[]) => any)(...args);
    },
  });
}

export const storage: IStorage = process.env.DATABASE_URL ? resilient(new DbStorage(process.env.DATABASE_URL)) : new MemStorage();
