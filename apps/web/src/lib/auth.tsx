'use client';
// The API key the dashboard acts with. There are no users or sessions (docs/adr/0013-auth-scope-cut.md):
// the key is checked once with GET /api/v1/whoami and kept in sessionStorage, which the browser
// clears when the tab closes. Every request and the live stream send it as a Bearer token.
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { Whoami } from '@hdl/shared';
import { ApiRequestError, createApiClient } from './api';
import type { ApiClient } from './api';

const STORAGE_KEY = 'hdl.apiKey';

interface AuthState {
  /** null until a key is entered and accepted. */
  apiKey: string | null;
  /** Null until whoami answers. Stays null after a reload during which the api was unreachable. */
  whoami: Whoami | null;
  /** True while the stored key is checked on page load. */
  checking: boolean;
  api: ApiClient | null;
  /** Validates the key with whoami and stores it. Throws ApiRequestError when it is refused. */
  signIn: (apiKey: string) => Promise<void>;
  signOut: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [whoami, setWhoami] = useState<Whoami | null>(null);
  const [checking, setChecking] = useState(true);
  const queryClient = useQueryClient();

  const signOut = useCallback(() => {
    sessionStorage.removeItem(STORAGE_KEY);
    // Query keys do not name the tenant, so the next key must not see this one's cached data.
    queryClient.clear();
    setApiKey(null);
    setWhoami(null);
  }, [queryClient]);

  const signIn = useCallback(async (key: string) => {
    const trimmed = key.trim();
    const identity = await createApiClient(trimmed).whoami();
    // sessionStorage, not localStorage: the key is gone when the tab closes. It is still
    // readable by script on this page, which is why payloads are only ever rendered as text.
    sessionStorage.setItem(STORAGE_KEY, trimmed);
    setApiKey(trimmed);
    setWhoami(identity);
  }, []);

  // A key from earlier in this tab (a reload) is checked again, because it may be revoked. Only
  // a 401 drops it: an api that is down or failing says nothing about the key, so the pages
  // open with it and show the api's errors until it is back.
  useEffect(() => {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (stored === null) {
      setChecking(false);
      return;
    }
    signIn(stored)
      .catch((error: unknown) => {
        if (error instanceof ApiRequestError && error.status === 401) signOut();
        else setApiKey(stored);
      })
      .finally(() => setChecking(false));
  }, [signIn, signOut]);

  const api = useMemo(() => (apiKey === null ? null : createApiClient(apiKey)), [apiKey]);

  const value = useMemo<AuthState>(
    () => ({ apiKey, whoami, checking, api, signIn, signOut }),
    [apiKey, whoami, checking, api, signIn, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const value = useContext(AuthContext);
  if (value === null) throw new Error('useAuth() must be used inside <AuthProvider>');
  return value;
}

/** The API client of a signed-in page. Pages render only behind the key screen, so it exists. */
export function useApi(): ApiClient {
  const { api } = useAuth();
  if (api === null) throw new Error('useApi() used before an API key was entered');
  return api;
}
