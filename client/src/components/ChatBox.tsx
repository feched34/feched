import React, { useRef, useState, useEffect, useCallback, useMemo, memo } from 'react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { FaSmile, FaPaperPlane } from 'react-icons/fa';
import { MessageCircle, ImagePlus, Pencil, Trash2, Bell, BellOff, BellRing, Loader2 } from 'lucide-react';
import { useChatSync, type ChatMessage } from '@/hooks/use-chat-sync';
import { mentions, notificationsBlocked, notifyMessage, savedNotifyLevel, setNotifyLevel, type NotifyLevel } from '@/lib/notify';

interface User {
  id: string;
  name: string;
  avatar: string;
}

interface ChatBoxProps {
  currentUser: User;
  users: User[];
  roomId: string;
  isOwner?: boolean;
}

const emojiList = ['🔥', '😂', '😎', '😍', '👍', '🥳', '😭', '😡', '🎉', '❤️', '😊', '🤔', '👏', '💯', '🚀'] as const;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const NOTIFY_NEXT: Record<NotifyLevel, NotifyLevel> = { mentions: 'all', all: 'off', off: 'mentions' };
const NOTIFY_LABEL: Record<NotifyLevel, string> = {
  mentions: 'Bildirim: yalnızca senden bahsedilince',
  all: 'Bildirim: tüm mesajlar',
  off: 'Bildirim kapalı',
};

