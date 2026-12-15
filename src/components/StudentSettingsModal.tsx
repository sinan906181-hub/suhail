import { useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Bell,
  Camera,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
  Monitor,
  Moon,
  Sun,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { apiFetch, ApiError, setAuthToken } from '../lib/api';
import {
  applyThemeToDocument,
  getUserChatPreferences,
  getUserThemePreference,
  setUserChatPreferences,
  setUserThemePreference,
  type UserChatPreferences,
} from '../lib/theme';
import type { AppSettings, AuthUser, UserThemePreference } from '../types';
import { Avatar } from './Avatar';

interface StudentSettingsModalProps {
  user: AuthUser;
  settings: AppSettings;
  initialTab?: 'account' | 'chat' | 'appearance';
  onClose: () => void;
  onUserUpdated: (user: AuthUser) => void;
  onChatPrefsChanged: (prefs: UserChatPreferences) => void;
  onLogout: () => void;
}

async function compressAvatarFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image format.'));
      img.onload = () => {
        const maxDim = 320;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Could not process image.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.86));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function StudentSettingsModal({
  user,
  settings,
  initialTab = 'account',
  onClose,
  onUserUpdated,
  onChatPrefsChanged,
  onLogout,
}: StudentSettingsModalProps) {
  const [tab, setTab] = useState<'account' | 'chat' | 'appearance'>(initialTab);

  // Profile state
  const [bio, setBio] = useState(user.bio || '');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(user.avatarUrl);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);

  // Password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [pwdLoading, setPwdLoading] = useState(false);
  const [pwdError, setPwdError] = useState<string | null>(null);
  const [pwdSuccess, setPwdSuccess] = useState<string | null>(null);

  // Chat & Appearance preferences
  const [chatPrefs, setChatPrefs] = useState<UserChatPreferences>(() => getUserChatPreferences());
  const [themePref, setThemePref] = useState<UserThemePreference>(
    () => getUserThemePreference() || settings.themeMode
  );

  async function handleAvatarChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setProfileError(null);
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
      setProfileError('Please select a PNG, JPG, WEBP, or GIF image.');
      return;
    }
    try {
      const dataUrl = await compressAvatarFile(file);
      setAvatarUrl(dataUrl);
    } catch {
      setProfileError('Could not process selected photo.');
    }
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setProfileError(null);
    setProfileSuccess(null);
    setProfileLoading(true);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/student/profile', {
        method: 'PUT',
        body: JSON.stringify({ bio, avatarUrl }),
      });
      onUserUpdated(res.user);
      setProfileSuccess('Profile updated.');
    } catch (err) {
      setProfileError(err instanceof ApiError ? err.message : 'Could not update profile.');
    } finally {
      setProfileLoading(false);
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setPwdError(null);
    setPwdSuccess(null);

    if (newPassword.length < 8) {
      setPwdError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwdError('New password and confirmation do not match.');
      return;
    }

    setPwdLoading(true);
    try {
      const res = await apiFetch<{ ok: boolean; user: AuthUser; token?: string }>('/api/student/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword,
          newPassword,
          confirmPassword,
        }),
      });
      if (res.token) {
        setAuthToken(res.token);
      }
      onUserUpdated(res.user);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPwdSuccess('Password changed successfully. Your old password is no longer valid.');
    } catch (err) {
      setPwdError(err instanceof ApiError ? err.message : 'Could not change password.');
    } finally {
      setPwdLoading(false);
    }
  }

  function updateChatPref(key: keyof UserChatPreferences, val: boolean) {
    const next = { ...chatPrefs, [key]: val };
    setChatPrefs(next);
    setUserChatPreferences(next);
    onChatPrefsChanged(next);
  }

  function handleSelectThemePref(pref: UserThemePreference) {
    setThemePref(pref);
    setUserThemePreference(pref);
    applyThemeToDocument(settings);
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Student Settings"
        className="w-full max-w-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">
            Settings & Profile
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-6 pt-4">
          <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
            <button
              type="button"
              onClick={() => setTab('account')}
              className={`py-2 px-3 text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'account'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <User className="w-3.5 h-3.5" />
              <span>Account</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('chat')}
              className={`py-2 px-3 text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'chat'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Bell className="w-3.5 h-3.5" />
              <span>Chat</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('appearance')}
              className={`py-2 px-3 text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'appearance'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
              <span>Appearance</span>
            </button>
          </div>
        </div>

        <div className="p-6 max-h-[76vh] overflow-y-auto space-y-6">
          {tab === 'account' && (
            <>
              <form onSubmit={handleSaveProfile} className="space-y-4">
                <div className="flex items-center gap-4">
                  <Avatar name={user.name} src={avatarUrl} size="xl" online showPresence />
                  <div className="min-w-0 flex-1">
                    <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                      {user.name}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono-tabular">
                      @{user.username} · Adm {user.admissionNumber}
                    </p>
                    <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium mt-1">
                      🟢 Online
                    </p>

                    {settings.allowProfileEdit && (
                      <div className="flex flex-wrap items-center gap-2 mt-2.5">
                        <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
                          <Camera className="w-3.5 h-3.5" />
                          <span>Change Photo</span>
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            onChange={handleAvatarChange}
                            className="hidden"
                          />
                        </label>
                        {avatarUrl && (
                          <button
                            type="button"
                            onClick={() => setAvatarUrl(null)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Remove</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div>
                    <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Official Name
                    </label>
                    <input
                      type="text"
                      value={user.name}
                      readOnly
                      className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-600 dark:text-slate-300"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Admission Number
                    </label>
                    <input
                      type="text"
                      value={user.admissionNumber || ''}
                      readOnly
                      className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-sm font-mono-tabular text-slate-600 dark:text-slate-300"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Bio
                  </label>
                  <textarea
                    rows={2}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    disabled={!settings.allowProfileEdit}
                    maxLength={240}
                    placeholder={
                      settings.allowProfileEdit
                        ? 'Add a short note for classmates...'
                        : 'Profile editing is disabled by your administrator.'
                    }
                    className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white disabled:opacity-60"
                  />
                </div>

                {profileError && (
                  <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2 text-xs text-red-700 dark:text-red-300">
                    {profileError}
                  </div>
                )}
                {profileSuccess && (
                  <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                    {profileSuccess}
                  </div>
                )}

                {settings.allowProfileEdit && (
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={profileLoading}
                      style={{
                        backgroundColor: 'var(--mc-button)',
                        color: 'var(--mc-button-text, #FFFFFF)',
                      }}
                      className="px-4 h-9 rounded-xl text-xs font-semibold hover:opacity-95 disabled:opacity-60 cursor-pointer"
                    >
                      {profileLoading ? 'Saving...' : 'Save Profile'}
                    </button>
                  </div>
                )}
              </form>

              <div className="pt-5 border-t border-slate-200 dark:border-slate-800">
                <div className="flex items-center gap-2 mb-3">
                  <KeyRound className="w-4 h-4 text-slate-600 dark:text-slate-400" />
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Change Password
                  </h3>
                </div>

                <form onSubmit={handleChangePassword} className="space-y-3">
                  {pwdError && (
                    <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2 text-xs text-red-700 dark:text-red-300">
                      {pwdError}
                    </div>
                  )}
                  {pwdSuccess && (
                    <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                      {pwdSuccess}
                    </div>
                  )}

                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type={showPasswords ? 'text' : 'password'}
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="Current password"
                      className="w-full h-10 pl-10 pr-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white"
                      required
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type={showPasswords ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="New password (min 8 chars)"
                      className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white"
                      required
                    />
                    <input
                      type={showPasswords ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Confirm new password"
                      className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white"
                      required
                    />
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <button
                      type="button"
                      onClick={() => setShowPasswords((p) => !p)}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 cursor-pointer"
                    >
                      {showPasswords ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      <span>{showPasswords ? 'Hide passwords' : 'Show passwords'}</span>
                    </button>

                    <button
                      type="submit"
                      disabled={pwdLoading}
                      style={{
                        backgroundColor: 'var(--mc-button)',
                        color: 'var(--mc-button-text, #FFFFFF)',
                      }}
                      className="px-4 h-9 rounded-xl text-xs font-semibold hover:opacity-95 disabled:opacity-60 cursor-pointer"
                    >
                      {pwdLoading ? 'Updating...' : 'Update Password'}
                    </button>
                  </div>
                </form>
              </div>

              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Signed in as @{user.username}
                </span>
                <button
                  type="button"
                  onClick={onLogout}
                  className="inline-flex items-center gap-1.5 px-3.5 h-9 rounded-xl border border-red-200 dark:border-red-900/60 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Logout</span>
                </button>
              </div>
            </>
          )}

          {tab === 'chat' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-4 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    In-App Notifications
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Show toast alerts for new private messages, Class Group messages, and announcements.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={chatPrefs.notifications}
                  onClick={() => updateChatPref('notifications', !chatPrefs.notifications)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                    chatPrefs.notifications ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                      chatPrefs.notifications ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-4 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    Read Receipts Display
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {settings.allowReadReceipts
                      ? 'Show read receipt checkmarks on your messages.'
                      : 'Read receipts are currently turned off by your classroom administrator.'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  disabled={!settings.allowReadReceipts}
                  aria-checked={settings.allowReadReceipts && chatPrefs.readReceipts}
                  onClick={() => updateChatPref('readReceipts', !chatPrefs.readReceipts)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors disabled:opacity-40 ${
                    settings.allowReadReceipts && chatPrefs.readReceipts
                      ? 'bg-blue-600'
                      : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                      settings.allowReadReceipts && chatPrefs.readReceipts
                        ? 'translate-x-5'
                        : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>
          )}

          {tab === 'appearance' && (
            <div className="space-y-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Choose how MAGIC CHAT appears on your device. Classroom brand colors remain managed by your administrator.
              </p>
              <div className="grid grid-cols-3 gap-3">
                {(
                  [
                    { key: 'light', label: 'Light Mode', icon: Sun },
                    { key: 'dark', label: 'Dark Mode', icon: Moon },
                    { key: 'system', label: 'System Mode', icon: Monitor },
                  ] as const
                ).map(({ key, label, icon: Icon }) => {
                  const active = themePref === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleSelectThemePref(key)}
                      className={`p-4 rounded-xl border text-center transition-all cursor-pointer ${
                        active
                          ? 'border-blue-500 ring-2 ring-blue-500/20 bg-blue-50/40 dark:bg-blue-950/30'
                          : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <Icon className="w-5 h-5 mx-auto mb-2 text-slate-700 dark:text-slate-200" />
                      <p className="text-xs font-semibold text-slate-900 dark:text-white">{label}</p>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
