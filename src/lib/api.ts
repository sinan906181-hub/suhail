let inMemoryToken: string | null = null;

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

function normalizeApiBase(raw: string): string {
  let cleaned = raw.trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  if (!/^https?:\/\//i.test(cleaned) && !cleaned.startsWith('/')) {
    cleaned = `https://${cleaned}`;
  }
  return cleaned.replace(/\/api$/i, '').replace(/\/+$/, '');
}

const rawApiBase = normalizeApiBase(import.meta.env.VITE_API_URL || '');

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return rawApiBase ? `${rawApiBase}${normalized}` : normalized;
}

export function getApiBaseOrigin(): string | null {
  if (!rawApiBase) return null;
  try {
    return new URL(rawApiBase, window.location.origin).toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export interface BackendHealthResponse {
  ok: boolean;
  db?: {
    ok: boolean;
    hasAdmin: boolean;
    studentCount: number;
    persistentDb?: boolean;
    persistentUploads?: boolean;
    migrationsApplied?: number;
  };
  timestamp?: number;
}

export async function checkBackendHealth(): Promise<BackendHealthResponse> {
  return apiFetch<BackendHealthResponse>('/api/health');
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'MagicChat');

  if (inMemoryToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  let res: Response;
  try {
    res = await fetch(resolveApiUrl(path), {
      ...options,
      headers,
      credentials: 'include',
    });
  } catch {
    throw new ApiError(
      0,
      'Unable to reach the MAGIC CHAT backend server. Make sure the Node server is running and reachable.'
    );
  }

  if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/auth/admin/login') {
    inMemoryToken = null;
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      throw new ApiError(
        res.status,
        typeof data.error === 'string' ? data.error : 'Something went wrong. Please try again.',
        typeof data.code === 'string' ? data.code : undefined
      );
    }
    return data as T;
  }

  if (!res.ok) {
    if (res.status === 404) {
      throw new ApiError(
        404,
        rawApiBase
          ? 'Backend API unavailable (HTTP 404). Verify that the Node server is running and VITE_API_URL points to its root URL.'
          : 'Backend API unavailable (HTTP 404). Make sure the Node server is running for this deployment.'
      );
    }
    throw new ApiError(res.status, `Server request failed (HTTP ${res.status}). Please try again.`);
  }

  if (path.startsWith('/api/')) {
    throw new ApiError(
      502,
      'Backend API returned an unexpected non-JSON response. Make sure the Node server is handling /api routes.'
    );
  }

  return (await res.text()) as unknown as T;
}
