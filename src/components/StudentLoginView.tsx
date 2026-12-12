import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, HelpCircle, Lock, RefreshCw, User, UserPlus } from 'lucide-react';
import { apiFetch, ApiError, setAuthToken } from '../lib/api';
import type { AppSettings, AuthUser } from '../types';
import { BrandLogo } from './Avatar';

interface StudentLoginViewProps {
  settings: AppSettings;
  noticeBanner?: string | null;
  connectionError?: string | null;
  retryingConnection?: boolean;
  onRetryConnection?: () => Promise<void> | void;
  onSuccess: (user: AuthUser) => void;
}

export function StudentLoginView({
  settings,
  noticeBanner,
  connectionError,
  retryingConnection,
  onRetryConnection,
  onSuccess,
}: StudentLoginViewProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [showForgotInfo, setShowForgotInfo] = useState(false);

  const [regName, setRegName] = useState('');
  const [regAdmission, setRegAdmission] = useState('');
  const [regUsername, setRegUsername] = useState('');
  const [regPassword, setRegPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (!username.trim() || !password) {
      setError('Invalid username or password.');
      return;
    }

    setLoading(true);
    try {
      const data = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim(),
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

  async function handleRegisterRequest(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setLoading(true);

    try {
      const data = await apiFetch<{ message: string }>('/api/auth/register-request', {
        method: 'POST',
        body: JSON.stringify({
          name: regName.trim(),
          admissionNumber: regAdmission.trim(),
          username: regUsername.trim(),
          password: regPassword,
        }),
      });
      setSuccessMsg(data.message);
      setRegName('');
      setRegAdmission('');
      setRegUsername('');
      setRegPassword('');
      setMode('login');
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

  return (
    <div
      className="min-h-screen w-full flex flex-col items-center justify-center px-4 py-10 relative overflow-hidden"
      style={{ backgroundColor: 'var(--mc-bg)' }}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-36 -right-36 w-96 h-96 rounded-full opacity-40 blur-3xl"
        style={{ backgroundColor: 'var(--mc-secondary)' }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-36 -left-36 w-96 h-96 rounded-full opacity-30 blur-3xl"
        style={{ backgroundColor: 'var(--mc-secondary)' }}
      />

      <div className="w-full max-w-[420px] relative z-10">
        <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl shadow-sm p-7 sm:p-8">
          <div className="flex flex-col items-center text-center mb-6">
            <BrandLogo src={settings.appLogo} name={settings.appName} size="lg" />
            <h1 className="mt-4 text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              {settings.appName}
            </h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {settings.welcomeMessage}
            </p>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              <span>{settings.className}</span>
              <span aria-hidden="true" className="mx-1.5">·</span>
              <span>Approved Students Only</span>
            </p>
          </div>

          {noticeBanner && (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-sm text-amber-900 dark:text-amber-200"
            >
              {noticeBanner}
            </div>
          )}

          {(connectionError || error) && (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300 space-y-2"
            >
              <p>{error || connectionError}</p>
              {connectionError && onRetryConnection && (
                <button
                  type="button"
                  onClick={() => void onRetryConnection()}
                  disabled={retryingConnection}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 text-xs font-medium text-red-700 dark:text-red-200 hover:bg-red-50 dark:hover:bg-red-900/30 transition-colors disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${retryingConnection ? 'animate-spin' : ''}`} />
                  <span>{retryingConnection ? 'Checking Connection...' : 'Retry Connection'}</span>
                </button>
              )}
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="mb-4 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2.5 text-sm text-emerald-800 dark:text-emerald-200"
            >
              {successMsg}
            </div>
          )}

          {settings.allowRegistration && (
            <div className="grid grid-cols-2 gap-1 p-1 mb-5 bg-slate-100 dark:bg-slate-800 rounded-xl">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`py-2 px-3 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  mode === 'login'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Student Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className={`py-2 px-3 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  mode === 'register'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Request Account
              </button>
            </div>
          )}

          {mode === 'login' ? (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label
                  htmlFor="student-username"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Username
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="student-username"
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Enter your username"
                    className="w-full h-11 pl-10 pr-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-colors"
                    required
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="student-password"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="student-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full h-11 pl-10 pr-11 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-colors"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 transition-colors cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between pt-0.5 gap-2">
                <label className="inline-flex items-center gap-2 text-xs sm:text-sm text-slate-600 dark:text-slate-400 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500"
                  />
                  <span>Remember session</span>
                </label>

                <button
                  type="button"
                  onClick={() => setShowForgotInfo((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 cursor-pointer"
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                  <span>Forgot Password?</span>
                </button>
              </div>

              {showForgotInfo && (
                <div
                  role="status"
                  className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-3.5 py-2.5 text-xs text-slate-700 dark:text-slate-300"
                >
                  Please contact your class administrator to reset your password.
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                style={{
                  backgroundColor: 'var(--mc-button)',
                  color: 'var(--mc-button-text, #FFFFFF)',
                }}
                className="w-full h-11 rounded-xl font-medium text-sm shadow-sm hover:opacity-95 active:scale-[0.99] transition-all disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
              >
                {loading ? 'Signing in...' : 'Login'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleRegisterRequest} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder="Your official classroom name"
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Admission Number
                </label>
                <input
                  type="text"
                  value={regAdmission}
                  onChange={(e) => setRegAdmission(e.target.value)}
                  placeholder="e.g. ADM-2026-014"
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Username
                </label>
                <input
                  type="text"
                  value={regUsername}
                  onChange={(e) => setRegUsername(e.target.value)}
                  placeholder="Choose a username"
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Password (min. 8 characters)
                </label>
                <input
                  type="password"
                  value={regPassword}
                  onChange={(e) => setRegPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                  required
                />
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
                <UserPlus className="w-4 h-4" />
                <span>{loading ? 'Submitting...' : 'Submit Account Request'}</span>
              </button>
            </form>
          )}

          <div className="mt-6 pt-5 border-t border-slate-100 dark:border-slate-800 text-center">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Accounts are issued exclusively by your classroom administrator.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
