import { getApiBaseOrigin, getAuthToken } from './api';
import type { AnnouncementRecord, AppSettings, MessageReaction, MessageRecord, StudentStatus } from '../types';

export type WsEvent =
  | { type: 'auth:ok'; userId: string; role: 'admin' | 'student'; onlineUserIds: string[] }
  | { type: 'presence:update'; userId: string; online: boolean; lastSeenAt?: number }
  | { type: 'typing:update'; conversationId: string; userId: string; userName: string; typing: boolean }
  | { type: 'message:new'; message: MessageRecord }
  | { type: 'message:updated'; messageId: string; conversationId: string; content: string; editedAt: number }
  | { type: 'message:reacted'; messageId: string; conversationId: string; reactions: MessageReaction[] }
  | { type: 'message:pinned'; messageId: string; conversationId: string; isPinned: boolean }
  | { type: 'message:deleted'; messageId: string; conversationId: string }
  | { type: 'messages:read'; conversationId: string; readerId: string; readAt: number; messageIds: string[] }
  | { type: 'announcement:new'; announcement: AnnouncementRecord }
  | { type: 'announcement:updated'; announcement: AnnouncementRecord }
  | { type: 'announcement:deleted'; announcementId: string }
  | { type: 'settings:updated'; settings: AppSettings }
  | { type: 'account:status'; status: string; code?: string; message: string }
  | { type: 'account:permissions'; status?: StudentStatus; canMessage: boolean; inClassGroup?: boolean; message: string }
  | { type: 'student:profile_updated'; studentId: string; avatarUrl: string | null; bio: string };

type WsListener = (event: WsEvent) => void;

class RealtimeClient {
  private ws: WebSocket | null = null;
  private listeners = new Set<WsListener>();
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private shouldConnect = false;
  private connected = false;
  private openedOnce = false;
  private failedAttempts = 0;
  private retryMs = 1000;

  isConnected(): boolean {
    return this.connected && this.ws?.readyState === WebSocket.OPEN;
  }

  connect(): void {
    this.shouldConnect = true;
    this.openSocket();
  }

  disconnect(): void {
    this.shouldConnect = false;
    this.connected = false;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      this.ws.close(1000, 'LOGOUT');
      this.ws = null;
    }
  }

  subscribe(listener: WsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  sendTyping(peerId: string, conversationId: string, typing: boolean): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(
      JSON.stringify({
        type: typing ? 'typing:start' : 'typing:stop',
        peerId,
        conversationId,
      })
    );
  }

  private openSocket(): void {
    if (!this.shouldConnect) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const apiBase = getApiBaseOrigin();
    let url: string;
    if (apiBase) {
      const parsed = new URL(apiBase);
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      url = `${wsProto}//${parsed.host}/ws`;
    } else {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      url = `${protocol}//${window.location.host}/ws`;
    }
    const token = getAuthToken();
    const socket = new WebSocket(url);
    this.ws = socket;

    socket.onopen = () => {
      this.connected = true;
      this.openedOnce = true;
      this.failedAttempts = 0;
      this.retryMs = 1000;
      if (token) {
        socket.send(JSON.stringify({ type: 'auth', token }));
      }
      if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'ping' }));
        }
      }, 25_000);
    };

    socket.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(String(evt.data)) as WsEvent;
        for (const listener of this.listeners) {
          listener(parsed);
        }
      } catch {
        // Ignore malformed frames
      }
    };

    socket.onclose = (evt) => {
      this.connected = false;
      if (this.pingTimer !== null) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      this.ws = null;

      if (evt.code === 4003 || !this.shouldConnect) return;

      this.failedAttempts += 1;
      if (!this.openedOnce && !apiBase && this.failedAttempts >= 2) {
        // Serverless hosts (e.g., Vercel) do not support WS upgrades; polling fallback handles updates
        return;
      }

      const delay = Math.min(this.retryMs, 15_000);
      this.retryMs = Math.min(this.retryMs * 1.6, 15_000);
      this.reconnectTimer = window.setTimeout(() => {
        this.openSocket();
      }, delay);
    };
  }
}

export const realtimeClient = new RealtimeClient();
