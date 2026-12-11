import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import i18n from './i18n';
import { api, refreshTokens, tokens } from './api';
import type { Me } from './types';

interface AuthState {
  user: Me | null;
  /** true, поки відновлюється сесія після перезавантаження сторінки */
  loading: boolean;
  login: (email: string, password: string) => Promise<Me>;
  logout: () => Promise<void>;
  reload: () => Promise<void>;
  setBalance: (balance: number) => void;
}

const Ctx = createContext<AuthState>(null!);

/** стан автентифікації: поточний користувач і дії входу/виходу */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const qc = useQueryClient();

  const apply = useCallback((me: Me | null) => {
    setUser(me);
    if (me && me.language !== i18n.language) void i18n.changeLanguage(me.language);
  }, []);

  const reload = useCallback(async () => {
    apply(await api<Me>('/me'));
  }, [apply]);

  // відновлення сесії за refresh-токеном
  useEffect(() => {
    (async () => {
      if (tokens.refresh && (await refreshTokens())) {
        try {
          await reload();
        } catch {
          tokens.set(null, null);
        }
      }
      setLoading(false);
    })();
  }, [reload]);

  useEffect(() => {
    tokens.onLogout(() => {
      tokens.set(null, null);
      setUser(null);
      qc.clear();
    });
  }, [qc]);

  const login = useCallback(
    async (email: string, password: string) => {
      const r = await api<{ accessToken: string; refreshToken: string; user: Me }>('/auth/login', {
        body: { email, password },
      });
      tokens.set(r.accessToken, r.refreshToken);
      sessionStorage.setItem('bet.sessionStart', String(Date.now()));
      apply(r.user);
      qc.invalidateQueries();
      return r.user;
    },
    [apply, qc],
  );

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      /* сесія могла вже завершитися */
    }
    tokens.set(null, null);
    sessionStorage.removeItem('bet.sessionStart');
    setUser(null);
    qc.clear();
  }, [qc]);

  const setBalance = useCallback((balance: number) => {
    setUser((u) => (u ? { ...u, balance } : u));
  }, []);

  const value = useMemo(
    () => ({ user, loading, login, logout, reload, setBalance }),
    [user, loading, login, logout, reload, setBalance],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
