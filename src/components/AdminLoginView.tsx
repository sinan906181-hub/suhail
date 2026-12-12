import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Eye, EyeOff, KeyRound, Lock, Mail, RefreshCw, Shield } from 'lucide-react';
import { apiFetch, ApiError, setAuthToken } from '../lib/api';
import type { AppSettings, AuthUser } from '../types';
import { BrandLogo } from './Avatar';

interface AdminLoginViewProps {
  settings: AppSettings;
  onSuccess: (user: AuthUser) => void;
  onBackToStudent: () => void;
}

interface AdminStatus {
  configured: boolean;
  email: string;
  envManaged: boolean;
}

export function AdminLoginView({
  settings,
  onSuccess,
  onBackToStudent,
}: AdminLoginViewProps) {
  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [email, setEmail] = useState('admin@gmail.com');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [adminName, setAdminName] = useState('Classroom Administrator');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkAdminStatus = useCallback(async () => {
    setRetrying(true);
    try {
      const res = await apiFetch<AdminStatus>('/api/auth/admin/status');
      setStatus(res);
      setEmail(res.email);
      setConnectionFailed(false);
      setError(null);
    } catch (err) {
      setConnectionFailed(true);
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to reach the MAGIC CHAT backend server.'
      );
      setStatus({ configured: true, email: 'admin@gmail.com', envManaged: false });
    } finally {
      setRetrying(false);
    }
  }, []);

  useEffect(() => {
    void checkAdminStatus();
  }, [checkAdminStatus]);

  async function handleAdminLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const data = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/admin/login', {
        method: 'POST',
        body: JSON.stringify({
          email: email.trim(),
          password,
          rememberMe,
        }),
      });
      setAuthToken(data.token);
      onSuccess(data.user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Something went wrong. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleAdminBootstrap(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const data = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/admin/bootstrap', {
        method: 'POST',
        body: JSON.stringify({
          email: email.trim(),
          name: adminName.trim(),
          password,
          confirmPassword,
        }),
      });
      setAuthToken(data.token);
      onSuccess(data.user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Something went wrong. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  }

  const isBootstrapMode = status !== null && !status.configured;

  return (
    <div
      className="min-h-screen w-full flex flex-col items-center justify-center px-4 py-10"
      style={{ backgroundColor: 'var(--mc-bg)' }}
    >
      <div className="w-full max-w-[440px]">
        <div className="mb-4">
          <button
            type="button"
            onClick={onBackToStudent}
            className="inline-flex items-center gap-2 px-2 py-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Student Login</span>
          </button>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm p-7 sm:p-8">
          <div className="flex items-center gap-3.5 mb-6">
            <BrandLogo src={settings.appLogo} name={settings.appName} size="md" />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-bold text-slate-900 dark:text-white">
                  {isBootstrapMode ? 'Claim Admin Console' : 'Admin Sign In'}
                </h1>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {settings.appName} · Classroom Administration
              </p>
            </div>
          </div>

          {isBootstrapMode && (
            <div className="mb-5 rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/40 px-4 py-3 text-xs text-blue-900 dark:text-blue-200 leading-relaxed">
              <div className="flex items-center gap-1.5 font-semibold mb-1">
                <KeyRound className="w-3.5 h-3.5" />
                <span>Initial Administrator Setup</span>
              </div>
              Set your administrator password for <strong>{status?.email}</strong> to secure this classroom console, or configure <code className="font-mono">ADMIN_PASSWORD</code> in environment secrets.
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300 space-y-2"
            >
              <p>{error}</p>
              {connectionFailed && (
                <button
                  type="button"
                  onClick={() => void checkAdminStatus()}
                  disabled={retrying}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 text-xs font-medium text-red-700 dark:text-red-200 hover:bg-red-50 dark:hover:bg-red-900/30 transition-colors disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} />
                  <span>{retrying ? 'Checking Connection...' : 'Retry Connection'}</span>
                </button>
              )}
            </div>
          )}

          {status === null ? (
            <div className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
              Checking administrator configuration...
            </div>
          ) : isBootstrapMode ? (
            <form onSubmit={handleAdminBootstrap} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Administrator Email
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    readOnly
                    className="w-full h-11 pl-10 pr-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-sm text-slate-700 dark:text-slate-300"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Administrator Name
                </label>
                <input
                  type="text"
                  value={adminName}
                  onChange={(e) => setAdminName(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                  required
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Create Admin Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="w-full h-11 pl-10 pr-11 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-700 dark:text-slate-400"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Confirm Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full h-11 pl-10 pr-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    required
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                style={{
                  backgroundColor: 'var(--mc-button)',
                  color: 'var(--mc-button-text, #FFFFFF)',
                }}
                className="w-full h-11 rounded-xl font-medium text-sm flex items-center justify-center gap-2 hover:opacity-95 transition-all disabled:opacity-60 cursor-pointer"
              >
                <Shield className="w-4 h-4" />
                <span>{loading ? 'Securing Console...' : 'Set Password & Enter Admin Panel'}</span>
              </button>
            </form>
          ) : (
            <form onSubmit={handleAdminLogin} className="space-y-4">
              <div>
                <label
                  htmlFor="admin-email"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Admin Email
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="admin-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@gmail.com"
                    className="w-full h-11 pl-10 pr-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    required
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="admin-password"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Admin Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="admin-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter administrator password"
                    className="w-full h-11 pl-10 pr-11 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-700 dark:text-slate-400"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between pt-0.5">
                <label className="inline-flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500"
                  />
                  <span>Keep session active</span>
                </label>
              </div>

              <button
                type="submit"
                disabled={loading}
                style={{
                  backgroundColor: 'var(--mc-button)',
                  color: 'var(--mc-button-text, #FFFFFF)',
                }}
                className="w-full h-11 rounded-xl font-medium text-sm flex items-center justify-center gap-2 hover:opacity-95 transition-all disabled:opacity-60 cursor-pointer"
              >
                <Shield className="w-4 h-4" />
                <span>{loading ? 'Verifying...' : 'Sign In to Admin Panel'}</span>
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
