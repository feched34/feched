import { useCallback, useEffect, useRef } from 'react';
import { apiRequest } from '@/lib/queryClient';
import { getWebSocketUrl } from '@/lib/server-url';

export interface ChatMessage {
  id: string;
  user: {
    id: string;
    name: string;
    avatar: string;
  };
  content: string;
  createdAt: string;
  editedAt?: string | null;
  type: 'text' | 'image';
  mediaUrl?: string;
}

interface UseChatSyncOptions {
  roomId: string;
  userId: string;
  userName: string;
  onMessageReceived: (message: ChatMessage, live: boolean) => void;
  onHistoryReceived?: (messages: ChatMessage[]) => void;
  onMessageEdited?: (message: ChatMessage) => void;
  onMessageDeleted?: (id: string) => void;
}

export function useChatSync({
  roomId,
  userId,
  userName,
  onMessageReceived,
  onHistoryReceived,
  onMessageEdited,
  onMessageDeleted,
}: UseChatSyncOptions) {
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryCountRef = useRef<number>(0);
  const isUnmountedRef = useRef<boolean>(false);
  const maxRetries = 8;

  // Callback ref'leri — bağımlılık array'ini temiz tutar
  const handlers = useRef({ onMessageReceived, onHistoryReceived, onMessageEdited, onMessageDeleted });
  useEffect(() => {
    handlers.current = { onMessageReceived, onHistoryReceived, onMessageEdited, onMessageDeleted };
  }, [onMessageReceived, onHistoryReceived, onMessageEdited, onMessageDeleted]);

  const connect = useCallback(() => {
    if (isUnmountedRef.current) return;

    // Eski bağlantıyı temiz kapat
    if (wsRef.current) {
      wsRef.current.onclose = null; // reconnect loop'u engelle
      wsRef.current.close();
      wsRef.current = null;
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(getWebSocketUrl(roomId, userId));
    } catch (err) {
      console.error('💬 Cannot create WebSocket:', err);
      return;
    }

    wsRef.current = ws;

    ws.onopen = () => {
      retryCountRef.current = 0;
      // join_room mesajı gönder — history ve state'i al
      ws.send(JSON.stringify({ type: 'join_room', roomId, userId, userName }));
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        const h = handlers.current;
        if (data.type === 'chat_message') h.onMessageReceived(data.message as ChatMessage, true);
        if (data.type === 'chat_history') h.onHistoryReceived?.(data.messages as ChatMessage[]);
        if (data.type === 'chat_message_edited') h.onMessageEdited?.(data.message as ChatMessage);
        if (data.type === 'chat_message_deleted') h.onMessageDeleted?.(String(data.id));
        // pong / diğer mesajları yoksay
      } catch (err) {
        console.error('💬 WS message parse error:', err);
      }
    };

    ws.onerror = (err) => {
      console.error('💬 Chat WS error:', err);
    };

    ws.onclose = () => {
      if (isUnmountedRef.current) return;
      if (retryCountRef.current < maxRetries) {
        retryCountRef.current++;
        const delay = Math.min(1000 * Math.pow(2, retryCountRef.current - 1), 15000);
        reconnectTimerRef.current = setTimeout(connect, delay);
      }
    };
  }, [roomId, userId, userName]);

  const base = `/api/chat/${encodeURIComponent(roomId)}`;

  const sendMessage = useCallback(async (content: string) => {
    const response = await apiRequest('POST', `${base}/messages`, { content });
    const result = await response.json();
    // Bağlantısı kopmuş gönderen de onaylanan mesajını görür.
    if (result.chatMessage) handlers.current.onMessageReceived(result.chatMessage, false);
  }, [base]);

  const sendImage = useCallback(async (file: File) => {
    const form = new FormData();
    form.append('image', file);
    const response = await apiRequest('POST', `${base}/image`, form);
    const result = await response.json();
    if (result.chatMessage) handlers.current.onMessageReceived(result.chatMessage, false);
  }, [base]);

  const editMessage = useCallback(async (id: string, content: string) => {
    await apiRequest('PATCH', `${base}/messages/${encodeURIComponent(id)}`, { content });
  }, [base]);

  const deleteMessage = useCallback(async (id: string) => {
    await apiRequest('DELETE', `${base}/messages/${encodeURIComponent(id)}`);
    handlers.current.onMessageDeleted?.(id);
  }, [base]);

  useEffect(() => {
    isUnmountedRef.current = false;
    connect();

    return () => {
      isUnmountedRef.current = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [connect]);

  return { sendMessage, sendImage, editMessage, deleteMessage };
}
