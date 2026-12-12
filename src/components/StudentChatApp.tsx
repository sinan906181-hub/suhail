import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import {
  ArrowLeft,
  Bell,
  Check,
  CheckCheck,
  Copy,
  Edit2,
  FileText,
  LogOut,
  Megaphone,
  MessageSquarePlus,
  Paperclip,
  Pin,
  Reply,
  Search,
  Send,
  Settings,
  Smile,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, ApiError } from '../lib/api';
import { getUserChatPreferences, type UserChatPreferences } from '../lib/theme';
import { realtimeClient, type WsEvent } from '../lib/ws';
import type {
  AnnouncementRecord,
  AppSettings,
  AuthUser,
  ClassGroupSummary,
  ConversationSummary,
  MessageAttachment,
  MessageRecord,
  StudentPublic,
} from '../types';
import { Avatar, BrandLogo } from './Avatar';
import { MessageAttachmentView } from './MessageAttachmentView';
import { StudentSettingsModal } from './StudentSettingsModal';

const CLASS_GROUP_ID = 'class_group_main';

interface StudentChatAppProps {
  user: AuthUser;
  settings: AppSettings;
  onUserUpdated: (user: AuthUser) => void;
  onSettingsUpdated: (settings: AppSettings) => void;
  onForcedLogout: (message: string) => void;
  onLogout: () => void;
}

interface ToastItem {
  id: string;
  title: string;
  body: string;
  conversationId?: string;
}

const CLASSROOM_EMOJIS = [
  '😀', '😊', '😂', '🙌', '👍', '👏', '🎉', '✨',
  '📚', '✏️', '📝', '💡', '🔥', '💯', '🤝', '🙏',
  '❓', '✅', '❤️', '🥳', '🤓', '😎', '🌟', '🚀',
];

