import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Activity,
  Camera,
  Check,
  Edit3,
  Eye,
  EyeOff,
  FileClock,
  LayoutDashboard,
  Lock,
  LogOut,
  Megaphone,
  Menu,
  MessageSquare,
  MessagesSquare,
  Palette,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Send,
  Settings,
  Shield,
  ShieldCheck,
  Trash2,
  UserCog,
  Users,
  UsersRound,
  X,
} from 'lucide-react';
import { apiFetch, ApiError, setAuthToken } from '../lib/api';
import { realtimeClient } from '../lib/ws';
import type {
  AdminConversationItem,
  AdminDashboardStats,
  AdminMessageRecord,
  AdminStudentRecord,
  AnnouncementRecord,
  AppSettings,
  AuditLogRecord,
  AuthUser,
  MessageRecord,
} from '../types';
import { Avatar, BrandLogo } from './Avatar';
import { MessageAttachmentView } from './MessageAttachmentView';
import { AdminAppearanceTab } from './admin/AdminAppearanceTab';
import { StudentManagementTab } from './admin/StudentManagementTab';

type AdminTab =
  | 'dashboard'
  | 'students'
  | 'class_group'
  | 'conversations'
  | 'messages'
  | 'announcements'
  | 'appearance'
  | 'permissions'
  | 'settings'
  | 'audit_logs'
  | 'profile';

interface AdminPanelProps {
  user: AuthUser;
  settings: AppSettings;
  onUserUpdated: (user: AuthUser) => void;
  onSettingsUpdated: (settings: AppSettings) => void;
  onForcedLogout?: (message: string) => void;
  onLogout: () => void;
}

interface ConfirmDialogState {
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

const NAV_ITEMS: { id: AdminTab; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'students', label: 'Students', icon: Users },
  { id: 'class_group', label: 'Class Group', icon: UsersRound },
  { id: 'conversations', label: 'Conversations', icon: MessagesSquare },
  { id: 'messages', label: 'Messages', icon: MessageSquare },
  { id: 'announcements', label: 'Announcements', icon: Megaphone },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'permissions', label: 'Permissions', icon: Shield },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'audit_logs', label: 'Audit Logs', icon: FileClock },
  { id: 'profile', label: 'Admin Profile', icon: UserCog },
];

