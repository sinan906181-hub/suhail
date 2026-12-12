export type UserRole = 'admin' | 'student';

export type StudentStatus = 'active' | 'restricted' | 'disabled' | 'pending';

export type ThemeMode = 'light' | 'dark';
export type UserThemePreference = 'light' | 'dark' | 'system';

export type ThemePresetKey =
  | 'blue'
  | 'purple'
  | 'green'
  | 'red'
  | 'orange'
  | 'dark'
  | 'light'
  | 'custom';

export interface AppSettings {
  appName: string;
  appLogo: string;
  className: string;
  welcomeMessage: string;
  groupName: string;
  groupImage: string;
  themePreset: ThemePresetKey;
  themeMode: ThemeMode;
  primaryColor: string;
  secondaryColor: string;
  backgroundColor: string;
  chatBubbleColor: string;
  accentColor: string;
  buttonColor: string;
  sidebarColor: string;
  allowRegistration: boolean;
  allowMessaging: boolean;
  allowPrivateMessaging: boolean;
  allowGroupMessaging: boolean;
  allowProfileEdit: boolean;
  allowMessageEdit: boolean;
  allowMessageDelete: boolean;
  allowFileSharing: boolean;
  allowEmoji: boolean;
  allowReadReceipts: boolean;
  allowTypingIndicator: boolean;
  updatedAt: number;
}

export interface AuthUser {
  id: string;
  role: UserRole;
  name: string;
  username?: string;
  email?: string;
  admissionNumber?: string;
  avatarUrl: string | null;
  bio?: string;
  status?: StudentStatus;
  canMessage?: boolean;
  inClassGroup?: boolean;
  mustChangePassword?: boolean;
  lastSeenAt?: number | null;
  passwordManagedByEnv?: boolean;
}

export interface StudentPublic {
  id: string;
  name: string;
  username: string;
  admissionNumber: string;
  avatarUrl: string | null;
  bio: string;
  status: StudentStatus;
  canMessage: boolean;
  inClassGroup: boolean;
  online: boolean;
  lastSeenAt: number | null;
  lastLoginAt: number | null;
}

export interface AdminStudentRecord extends StudentPublic {
  mustChangePassword: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ReplyPreview {
  id: string;
  senderId: string;
  senderName: string;
  content: string;
  isDeleted: boolean;
}

export interface MessageAttachment {
  name: string;
  type: string;
  data: string;
}

export interface MessageReaction {
  emoji: string;
  userIds: string[];
}

export interface MessageRecord {
  id: string;
  conversationId: string;
  senderId: string;
  senderRole?: UserRole;
  receiverId: string;
  senderName?: string;
  senderAvatarUrl?: string | null;
  content: string;
  replyToId: string | null;
  replyTo?: ReplyPreview | null;
  attachment?: MessageAttachment | null;
  reactions?: MessageReaction[];
  isPinned?: boolean;
  editedAt?: number | null;
  status: 'sent' | 'delivered' | 'read';
  readAt: number | null;
  createdAt: number;
}

export interface ConversationSummary {
  id: string;
  peer: StudentPublic;
  lastMessagePreview: string | null;
  lastMessageAt: number | null;
  lastMessageSenderId: string | null;
  unreadCount: number;
  createdAt: number;
}

export interface ClassGroupSummary {
  id: string;
  name: string;
  image: string;
  memberCount: number;
  unreadCount: number;
  lastMessagePreview: string | null;
  lastMessageAt: number | null;
  lastMessageSenderName: string | null;
}

export interface AnnouncementRecord {
  id: string;
  title: string;
  content: string;
  targetScope: 'all' | 'selected';
  targetStudentIds: string[];
  isPinned: boolean;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface AdminConversationItem {
  id: string;
  participant1: {
    id: string;
    name: string;
    username: string;
    admissionNumber: string;
    status: StudentStatus;
    avatarUrl: string | null;
  };
  participant2: {
    id: string;
    name: string;
    username: string;
    admissionNumber: string;
    status: StudentStatus;
    avatarUrl: string | null;
  };
  messageCount: number;
  lastMessagePreview: string | null;
  lastMessageAt: number | null;
  createdAt: number;
}

export interface AdminMessageRecord extends MessageRecord {
  senderUsername: string;
  receiverName: string;
  receiverUsername: string;
  isDeleted: boolean;
  deletedBy: string | null;
}

export interface AuditLogRecord {
  id: string;
  actorId: string;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId: string | null;
  details: string;
  createdAt: number;
}

export interface DailyMessageStat {
  date: string;
  label: string;
  count: number;
}

export interface AdminDashboardStats {
  totalStudents: number;
  activeStudents: number;
  restrictedStudents: number;
  disabledStudents: number;
  pendingStudents: number;
  onlineStudents: number;
  totalConversations: number;
  totalMessages: number;
  totalAnnouncements: number;
  dailyMessages: DailyMessageStat[];
  recentActivity: AuditLogRecord[];
}