const QUICK_REACTIONS = ['👍', '❤️', '😂', '👏', '🎉', '🔥'];

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatListTime(ts: number | null): string {
  if (!ts) return '';
  const date = new Date(ts);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function formatLastSeen(ts: number | null): string {
  if (!ts) return 'Offline';
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return 'Last seen just now';
  if (diffMin < 60) return `Last seen ${diffMin}m ago`;
  const date = new Date(ts);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return `Last seen today at ${formatTime(ts)}`;
  }
  return `Last seen ${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
}

function formatDayLabel(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

export function StudentChatApp({
  user,
  settings,
  onUserUpdated,
  onSettingsUpdated,
  onForcedLogout,
  onLogout,
}: StudentChatAppProps) {
  const [classGroup, setClassGroup] = useState<ClassGroupSummary | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [announcements, setAnnouncements] = useState<AnnouncementRecord[]>([]);
  const [showAnnouncementsPanel, setShowAnnouncementsPanel] = useState(false);

  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [pinnedMessages, setPinnedMessages] = useState<MessageRecord[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingConversations, setLoadingConversations] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  // Classmate directory / search
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<StudentPublic[]>([]);
  const [showDirectory, setShowDirectory] = useState(false);
  const [searching, setSearching] = useState(false);

  // Composer & Message actions
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<MessageRecord | null>(null);
  const [editingMsg, setEditingMsg] = useState<MessageRecord | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [reactionPickerMsgId, setReactionPickerMsgId] = useState<string | null>(null);
  const [pendingAttachment, setPendingAttachment] = useState<MessageAttachment | null>(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Presence & typing
  const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(new Set());
  const [typingByConv, setTypingByConv] = useState<Record<string, string | null>>({});
  const typingTimeoutRef = useRef<number | null>(null);
  const lastTypingEmitRef = useRef<number>(0);

  // Modals & prefs
  const [settingsTab, setSettingsTab] = useState<'account' | 'chat' | 'appearance' | null>(null);
  const [chatPrefs, setChatPrefs] = useState<UserChatPreferences>(() => getUserChatPreferences());
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [emptyIllustrationFailed, setEmptyIllustrationFailed] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const activeConvIdRef = useRef<string | null>(null);
  activeConvIdRef.current = activeConvId;

  const pushToast = useCallback(
    (toast: Omit<ToastItem, 'id'>) => {
      if (!chatPrefs.notifications) return;
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-2), { ...toast, id }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 4500);
    },
    [chatPrefs.notifications]
  );

  const fetchSidebarData = useCallback(async () => {
    try {
      const [convRes, groupRes, annRes] = await Promise.all([
        apiFetch<{ conversations: ConversationSummary[] }>('/api/student/conversations'),
        apiFetch<{ classGroup: ClassGroupSummary | null }>('/api/student/class-group'),
        apiFetch<{ announcements: AnnouncementRecord[] }>('/api/student/announcements'),
      ]);
      setConversations(convRes.conversations);
      setClassGroup(groupRes.classGroup);
      setAnnouncements(annRes.announcements);
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'ACCOUNT_DISABLED' || err.status === 401)) {
        onForcedLogout(err.message);
      }
    } finally {
      setLoadingConversations(false);
    }
  }, [onForcedLogout]);

  const hasAuthedOnceRef = useRef(false);

  const refreshActiveConversationSilent = useCallback(async () => {
    const convId = activeConvIdRef.current;
    if (!convId) return;
    try {
      if (convId === CLASS_GROUP_ID) {
        const res = await apiFetch<{
          messages: MessageRecord[];
          pinnedMessages: MessageRecord[];
          hasMore: boolean;
        }>('/api/student/class-group/messages?limit=40');
        if (activeConvIdRef.current !== convId) return;
        setMessages((prev) => {
          const older = prev.filter((m) => !res.messages.some((n) => n.id === m.id) && m.createdAt < (res.messages[0]?.createdAt ?? Infinity));
          return [...older, ...res.messages];
        });
        setPinnedMessages(res.pinnedMessages);
        setHasMoreMessages((prev) => prev || res.hasMore);
      } else {
        const res = await apiFetch<{ messages: MessageRecord[]; hasMore: boolean }>(
          `/api/student/conversations/${convId}/messages?limit=40`
        );
        if (activeConvIdRef.current !== convId) return;
        setMessages((prev) => {
          const older = prev.filter((m) => !res.messages.some((n) => n.id === m.id) && m.createdAt < (res.messages[0]?.createdAt ?? Infinity));
          return [...older, ...res.messages];
        });
        setHasMoreMessages((prev) => prev || res.hasMore);
      }
    } catch {
      // Ignore silent background refresh errors
    }
  }, []);

  useEffect(() => {
    fetchSidebarData();
  }, [fetchSidebarData]);

  useEffect(() => {
    const handleSync = () => {
      if (document.visibilityState === 'hidden') return;
      fetchSidebarData();
      refreshActiveConversationSilent();
    };
    window.addEventListener('online', handleSync);
    document.addEventListener('visibilitychange', handleSync);

    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (!realtimeClient.isConnected()) {
        fetchSidebarData();
        refreshActiveConversationSilent();
      }
    }, 4500);

    return () => {
      window.removeEventListener('online', handleSync);
      document.removeEventListener('visibilitychange', handleSync);
      window.clearInterval(pollTimer);
    };
  }, [fetchSidebarData, refreshActiveConversationSilent]);

  // Search approved classmates
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed && !showDirectory) {
      setSearchResults([]);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiFetch<{ classmates: StudentPublic[] }>(
          `/api/student/classmates?q=${encodeURIComponent(trimmed)}`
        );
        if (!cancelled) {
          setSearchResults(res.classmates);
        }
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, showDirectory]);

  // Real-time WebSocket subscription
  useEffect(() => {
    realtimeClient.connect();
    const unsub = realtimeClient.subscribe((evt: WsEvent) => {
      if (evt.type === 'auth:ok') {
        setOnlineUserIds(new Set(evt.onlineUserIds));
        if (hasAuthedOnceRef.current) {
          fetchSidebarData();
          refreshActiveConversationSilent();
        } else {
          hasAuthedOnceRef.current = true;
        }
        return;
      }

      if (evt.type === 'presence:update') {
        setOnlineUserIds((prev) => {
          const next = new Set(prev);
          if (evt.online) next.add(evt.userId);
          else next.delete(evt.userId);
          return next;
        });
        setConversations((prev) =>
          prev.map((conv) =>
            conv.peer.id === evt.userId
              ? {
                  ...conv,
                  peer: {
                    ...conv.peer,
                    online: evt.online,
                    lastSeenAt: evt.lastSeenAt ?? conv.peer.lastSeenAt,
                  },
                }
              : conv
          )
        );
        setSearchResults((prev) =>
          prev.map((stu) => (stu.id === evt.userId ? { ...stu, online: evt.online } : stu))
        );
        return;
      }

      if (evt.type === 'typing:update') {
        if (evt.userId === user.id) return;
        setTypingByConv((prev) => ({
          ...prev,
          [evt.conversationId]: evt.typing ? evt.userName : null,
        }));
        return;
      }

      if (evt.type === 'settings:updated') {
        onSettingsUpdated(evt.settings);
        fetchSidebarData();
        return;
      }

      if (evt.type === 'account:status' && evt.status === 'disabled') {
        onForcedLogout(evt.message || 'Your account has been disabled.');
        return;
      }

      if (evt.type === 'account:permissions') {
        onUserUpdated({
          ...user,
          status: evt.status ?? user.status,
          canMessage: evt.canMessage,
          inClassGroup: evt.inClassGroup ?? user.inClassGroup,
        });
        if (evt.inClassGroup === false && activeConvIdRef.current === CLASS_GROUP_ID) {
          setActiveConvId(null);
        }
        fetchSidebarData();
        pushToast({
          title: 'Account Update',
          body: evt.message,
        });
        return;
      }

      if (evt.type === 'student:profile_updated') {
        setConversations((prev) =>
          prev.map((c) =>
            c.peer.id === evt.studentId
              ? { ...c, peer: { ...c.peer, avatarUrl: evt.avatarUrl, bio: evt.bio } }
              : c
          )
        );
        return;
      }

      if (evt.type === 'announcement:new') {
        setAnnouncements((prev) => [evt.announcement, ...prev.filter((a) => a.id !== evt.announcement.id)]);
        pushToast({
          title: `📢 ${evt.announcement.title}`,
          body: evt.announcement.content,
        });
        return;
      }

      if (evt.type === 'announcement:updated' || evt.type === 'announcement:deleted') {
        fetchSidebarData();
        return;
      }

      if (evt.type === 'messages:read') {
        if (activeConvIdRef.current === evt.conversationId) {
          const readSet = new Set(evt.messageIds);
          setMessages((prev) =>
            prev.map((m) =>
              readSet.has(m.id) ? { ...m, status: 'read', readAt: evt.readAt } : m
            )
          );
        }
        return;
      }

      if (evt.type === 'message:updated') {
        if (activeConvIdRef.current === evt.conversationId) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === evt.messageId ? { ...m, content: evt.content, editedAt: evt.editedAt } : m
            )
          );
        }
        fetchSidebarData();
        return;
      }

      if (evt.type === 'message:reacted') {
        if (activeConvIdRef.current === evt.conversationId) {
          setMessages((prev) =>
            prev.map((m) => (m.id === evt.messageId ? { ...m, reactions: evt.reactions } : m))
          );
        }
        return;
      }

      if (evt.type === 'message:pinned') {
        if (activeConvIdRef.current === evt.conversationId) {
          openConversationById(evt.conversationId);
        }
        return;
      }

      if (evt.type === 'message:deleted') {
        if (activeConvIdRef.current === evt.conversationId) {
          setMessages((prev) => prev.filter((m) => m.id !== evt.messageId));
          setPinnedMessages((prev) => prev.filter((m) => m.id !== evt.messageId));
        }
        fetchSidebarData();
        return;
      }

      if (evt.type === 'message:new') {
        const msg = evt.message;
        const isCurrentConv = activeConvIdRef.current === msg.conversationId;

        if (isCurrentConv) {
          setMessages((prev) => {
            if (prev.some((m) => m.id === msg.id)) return prev;
            return [...prev, msg];
          });
          setTypingByConv((prev) => ({ ...prev, [msg.conversationId]: null }));

          if (msg.senderId !== user.id) {
            if (msg.conversationId === CLASS_GROUP_ID) {
              apiFetch('/api/student/class-group/read', { method: 'POST' }).catch(() => {});
            } else {
              apiFetch(`/api/student/conversations/${msg.conversationId}/read`, {
                method: 'POST',
              }).catch(() => {});
            }
          }
          window.setTimeout(() => {
            messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
          }, 40);
        } else if (msg.senderId !== user.id) {
          pushToast({
            title:
              msg.conversationId === CLASS_GROUP_ID
                ? `${settings.groupName} · ${msg.senderName}`
                : msg.senderName || 'New message',
            body: msg.content || (msg.attachment ? `Sent ${msg.attachment.name}` : 'New message'),
            conversationId: msg.conversationId,
          });
        }

        fetchSidebarData();
      }
    });

    return () => {
      unsub();
    };
  }, [fetchSidebarData, onForcedLogout, onSettingsUpdated, onUserUpdated, pushToast, refreshActiveConversationSilent, settings.groupName, user]);

  const isGroupActive = activeConvId === CLASS_GROUP_ID;

  const activeConversation = useMemo(
    () => (isGroupActive ? null : conversations.find((c) => c.id === activeConvId) || null),
    [conversations, activeConvId, isGroupActive]
  );

  const totalUnreadCount = useMemo(
    () =>
      (classGroup?.unreadCount || 0) +
      conversations.reduce((sum, c) => sum + c.unreadCount, 0),
    [classGroup, conversations]
  );

  const pinnedAnnouncements = useMemo(
    () => announcements.filter((a) => a.isPinned),
    [announcements]
  );

  async function openConversationById(conversationId: string) {
    setActiveConvId(conversationId);
    setShowAnnouncementsPanel(false);
    setLoadingMessages(true);
    setChatError(null);
    setReplyTo(null);
    setEditingMsg(null);
    setPendingAttachment(null);
    setShowEmojiPicker(false);
    setReactionPickerMsgId(null);

    try {
      if (conversationId === CLASS_GROUP_ID) {
        const res = await apiFetch<{
          messages: MessageRecord[];
          pinnedMessages: MessageRecord[];
          hasMore: boolean;
        }>('/api/student/class-group/messages?limit=40');
        setMessages(res.messages);
        setPinnedMessages(res.pinnedMessages);
        setHasMoreMessages(res.hasMore);
        setClassGroup((prev) => (prev ? { ...prev, unreadCount: 0 } : prev));
      } else {
        const res = await apiFetch<{ messages: MessageRecord[]; hasMore: boolean }>(
          `/api/student/conversations/${conversationId}/messages?limit=40`
        );
        setMessages(res.messages);
        setPinnedMessages([]);
        setHasMoreMessages(res.hasMore);
        setConversations((prev) =>
          prev.map((c) => (c.id === conversationId ? { ...c, unreadCount: 0 } : c))
        );
      }

      window.setTimeout(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'auto' });
      }, 30);
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Could not load messages.');
    } finally {
      setLoadingMessages(false);
    }
  }

  async function startChatWithStudent(peer: StudentPublic) {
    setChatError(null);
    try {
      const res = await apiFetch<{ conversation: ConversationSummary }>('/api/student/conversations', {
        method: 'POST',
        body: JSON.stringify({ peerId: peer.id }),
      });
      setConversations((prev) => {
        const exists = prev.some((c) => c.id === res.conversation.id);
        if (exists) return prev;
        return [res.conversation, ...prev];
      });
      setSearchQuery('');
      setShowDirectory(false);
      await openConversationById(res.conversation.id);
    } catch (err) {
      pushToast({
        title: 'Cannot Start Chat',
        body: err instanceof ApiError ? err.message : 'This student is no longer available.',
      });
    }
  }

  async function loadOlderMessages() {
    if (!activeConvId || loadingOlder || messages.length === 0) return;
    setLoadingOlder(true);
    const oldest = messages[0].createdAt;
    try {
      const endpoint =
        activeConvId === CLASS_GROUP_ID
          ? `/api/student/class-group/messages?limit=40&before=${oldest}`
          : `/api/student/conversations/${activeConvId}/messages?limit=40&before=${oldest}`;
      const res = await apiFetch<{ messages: MessageRecord[]; hasMore: boolean }>(endpoint);
      setMessages((prev) => {
        const existingIds = new Set(prev.map((m) => m.id));
        const older = res.messages.filter((m) => !existingIds.has(m.id));
        return [...older, ...prev];
      });
      setHasMoreMessages(res.hasMore);
    } catch {
      // Ignore transient pagination error
    } finally {
      setLoadingOlder(false);
    }
  }

  function handleDraftChange(value: string) {
    setDraft(value);
    if (!activeConvId || !settings.allowTypingIndicator || !settings.allowMessaging || !user.canMessage) {
      return;
    }

    const peerId = activeConversation ? activeConversation.peer.id : 'all';
    const now = Date.now();
    if (value.trim().length > 0 && now - lastTypingEmitRef.current > 1800) {
      lastTypingEmitRef.current = now;
      realtimeClient.sendTyping(peerId, activeConvId, true);
    }

    if (typingTimeoutRef.current !== null) {
      window.clearTimeout(typingTimeoutRef.current);
    }
    typingTimeoutRef.current = window.setTimeout(() => {
      if (activeConvId) {
        realtimeClient.sendTyping(peerId, activeConvId, false);
      }
    }, 2200);
  }

  async function handleSendMessage() {
    if (!activeConvId || sending) return;
    const content = draft.trim();
    if (!content && !pendingAttachment) return;

    setChatError(null);
    setSending(true);
    realtimeClient.sendTyping(activeConversation ? activeConversation.peer.id : 'all', activeConvId, false);

    try {
      const endpoint =
        activeConvId === CLASS_GROUP_ID
          ? '/api/student/class-group/messages'
          : `/api/student/conversations/${activeConvId}/messages`;

      const res = await apiFetch<{ message: MessageRecord }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          content,
          replyToId: replyTo ? replyTo.id : null,
          attachment: pendingAttachment,
        }),
      });

      setDraft('');
      setReplyTo(null);
      setPendingAttachment(null);
      setShowEmojiPicker(false);

      setMessages((prev) => {
        if (prev.some((m) => m.id === res.message.id)) return prev;
        return [...prev, res.message];
      });
      fetchSidebarData();
      window.setTimeout(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 30);
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Message could not be sent.');
    } finally {
      setSending(false);
    }
  }

  async function handleSaveEdit() {
    if (!editingMsg || !editDraft.trim()) return;
    try {
      const res = await apiFetch<{ ok: boolean; content: string; editedAt: number }>(
        `/api/student/messages/${editingMsg.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ content: editDraft.trim() }),
        }
      );
      setMessages((prev) =>
        prev.map((m) =>
          m.id === editingMsg.id ? { ...m, content: res.content, editedAt: res.editedAt } : m
        )
      );
      setEditingMsg(null);
      setEditDraft('');
      fetchSidebarData();
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Could not edit message.');
    }
  }

  async function handleReact(messageId: string, emoji: string) {
    setReactionPickerMsgId(null);
    try {
      const res = await apiFetch<{ reactions: MessageRecord['reactions'] }>(
        `/api/student/messages/${messageId}/react`,
        {
          method: 'POST',
          body: JSON.stringify({ emoji }),
        }
      );
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, reactions: res.reactions } : m))
      );
    } catch {
      // Ignore reaction error
    }
  }

  async function handleDeleteMessage(messageId: string) {
    try {
      await apiFetch(`/api/student/messages/${messageId}`, { method: 'DELETE' });
      setMessages((prev) => prev.filter((m) => m.id !== messageId));
      setPinnedMessages((prev) => prev.filter((m) => m.id !== messageId));
      fetchSidebarData();
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Could not delete message.');
    }
  }

  async function handleCopyMessage(msg: MessageRecord) {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedId(msg.id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Clipboard fallback ignored
    }
  }

  function handleAttachmentPick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setChatError(null);

    let normalizedType = file.type.trim().toLowerCase();
    if (normalizedType === 'image/jpg') normalizedType = 'image/jpeg';
    if (!normalizedType && file.name.toLowerCase().endsWith('.txt')) {
      normalizedType = 'text/plain';
    }

    const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf', 'text/plain'];
    if (!allowed.includes(normalizedType)) {
      setChatError('Only PNG, JPG, WEBP, GIF, PDF, or TXT files can be shared.');
      return;
    }
    if (file.size > 1_500_000) {
      setChatError('Attachment must be under 1.5 MB.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const rawResult = String(reader.result || '');
      const commaIdx = rawResult.indexOf(',');
      const normalizedData =
        commaIdx !== -1
          ? `data:${normalizedType};base64,${rawResult.slice(commaIdx + 1)}`
          : rawResult;
      setPendingAttachment({
        name: file.name,
        type: normalizedType,
        data: normalizedData,
      });
    };
    reader.readAsDataURL(file);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  }

  const peerIsOnline = activeConversation
    ? (activeConversation.peer.status === 'active' || activeConversation.peer.status === 'restricted') &&
      (onlineUserIds.has(activeConversation.peer.id) || activeConversation.peer.online)
    : false;

  const typingUserName = activeConvId && settings.allowTypingIndicator ? typingByConv[activeConvId] : null;

  const isRestrictedAccount = user.status === 'restricted' || !user.canMessage;

  const canSendInActive = Boolean(
    activeConvId &&
      settings.allowMessaging &&
      !isRestrictedAccount &&
      (isGroupActive
        ? settings.allowGroupMessaging && user.inClassGroup
        : activeConversation &&
          settings.allowPrivateMessaging &&
          (activeConversation.peer.status === 'active' || activeConversation.peer.status === 'restricted'))
  );

  const restrictionNotice = useMemo(() => {
    if (isRestrictedAccount) return 'Your messaging access has been restricted by the administrator.';
    if (!settings.allowMessaging) return 'Classroom messaging is currently paused by the administrator.';
    if (isGroupActive && !settings.allowGroupMessaging) {
      return 'Class Group messaging is currently restricted by the administrator.';
    }
    if (isGroupActive && !user.inClassGroup) {
      return 'You do not currently have access to send messages in the Class Group.';
    }
    if (activeConversation && !settings.allowPrivateMessaging) {
      return 'Private messaging is currently disabled by the administrator.';
    }
    if (activeConversation && activeConversation.peer.status === 'disabled') {
      return 'This student is no longer available.';
    }
    return null;
  }, [
    activeConversation,
    isGroupActive,
    isRestrictedAccount,
    settings.allowGroupMessaging,
    settings.allowMessaging,
    settings.allowPrivateMessaging,
    user.inClassGroup,
  ]);

  return (
    <div
      className="h-[100dvh] w-full flex overflow-hidden relative"
      style={{ backgroundColor: 'var(--mc-bg)' }}
    >
      {/* In-app toast notifications */}
      {toasts.length > 0 && (
        <div className="fixed top-4 right-4 z-50 flex flex-col gap-2 w-80 max-w-[calc(100vw-2rem)]">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              onClick={() => {
                if (toast.conversationId) {
                  openConversationById(toast.conversationId);
                }
                setToasts((prev) => prev.filter((t) => t.id !== toast.id));
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg p-3.5 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/90 transition-colors flex items-start gap-3"
            >
              <div
                className="w-8 h-8 rounded-lg flex items-center justify-center text-white shrink-0 mt-0.5"
                style={{ backgroundColor: 'var(--mc-primary)' }}
              >
                <Bell className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                  {toast.title}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2 mt-0.5">
                  {toast.body}
                </p>
              </div>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={(e) => {
                  e.stopPropagation();
                  setToasts((prev) => prev.filter((t) => t.id !== toast.id));
                }}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* LEFT SIDEBAR */}
      <aside
        style={{ backgroundColor: 'var(--mc-sidebar)' }}
        className={`${
          activeConvId || showAnnouncementsPanel ? 'hidden lg:flex' : 'flex'
        } w-full lg:w-[340px] xl:w-[360px] shrink-0 flex-col border-r border-slate-200 dark:border-slate-800 h-full`}
      >
        {/* Sidebar Header */}
        <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandLogo src={settings.appLogo} name={settings.appName} size="md" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-slate-900 dark:text-white truncate">
                  {settings.appName}
                </h1>
                {totalUnreadCount > 0 && (
                  <span
                    className="px-1.5 py-0.5 text-[11px] font-semibold rounded-full text-white tabular-nums"
                    style={{ backgroundColor: 'var(--mc-accent)' }}
                  >
                    {totalUnreadCount}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {settings.className}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                setShowAnnouncementsPanel((p) => !p);
                setActiveConvId(null);
              }}
              title="Class Announcements"
              aria-label="Class Announcements"
              className={`relative min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                showAnnouncementsPanel
                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Megaphone className="w-5 h-5" />
              {announcements.length > 0 && (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-amber-500" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setShowDirectory((prev) => !prev)}
              title="Browse approved classmates"
              aria-label="New chat with classmate"
              className={`min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                showDirectory
                  ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <MessageSquarePlus className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => setSettingsTab('account')}
              title="Settings"
              aria-label="Open Settings"
              className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <Settings className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Search Students */}
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800/80">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, username, or admission #"
              className="w-full h-10 pl-10 pr-8 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
            />
            {(searchQuery || showDirectory) && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setSearchQuery('');
                  setShowDirectory(false);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Search Results or Class Group + Conversation List */}
        <div className="flex-1 overflow-y-auto">
          {searchQuery.trim() || showDirectory ? (
            <div className="p-2">
              <div className="px-2.5 py-1.5 flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400">
                <span>
                  {searchQuery.trim() ? 'Matching Classmates' : 'Approved Classmates'}
                </span>
                <span className="tabular-nums">{searchResults.length}</span>
              </div>
              {searching ? (
                <div className="px-3 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  Searching classmates...
                </div>
              ) : searchResults.length === 0 ? (
                <div className="px-3 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                  No approved students found.
                </div>
              ) : (
                <div className="space-y-0.5">
                  {searchResults.map((student) => {
                    const isOnline = onlineUserIds.has(student.id) || student.online;
                    return (
                      <button
                        key={student.id}
                        type="button"
                        onClick={() => startChatWithStudent(student)}
                        className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/80 text-left transition-colors cursor-pointer"
                      >
                        <Avatar
                          name={student.name}
                          src={student.avatarUrl}
                          size="md"
                          online={isOnline}
                          showPresence
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                            {student.name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 truncate font-mono-tabular">
                            @{student.username} · {student.admissionNumber}
                          </p>
                        </div>
                        <span className="text-xs font-medium text-blue-600 dark:text-blue-400 shrink-0">
                          Chat
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="p-2 space-y-1">
              {/* CLASS GROUP PINNED CARD */}
              {classGroup && user.inClassGroup && (
                <div className="pb-2 mb-1 border-b border-slate-100 dark:border-slate-800">
                  <p className="px-3 py-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                    Class Channel
                  </p>
                  <button
                    type="button"
                    onClick={() => openConversationById(CLASS_GROUP_ID)}
                    style={isGroupActive ? { backgroundColor: 'var(--mc-secondary)' } : undefined}
                    className={`w-full flex items-center gap-3 px-3 py-3 rounded-xl text-left transition-colors cursor-pointer ${
                      isGroupActive ? '' : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <BrandLogo src={classGroup.image} name={classGroup.name} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-bold text-slate-900 dark:text-white truncate flex items-center gap-1.5">
                          <span>{classGroup.name}</span>
                        </p>
                        <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                          {formatListTime(classGroup.lastMessageAt)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 mt-0.5">
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {typingByConv[CLASS_GROUP_ID] ? (
                            <span className="font-medium text-blue-600 dark:text-blue-400">
                              {typingByConv[CLASS_GROUP_ID]} is typing...
                            </span>
                          ) : classGroup.lastMessagePreview ? (
                            <>
                              <span className="font-medium">{classGroup.lastMessageSenderName}: </span>
                              {classGroup.lastMessagePreview}
                            </>
                          ) : (
                            <span>{classGroup.memberCount} students</span>
                          )}
                        </p>
                        {classGroup.unreadCount > 0 && (
                          <span
                            className="min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold text-white flex items-center justify-center tabular-nums shrink-0"
                            style={{ backgroundColor: 'var(--mc-primary)' }}
                          >
                            {classGroup.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                </div>
              )}

              {/* PRIVATE CONVERSATIONS */}
              <p className="px-3 py-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                Private Conversations
              </p>

              {loadingConversations ? (
                <div className="p-4 space-y-3">
                  {[1, 2, 3].map((i) => (
                    <div key={i} className="flex items-center gap-3 animate-pulse">
                      <div className="w-10 h-10 rounded-full bg-slate-200 dark:bg-slate-800" />
                      <div className="flex-1 space-y-2">
                        <div className="h-3.5 w-32 bg-slate-200 dark:bg-slate-800 rounded" />
                        <div className="h-3 w-44 bg-slate-100 dark:bg-slate-800/70 rounded" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : conversations.length === 0 ? (
                <div className="px-5 py-8 text-center">
                  <UserCheck className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2.5" />
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    No conversations yet.
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-3">
                    Search a classmate above to start a private chat.
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowDirectory(true)}
                    style={{
                      backgroundColor: 'var(--mc-button)',
                      color: 'var(--mc-button-text, #FFFFFF)',
                    }}
                    className="px-4 py-2 rounded-xl text-xs font-semibold hover:opacity-95 transition-opacity cursor-pointer"
                  >
                    Browse Classmates
                  </button>
                </div>
              ) : (
                <div className="space-y-0.5">
                  {conversations.map((conv) => {
                    const isSelected = conv.id === activeConvId;
                    const isOnline =
                      (conv.peer.status === 'active' || conv.peer.status === 'restricted') &&
                      (onlineUserIds.has(conv.peer.id) || conv.peer.online);
                    const isTyping = settings.allowTypingIndicator && Boolean(typingByConv[conv.id]);

                    return (
                      <button
                        key={conv.id}
                        type="button"
                        onClick={() => openConversationById(conv.id)}
                        style={isSelected ? { backgroundColor: 'var(--mc-secondary)' } : undefined}
                        className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-colors cursor-pointer ${
                          isSelected ? '' : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <Avatar
                          name={conv.peer.name}
                          src={conv.peer.avatarUrl}
                          size="md"
                          online={isOnline}
                          showPresence={conv.peer.status !== 'disabled'}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                              {conv.peer.name}
                            </p>
                            <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                              {formatListTime(conv.lastMessageAt)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 mt-0.5">
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              {conv.peer.status === 'disabled' ? (
                                <span className="text-amber-600 dark:text-amber-400">
                                  Student unavailable
                                </span>
                              ) : isTyping ? (
                                <span className="font-medium text-blue-600 dark:text-blue-400">
                                  Typing...
                                </span>
                              ) : conv.lastMessagePreview ? (
                                <>
                                  {conv.lastMessageSenderId === user.id ? 'You: ' : ''}
                                  {conv.lastMessagePreview}
                                </>
                              ) : (
                                <span>@{conv.peer.username}</span>
                              )}
                            </p>
                            {conv.unreadCount > 0 && (
                              <span
                                className="min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold text-white flex items-center justify-center tabular-nums shrink-0"
                                style={{ backgroundColor: 'var(--mc-primary)' }}
                              >
                                {conv.unreadCount}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Current User Profile Footer */}
        <div className="px-3.5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50/60 dark:bg-slate-900/80">
          <button
            type="button"
            onClick={() => setSettingsTab('account')}
            className="flex items-center gap-2.5 min-w-0 flex-1 text-left rounded-xl p-1 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <Avatar name={user.name} src={user.avatarUrl} size="sm" online showPresence />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                {user.name}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate font-mono-tabular">
                @{user.username} · {user.admissionNumber}
              </p>
            </div>
          </button>
          <button
            type="button"
            onClick={onLogout}
            title="Logout"
            aria-label="Logout"
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </aside>

      {/* RIGHT MAIN AREA */}
      <main
        className={`${
          activeConvId || showAnnouncementsPanel ? 'flex' : 'hidden lg:flex'
        } flex-1 flex-col h-full min-w-0`}
        style={{ backgroundColor: 'var(--mc-bg)' }}
      >
        {showAnnouncementsPanel ? (
          /* Announcements Feed View */
          <div className="flex-1 flex flex-col h-full overflow-hidden">
            <header className="px-4 sm:px-6 py-3.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setShowAnnouncementsPanel(false)}
                className="lg:hidden min-w-[44px] min-h-[44px] -ml-2 flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <Megaphone className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Class Announcements
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Official notices from your classroom administrator
                </p>
              </div>
            </header>

            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-3 max-w-3xl w-full mx-auto">
              {announcements.length === 0 ? (
                <div className="py-16 text-center text-sm text-slate-500 dark:text-slate-400">
                  No announcements have been posted yet.
                </div>
              ) : (
                announcements.map((ann) => (
                  <div
                    key={ann.id}
                    className="rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 p-5"
                  >
                    <div className="flex items-center justify-between gap-3 mb-2">
                      <span className="text-xs font-bold tracking-wide text-amber-800 dark:text-amber-300">
                        📢 {ann.title}
                      </span>
                      <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {ann.isPinned && (
                          <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300 font-semibold">
                            <Pin className="w-3 h-3" /> Pinned
                          </span>
                        )}
                        <span>{new Date(ann.createdAt).toLocaleString()}</span>
                      </div>
                    </div>
                    <p className="text-sm text-slate-800 dark:text-slate-100 whitespace-pre-wrap leading-relaxed">
                      {ann.content}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : !activeConvId || (!isGroupActive && !activeConversation) ? (
          /* Empty Chat State */
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <div className="max-w-sm">
              {!emptyIllustrationFailed ? (
                <img
                  src="/src/assets/images/empty_chat_illustration_1796896113109.jpg"
                  alt="Classroom private messaging illustration"
                  referrerPolicy="no-referrer"
                  onError={() => setEmptyIllustrationFailed(true)}
                  className="w-64 h-48 object-cover rounded-2xl mx-auto mb-6 border border-slate-200/80 dark:border-slate-800 shadow-xs"
                />
              ) : (
                <div className="w-20 h-20 rounded-2xl mx-auto mb-6 flex items-center justify-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <BrandLogo src={settings.appLogo} name={settings.appName} size="lg" />
                </div>
              )}
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                {settings.appName}
              </h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
                Select a classmate or open the Class Group to start chatting.
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                {classGroup && user.inClassGroup && (
                  <button
                    type="button"
                    onClick={() => openConversationById(CLASS_GROUP_ID)}
                    style={{
                      backgroundColor: 'var(--mc-button)',
                      color: 'var(--mc-button-text, #FFFFFF)',
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium hover:opacity-95 transition-opacity cursor-pointer"
                  >
                    <Users className="w-4 h-4" />
                    <span>Open {classGroup.name}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowDirectory(true)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <Search className="w-4 h-4" />
                  <span>Find a Classmate</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Chat Header */}
            <header className="px-4 sm:px-6 py-3 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => setActiveConvId(null)}
                  aria-label="Back to conversations"
                  className="lg:hidden min-w-[44px] min-h-[44px] -ml-2 flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>

                {isGroupActive && classGroup ? (
                  <>
                    <BrandLogo src={classGroup.image} name={classGroup.name} size="md" />
                    <div className="min-w-0">
                      <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">
                        {classGroup.name}
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {typingUserName ? (
                          <span className="font-medium text-blue-600 dark:text-blue-400">
                            {typingUserName} is typing...
                          </span>
                        ) : (
                          <span>
                            {classGroup.memberCount} approved students · {settings.className}
                          </span>
                        )}
                      </p>
                    </div>
                  </>
                ) : activeConversation ? (
                  <>
                    <Avatar
                      name={activeConversation.peer.name}
                      src={activeConversation.peer.avatarUrl}
                      size="md"
                      online={peerIsOnline}
                      showPresence={activeConversation.peer.status !== 'disabled'}
                    />
                    <div className="min-w-0">
                      <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">
                        {activeConversation.peer.name}
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {activeConversation.peer.status === 'disabled' ? (
                          <span className="text-amber-600 dark:text-amber-400">
                            This student is no longer available
                          </span>
                        ) : typingUserName ? (
                          <span className="font-medium text-blue-600 dark:text-blue-400">
                            Typing...
                          </span>
                        ) : (
                          <>
                            <span
                              className={
                                peerIsOnline ? 'text-emerald-600 dark:text-emerald-400 font-medium' : ''
                              }
                            >
                              {peerIsOnline
                                ? '🟢 Online'
                                : `⚪ ${formatLastSeen(activeConversation.peer.lastSeenAt)}`}
                            </span>
                            <span aria-hidden="true" className="mx-1.5">·</span>
                            <span className="font-mono-tabular">
                              @{activeConversation.peer.username} · {activeConversation.peer.admissionNumber}
                            </span>
                          </>
                        )}
                      </p>
                    </div>
                  </>
                ) : null}
              </div>
            </header>

            {/* Pinned Announcements & Pinned Messages inside Class Group */}
            {isGroupActive && (pinnedAnnouncements.length > 0 || pinnedMessages.length > 0) && (
              <div className="px-4 sm:px-6 py-2.5 bg-amber-50/90 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900/50 space-y-1.5 shrink-0">
                {pinnedAnnouncements.slice(0, 2).map((ann) => (
                  <div key={ann.id} className="flex items-start gap-2 text-xs text-amber-950 dark:text-amber-100">
                    <Megaphone className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <span className="font-bold">📢 {ann.title}: </span>
                      <span>{ann.content}</span>
                    </div>
                  </div>
                ))}
                {pinnedMessages.slice(0, 2).map((pm) => (
                  <div key={pm.id} className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-200">
                    <Pin className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1 truncate">
                      <span className="font-semibold">{pm.senderName}: </span>
                      <span>{pm.content}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Message History */}
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-3">
              {hasMoreMessages && (
                <div className="text-center pb-2">
                  <button
                    type="button"
                    onClick={loadOlderMessages}
                    disabled={loadingOlder}
                    className="px-4 py-1.5 rounded-xl text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    {loadingOlder ? 'Loading earlier messages...' : 'Load earlier messages'}
                  </button>
                </div>
              )}

              {loadingMessages ? (
                <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
                  Loading messages...
                </div>
              ) : messages.length === 0 ? (
                <div className="py-16 text-center max-w-xs mx-auto">
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                    Start the conversation
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    {isGroupActive
                      ? `Welcome to ${classGroup?.name || 'Class Group'}. Say hello to your classmates.`
                      : `Say hello to ${activeConversation?.peer.name}. Messages are private between you two.`}
                  </p>
                </div>
              ) : (
                messages.map((msg, index) => {
                  const isMine = msg.senderId === user.id;
                  const isAdminMsg = msg.senderRole === 'admin';
                  const prev = index > 0 ? messages[index - 1] : null;
                  const showDayDivider =
                    !prev || new Date(prev.createdAt).toDateString() !== new Date(msg.createdAt).toDateString();

                  return (
                    <div key={msg.id}>
                      {showDayDivider && (
                        <div className="flex items-center justify-center my-4">
                          <span className="px-3 py-1 rounded-lg bg-white/90 dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            {formatDayLabel(msg.createdAt)}
                          </span>
                        </div>
                      )}

                      <div className={`group flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[85%] sm:max-w-[72%] min-w-0 flex flex-col ${
                            isMine ? 'items-end' : 'items-start'
                          }`}
                        >
                          {/* Sender label in Class Group */}
                          {isGroupActive && !isMine && (
                            <div className="flex items-center gap-1.5 mb-1 px-1">
                              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                                {isAdminMsg ? '📢 Classroom Administrator' : msg.senderName}
                              </span>
                            </div>
                          )}

                          <div
                            style={
                              isMine
                                ? {
                                    backgroundColor: 'var(--mc-bubble)',
                                    color: 'var(--mc-bubble-text, #FFFFFF)',
                                  }
                                : undefined
                            }
                            className={`max-w-full rounded-2xl px-4 py-2.5 shadow-xs relative ${
                              isAdminMsg
                                ? 'bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-950 dark:text-amber-100'
                                : isMine
                                  ? 'rounded-br-md'
                                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 rounded-bl-md'
                            }`}
                          >
                            {msg.isPinned && (
                              <div className="mb-1 flex items-center gap-1 text-[10px] font-semibold opacity-80">
                                <Pin className="w-3 h-3" />
                                <span>Pinned</span>
                              </div>
                            )}

                            {/* Reply quote */}
                            {msg.replyTo && (
                              <div
                                className={`mb-2 px-2.5 py-1.5 rounded-lg text-xs border ${
                                  isMine
                                    ? 'bg-black/15 border-white/20 text-white/90'
                                    : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                <p className="font-semibold text-[11px]">{msg.replyTo.senderName}</p>
                                <p className="truncate">
                                  {msg.replyTo.isDeleted
                                    ? 'Message deleted'
                                    : msg.replyTo.content || 'Attachment'}
                                </p>
                              </div>
                            )}

                            {/* Attachment */}
                            {msg.attachment && (
                              <div className="mb-2">
                                <MessageAttachmentView
                                  attachment={msg.attachment}
                                  isMine={isMine}
                                />
                              </div>
                            )}

                            {/* Inline edit or text body */}
                            {editingMsg?.id === msg.id ? (
                              <div className="space-y-2 min-w-[220px]">
                                <input
                                  type="text"
                                  value={editDraft}
                                  onChange={(e) => setEditDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleSaveEdit();
                                    if (e.key === 'Escape') setEditingMsg(null);
                                  }}
                                  className="w-full px-2.5 py-1.5 rounded-lg bg-white text-slate-900 text-sm"
                                  autoFocus
                                />
                                <div className="flex items-center justify-end gap-1.5 text-xs">
                                  <button
                                    type="button"
                                    onClick={() => setEditingMsg(null)}
                                    className="px-2 py-1 rounded bg-black/20 text-white cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    onClick={handleSaveEdit}
                                    className="px-2.5 py-1 rounded bg-white text-slate-900 font-semibold cursor-pointer"
                                  >
                                    Save
                                  </button>
                                </div>
                              </div>
                            ) : (
                              msg.content && (
                                <p className="text-sm leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                                  {msg.content}
                                </p>
                              )
                            )}

                            {/* Timestamp, Edited & Read Status */}
                            <div
                              className={`mt-1 flex items-center justify-end gap-1.5 text-[11px] tabular-nums ${
                                isMine ? 'text-white/75' : 'text-slate-400 dark:text-slate-500'
                              }`}
                            >
                              {msg.editedAt && <span>Edited ·</span>}
                              <span>{formatTime(msg.createdAt)}</span>
                              {isMine && !isGroupActive && (
                                <span title={msg.status}>
                                  {msg.status === 'read' && settings.allowReadReceipts && chatPrefs.readReceipts ? (
                                    <CheckCheck className="w-3.5 h-3.5 text-sky-200" />
                                  ) : msg.status === 'delivered' ? (
                                    <CheckCheck className="w-3.5 h-3.5" />
                                  ) : (
                                    <Check className="w-3.5 h-3.5" />
                                  )}
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Reactions row */}
                          {msg.reactions && msg.reactions.length > 0 && (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {msg.reactions.map((r) => {
                                const reactedByMe = r.userIds.includes(user.id);
                                return (
                                  <button
                                    key={r.emoji}
                                    type="button"
                                    onClick={() => handleReact(msg.id, r.emoji)}
                                    className={`px-2 py-0.5 rounded-full text-xs border transition-colors cursor-pointer tabular-nums ${
                                      reactedByMe
                                        ? 'bg-blue-50 dark:bg-blue-950/50 border-blue-300 dark:border-blue-700 text-blue-700 dark:text-blue-200'
                                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                                    }`}
                                  >
                                    {r.emoji} {r.userIds.length}
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {/* Message Hover Actions */}
                          <div className="mt-1 flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity relative">
                            {settings.allowEmoji && (
                              <button
                                type="button"
                                onClick={() =>
                                  setReactionPickerMsgId((prevId) => (prevId === msg.id ? null : msg.id))
                                }
                                title="React"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <Smile className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canSendInActive && (
                              <button
                                type="button"
                                onClick={() => setReplyTo(msg)}
                                title="Reply"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <Reply className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {msg.content && (
                              <button
                                type="button"
                                onClick={() => handleCopyMessage(msg)}
                                title="Copy message"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                              >
                                {copiedId === msg.id ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            )}
                            {isMine && settings.allowMessageEdit && msg.content && !isRestrictedAccount && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingMsg(msg);
                                  setEditDraft(msg.content);
                                }}
                                title="Edit message"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {isMine && settings.allowMessageDelete && (
                              <button
                                type="button"
                                onClick={() => handleDeleteMessage(msg.id)}
                                title="Delete message"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}

                            {reactionPickerMsgId === msg.id && (
                              <div className="absolute bottom-8 left-0 z-20 flex items-center gap-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg px-2 py-1">
                                {QUICK_REACTIONS.map((emoji) => (
                                  <button
                                    key={emoji}
                                    type="button"
                                    onClick={() => handleReact(msg.id, emoji)}
                                    className="w-7 h-7 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-base flex items-center justify-center cursor-pointer"
                                  >
                                    {emoji}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}

              {typingUserName && (
                <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 pl-1">
                  <span>{isGroupActive ? `${typingUserName} is typing...` : 'Typing...'}</span>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>

            {/* Composer Area */}
            <footer className="bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 p-3 sm:px-5 sm:py-3.5 shrink-0 relative">
              {chatError && (
                <div className="mb-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-center justify-between">
                  <span>{chatError}</span>
                  <button type="button" onClick={() => setChatError(null)} className="cursor-pointer">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {!canSendInActive ? (
                <div className="rounded-xl bg-slate-100 dark:bg-slate-800 px-4 py-3 text-center text-xs font-medium text-slate-600 dark:text-slate-300">
                  {restrictionNotice || 'Messaging is currently unavailable.'}
                </div>
              ) : (
                <>
                  {replyTo && (
                    <div className="mb-2.5 flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                          Replying to {replyTo.senderId === user.id ? 'yourself' : replyTo.senderName}
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                          {replyTo.content || replyTo.attachment?.name || 'Message'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setReplyTo(null)}
                        className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}

                  {pendingAttachment && (
                    <div className="mb-2.5 flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/50">
                      <div className="flex items-center gap-2 min-w-0 text-xs text-blue-900 dark:text-blue-200">
                        <FileText className="w-4 h-4 shrink-0" />
                        <span className="truncate font-medium">{pendingAttachment.name}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPendingAttachment(null)}
                        className="p-1 text-blue-500 hover:text-blue-700 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}

                  {showEmojiPicker && settings.allowEmoji && (
                    <div className="absolute bottom-20 left-4 z-30 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-lg p-3 w-72">
                      <div className="grid grid-cols-6 gap-1">
                        {CLASSROOM_EMOJIS.map((emoji) => (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => setDraft((prev) => prev + emoji)}
                            className="h-10 rounded-lg text-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                          >
                            {emoji}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex items-end gap-2">
                    {settings.allowEmoji && (
                      <button
                        type="button"
                        onClick={() => setShowEmojiPicker((prev) => !prev)}
                        aria-label="Toggle emoji picker"
                        className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                      >
                        <Smile className="w-5 h-5" />
                      </button>
                    )}

                    {settings.allowFileSharing && (
                      <label
                        title="Attach file or image"
                        className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                      >
                        <Paperclip className="w-5 h-5" />
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,text/plain"
                          onChange={handleAttachmentPick}
                          className="hidden"
                        />
                      </label>
                    )}

                    <textarea
                      rows={1}
                      value={draft}
                      onChange={(e) => handleDraftChange(e.target.value)}
                      onKeyDown={handleKeyDown}
                      placeholder={
                        isGroupActive
                          ? `Message ${classGroup?.name || 'Class Group'}...`
                          : `Message ${activeConversation?.peer.name}...`
                      }
                      maxLength={2000}
                      className="flex-1 min-h-[44px] max-h-32 py-2.5 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 resize-none"
                    />

                    <button
                      type="button"
                      onClick={handleSendMessage}
                      disabled={sending || (!draft.trim() && !pendingAttachment)}
                      aria-label="Send message"
                      style={{
                        backgroundColor: 'var(--mc-button)',
                        color: 'var(--mc-button-text, #FFFFFF)',
                      }}
                      className="min-w-[44px] min-h-[44px] px-4 rounded-xl font-medium text-sm flex items-center justify-center gap-1.5 hover:opacity-95 disabled:opacity-50 disabled:cursor-not-allowed transition-all cursor-pointer shrink-0"
                    >
                      <Send className="w-4 h-4" />
                      <span className="hidden sm:inline">Send</span>
                    </button>
                  </div>
                </>
              )}
            </footer>
          </>
        )}
      </main>

      {settingsTab && (
        <StudentSettingsModal
          user={user}
          settings={settings}
          initialTab={settingsTab}
          onClose={() => setSettingsTab(null)}
          onUserUpdated={onUserUpdated}
          onChatPrefsChanged={setChatPrefs}
          onLogout={onLogout}
        />
      )}
    </div>
  );
}
