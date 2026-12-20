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
import { decodeJwtClaims, type DecodedAccessClaims } from '../lib/jwt-claims.js';
import { LibraryClient } from '../lib/library-client.js';
import { PlaybackClient } from '../lib/playback-client.js';
import { StudioClient } from '../lib/studio-client.js';

interface AuthContextValue {
  authClient: AuthClient;
  playbackClient: PlaybackClient;
  libraryClient: LibraryClient;
  studioClient: StudioClient;
  initializing: boolean;
  isAuthenticated: boolean;
  hasProfile: boolean;
  user: AuthUserSummary | null;
  profile: ProfileSummary | null;
  claims: DecodedAccessClaims | null;
  accessToken: string | null;
  login: (email: string, password: string) => Promise<void>;
  selectProfile: (profileId: string, knownProfile?: ProfileSummary) => Promise<void>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  syncActiveProfile: (updated: ProfileSummary | null) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function userSummaryFromClaims(claims: DecodedAccessClaims | null): AuthUserSummary | null {
  if (!claims) {
    return null;
  }
  return {
    id: claims.sub,
    email: '',
    displayName: '',
    role: claims.role,
    emailVerified: claims.emailVerified,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const authClient = useMemo(() => new AuthClient(), []);
  const playbackClient = useMemo(() => new PlaybackClient(authClient), [authClient]);
  const libraryClient = useMemo(() => new LibraryClient(authClient), [authClient]);
  const studioClient = useMemo(() => new StudioClient(authClient), [authClient]);

  const [initializing, setInitializing] = useState(true);
  const [user, setUser] = useState<AuthUserSummary | null>(null);
  const [profile, setProfile] = useState<ProfileSummary | null>(null);
  const [claims, setClaims] = useState<DecodedAccessClaims | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void authClient
      .refreshAccessToken()
      .then(async (token) => {
        if (!active) {
          return;
        }
        setAccessToken(token);
        const decoded = decodeJwtClaims(token);
        setClaims(decoded);
        if (decoded) {
          setUser((prev) => prev ?? userSummaryFromClaims(decoded));
          if (decoded.pid) {
            const profiles = await authClient.listProfiles().catch(() => []);
            if (!active) {
              return;
            }
            const matched = profiles.find((p) => p.id === decoded.pid) ?? null;
            authClient.setSession(token, matched);
            setProfile(matched);
          }
        }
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
      setClaims(decodeJwtClaims(result.accessToken));
      setUser(result.user);
      setProfile(null);
    },
    [authClient],
  );

  const selectProfile = useCallback(
    async (profileId: string, knownProfile?: ProfileSummary) => {
      const result = await authClient.selectProfile(profileId, knownProfile);
      setAccessToken(result.accessToken);
      const decoded = decodeJwtClaims(result.accessToken);
      setClaims(decoded);
      setUser((prev) => prev ?? userSummaryFromClaims(decoded));
      setProfile(result.resolvedProfile);
    },
    [authClient],
  );

  const logout = useCallback(async () => {
    await authClient.logout();
    setAccessToken(null);
    setClaims(null);
    setUser(null);
    setProfile(null);
  }, [authClient]);

  const logoutAll = useCallback(async () => {
    await authClient.logoutAll();
    setAccessToken(null);
    setClaims(null);
    setUser(null);
    setProfile(null);
  }, [authClient]);

  const syncActiveProfile = useCallback(
    (updated: ProfileSummary | null) => {
      setProfile(updated);
      authClient.setSession(authClient.getAccessToken(), updated);
    },
    [authClient],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      authClient,
      playbackClient,
      libraryClient,
      studioClient,
      initializing,
      isAuthenticated: accessToken !== null,
      hasProfile: profile !== null || Boolean(claims?.pid),
      user,
      profile,
      claims,
      accessToken,
      login,
      selectProfile,
      logout,
      logoutAll,
      syncActiveProfile,
    }),
    [
      authClient,
      playbackClient,
      libraryClient,
      studioClient,
      initializing,
      accessToken,
      user,
      profile,
      claims,
      login,
      selectProfile,
      logout,
      logoutAll,
      syncActiveProfile,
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
