import AsyncStorage from '@react-native-async-storage/async-storage';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

import { api, setAuthHeader } from './api';
import type { DayJournalEntry } from './dayJournal';

const TOKEN_KEY = 'token';

export type UserData = {
  moods: Array<{ id: number; emoji: string; text_reason?: string; created_at: string }>;
  habits: Array<{ id: number; title: string; type: string; logs?: string[] }>;
  basics: Array<{ id: number; title: string; type: string }>;
  achievements: Array<{
    id: number;
    title: string;
    type: string;
    completed_at: string;
    liked?: number;
  }>;
  diary: Array<{ id: number; text_reflection: string; created_at: string }>;
  day_journals: DayJournalEntry[];
  practice_insights?: Array<{
    id: number;
    source_type: string;
    title: string;
    body_text: string;
    section_label?: string;
    created_at: string;
    liked?: number;
    comment_count?: number;
    achievement_id?: number;
    entry_date?: string;
    journal_section?: string;
    journal_entry_id?: string;
  }>;
  insight_comments?: Array<{
    id: number;
    insight_id: number;
    body_text: string;
    created_at: string;
  }>;
  user_practices?: Array<{
    id: number;
    subtitle: string;
    description: string;
    created_at: string;
    liked?: number;
    comment_count?: number;
  }>;
  practice_comments?: Array<{
    id: number;
    practice_id: number;
    body_text: string;
    created_at: string;
  }>;
  user?: { email?: string; phone?: string };
};

export type AuthCredentials =
  | { kind: 'email'; email: string; password: string }
  | { kind: 'phone'; phone: string; password: string };

type AuthContextValue = {
  token: string | null;
  loading: boolean;
  data: UserData | null;
  authError: string;
  refresh: () => Promise<void>;
  login: (credentials: AuthCredentials) => Promise<void>;
  register: (credentials: AuthCredentials) => Promise<void>;
  finishOAuthLogin: (token: string) => Promise<void>;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function bodyFromCredentials(credentials: AuthCredentials) {
  if (credentials.kind === 'phone') {
    return { phone: credentials.phone, password: credentials.password };
  }
  return { email: credentials.email, password: credentials.password };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<UserData | null>(null);
  const [authError, setAuthError] = useState('');

  const persistToken = useCallback(async (t: string) => {
    await AsyncStorage.setItem(TOKEN_KEY, t);
    setAuthHeader(t);
    setToken(t);
  }, []);

  const refresh = useCallback(async () => {
    const { data: payload } = await api.get('/api/user/data');
    setData(payload);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const stored = await AsyncStorage.getItem(TOKEN_KEY);
        if (stored) {
          setAuthHeader(stored);
          setToken(stored);
          await refresh();
        }
      } catch {
        await AsyncStorage.removeItem(TOKEN_KEY);
        setAuthHeader(null);
        setToken(null);
      } finally {
        setLoading(false);
      }
    })();
  }, [refresh]);

  const finishOAuthLogin = useCallback(
    async (t: string) => {
      setAuthError('');
      await persistToken(t);
      await refresh();
    },
    [persistToken, refresh]
  );

  const login = useCallback(
    async (credentials: AuthCredentials) => {
      setAuthError('');
      const { data: res } = await api.post('/api/auth/login', bodyFromCredentials(credentials));
      const t = res.token as string;
      await persistToken(t);
      await refresh();
    },
    [persistToken, refresh]
  );

  const register = useCallback(async (credentials: AuthCredentials) => {
    setAuthError('');
    await api.post('/api/auth/register', bodyFromCredentials(credentials));
  }, []);

  const logout = useCallback(async () => {
    await AsyncStorage.removeItem(TOKEN_KEY);
    setAuthHeader(null);
    setToken(null);
    setData(null);
  }, []);

  const value = useMemo(
    () => ({
      token,
      loading,
      data,
      authError,
      refresh,
      login,
      register,
      finishOAuthLogin,
      logout,
    }),
    [token, loading, data, authError, refresh, login, register, finishOAuthLogin, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
