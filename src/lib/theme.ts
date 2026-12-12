import type { AppSettings, ThemeMode, ThemePresetKey, UserThemePreference } from '../types';

export interface ThemePresetDefinition {
  key: Exclude<ThemePresetKey, 'custom'>;
  label: string;
  themeMode: ThemeMode;
  primaryColor: string;
  secondaryColor: string;
  backgroundColor: string;
  chatBubbleColor: string;
  accentColor: string;
  buttonColor: string;
  sidebarColor: string;
}

export const THEME_PRESETS: ThemePresetDefinition[] = [
  {
    key: 'blue',
    label: 'Blue',
    themeMode: 'light',
    primaryColor: '#2563EB',
    secondaryColor: '#EEF2FF',
    backgroundColor: '#F8FAFC',
    chatBubbleColor: '#2563EB',
    accentColor: '#4F46E5',
    buttonColor: '#2563EB',
    sidebarColor: '#FFFFFF',
  },
  {
    key: 'purple',
    label: 'Purple',
    themeMode: 'light',
    primaryColor: '#7C3AED',
    secondaryColor: '#F3E8FF',
    backgroundColor: '#FAF8FF',
    chatBubbleColor: '#7C3AED',
    accentColor: '#6D28D9',
    buttonColor: '#7C3AED',
    sidebarColor: '#FFFFFF',
  },
  {
    key: 'green',
    label: 'Green',
    themeMode: 'light',
    primaryColor: '#059669',
    secondaryColor: '#ECFDF5',
    backgroundColor: '#F7FBF9',
    chatBubbleColor: '#059669',
    accentColor: '#0D9488',
    buttonColor: '#059669',
    sidebarColor: '#FFFFFF',
  },
  {
    key: 'red',
    label: 'Red',
    themeMode: 'light',
    primaryColor: '#DC2626',
    secondaryColor: '#FEF2F2',
    backgroundColor: '#FFF9F9',
    chatBubbleColor: '#DC2626',
    accentColor: '#E11D48',
    buttonColor: '#DC2626',
    sidebarColor: '#FFFFFF',
  },
  {
    key: 'orange',
    label: 'Orange',
    themeMode: 'light',
    primaryColor: '#EA580C',
    secondaryColor: '#FFF7ED',
    backgroundColor: '#FFFAF5',
    chatBubbleColor: '#EA580C',
    accentColor: '#D97706',
    buttonColor: '#EA580C',
    sidebarColor: '#FFFFFF',
  },
  {
    key: 'dark',
    label: 'Dark',
    themeMode: 'dark',
    primaryColor: '#3B82F6',
    secondaryColor: '#1E293B',
    backgroundColor: '#020617',
    chatBubbleColor: '#2563EB',
    accentColor: '#6366F1',
    buttonColor: '#3B82F6',
    sidebarColor: '#0F172A',
  },
  {
    key: 'light',
    label: 'Light',
    themeMode: 'light',
    primaryColor: '#0F172A',
    secondaryColor: '#F1F5F9',
    backgroundColor: '#FFFFFF',
    chatBubbleColor: '#0F172A',
    accentColor: '#334155',
    buttonColor: '#0F172A',
    sidebarColor: '#F8FAFC',
  },
];

export const DEFAULT_APP_SETTINGS: AppSettings = {
  appName: 'MAGIC CHAT',
  appLogo: '/src/assets/images/magic_chat_emblem_1796896113625.jpg',
  className: 'Classroom 10-A',
  welcomeMessage: 'Private Classroom Communication',
  groupName: 'Class Group',
  groupImage: '/src/assets/images/magic_chat_emblem_1796896113625.jpg',
  themePreset: 'blue',
  themeMode: 'light',
  primaryColor: '#2563EB',
  secondaryColor: '#EEF2FF',
  backgroundColor: '#F8FAFC',
  chatBubbleColor: '#2563EB',
  accentColor: '#4F46E5',
  buttonColor: '#2563EB',
  sidebarColor: '#FFFFFF',
  allowRegistration: false,
  allowMessaging: true,
  allowPrivateMessaging: true,
  allowGroupMessaging: true,
  allowProfileEdit: true,
  allowMessageEdit: true,
  allowMessageDelete: true,
  allowFileSharing: false,
  allowEmoji: true,
  allowReadReceipts: true,
  allowTypingIndicator: true,
  updatedAt: 0,
};

const THEME_PREF_KEY = 'magic_chat_theme_pref';
const CHAT_PREF_KEY = 'magic_chat_user_chat_prefs';

export function getUserThemePreference(): UserThemePreference | null {
  try {
    const val = window.localStorage.getItem(THEME_PREF_KEY);
    if (val === 'light' || val === 'dark' || val === 'system') return val;
    return null;
  } catch {
    return null;
  }
}

export function setUserThemePreference(pref: UserThemePreference | null): void {
  try {
    if (!pref) window.localStorage.removeItem(THEME_PREF_KEY);
    else window.localStorage.setItem(THEME_PREF_KEY, pref);
  } catch {
    // Ignore storage failures
  }
}

export interface UserChatPreferences {
  readReceipts: boolean;
  notifications: boolean;
}

export function getUserChatPreferences(): UserChatPreferences {
  try {
    const raw = window.localStorage.getItem(CHAT_PREF_KEY);
    if (!raw) return { readReceipts: true, notifications: true };
    const parsed = JSON.parse(raw) as Partial<UserChatPreferences>;
    return {
      readReceipts: parsed.readReceipts !== false,
      notifications: parsed.notifications !== false,
    };
  } catch {
    return { readReceipts: true, notifications: true };
  }
}

export function setUserChatPreferences(prefs: UserChatPreferences): void {
  try {
    window.localStorage.setItem(CHAT_PREF_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage failures
  }
}

export function getContrastTextColor(hexColor: string): string {
  const clean = hexColor.replace('#', '');
  if (clean.length !== 6) return '#FFFFFF';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.65 ? '#0F172A' : '#FFFFFF';
}

export function resolveEffectiveThemeMode(settings: AppSettings): ThemeMode {
  const pref = getUserThemePreference();
  if (pref === 'dark') return 'dark';
  if (pref === 'light') return 'light';
  if (pref === 'system') {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return settings.themeMode;
}

export function applyThemeToDocument(settings: AppSettings): void {
  const root = document.documentElement;
  const effectiveMode = resolveEffectiveThemeMode(settings);
  const isDark = effectiveMode === 'dark';

  root.style.setProperty('--mc-primary', settings.primaryColor);
  root.style.setProperty('--mc-secondary', isDark && settings.themeMode === 'light' ? '#1E293B' : settings.secondaryColor);
  root.style.setProperty('--mc-bg', isDark && settings.themeMode === 'light' ? '#020617' : settings.backgroundColor);
  root.style.setProperty('--mc-sidebar', isDark && settings.themeMode === 'light' ? '#0F172A' : settings.sidebarColor);
  root.style.setProperty('--mc-bubble', settings.chatBubbleColor);
  root.style.setProperty('--mc-bubble-text', getContrastTextColor(settings.chatBubbleColor));
  root.style.setProperty('--mc-accent', settings.accentColor);
  root.style.setProperty('--mc-button', settings.buttonColor);
  root.style.setProperty('--mc-button-text', getContrastTextColor(settings.buttonColor));

  if (isDark) {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }

  document.title = `${settings.appName} — ${settings.welcomeMessage}`;
}