// Saat sunucuda değil, kişinin kendi saat diliminde gösterilir.
function formatTime(createdAt: string): string {
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function errorText(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : '';
  const json = message.match(/^\d+:\s*(\{.*\})$/s)?.[1];
  if (json) {
    try { return JSON.parse(json).message || fallback; } catch {}
  }
  return fallback;
}

// @isim geçen yerleri vurgular.
function MessageText({ content, names }: { content: string; names: string[] }) {
  const parts = useMemo(() => {
    if (!content.includes('@')) return [content];
    const known = [...names, 'herkes', 'everyone'].sort((a, b) => b.length - a.length);
    const result: Array<string | { mention: string }> = [];
    let rest = content;
    while (rest) {
      const at = rest.indexOf('@');
      if (at < 0) { result.push(rest); break; }
      const before = at === 0 ? '' : rest[at - 1];
      const name = known.find(n => rest.slice(at + 1, at + 1 + n.length).toLowerCase() === n.toLowerCase());
      if (name && (at === 0 || /\s/.test(before))) {
        if (at > 0) result.push(rest.slice(0, at));
        result.push({ mention: rest.slice(at, at + 1 + name.length) });
        rest = rest.slice(at + 1 + name.length);
      } else {
        result.push(rest.slice(0, at + 1));
        rest = rest.slice(at + 1);
      }
    }
    return result;
  }, [content, names]);

  return (
    <>
      {parts.map((part, i) => typeof part === 'string'
        ? <React.Fragment key={i}>{part}</React.Fragment>
        : <span key={i} className="px-0.5 rounded bg-[#2ec8fa22] text-[#2ec8fa] font-medium">{part.mention}</span>)}
    </>
  );
}

const ChatBox: React.FC<ChatBoxProps> = memo(({ currentUser, users, roomId, isOwner = false }) => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [showEmojis, setShowEmojis] = useState(false);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [sendError, setSendError] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [notifyLevel, setLevel] = useState<NotifyLevel>(savedNotifyLevel);
  const [mentionIndex, setMentionIndex] = useState(0);
  const sendingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stickToBottomRef = useRef(true);

  const names = useMemo(() => Array.from(new Set(users.map(u => u.name))), [users]);

  const { sendMessage: sendText, sendImage, editMessage, deleteMessage } = useChatSync({
    roomId,
    userId: currentUser.id,
    userName: currentUser.name,
    onMessageReceived: (message, live) => {
      setMessages(prev => (prev.some(m => m.id === message.id) ? prev : [...prev, message]));
      if (live && message.user.id !== currentUser.id) {
        notifyMessage({
          from: message.user.name,
          body: message.type === 'image' ? 'Bir resim gönderdi' : message.content,
          mentioned: mentions(message.content, currentUser.name),
          room: roomId,
        });
      }
    },
    onHistoryReceived: (history) => setMessages(history),
    onMessageEdited: (message) => setMessages(prev => prev.map(m => (m.id === message.id ? message : m))),
    onMessageDeleted: (id) => setMessages(prev => prev.filter(m => m.id !== id)),
  });

  // Yazılan son sözcük @ ile başlıyorsa kişi önerileri gösterilir.
  const mentionQuery = input.match(/(?:^|\s)@([^\s@]*)$/)?.[1];
  const mentionOptions = useMemo(() => {
    if (mentionQuery === undefined) return [];
    const query = mentionQuery.toLowerCase();
    return [...names.filter(n => n !== currentUser.name), 'herkes'].filter(n => n.toLowerCase().startsWith(query)).slice(0, 6);
  }, [mentionQuery, names, currentUser.name]);

  useEffect(() => setMentionIndex(0), [mentionQuery]);

  const insertMention = useCallback((name: string) => {
    setInput(prev => prev.replace(/@([^\s@]*)$/, `@${name} `));
    inputRef.current?.focus();
  }, []);

  const sendMessage = useCallback(async () => {
    if (!input.trim() || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setSendError('');
    stickToBottomRef.current = true;
    try {
      await sendText(input);
      setInput('');
      setShowEmojis(false);
    } catch (error) {
      setSendError(errorText(error, 'Mesaj gönderilemedi. Yazdığın mesaj duruyor, tekrar deneyebilirsin.'));
    } finally {
      sendingRef.current = false;
      setSending(false);
      inputRef.current?.focus();
    }
  }, [input, sendText]);

  const uploadImage = useCallback(async (file: File) => {
    if (!file.type.startsWith('image/')) return;
    if (file.size > MAX_IMAGE_BYTES) {
      setSendError('Resim en fazla 8 MB olabilir.');
      return;
    }
    setUploading(true);
    setSendError('');
    stickToBottomRef.current = true;
    try {
      await sendImage(file);
    } catch (error) {
      setSendError(errorText(error, 'Resim gönderilemedi.'));
    } finally {
      setUploading(false);
    }
  }, [sendImage]);

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    const file = Array.from(e.clipboardData.files).find(f => f.type.startsWith('image/'));
    if (file) {
      e.preventDefault();
      void uploadImage(file);
    }
  }, [uploadImage]);

  const saveEdit = useCallback(async () => {
    if (!editing) return;
    const text = editing.text.trim();
    const original = messages.find(m => m.id === editing.id);
    if (!text || text === original?.content) { setEditing(null); return; }
    try {
      await editMessage(editing.id, text);
      setEditing(null);
    } catch (error) {
      setSendError(errorText(error, 'Mesaj düzenlenemedi.'));
    }
  }, [editing, messages, editMessage]);

  const removeMessage = useCallback(async (message: ChatMessage) => {
    if (!window.confirm('Bu mesaj herkes için silinsin mi?')) return;
    try {
      await deleteMessage(message.id);
    } catch (error) {
      setSendError(errorText(error, 'Mesaj silinemedi.'));
    }
  }, [deleteMessage]);

  const cycleNotify = useCallback(async () => {
    setLevel(await setNotifyLevel(NOTIFY_NEXT[notifyLevel]));
  }, [notifyLevel]);

  const addEmoji = useCallback((emoji: string) => {
    setInput(prev => prev + emoji);
    setShowEmojis(false);
    inputRef.current?.focus();
  }, []);

  const groupedMessages = useMemo(() => {
    const groups: { user: ChatMessage['user']; messages: ChatMessage[] }[] = [];
    messages.forEach((msg, i) => {
      if (i === 0 || messages[i - 1].user.id !== msg.user.id) {
        groups.push({ user: msg.user, messages: [msg] });
      } else {
        groups[groups.length - 1].messages.push(msg);
      }
    });
    return groups;
  }, [messages]);

  const handleSubmit = useCallback((e: React.FormEvent) => {
    e.preventDefault();
    if (mentionOptions.length > 0) {
      insertMention(mentionOptions[mentionIndex] ?? mentionOptions[0]);
      return;
    }
    void sendMessage();
  }, [sendMessage, mentionOptions, mentionIndex, insertMention]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (mentionOptions.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIndex(i => (i + 1) % mentionOptions.length); }
      if (e.key === 'ArrowUp') { e.preventDefault(); setMentionIndex(i => (i - 1 + mentionOptions.length) % mentionOptions.length); }
      if (e.key === 'Tab') { e.preventDefault(); insertMention(mentionOptions[mentionIndex]); }
      return;
    }
    // Yukarı ok: son kendi mesajını düzenle.
    if (e.key === 'ArrowUp' && !input) {
      const last = [...messages].reverse().find(m => m.user.id === currentUser.id && m.type === 'text');
      if (last) { e.preventDefault(); setEditing({ id: last.id, text: last.content }); }
    }
  }, [mentionOptions, mentionIndex, insertMention, input, messages, currentUser.id]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (el) stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  useEffect(() => {
    if (scrollRef.current && stickToBottomRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const NotifyIcon = notifyLevel === 'off' ? BellOff : notifyLevel === 'all' ? BellRing : Bell;
  const blocked = notifyLevel !== 'off' && notificationsBlocked();

  return (
    <section className="gc-panel flex flex-col h-full min-h-0 p-3 sm:p-4" aria-label="Sohbet">
      <div className="flex items-center justify-between mb-3 flex-shrink-0">
        <h3 className="gc-panel-title">
          <MessageCircle size={15} aria-hidden="true" />
          <span>Genel Sohbet</span>
        </h3>
        <button
          type="button"
          onClick={cycleNotify}
          title={blocked ? 'Tarayıcı bildirimleri engellemiş. Adres çubuğundaki kilitten izin ver.' : NOTIFY_LABEL[notifyLevel]}
          aria-label={NOTIFY_LABEL[notifyLevel]}
          className={`p-1.5 rounded-lg hover:bg-white/5 ${blocked ? 'text-red-300' : notifyLevel === 'off' ? 'text-[#9aa7d0]' : 'text-[#2ec8fa]'}`}
        >
          <NotifyIcon size={15} />
        </button>
      </div>

      <div
        className="flex-1 min-h-0 pr-1 mb-3 overflow-y-auto overflow-x-hidden scrollbar-thin chat-container-wrap"
        ref={scrollRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
      >
        {groupedMessages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center gap-2 py-8">
            <MessageCircle size={30} className="text-[#2ec8fa] opacity-40" aria-hidden="true" />
            <p className="text-sm text-[#9aa7d0]">Henüz mesaj yok. İlk mesajı sen yaz.</p>
          </div>
        ) : (
          <div className="flex flex-col gap-3 break-words">
            {groupedMessages.map((group) => {
              const isOwn = group.user.id === currentUser.id;
              return (
                <div key={group.messages[0].id} className="flex items-start gap-2.5">
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center font-semibold text-sm flex-shrink-0 mt-0.5 ${isOwn ? 'bg-[#2ec8fa] text-[#07101c]' : 'bg-[#262c47] text-[#e8ecff]'}`} aria-hidden="true">
                    {group.user.name.charAt(0).toUpperCase()}
                  </div>
                  <div className="flex-1 flex flex-col gap-1 min-w-0">
                    <div className="flex items-baseline gap-2">
                      <span className={`font-semibold text-sm break-words ${isOwn ? 'text-[#2ec8fa]' : 'text-[#eac073]'}`}>{group.user.name}</span>
                      <span className="text-[11px] text-[#9aa7d0]">{formatTime(group.messages[0].createdAt)}</span>
                    </div>
                    {group.messages.map((msg) => {
                      const canEdit = isOwn && msg.type === 'text';
                      const canDelete = isOwn || isOwner;
                      const mentioned = !isOwn && mentions(msg.content, currentUser.name);
                      if (editing?.id === msg.id) {
                        return (
                          <form key={msg.id} onSubmit={(e) => { e.preventDefault(); void saveEdit(); }} className="flex flex-col gap-1">
                            <Input
                              autoFocus
                              value={editing.text}
                              maxLength={4000}
                              onChange={(e) => setEditing({ id: msg.id, text: e.target.value })}
                              onKeyDown={(e) => { if (e.key === 'Escape') setEditing(null); }}
                              className="bg-[#0b0e1a] text-[#e8ecff] border-[#2ec8fa66] h-8 text-sm"
                              aria-label="Mesajı düzenle"
                            />
                            <span className="text-[10px] text-[#9aa7d0]">Enter kaydet · Esc vazgeç</span>
                          </form>
                        );
                      }
                      return (
                        <div
                          key={msg.id}
                          className={`group relative -mx-1 px-1 rounded-md hover:bg-white/[0.03] ${mentioned ? 'bg-[#eac07312] border-l-2 border-[#eac073] pl-1.5' : ''}`}
                        >
                          {msg.type === 'image' && msg.mediaUrl ? (
                            <a href={msg.mediaUrl} target="_blank" rel="noopener noreferrer" className="block w-fit">
                              <img
                                src={msg.mediaUrl}
                                alt={`${group.user.name} bir resim gönderdi`}
                                loading="lazy"
                                className="max-h-64 max-w-full rounded-lg border border-[#262c47] mt-0.5"
                                onLoad={() => {
                                  if (stickToBottomRef.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
                                }}
                              />
                            </a>
                          ) : (
                            <p className="text-sm text-[#e8ecff] leading-relaxed chat-text-wrap whitespace-pre-wrap pr-12">
                              <MessageText content={msg.content} names={names} />
                              {msg.editedAt && <span className="text-[10px] text-[#9aa7d0] ml-1">(düzenlendi)</span>}
                            </p>
                          )}
                          {(canEdit || canDelete) && (
                            <div className="absolute right-0 top-0 hidden group-hover:flex group-focus-within:flex gap-0.5 bg-[#12162a] border border-[#262c47] rounded-md">
                              {canEdit && (
                                <button type="button" onClick={() => setEditing({ id: msg.id, text: msg.content })} aria-label="Mesajı düzenle" title="Düzenle" className="p-1 text-[#9aa7d0] hover:text-[#2ec8fa]">
                                  <Pencil size={12} />
                                </button>
                              )}
                              {canDelete && (
                                <button type="button" onClick={() => void removeMessage(msg)} aria-label="Mesajı sil" title="Sil" className="p-1 text-[#9aa7d0] hover:text-red-300">
                                  <Trash2 size={12} />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <form className="relative flex flex-col gap-1.5 flex-shrink-0" onSubmit={handleSubmit}>
        {mentionOptions.length > 0 && (
          <div className="absolute bottom-full left-10 mb-1 w-56 bg-[#12162a] border border-[#262c47] rounded-xl shadow-2xl p-1 z-20" role="listbox" aria-label="Kişi öner">
            {mentionOptions.map((name, i) => (
              <button
                key={name}
                type="button"
                role="option"
                aria-selected={i === mentionIndex}
                onMouseDown={(e) => { e.preventDefault(); insertMention(name); }}
                className={`w-full text-left px-2.5 py-1.5 rounded-lg text-sm ${i === mentionIndex ? 'bg-[#2ec8fa15] text-[#2ec8fa]' : 'text-[#e8ecff] hover:bg-white/5'}`}
              >
                @{name}
              </button>
            ))}
          </div>
        )}

        {showEmojis && (
          <div className="w-full bg-[#0b0e1a] border border-[#262c47] rounded-xl p-2 flex flex-row flex-wrap gap-1">
            {emojiList.map(e => (
              <button
                key={e}
                type="button"
                className="text-xl p-1.5 hover:scale-110 transition-transform rounded-lg hover:bg-white/5"
                onClick={() => addEmoji(e)}
                aria-label={`${e} ekle`}
              >
                {e}
              </button>
            ))}
          </div>
        )}

        <div className="flex items-center gap-1.5 w-full">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setShowEmojis(v => !v)}
            aria-label="Emoji seç"
            aria-expanded={showEmojis}
            className="text-[#eac073] hover:bg-[#eac07322] hover:text-[#eac073] flex-shrink-0"
          >
            <FaSmile size={20} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
            aria-label="Resim gönder"
            title="Resim gönder (yapıştırarak da olur)"
            className="text-[#9aa7d0] hover:bg-white/5 hover:text-[#2ec8fa] flex-shrink-0"
          >
            {uploading ? <Loader2 size={18} className="animate-spin" /> : <ImagePlus size={18} />}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void uploadImage(file);
            }}
          />

          <Input
            ref={inputRef}
            className="flex-1 bg-[#0b0e1a] text-[#e8ecff] border-[#262c47] placeholder:text-[#7f8cb5] focus-visible:ring-1 focus-visible:ring-[#2ec8fa] focus-visible:ring-offset-0"
            placeholder="Mesaj yaz... (@ ile birini an)"
            aria-label="Mesaj yaz"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            maxLength={4000}
          />

          <Button
            type="submit"
            disabled={!input.trim() || sending}
            aria-label="Gönder"
            className="bg-[#2ec8fa] hover:bg-[#5ad4fb] text-[#07101c] px-3 flex-shrink-0"
          >
            <FaPaperPlane size={15} />
          </Button>
        </div>
        {sendError && <p role="alert" className="text-sm text-red-300">{sendError}</p>}
      </form>
    </section>
  );
});

ChatBox.displayName = 'ChatBox';

export default ChatBox;
