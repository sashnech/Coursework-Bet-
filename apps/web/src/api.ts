/**
 * http-клієнт REST API.
 * access-токен у пам'яті, refresh-токен у localStorage.
 * на 401 один раз оновлюємо пару токенів і повторюємо запит
 */

const REFRESH_KEY = 'bet.refresh';

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onLogout: (() => void) | null = null;

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public data: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

export const tokens = {
  get access() {
    return accessToken;
  },
  set(access: string | null, refresh?: string | null) {
    accessToken = access;
    if (refresh !== undefined) {
      if (refresh) localStorage.setItem(REFRESH_KEY, refresh);
      else localStorage.removeItem(REFRESH_KEY);
    }
  },
  get refresh() {
    return localStorage.getItem(REFRESH_KEY);
  },
  onLogout(cb: () => void) {
    onLogout = cb;
  },
};

/** оновлення пари токенів (паралельні запити чекають один спільний виклик) */
export function refreshTokens(): Promise<boolean> {
  const rt = tokens.refresh;
  if (!rt) return Promise.resolve(false);
  refreshing ??= fetch('/api/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: rt }),
  })
    .then(async (r) => {
      if (!r.ok) {
        tokens.set(null, null);
        return false;
      }
      const d = (await r.json()) as { accessToken: string; refreshToken: string };
      tokens.set(d.accessToken, d.refreshToken);
      return true;
    })
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown; query?: Record<string, unknown> } = {},
  retry = true,
): Promise<T> {
  let url = `/api${path}`;
  if (opts.query) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
    }
    const s = q.toString();
    if (s) url += `?${s}`;
  }
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  const res = await fetch(url, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });

  if (res.status === 401 && retry && tokens.refresh && !path.startsWith('/auth/')) {
    if (await refreshTokens()) return api<T>(path, opts, false);
    onLogout?.();
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    // nest повертає {message, error, statusCode}; message це код помилки або масив помилок валідації
    let code = 'UNKNOWN_ERROR';
    const m = data?.message;
    if (typeof m === 'string') code = m;
    else if (Array.isArray(m) && m.length) code = /^[A-Z_]+$/.test(m[0]) ? m[0] : 'VALIDATION_ERROR';
    throw new ApiError(res.status, code, data ?? {});
  }
  return data as T;
}
