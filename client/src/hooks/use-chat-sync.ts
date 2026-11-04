import { useCallback, useEffect, useRef } from 'react';
import { apiRequest } from '@/lib/queryClient';
import { getWebSocketUrl } from '@/lib/server-url';

interface ChatMessage {
  id: string;
  user: {
    id: string;
    name: string;
    avatar: string;
  };
  content: string;
  createdAt: string;
  type: 'text';
}

interface UseChatSyncOptions {
  roomId: string;
  userId: string;
  userName: string;
  onMessageReceived: (message: ChatMessage) => void;
  onHistoryReceived?: (messages: ChatMessage[]) => void;
}


export function useChatSync({
  roomId,
  userId,
  userName,
  onMessageReceived,
  onHistoryReceived,
}: UseChatSyncOptions) {
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryCountRef = useRef<number>(0);
  const isUnmountedRef = useRef<boolean>(false);
  const maxRetries = 8;

  // Callback ref'leri — bağımlılık array'ini temiz tutar
  const onMessageRef = useRef(onMessageReceived);
  const onHistoryRef = useRef(onHistoryReceived);
  useEffect(() => { onMessageRef.current = onMessageReceived; }, [onMessageReceived]);
  useEffect(() => { onHistoryRef.current = onHistoryReceived; }, [onHistoryReceived]);

  const connect = useCallback(() => {
    if (isUnmountedRef.current) return;

    // Eski bağlantıyı temiz kapat
    if (wsRef.current) {
      wsRef.current.onclose = null; // reconnect loop'u engelle
      wsRef.current.close();
      wsRef.current = null;
    }

    const wsUrl = getWebSocketUrl(roomId, userId);

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      console.error('💬 Cannot create WebSocket:', err);
      return;
    }

    wsRef.current = ws;

    ws.onopen = () => {
      console.log('💬 Chat WS connected');
      retryCountRef.current = 0;
      // join_room mesajı gönder — history ve state'i al
      ws.send(JSON.stringify({
        type: 'join_room',
        roomId,
        userId,
        userName,
      }));
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);

        if (data.type === 'chat_message') {
          onMessageRef.current(data.message as ChatMessage);
        }

        if (data.type === 'chat_history' && onHistoryRef.current) {
          console.log('💬 Received chat history:', data.messages?.length, 'messages');
          onHistoryRef.current(data.messages as ChatMessage[]);
        }
        // pong / diğer mesajları yoksay
      } catch (err) {
        console.error('💬 WS message parse error:', err);
      }
    };

    ws.onerror = (err) => {
      console.error('💬 Chat WS error:', err);
    };

    ws.onclose = (event) => {
      if (isUnmountedRef.current) return;
      console.warn('💬 Chat WS closed:', event.code, event.reason);

      if (retryCountRef.current < maxRetries) {
        retryCountRef.current++;
        const delay = Math.min(1000 * Math.pow(2, retryCountRef.current - 1), 15000);
        console.log(`💬 Retrying WS in ${delay}ms (attempt ${retryCountRef.current}/${maxRetries})`);
        reconnectTimerRef.current = setTimeout(connect, delay);
      }
    };
  }, [roomId, userId, userName]);

  const sendMessage = useCallback(async (content: string) => {
    const response = await apiRequest('POST', `/api/chat/${encodeURIComponent(roomId)}/messages`, {
      content,
    });
    const result = await response.json();
    // A disconnected sender still sees the acknowledged message.
    if (result.chatMessage) onMessageRef.current(result.chatMessage);
  }, [roomId]);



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

  return { sendMessage };
}
