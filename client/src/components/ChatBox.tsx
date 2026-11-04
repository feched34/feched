import React, { useRef, useState, useEffect, useCallback, useMemo, memo } from 'react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { FaSmile, FaPaperPlane } from 'react-icons/fa';
import { MessageCircle } from 'lucide-react';
import { useChatSync } from '@/hooks/use-chat-sync';

// Basit kullanıcı ve mesaj tipi
interface User {
  id: string;
  name: string;
  avatar: string;
}

interface Message {
  id: string;
  user: User;
  content: string;
  createdAt: string;
  type: 'text';
}

interface ChatBoxProps {
  currentUser: User;
  users: User[];
  roomId: string;
}

// Emoji listesini sabit olarak tanımla
const emojiList = ['🔥', '😂', '😎', '😍', '👍', '🥳', '😭', '😡', '🎉', '❤️', '😊', '🤔', '👏', '💯', '🚀'] as const;

// Saat sunucuda değil, kişinin kendi saat diliminde gösterilir.
function formatTime(createdAt: string): string {
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const ChatBox: React.FC<ChatBoxProps> = memo(({ currentUser, roomId }) => {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [showEmojis, setShowEmojis] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const sendingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const stickToBottomRef = useRef(true);

  // WebSocket ile sohbet senkronizasyonu
  const { sendMessage: sendWebSocketMessage } = useChatSync({
    roomId,
    userId: currentUser.id,
    userName: currentUser.name,
    onMessageReceived: (message: Message) => {
      setMessages(prev => {
        // Duplike mesaj kontrolü
        if (prev.some(m => m.id === message.id)) return prev;
        return [...prev, message];
      });
    },
    onHistoryReceived: (historyMessages: Message[]) => {
      setMessages(historyMessages);
    }
  });

  // Mesaj gönder
  const sendMessage = useCallback(async () => {
    if (!input.trim() || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setSendError('');
    stickToBottomRef.current = true;
    try {
      await sendWebSocketMessage(input);
      setInput('');
      setShowEmojis(false);
    } catch {
      setSendError('Mesaj gönderilemedi. Yazdığın mesaj duruyor, tekrar deneyebilirsin.');
    } finally {
      sendingRef.current = false;
      setSending(false);
      inputRef.current?.focus();
    }
  }, [input, sendWebSocketMessage]);

  // Emoji ekle - useCallback ile optimize et
  const addEmoji = useCallback((emoji: string) => {
    setInput(prev => prev + emoji);
    setShowEmojis(false);
    inputRef.current?.focus();
  }, []);

  // Mesajları kullanıcıya göre grupla - useMemo ile optimize et
  const groupedMessages = useMemo(() => {
    const groups: { user: User; messages: Message[] }[] = [];
    messages.forEach((msg, i) => {
      if (i === 0 || messages[i - 1].user.id !== msg.user.id) {
        groups.push({ user: msg.user, messages: [msg] });
      } else {
        groups[groups.length - 1].messages.push(msg);
      }
    });
    return groups;
  }, [messages]);

  // Form submit handler - useCallback ile optimize et
  const handleSubmit = useCallback((e: React.FormEvent) => {
    e.preventDefault();
    sendMessage();
  }, [sendMessage]);

  // Input change handler - useCallback ile optimize et
  const handleInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setInput(e.target.value);
  }, []);

  // Emoji toggle handler - useCallback ile optimize et
  const toggleEmojis = useCallback(() => {
    setShowEmojis(v => !v);
  }, []);

  // Eski mesajları okurken yeni mesaj gelince aşağı atlamasın
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (el) stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  useEffect(() => {
    if (scrollRef.current && stickToBottomRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  return (
    <section className="gc-panel flex flex-col h-full min-h-0 p-3 sm:p-4" aria-label="Sohbet">
      {/* Header */}
      <h3 className="gc-panel-title mb-3 flex-shrink-0">
        <MessageCircle size={15} aria-hidden="true" />
        <span>Genel Sohbet</span>
      </h3>

      {/* Mesajlar - Flex-1 ile kalan alanı kapla */}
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
                    {group.messages.map((msg) => (
                      <p key={msg.id} className="text-sm text-[#e8ecff] leading-relaxed chat-text-wrap whitespace-pre-wrap">{msg.content}</p>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Mesaj yazma alanı - Alt kısımda, flex-shrink-0 ile sabit */}
      <form className="flex flex-col gap-1.5 flex-shrink-0" onSubmit={handleSubmit}>
        {/* Emoji kutusu */}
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

        <div className="flex items-center gap-2 w-full">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={toggleEmojis}
            aria-label="Emoji seç"
            aria-expanded={showEmojis}
            className="text-[#eac073] hover:bg-[#eac07322] hover:text-[#eac073] flex-shrink-0"
          >
            <FaSmile size={20} />
          </Button>

          <Input
            ref={inputRef}
            className="flex-1 bg-[#0b0e1a] text-[#e8ecff] border-[#262c47] placeholder:text-[#7f8cb5] focus-visible:ring-1 focus-visible:ring-[#2ec8fa] focus-visible:ring-offset-0"
            placeholder="Mesaj yaz..."
            aria-label="Mesaj yaz"
            value={input}
            onChange={handleInputChange}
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

ChatBox.displayName = "ChatBox";

export default ChatBox;
