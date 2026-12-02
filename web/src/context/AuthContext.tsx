import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  AuthClient,
  type AuthUserSummary,
  type ProfileSummary,
} from '../lib/auth-client.js';
import { PlaybackClient } from '../lib/playback-client.js';

interface AuthContextValue {
  authClient: AuthClient;
  playbackClient: PlaybackClient;
  initializing: boolean;
  isAuthenticated: boolean;
  hasProfile: boolean;
  user: AuthUserSummary | null;
  profile: ProfileSummary | null;
  accessToken: string | null;
  login: (email: string, password: string) => Promise<void>;
  selectProfile: (profileId: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const authClient = useMemo(() => new AuthClient(), []);
  const playbackClient = useMemo(() => new PlaybackClient(authClient), [authClient]);

  const [initializing, setInitializing] = useState(true);
  const [user, setUser] = useState<AuthUserSummary | null>(null);
  const [profile, setProfile] = useState<ProfileSummary | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void authClient
      .refreshAccessToken()
      .then((token) => {
        if (!active) {
          return;
        }
        setAccessToken(token);
      })
      .finally(() => {
        if (active) {
          setInitializing(false);
        }
      });

    return () => {
      active = false;
    };
  }, [authClient]);

  const login = useCallback(
    async (email: string, password: string) => {
      const result = await authClient.login(email, password);
      setAccessToken(result.accessToken);
      setUser(result.user);
      setProfile(null);
    },
    [authClient],
  );

  const selectProfile = useCallback(
    async (profileId: string) => {
      const result = await authClient.selectProfile(profileId);
      setAccessToken(result.accessToken);
      setProfile(result.profile);
    },
    [authClient],
  );

  const logout = useCallback(async () => {
    await authClient.logout();
    setAccessToken(null);
    setUser(null);
    setProfile(null);
  }, [authClient]);

  const value = useMemo<AuthContextValue>(
    () => ({
      authClient,
      playbackClient,
      initializing,
      isAuthenticated: accessToken !== null,
      hasProfile: profile !== null,
      user,
      profile,
      accessToken,
      login,
      selectProfile,
      logout,
    }),
    [
      authClient,
      playbackClient,
      initializing,
      accessToken,
      user,
      profile,
      login,
      selectProfile,
      logout,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
