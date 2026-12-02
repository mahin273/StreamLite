import { parseApiError } from './api-error.js';

export type FetchLike = typeof fetch;

export interface AuthUserSummary {
  id: string;
  email: string;
  displayName: string;
  role: 'viewer' | 'creator' | 'admin';
  emailVerified: boolean;
}

export interface ProfileSummary {
  id: string;
  userId: string;
  name: string;
  avatar: string;
  isKids: boolean;
  ageLimit: number;
  createdAt: string;
}

export interface LoginResult {
  accessToken: string;
  expiresIn: number;
  user: AuthUserSummary;
}

export interface RefreshResult {
  accessToken: string;
  expiresIn: number;
}

export interface ProfileTokenResult {
  accessToken: string;
  expiresIn: number;
  profile: ProfileSummary;
}

export interface AuthClientOptions {
  baseUrl?: string | undefined;
  fetchFn?: FetchLike | undefined;
}

/**
 * Memory-only auth session client.
 * - Never writes JWTs into localStorage or sessionStorage.
 * - Coalesces concurrent 401/startup refreshes onto a single shared promise so rotating
 *   refresh tokens never trigger token-family reuse revocation.
 */
export class AuthClient {
  private readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private accessToken: string | null = null;
  private activeProfile: ProfileSummary | null = null;
  private inFlightRefresh: Promise<string | null> | null = null;

  constructor(options?: AuthClientOptions) {
    this.baseUrl = (options?.baseUrl ?? '/api/v1').replace(/\/+$/, '');
    this.fetchFn = options?.fetchFn ?? ((...args) => fetch(...args));
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  getActiveProfile(): ProfileSummary | null {
    return this.activeProfile;
  }

  setSession(accessToken: string | null, profile?: ProfileSummary | null): void {
    this.accessToken = accessToken;
    if (profile !== undefined) {
      this.activeProfile = profile;
    }
  }

  async login(email: string, password: string): Promise<LoginResult> {
    const res = await this.fetchFn(`${this.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, password }),
    });

    if (!res.ok) {
      throw await parseApiError(res);
    }

    const data = (await res.json()) as LoginResult;
    this.accessToken = data.accessToken;
    this.activeProfile = null;
    return data;
  }

  async logout(): Promise<void> {
    const token = this.accessToken;
    this.accessToken = null;
    this.activeProfile = null;

    if (!token) {
      return;
    }

    await this.fetchFn(`${this.baseUrl}/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'include',
    }).catch(() => {});
  }

  /**
   * Single-flight refresh over HttpOnly cookie. Concurrent callers await the same promise.
   */
  async refreshAccessToken(): Promise<string | null> {
    if (this.inFlightRefresh) {
      return this.inFlightRefresh;
    }

    this.inFlightRefresh = (async () => {
      try {
        const res = await this.fetchFn(`${this.baseUrl}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
        });
        if (!res.ok) {
          this.accessToken = null;
          this.activeProfile = null;
          return null;
        }
        const data = (await res.json()) as RefreshResult;
        this.accessToken = data.accessToken;
        return data.accessToken;
      } catch {
        this.accessToken = null;
        return null;
      } finally {
        this.inFlightRefresh = null;
      }
    })();

    return this.inFlightRefresh;
  }

  async listProfiles(): Promise<ProfileSummary[]> {
    const res = await this.authenticatedFetch(`${this.baseUrl}/profiles`, {
      method: 'GET',
    });
    if (!res.ok) {
      throw await parseApiError(res);
    }
    return (await res.json()) as ProfileSummary[];
  }

  async selectProfile(profileId: string): Promise<ProfileTokenResult> {
    const res = await this.authenticatedFetch(`${this.baseUrl}/auth/profile-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId }),
    });
    if (!res.ok) {
      throw await parseApiError(res);
    }
    const data = (await res.json()) as ProfileTokenResult;
    this.accessToken = data.accessToken;
    this.activeProfile = data.profile;
    return data;
  }

  /**
   * Attaches the in-memory Bearer token and retries once after a single-flight refresh on 401.
   */
  async authenticatedFetch(input: string, init: RequestInit = {}): Promise<Response> {
    if (!this.accessToken) {
      await this.refreshAccessToken();
    }

    const doFetch = (token: string | null) => {
      const headers = new Headers(init.headers);
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      return this.fetchFn(input, {
        ...init,
        headers,
        credentials: 'include',
      });
    };

    const res = await doFetch(this.accessToken);
    if (res.status !== 401) {
      return res;
    }

    const refreshed = await this.refreshAccessToken();
    if (!refreshed) {
      return res;
    }

    return doFetch(refreshed);
  }
}