async function compressImageFile(file: File, maxDim = 400): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image'));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas unavailable'));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.88));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function formatDateTime(ts: number | null): string {
  if (!ts) return 'Never';
  return new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AdminPanel({
  user,
  settings,
  onUserUpdated,
  onSettingsUpdated,
  onForcedLogout,
  onLogout,
}: AdminPanelProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Confirm Dialog
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);

  // Dashboard
  const [stats, setStats] = useState<AdminDashboardStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);

  // Class Group tab
  const [groupMessages, setGroupMessages] = useState<MessageRecord[]>([]);
  const [groupStudents, setGroupStudents] = useState<AdminStudentRecord[]>([]);
  const [groupInput, setGroupInput] = useState('');
  const [groupPinPost, setGroupPinPost] = useState(false);
  const [groupNameDraft, setGroupNameDraft] = useState(settings.groupName);
  const [groupImageDraft, setGroupImageDraft] = useState(settings.groupImage);
  const [groupSaving, setGroupSaving] = useState(false);
  const [groupNotice, setGroupNotice] = useState<string | null>(null);

  // Conversations tab
  const [convSearch, setConvSearch] = useState('');
  const [conversations, setConversations] = useState<AdminConversationItem[]>([]);
  const [selectedConv, setSelectedConv] = useState<AdminConversationItem | null>(null);
  const [convMessages, setConvMessages] = useState<AdminMessageRecord[]>([]);
  const [convLoading, setConvLoading] = useState(false);

  // Messages moderation tab
  const [msgSearch, setMsgSearch] = useState('');
  const [allMessages, setAllMessages] = useState<AdminMessageRecord[]>([]);
  const [msgLoading, setMsgLoading] = useState(false);

  // Announcements tab
  const [announcements, setAnnouncements] = useState<AnnouncementRecord[]>([]);
  const [annStudents, setAnnStudents] = useState<AdminStudentRecord[]>([]);
  const [annTitle, setAnnTitle] = useState('CLASS ANNOUNCEMENT');
  const [annContent, setAnnContent] = useState('');
  const [annScope, setAnnScope] = useState<'all' | 'selected'>('all');
  const [annTargetIds, setAnnTargetIds] = useState<string[]>([]);
  const [annPinned, setAnnPinned] = useState(false);
  const [editingAnn, setEditingAnn] = useState<AnnouncementRecord | null>(null);
  const [annSaving, setAnnSaving] = useState(false);
  const [annNotice, setAnnNotice] = useState<string | null>(null);
  const [annError, setAnnError] = useState<string | null>(null);

  // Permissions tab
  const [permDraft, setPermDraft] = useState({
    allowRegistration: settings.allowRegistration,
    allowMessaging: settings.allowMessaging,
    allowPrivateMessaging: settings.allowPrivateMessaging,
    allowGroupMessaging: settings.allowGroupMessaging,
    allowProfileEdit: settings.allowProfileEdit,
    allowMessageEdit: settings.allowMessageEdit,
    allowMessageDelete: settings.allowMessageDelete,
    allowFileSharing: settings.allowFileSharing,
    allowEmoji: settings.allowEmoji,
    allowReadReceipts: settings.allowReadReceipts,
    allowTypingIndicator: settings.allowTypingIndicator,
  });
  const [permSaving, setPermSaving] = useState(false);
  const [permNotice, setPermNotice] = useState<string | null>(null);

  // Settings tab
  const [genDraft, setGenDraft] = useState({
    appName: settings.appName,
    className: settings.className,
    welcomeMessage: settings.welcomeMessage,
    appLogo: settings.appLogo,
    groupName: settings.groupName,
    groupImage: settings.groupImage,
  });
  const [genSaving, setGenSaving] = useState(false);
  const [genNotice, setGenNotice] = useState<string | null>(null);

  // Audit logs tab
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);

  // Admin Profile tab
  const [profName, setProfName] = useState(user.name);
  const [profAvatar, setProfAvatar] = useState<string | null>(user.avatarUrl);
  const [profCurrentPwd, setProfCurrentPwd] = useState('');
  const [profNewPwd, setProfNewPwd] = useState('');
  const [profConfirmPwd, setProfConfirmPwd] = useState('');
  const [profShowPwd, setProfShowPwd] = useState(false);
  const [profSaving, setProfSaving] = useState(false);
  const [profError, setProfError] = useState<string | null>(null);
  const [profNotice, setProfNotice] = useState<string | null>(null);

  useEffect(() => {
    setGroupNameDraft(settings.groupName);
    setGroupImageDraft(settings.groupImage);
    setPermDraft({
      allowRegistration: settings.allowRegistration,
      allowMessaging: settings.allowMessaging,
      allowPrivateMessaging: settings.allowPrivateMessaging,
      allowGroupMessaging: settings.allowGroupMessaging,
      allowProfileEdit: settings.allowProfileEdit,
      allowMessageEdit: settings.allowMessageEdit,
      allowMessageDelete: settings.allowMessageDelete,
      allowFileSharing: settings.allowFileSharing,
      allowEmoji: settings.allowEmoji,
      allowReadReceipts: settings.allowReadReceipts,
      allowTypingIndicator: settings.allowTypingIndicator,
    });
    setGenDraft({
      appName: settings.appName,
      className: settings.className,
      welcomeMessage: settings.welcomeMessage,
      appLogo: settings.appLogo,
      groupName: settings.groupName,
      groupImage: settings.groupImage,
    });
  }, [settings]);

  const reportAdminError = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof ApiError && err.status === 401 && onForcedLogout) {
        onForcedLogout(err.message);
        return;
      }
      setActionError(err instanceof ApiError ? err.message : fallback);
    },
    [onForcedLogout]
  );

  const loadDashboard = useCallback(async () => {
    setStatsLoading(true);
    try {
      const res = await apiFetch<{ stats: AdminDashboardStats }>('/api/admin/dashboard');
      setStats(res.stats);
    } catch (err) {
      reportAdminError(err, 'Failed to load dashboard overview.');
    } finally {
      setStatsLoading(false);
    }
  }, [reportAdminError]);

  const loadClassGroupData = useCallback(async () => {
    try {
      const [msgsRes, stuRes] = await Promise.all([
        apiFetch<{ messages: MessageRecord[] }>('/api/admin/class-group/messages'),
        apiFetch<{ students: AdminStudentRecord[] }>('/api/admin/students?status=all&sort=name'),
      ]);
      setGroupMessages(msgsRes.messages);
      setGroupStudents(stuRes.students.filter((s) => s.status !== 'disabled' && s.status !== 'pending'));
    } catch (err) {
      reportAdminError(err, 'Failed to load Class Group data.');
    }
  }, [reportAdminError]);

  const loadConversations = useCallback(async () => {
    setConvLoading(true);
    try {
      const res = await apiFetch<{ conversations: AdminConversationItem[] }>(
        `/api/admin/conversations?q=${encodeURIComponent(convSearch.trim())}`
      );
      setConversations(res.conversations);
    } catch (err) {
      reportAdminError(err, 'Failed to load conversations.');
    } finally {
      setConvLoading(false);
    }
  }, [convSearch, reportAdminError]);

  const loadSelectedConvMessages = useCallback(async (convId: string) => {
    try {
      const res = await apiFetch<{ messages: AdminMessageRecord[] }>(
        `/api/admin/conversations/${convId}/messages`
      );
      setConvMessages(res.messages);
    } catch (err) {
      reportAdminError(err, 'Failed to load conversation messages.');
    }
  }, [reportAdminError]);

  const loadAllMessages = useCallback(async () => {
    setMsgLoading(true);
    try {
      const res = await apiFetch<{ messages: AdminMessageRecord[] }>(
        `/api/admin/messages?q=${encodeURIComponent(msgSearch.trim())}`
      );
      setAllMessages(res.messages);
    } catch (err) {
      reportAdminError(err, 'Failed to load messages.');
    } finally {
      setMsgLoading(false);
    }
  }, [msgSearch, reportAdminError]);

  const loadAnnouncements = useCallback(async () => {
    try {
      const [annRes, stuRes] = await Promise.all([
        apiFetch<{ announcements: AnnouncementRecord[] }>('/api/admin/announcements'),
        apiFetch<{ students: AdminStudentRecord[] }>('/api/admin/students?status=all&sort=name'),
      ]);
      setAnnouncements(annRes.announcements);
      setAnnStudents(stuRes.students.filter((s) => s.status !== 'disabled' && s.status !== 'pending'));
    } catch (err) {
      reportAdminError(err, 'Failed to load announcements.');
    }
  }, [reportAdminError]);

  const loadAuditLogs = useCallback(async () => {
    setAuditLoading(true);
    try {
      const res = await apiFetch<{ logs: AuditLogRecord[] }>('/api/admin/audit-logs');
      setAuditLogs(res.logs);
    } catch (err) {
      reportAdminError(err, 'Failed to load audit logs.');
    } finally {
      setAuditLoading(false);
    }
  }, [reportAdminError]);

  useEffect(() => {
    realtimeClient.connect();
    const unsub = realtimeClient.subscribe((ev) => {
      if (ev.type === 'presence:update' || ev.type === 'message:new' || ev.type === 'message:deleted') {
        if (activeTab === 'dashboard') loadDashboard();
        if (activeTab === 'class_group') loadClassGroupData();
      }
      if (ev.type === 'settings:updated') {
        onSettingsUpdated(ev.settings);
      }
    });
    return () => {
      unsub();
    };
  }, [activeTab, loadDashboard, loadClassGroupData, onSettingsUpdated]);

  useEffect(() => {
    if (activeTab === 'dashboard') loadDashboard();
    else if (activeTab === 'class_group') loadClassGroupData();
    else if (activeTab === 'conversations') loadConversations();
    else if (activeTab === 'messages') loadAllMessages();
    else if (activeTab === 'announcements') loadAnnouncements();
    else if (activeTab === 'audit_logs') loadAuditLogs();
  }, [
    activeTab,
    loadDashboard,
    loadClassGroupData,
    loadConversations,
    loadAllMessages,
    loadAnnouncements,
    loadAuditLogs,
  ]);

  async function saveSettingsPatch(patch: Partial<AppSettings>) {
    const res = await apiFetch<{ settings: AppSettings }>('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    onSettingsUpdated(res.settings);
    loadDashboard();
  }

  function requestDeleteMessage(messageId: string, preview: string, afterDelete: () => Promise<void>) {
    setConfirmDialog({
      title: 'Delete Classroom Message?',
      description: `This will permanently remove the message${preview ? ` ("${preview.slice(0, 60)}")` : ''} for all participants and record an audit log entry.`,
      confirmLabel: 'Delete Message',
      danger: true,
      onConfirm: async () => {
        await apiFetch(`/api/admin/messages/${messageId}`, { method: 'DELETE' });
        await afterDelete();
        loadDashboard();
      },
    });
  }

  async function handleSaveClassGroupInfo(e: FormEvent) {
    e.preventDefault();
    setGroupSaving(true);
    setGroupNotice(null);
    setActionError(null);
    try {
      await saveSettingsPatch({
        groupName: groupNameDraft.trim() || 'Class Group',
        groupImage: groupImageDraft,
      });
      setGroupNotice('Class Group settings updated.');
    } catch (err) {
      reportAdminError(err, 'Failed to update Class Group settings.');
    } finally {
      setGroupSaving(false);
    }
  }

  async function handlePostGroupMessage(e: FormEvent) {
    e.preventDefault();
    if (!groupInput.trim()) return;
    setGroupNotice(null);
    setActionError(null);
    try {
      await apiFetch('/api/admin/class-group/messages', {
        method: 'POST',
        body: JSON.stringify({ content: groupInput.trim(), isPinned: groupPinPost }),
      });
      setGroupInput('');
      setGroupPinPost(false);
      await loadClassGroupData();
    } catch (err) {
      reportAdminError(err, 'Failed to post Class Group message.');
    }
  }

  async function handleTogglePinMessage(messageId: string) {
    setActionError(null);
    try {
      await apiFetch(`/api/admin/messages/${messageId}/pin`, { method: 'POST' });
      await loadClassGroupData();
      if (activeTab === 'messages') await loadAllMessages();
    } catch (err) {
      reportAdminError(err, 'Failed to update message pin status.');
    }
  }

  async function handleToggleMemberInGroup(student: AdminStudentRecord) {
    setActionError(null);
    try {
      await apiFetch(`/api/admin/students/${student.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ inClassGroup: !student.inClassGroup }),
      });
      await loadClassGroupData();
    } catch (err) {
      reportAdminError(err, 'Failed to update Class Group membership.');
    }
  }

  async function handleSaveAnnouncement(e: FormEvent) {
    e.preventDefault();
    setAnnError(null);
    setAnnNotice(null);
    if (!annContent.trim()) {
      setAnnError('Please enter an announcement message.');
      return;
    }
    if (annScope === 'selected' && annTargetIds.length === 0) {
      setAnnError('Select at least one student for a targeted announcement.');
      return;
    }

    setAnnSaving(true);
    try {
      if (editingAnn) {
        await apiFetch(`/api/admin/announcements/${editingAnn.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title: annTitle.trim() || 'CLASS ANNOUNCEMENT',
            content: annContent.trim(),
            targetScope: annScope,
            targetStudentIds: annScope === 'selected' ? annTargetIds : [],
            isPinned: annPinned,
          }),
        });
        setAnnNotice('Announcement updated.');
      } else {
        await apiFetch('/api/admin/announcements', {
          method: 'POST',
          body: JSON.stringify({
            title: annTitle.trim() || 'CLASS ANNOUNCEMENT',
            content: annContent.trim(),
            targetScope: annScope,
            targetStudentIds: annScope === 'selected' ? annTargetIds : [],
            isPinned: annPinned,
          }),
        });
        setAnnNotice('Announcement published to classroom.');
      }
      setEditingAnn(null);
      setAnnTitle('CLASS ANNOUNCEMENT');
      setAnnContent('');
      setAnnScope('all');
      setAnnTargetIds([]);
      setAnnPinned(false);
      await loadAnnouncements();
      loadDashboard();
    } catch (err) {
      setAnnError(err instanceof ApiError ? err.message : 'Failed to save announcement.');
    } finally {
      setAnnSaving(false);
    }
  }

  async function handleTogglePinAnnouncement(ann: AnnouncementRecord) {
    setAnnError(null);
    try {
      await apiFetch(`/api/admin/announcements/${ann.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isPinned: !ann.isPinned }),
      });
      await loadAnnouncements();
    } catch (err) {
      setAnnError(err instanceof ApiError ? err.message : 'Failed to update announcement pin.');
    }
  }

  function requestDeleteAnnouncement(ann: AnnouncementRecord) {
    setConfirmDialog({
      title: 'Delete Announcement?',
      description: `Remove "${ann.title}" from student announcement feeds? This action cannot be undone.`,
      confirmLabel: 'Delete Announcement',
      danger: true,
      onConfirm: async () => {
        await apiFetch(`/api/admin/announcements/${ann.id}`, { method: 'DELETE' });
        await loadAnnouncements();
        loadDashboard();
      },
    });
  }

  async function handleSavePermissions() {
    const enablingRegistration = !settings.allowRegistration && permDraft.allowRegistration;
    const disablingMessaging =
      (settings.allowMessaging && !permDraft.allowMessaging) ||
      (settings.allowPrivateMessaging && !permDraft.allowPrivateMessaging) ||
      (settings.allowGroupMessaging && !permDraft.allowGroupMessaging);

    const applySave = async () => {
      setPermSaving(true);
      setPermNotice(null);
      setActionError(null);
      try {
        await saveSettingsPatch(permDraft);
        setPermNotice('Classroom permissions updated and pushed to active sessions.');
      } catch (err) {
        reportAdminError(err, 'Failed to save permissions.');
      } finally {
        setPermSaving(false);
      }
    };

    if (enablingRegistration || disablingMessaging) {
      setConfirmDialog({
        title: 'Confirm Critical Permission Change',
        description: enablingRegistration
          ? 'Enabling self-registration allows students to submit pending account requests from the login screen (accounts still require your approval). Continue?'
          : 'You are pausing or restricting classroom messaging. Active students will immediately be blocked from sending messages in restricted channels. Continue?',
        confirmLabel: 'Apply Permissions',
        danger: false,
        onConfirm: applySave,
      });
      return;
    }

    await applySave();
  }

  async function handleSaveGeneralSettings(e: FormEvent) {
    e.preventDefault();
    setGenSaving(true);
    setGenNotice(null);
    setActionError(null);
    try {
      await saveSettingsPatch(genDraft);
      setGenNotice('Application settings updated.');
    } catch (err) {
      reportAdminError(err, 'Failed to save application settings.');
    } finally {
      setGenSaving(false);
    }
  }

  async function handleSaveAdminProfile(e: FormEvent) {
    e.preventDefault();
    setProfError(null);
    setProfNotice(null);

    if (profNewPwd && profNewPwd !== profConfirmPwd) {
      setProfError('New password and confirmation do not match.');
      return;
    }

    setProfSaving(true);
    try {
      const res = await apiFetch<{ user: AuthUser; token?: string }>('/api/admin/profile', {
        method: 'PUT',
        body: JSON.stringify({
          name: profName.trim() || 'Classroom Administrator',
          avatarUrl: profAvatar,
          currentPassword: profCurrentPwd || undefined,
          newPassword: profNewPwd || undefined,
          confirmPassword: profConfirmPwd || undefined,
        }),
      });
      if (res.token) {
        setAuthToken(res.token);
      }
      onUserUpdated(res.user);
      setProfCurrentPwd('');
      setProfNewPwd('');
      setProfConfirmPwd('');
      setProfNotice('Administrator profile updated.');
    } catch (err) {
      setProfError(err instanceof ApiError ? err.message : 'Failed to update profile.');
    } finally {
      setProfSaving(false);
    }
  }

  async function handleLogoUpload(
    e: ChangeEvent<HTMLInputElement>,
    setter: (dataUrl: string) => void
  ) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await compressImageFile(file, 360);
      setter(dataUrl);
    } catch {
      // Ignore invalid image
    }
  }

  const maxDaily = stats
    ? Math.max(1, ...stats.dailyMessages.map((d) => d.count))
    : 1;

  function renderSidebarContent(isMobile = false) {
    return (
      <div className="flex flex-col h-full">
        <div className="px-4 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandLogo src={settings.appLogo} name={settings.appName} size="md" />
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {settings.appName}
              </p>
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                Admin Console
              </p>
            </div>
          </div>
          {isMobile && (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setActiveTab(id);
                  setMobileMenuOpen(false);
                }}
                style={
                  active
                    ? {
                        backgroundColor: 'var(--mc-secondary)',
                        color: 'var(--mc-primary)',
                      }
                    : undefined
                }
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'font-semibold'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex items-center gap-2.5 px-2 py-1.5">
            <Avatar name={user.name} src={user.avatarUrl} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                {user.name}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {user.email || 'admin@gmail.com'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>Logout</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="min-h-screen flex overflow-x-hidden bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
      style={{ backgroundColor: 'var(--mc-bg)' }}
    >
      {/* Desktop Sidebar */}
      <aside
        className="hidden lg:flex w-64 shrink-0 flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 sticky top-0 h-screen"
        style={{ backgroundColor: 'var(--mc-sidebar)' }}
      >
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[85vw] bg-white dark:bg-slate-900 h-full shadow-xl border-r border-slate-200 dark:border-slate-800">
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 backdrop-blur-sm flex items-center justify-between gap-3 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-1 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="text-base font-bold text-slate-900 dark:text-white truncate">
              {NAV_ITEMS.find((n) => n.id === activeTab)?.label || 'Admin Console'}
            </h1>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="hidden sm:inline truncate">{settings.className}</span>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {actionError && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-sm text-red-700 dark:text-red-300 flex items-center justify-between gap-3"
            >
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                aria-label="Dismiss error"
                className="cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* 1. DASHBOARD */}
          {activeTab === 'dashboard' && (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                    Classroom Overview
                  </h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    Real-time snapshot of student accounts, online presence, and classroom communication.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadDashboard}
                  className="h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer w-fit"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${statsLoading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
                {[
                  { label: 'Total Students', value: stats?.totalStudents ?? 0, sub: `${stats?.activeStudents ?? 0} active` },
                  { label: 'Online Right Now', value: stats?.onlineStudents ?? 0, sub: 'Live WebSocket sessions' },
                  { label: 'Restricted / Disabled', value: (stats?.restrictedStudents ?? 0) + (stats?.disabledStudents ?? 0), sub: `${stats?.restrictedStudents ?? 0} restricted · ${stats?.disabledStudents ?? 0} disabled` },
                  { label: 'Total Messages', value: stats?.totalMessages ?? 0, sub: `${stats?.totalConversations ?? 0} chats · ${stats?.totalAnnouncements ?? 0} announcements` },
                ].map((kpi) => (
                  <div
                    key={kpi.label}
                    className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4"
                  >
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      {kpi.label}
                    </p>
                    <p className="mt-1.5 text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
                      {kpi.value}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {kpi.sub}
                    </p>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* 7-Day Activity Chart */}
                <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                        7-Day Messaging Volume
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Daily messages across Class Group and 1-to-1 chats
                      </p>
                    </div>
                    <Activity className="w-4 h-4 text-slate-400" />
                  </div>

                  <div className="h-44 flex items-end justify-between gap-2 pt-4">
                    {(stats?.dailyMessages || []).map((day) => {
                      const pct = Math.max(8, Math.round((day.count / maxDaily) * 100));
                      return (
                        <div key={day.date} className="flex-1 flex flex-col items-center gap-2 h-full justify-end">
                          <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                            {day.count}
                          </span>
                          <div className="w-full max-w-[38px] h-28 bg-slate-100 dark:bg-slate-800 rounded-lg flex items-end overflow-hidden">
                            <div
                              className="w-full rounded-t-lg transition-all duration-300"
                              style={{
                                height: `${pct}%`,
                                backgroundColor: 'var(--mc-primary)',
                              }}
                            />
                          </div>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">
                            {day.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Recent Activity */}
                <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      Recent Audit Activity
                    </h3>
                    <button
                      type="button"
                      onClick={() => setActiveTab('audit_logs')}
                      className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      View All
                    </button>
                  </div>

                  <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                    {(stats?.recentActivity || []).length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">
                        No administrative actions recorded yet.
                      </p>
                    ) : (
                      (stats?.recentActivity || []).map((item) => (
                        <div
                          key={item.id}
                          className="pb-2.5 border-b border-slate-100 dark:border-slate-800 last:border-0 last:pb-0"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-mono font-semibold text-slate-800 dark:text-slate-200">
                              {item.action}
                            </span>
                            <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                              {formatDateTime(item.createdAt)}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 line-clamp-2">
                            {item.details}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 2. STUDENTS */}
          {activeTab === 'students' && (
            <StudentManagementTab onDataChanged={loadDashboard} />
          )}

          {/* 3. CLASS GROUP */}
          {activeTab === 'class_group' && (
            <div className="space-y-6">
              <div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                  Class Group Management
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Manage the permanent classroom group chat, post pinned notices, moderate messages, and control student membership.
                </p>
              </div>

              {groupNotice && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-sm text-emerald-800 dark:text-emerald-200">
                  {groupNotice}
                </div>
              )}

              <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
                {/* Group Identity + Members */}
                <div className="xl:col-span-5 space-y-5">
                  <form
                    onSubmit={handleSaveClassGroupInfo}
                    className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4"
                  >
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      Group Name & Image
                    </h3>
                    <div className="flex items-center gap-4">
                      <BrandLogo src={groupImageDraft} name={groupNameDraft} size="lg" />
                      <div className="flex flex-wrap gap-2">
                        <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                          <Camera className="w-3.5 h-3.5" />
                          <span>Change Image</span>
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            onChange={(e) => handleLogoUpload(e, setGroupImageDraft)}
                            className="hidden"
                          />
                        </label>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Group Name
                      </label>
                      <input
                        type="text"
                        value={groupNameDraft}
                        onChange={(e) => setGroupNameDraft(e.target.value)}
                        className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm"
                        required
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={groupSaving}
                      style={{ backgroundColor: 'var(--mc-button)', color: 'var(--mc-button-text, #FFFFFF)' }}
                      className="h-10 px-4 rounded-xl text-xs font-semibold cursor-pointer hover:opacity-95 disabled:opacity-60"
                    >
                      {groupSaving ? 'Saving...' : 'Save Group Info'}
                    </button>
                  </form>

                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-3">
                      Student Group Membership ({groupStudents.filter((s) => s.inClassGroup).length}/{groupStudents.length})
                    </h3>
                    <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                      {groupStudents.length === 0 ? (
                        <p className="text-xs text-slate-500 py-4 text-center">No active students yet.</p>
                      ) : (
                        groupStudents.map((stu) => (
                          <div key={stu.id} className="py-2.5 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <Avatar name={stu.name} src={stu.avatarUrl} size="sm" />
                              <div className="min-w-0">
                                <p className="text-xs font-semibold truncate">{stu.name}</p>
                                <p className="text-[11px] text-slate-500 truncate">@{stu.username}</p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleToggleMemberInGroup(stu)}
                              className={`px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                                stu.inClassGroup
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              {stu.inClassGroup ? 'In Group' : 'Removed'}
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>

                {/* Group Feed + Admin Message Composer */}
                <div className="xl:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col">
                  <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      Class Group Messages
                    </h3>
                    <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {groupMessages.length} recent
                    </span>
                  </div>

                  <div className="p-4 space-y-3 max-h-[420px] overflow-y-auto bg-slate-50/50 dark:bg-slate-950/30">
                    {groupMessages.length === 0 ? (
                      <p className="text-xs text-slate-500 text-center py-8">
                        No messages in Class Group yet.
                      </p>
                    ) : (
                      groupMessages.map((m) => (
                        <div
                          key={m.id}
                          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 flex items-start justify-between gap-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-bold text-slate-900 dark:text-white">
                                {m.senderName || 'Student'}
                              </span>
                              {m.senderRole === 'admin' && (
                                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300">
                                  Admin
                                </span>
                              )}
                              {m.isPinned && (
                                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300">
                                  Pinned
                                </span>
                              )}
                              <span className="text-[11px] text-slate-400 tabular-nums">
                                {formatDateTime(m.createdAt)}
                              </span>
                            </div>
                            {m.attachment && (
                              <div className="mt-2">
                                <MessageAttachmentView attachment={m.attachment} isAdmin compact />
                              </div>
                            )}
                            {m.content && (
                              <p className="text-sm text-slate-700 dark:text-slate-200 mt-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                                {m.content}
                              </p>
                            )}
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleTogglePinMessage(m.id)}
                              title={m.isPinned ? 'Unpin message' : 'Pin message'}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-amber-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              {m.isPinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                requestDeleteMessage(m.id, m.content, loadClassGroupData)
                              }
                              title="Delete message"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  <form
                    onSubmit={handlePostGroupMessage}
                    className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5"
                  >
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={groupInput}
                        onChange={(e) => setGroupInput(e.target.value)}
                        placeholder="Send an official administrator message to Class Group..."
                        className="flex-1 h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm"
                      />
                      <button
                        type="submit"
                        disabled={!groupInput.trim()}
                        style={{ backgroundColor: 'var(--mc-button)', color: 'var(--mc-button-text, #FFFFFF)' }}
                        className="h-10 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Post</span>
                      </button>
                    </div>
                    <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={groupPinPost}
                        onChange={(e) => setGroupPinPost(e.target.checked)}
                        className="w-4 h-4 rounded border-slate-300"
                      />
                      <span>Pin message to top of Class Group</span>
                    </label>
                  </form>
                </div>
              </div>
            </div>
          )}

          {/* 4. CONVERSATIONS */}
          {activeTab === 'conversations' && (
            <div className="space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                    Private Conversations Oversight
                  </h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    Inspect private student-to-student conversations for classroom safety and moderation.
                  </p>
                </div>
                <div className="relative w-full sm:w-72">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={convSearch}
                    onChange={(e) => setConvSearch(e.target.value)}
                    placeholder="Search students or messages..."
                    className="w-full h-10 pl-10 pr-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                  {convLoading ? (
                    <p className="p-6 text-center text-xs text-slate-500">Loading conversations...</p>
                  ) : conversations.length === 0 ? (
                    <p className="p-8 text-center text-xs text-slate-500">No private conversations found.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[540px] overflow-y-auto">
                      {conversations.map((conv) => {
                        const active = selectedConv?.id === conv.id;
                        return (
                          <button
                            key={conv.id}
                            type="button"
                            onClick={() => {
                              setSelectedConv(conv);
                              loadSelectedConvMessages(conv.id);
                            }}
                            className={`w-full text-left p-4 transition-colors cursor-pointer ${
                              active
                                ? 'bg-blue-50/70 dark:bg-blue-950/30'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                                {conv.participant1.name} &amp; {conv.participant2.name}
                              </p>
                              <span className="text-[11px] font-medium text-slate-500 tabular-nums shrink-0">
                                {conv.messageCount} msgs
                              </span>
                            </div>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-1">
                              {conv.lastMessagePreview || 'No messages yet'}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                  {!selectedConv ? (
                    <div className="p-12 text-center text-sm text-slate-500 dark:text-slate-400">
                      Select a conversation on the left to view and moderate messages.
                    </div>
                  ) : (
                    <div>
                      <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                          {selectedConv.participant1.name} (@{selectedConv.participant1.username}) ↔{' '}
                          {selectedConv.participant2.name} (@{selectedConv.participant2.username})
                        </h3>
                      </div>
                      <div className="p-4 space-y-2.5 max-h-[480px] overflow-y-auto">
                        {convMessages.length === 0 ? (
                          <p className="text-xs text-slate-500 text-center py-8">No messages in this conversation.</p>
                        ) : (
                          convMessages.map((m) => (
                            <div
                              key={m.id}
                              className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                                    {m.senderName}
                                  </span>
                                  <span className="text-[11px] text-slate-400 tabular-nums">
                                    {formatDateTime(m.createdAt)}
                                  </span>
                                </div>
                                {m.attachment && (
                                  <div className="mt-2">
                                    <MessageAttachmentView attachment={m.attachment} isAdmin compact />
                                  </div>
                                )}
                                {m.content && (
                                  <p className="text-sm text-slate-700 dark:text-slate-200 mt-1 break-words [overflow-wrap:anywhere]">
                                    {m.content}
                                  </p>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  requestDeleteMessage(m.id, m.content, async () => {
                                    await loadSelectedConvMessages(selectedConv.id);
                                    await loadConversations();
                                  })
                                }
                                title="Delete message"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer shrink-0"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 5. MESSAGES MODERATION */}
          {activeTab === 'messages' && (
            <div className="space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                    Message Moderation
                  </h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    Search recent messages across Class Group and private chats. Delete inappropriate messages anytime.
                  </p>
                </div>
                <div className="relative w-full sm:w-72">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={msgSearch}
                    onChange={(e) => setMsgSearch(e.target.value)}
                    placeholder="Filter by text or student name..."
                    className="w-full h-10 pl-10 pr-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
              </div>

              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                {msgLoading ? (
                  <p className="p-8 text-center text-sm text-slate-500">Loading messages...</p>
                ) : allMessages.length === 0 ? (
                  <p className="p-10 text-center text-sm text-slate-500">No messages match your search.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-semibold text-slate-500 dark:text-slate-400">
                          <th className="py-3 px-4">From</th>
                          <th className="py-3 px-4">To / Channel</th>
                          <th className="py-3 px-4">Message</th>
                          <th className="py-3 px-4">Sent</th>
                          <th className="py-3 px-4 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                        {allMessages.map((m) => (
                          <tr key={m.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                            <td className="py-3 px-4 whitespace-nowrap">
                              <p className="font-semibold text-slate-900 dark:text-white text-xs">
                                {m.senderName}
                              </p>
                              <p className="text-[11px] text-slate-500 font-mono">@{m.senderUsername}</p>
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap text-xs text-slate-600 dark:text-slate-300">
                              {m.conversationId === 'class_group_main' ? 'Class Group' : m.receiverName}
                            </td>
                            <td className="py-3 px-4 max-w-md space-y-1.5">
                              {m.attachment && (
                                <MessageAttachmentView attachment={m.attachment} isAdmin compact />
                              )}
                              {m.content && (
                                <p className="text-xs text-slate-800 dark:text-slate-200 break-words [overflow-wrap:anywhere] line-clamp-2">
                                  {m.content}
                                </p>
                              )}
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap text-xs text-slate-500 tabular-nums">
                              {formatDateTime(m.createdAt)}
                            </td>
                            <td className="py-3 px-4 text-right">
                              <button
                                type="button"
                                onClick={() => requestDeleteMessage(m.id, m.content, loadAllMessages)}
                                className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                                title="Delete message"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 6. ANNOUNCEMENTS */}
          {activeTab === 'announcements' && (
            <div className="space-y-6">
              <div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                  Classroom Announcements
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Broadcast official notices to the entire class or specific students, with optional pinning.
                </p>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <form
                  onSubmit={handleSaveAnnouncement}
                  className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      {editingAnn ? 'Edit Announcement' : 'New Announcement'}
                    </h3>
                    {editingAnn && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAnn(null);
                          setAnnTitle('CLASS ANNOUNCEMENT');
                          setAnnContent('');
                          setAnnScope('all');
                          setAnnTargetIds([]);
                          setAnnPinned(false);
                        }}
                        className="text-xs text-slate-500 hover:underline cursor-pointer"
                      >
                        Cancel Edit
                      </button>
                    )}
                  </div>

                  {annError && (
                    <div className="rounded-xl border border-red-200 bg-red-50 dark:bg-red-950/40 dark:border-red-900/60 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                      {annError}
                    </div>
                  )}
                  {annNotice && (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 dark:bg-emerald-950/40 dark:border-emerald-900/60 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
                      {annNotice}
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Title
                    </label>
                    <input
                      type="text"
                      value={annTitle}
                      onChange={(e) => setAnnTitle(e.target.value)}
                      className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Message
                    </label>
                    <textarea
                      rows={4}
                      value={annContent}
                      onChange={(e) => setAnnContent(e.target.value)}
                      placeholder="Write your classroom announcement..."
                      className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm resize-none"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Audience
                    </label>
                    <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
                      {(['all', 'selected'] as const).map((scope) => (
                        <button
                          key={scope}
                          type="button"
                          onClick={() => setAnnScope(scope)}
                          className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                            annScope === scope
                              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {scope === 'all' ? 'Entire Class' : 'Selected Students'}
                        </button>
                      ))}
                    </div>
                  </div>

                  {annScope === 'selected' && (
                    <div className="max-h-40 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-xl p-2.5 space-y-1.5">
                      {annStudents.map((stu) => {
                        const checked = annTargetIds.includes(stu.id);
                        return (
                          <label
                            key={stu.id}
                            className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setAnnTargetIds((prev) =>
                                  e.target.checked
                                    ? [...prev, stu.id]
                                    : prev.filter((id) => id !== stu.id)
                                )
                              }
                              className="w-4 h-4 rounded border-slate-300"
                            />
                            <span>
                              {stu.name} (@{stu.username})
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}

                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={annPinned}
                      onChange={(e) => setAnnPinned(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300"
                    />
                    <span>Pin announcement banner at top of student chat</span>
                  </label>

                  <button
                    type="submit"
                    disabled={annSaving}
                    style={{ backgroundColor: 'var(--mc-button)', color: 'var(--mc-button-text, #FFFFFF)' }}
                    className="w-full h-10 rounded-xl text-xs font-semibold hover:opacity-95 disabled:opacity-60 cursor-pointer"
                  >
                    {annSaving
                      ? 'Publishing...'
                      : editingAnn
                        ? 'Save Announcement'
                        : 'Send Announcement'}
                  </button>
                </form>

                <div className="lg:col-span-7 space-y-3">
                  {announcements.length === 0 ? (
                    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center text-sm text-slate-500">
                      No announcements published yet.
                    </div>
                  ) : (
                    announcements.map((ann) => (
                      <div
                        key={ann.id}
                        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                                {ann.title}
                              </h4>
                              {ann.isPinned && (
                                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
                                  Pinned
                                </span>
                              )}
                              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                {ann.targetScope === 'all'
                                  ? 'Entire Class'
                                  : `${ann.targetStudentIds.length} student(s)`}
                              </span>
                            </div>
                            <p className="text-sm text-slate-700 dark:text-slate-300 mt-1.5 whitespace-pre-wrap">
                              {ann.content}
                            </p>
                            <p className="text-[11px] text-slate-400 mt-2 tabular-nums">
                              Posted {formatDateTime(ann.createdAt)}
                            </p>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleTogglePinAnnouncement(ann)}
                              title={ann.isPinned ? 'Unpin' : 'Pin'}
                              className="p-2 rounded-lg text-slate-400 hover:text-amber-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              {ann.isPinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingAnn(ann);
                                setAnnTitle(ann.title);
                                setAnnContent(ann.content);
                                setAnnScope(ann.targetScope);
                                setAnnTargetIds(ann.targetStudentIds);
                                setAnnPinned(ann.isPinned);
                              }}
                              title="Edit"
                              className="p-2 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => requestDeleteAnnouncement(ann)}
                              title="Delete"
                              className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 7. APPEARANCE */}
          {activeTab === 'appearance' && (
            <AdminAppearanceTab settings={settings} onSave={saveSettingsPatch} />
          )}

          {/* 8. PERMISSIONS */}
          {activeTab === 'permissions' && (
            <div className="max-w-3xl space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                    Classroom Feature Permissions
                  </h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    Control what students are permitted to do across MAGIC CHAT. Changes apply live.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleSavePermissions}
                  disabled={permSaving}
                  style={{ backgroundColor: 'var(--mc-button)', color: 'var(--mc-button-text, #FFFFFF)' }}
                  className="h-10 px-5 rounded-xl text-xs font-semibold inline-flex items-center gap-2 hover:opacity-95 disabled:opacity-60 cursor-pointer shrink-0"
                >
                  <Check className="w-4 h-4" />
                  <span>{permSaving ? 'Saving...' : 'Save Permissions'}</span>
                </button>
              </div>

              {permNotice && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-sm text-emerald-800 dark:text-emerald-200">
                  {permNotice}
                </div>
              )}

              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl divide-y divide-slate-100 dark:divide-slate-800">
                {(
                  [
                    {
                      key: 'allowMessaging',
                      label: 'Classroom Messaging Master Switch',
                      desc: 'Allow active students to send messages anywhere in MAGIC CHAT.',
                    },
                    {
                      key: 'allowPrivateMessaging',
                      label: 'Private 1-to-1 Student Chat',
                      desc: 'Allow approved classmates to start and send private direct messages.',
                    },
                    {
                      key: 'allowGroupMessaging',
                      label: 'Class Group Messaging',
                      desc: 'Allow students to post messages inside the Class Group.',
                    },
                    {
                      key: 'allowEmoji',
                      label: 'Emoji Picker & Reactions',
                      desc: 'Allow emoji insertion and message reactions.',
                    },
                    {
                      key: 'allowMessageEdit',
                      label: 'Edit Own Messages',
                      desc: 'Students can edit their sent messages (labeled "Edited").',
                    },
                    {
                      key: 'allowMessageDelete',
                      label: 'Delete Own Messages',
                      desc: 'Students can delete their own messages.',
                    },
                    {
                      key: 'allowFileSharing',
                      label: 'Attachments & File Sharing',
                      desc: 'Allow safe PNG, JPG, GIF, WEBP, PDF, and TXT uploads up to 1.5MB.',
                    },
                    {
                      key: 'allowReadReceipts',
                      label: 'Read Receipts',
                      desc: 'Show delivered and read indicators.',
                    },
                    {
                      key: 'allowTypingIndicator',
                      label: 'Typing Indicators',
                      desc: 'Show live typing indicators in conversations.',
                    },
                    {
                      key: 'allowProfileEdit',
                      label: 'Student Profile Editing',
                      desc: 'Allow students to update their own profile photo and bio.',
                    },
                    {
                      key: 'allowRegistration',
                      label: 'Pending Self-Registration Requests (Default OFF)',
                      desc: 'When OFF (recommended), only accounts you create exist. When ON, new requests stay pending until approved.',
                    },
                  ] as const
                ).map(({ key, label, desc }) => (
                  <label
                    key={key}
                    className="flex items-center justify-between gap-4 p-4 sm:px-5 cursor-pointer hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white">
                        {label}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {desc}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={permDraft[key]}
                      onChange={(e) =>
                        setPermDraft((prev) => ({ ...prev, [key]: e.target.checked }))
                      }
                      className="w-5 h-5 rounded border-slate-300 shrink-0 cursor-pointer"
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* 9. GENERAL SETTINGS */}
          {activeTab === 'settings' && (
            <div className="max-w-2xl space-y-6">
              <div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                  Application & Branding Settings
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Update the classroom title, welcome subtitle, app logo, and Class Group branding.
                </p>
              </div>

              {genNotice && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-sm text-emerald-800 dark:text-emerald-200">
                  {genNotice}
                </div>
              )}

              <form
                onSubmit={handleSaveGeneralSettings}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-5"
              >
                <div className="flex items-center gap-4">
                  <BrandLogo src={genDraft.appLogo} name={genDraft.appName} size="lg" />
                  <div>
                    <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Application Logo
                    </p>
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                      <Camera className="w-3.5 h-3.5" />
                      <span>Upload Logo</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        onChange={(e) =>
                          handleLogoUpload(e, (url) =>
                            setGenDraft((prev) => ({ ...prev, appLogo: url }))
                          )
                        }
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Application Name
                    </label>
                    <input
                      type="text"
                      value={genDraft.appName}
                      onChange={(e) => setGenDraft((p) => ({ ...p, appName: e.target.value }))}
                      className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Classroom Name
                    </label>
                    <input
                      type="text"
                      value={genDraft.className}
                      onChange={(e) => setGenDraft((p) => ({ ...p, className: e.target.value }))}
                      className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm"
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Welcome Subtitle
                  </label>
                  <input
                    type="text"
                    value={genDraft.welcomeMessage}
                    onChange={(e) => setGenDraft((p) => ({ ...p, welcomeMessage: e.target.value }))}
                    className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Class Group Name
                  </label>
                  <input
                    type="text"
                    value={genDraft.groupName}
                    onChange={(e) => setGenDraft((p) => ({ ...p, groupName: e.target.value }))}
                    className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm"
                    required
                  />
                </div>

                <button
                  type="submit"
                  disabled={genSaving}
                  style={{ backgroundColor: 'var(--mc-button)', color: 'var(--mc-button-text, #FFFFFF)' }}
                  className="h-10 px-5 rounded-xl text-xs font-semibold hover:opacity-95 disabled:opacity-60 cursor-pointer"
                >
                  {genSaving ? 'Saving...' : 'Save Application Settings'}
                </button>
              </form>
            </div>
          )}

          {/* 10. AUDIT LOGS */}
          {activeTab === 'audit_logs' && (
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                    Security & Audit Logs
                  </h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    Immutable record of administrative actions. Passwords are never logged.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadAuditLogs}
                  className="h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${auditLoading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                {auditLoading ? (
                  <p className="p-8 text-center text-sm text-slate-500">Loading audit logs...</p>
                ) : auditLogs.length === 0 ? (
                  <p className="p-8 text-center text-sm text-slate-500">No audit entries yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-semibold text-slate-500 dark:text-slate-400">
                          <th className="py-3 px-4">Time</th>
                          <th className="py-3 px-4">Action</th>
                          <th className="py-3 px-4">Actor</th>
                          <th className="py-3 px-4">Details</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                        {auditLogs.map((log) => (
                          <tr key={log.id}>
                            <td className="py-3 px-4 whitespace-nowrap text-slate-500 tabular-nums">
                              {formatDateTime(log.createdAt)}
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap font-mono font-semibold text-slate-900 dark:text-white">
                              {log.action}
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap text-slate-600 dark:text-slate-300">
                              {log.actorEmail}
                            </td>
                            <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                              {log.details}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 11. ADMIN PROFILE */}
          {activeTab === 'profile' && (
            <div className="max-w-xl space-y-6">
              <div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                  Administrator Profile
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Manage your administrator display name, photo, and credentials.
                </p>
              </div>

              {profError && (
                <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-sm text-red-700 dark:text-red-300">
                  {profError}
                </div>
              )}
              {profNotice && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-sm text-emerald-800 dark:text-emerald-200">
                  {profNotice}
                </div>
              )}

              <form
                onSubmit={handleSaveAdminProfile}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-5"
              >
                <div className="flex items-center gap-4">
                  <Avatar name={profName} src={profAvatar} size="lg" />
                  <div className="flex items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                      <Camera className="w-3.5 h-3.5" />
                      <span>Change Photo</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        onChange={(e) => handleLogoUpload(e, (url) => setProfAvatar(url))}
                        className="hidden"
                      />
                    </label>
                    {profAvatar && (
                      <button
                        type="button"
                        onClick={() => setProfAvatar(null)}
                        className="text-xs text-red-600 hover:underline cursor-pointer"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Administrator Email
                  </label>
                  <input
                    type="email"
                    value={user.email || 'admin@gmail.com'}
                    readOnly
                    className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-sm text-slate-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Display Name
                  </label>
                  <input
                    type="text"
                    value={profName}
                    onChange={(e) => setProfName(e.target.value)}
                    className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm"
                    required
                  />
                </div>

                <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Lock className="w-4 h-4" />
                      <span>Change Admin Password</span>
                    </h3>
                    {!user.passwordManagedByEnv && (
                      <button
                        type="button"
                        onClick={() => setProfShowPwd((p) => !p)}
                        className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                      >
                        {profShowPwd ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        <span>{profShowPwd ? 'Hide' : 'Show'}</span>
                      </button>
                    )}
                  </div>

                  {user.passwordManagedByEnv ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Your administrator password is configured via the <code className="font-mono">ADMIN_PASSWORD</code> environment secret and cannot be changed from this form.
                    </p>
                  ) : (
                    <>
                      <input
                        type={profShowPwd ? 'text' : 'password'}
                        value={profCurrentPwd}
                        onChange={(e) => setProfCurrentPwd(e.target.value)}
                        placeholder="Current password (leave blank to keep unchanged)"
                        className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm"
                      />
                      <input
                        type={profShowPwd ? 'text' : 'password'}
                        value={profNewPwd}
                        onChange={(e) => setProfNewPwd(e.target.value)}
                        placeholder="New password (min. 8 characters)"
                        className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm"
                      />
                      <input
                        type={profShowPwd ? 'text' : 'password'}
                        value={profConfirmPwd}
                        onChange={(e) => setProfConfirmPwd(e.target.value)}
                        placeholder="Confirm new password"
                        className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm"
                      />
                    </>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={profSaving}
                  style={{ backgroundColor: 'var(--mc-button)', color: 'var(--mc-button-text, #FFFFFF)' }}
                  className="h-10 px-5 rounded-xl text-xs font-semibold hover:opacity-95 disabled:opacity-60 cursor-pointer"
                >
                  {profSaving ? 'Saving...' : 'Save Admin Profile'}
                </button>
              </form>
            </div>
          )}
        </main>
      </div>

      {/* Global Confirmation Modal */}
      {confirmDialog && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl p-6">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              {confirmDialog.title}
            </h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {confirmDialog.description}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={confirmLoading}
                onClick={() => setConfirmDialog(null)}
                className="px-4 h-10 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={confirmLoading}
                onClick={async () => {
                  setConfirmLoading(true);
                  try {
                    await confirmDialog.onConfirm();
                    setConfirmDialog(null);
                  } catch (err) {
                    reportAdminError(err, 'Action could not be completed.');
                    setConfirmDialog(null);
                  } finally {
                    setConfirmLoading(false);
                  }
                }}
                className={`px-4 h-10 rounded-xl text-sm font-semibold text-white disabled:opacity-50 cursor-pointer ${
                  confirmDialog.danger
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-blue-600 hover:bg-blue-700'
                }`}
              >
                {confirmLoading ? 'Working...' : confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
