import { parseApiError } from './api-error.js';
import { decodeJwtClaims } from './jwt-claims.js';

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
  avatar: string | null;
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
  profile?: ProfileSummary | undefined;
}

export interface MessageResult {
  message: string;
}

export interface RegisterInput {
  email: string;
  password: string;
  displayName: string;
}

export interface CreateProfileInput {
  name: string;
  avatar?: string | undefined;
  is_kids?: boolean | undefined;
  age_limit?: number | undefined;
}

export interface UpdateProfileInput {
  name?: string | undefined;
  avatar?: string | null | undefined;
  is_kids?: boolean | undefined;
  age_limit?: number | undefined;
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

  private async postPublicJson<TResponse>(path: string, body: unknown): Promise<TResponse> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw await parseApiError(res);
    }
    return (await res.json()) as TResponse;
  }

  async register(input: RegisterInput): Promise<MessageResult> {
    return this.postPublicJson<MessageResult>('/auth/register', input);
  }

  async verifyEmail(token: string): Promise<MessageResult> {
    return this.postPublicJson<MessageResult>('/auth/verify-email', { token });
  }

  async resendVerification(email: string): Promise<MessageResult> {
    return this.postPublicJson<MessageResult>('/auth/resend-verification', { email });
  }

  async forgotPassword(email: string): Promise<MessageResult> {
    return this.postPublicJson<MessageResult>('/auth/forgot-password', { email });
  }

  async resetPassword(token: string, newPassword: string): Promise<MessageResult> {
    return this.postPublicJson<MessageResult>('/auth/reset-password', { token, newPassword });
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

  async logoutAll(): Promise<MessageResult> {
    const res = await this.authenticatedFetch(`${this.baseUrl}/auth/logout-all`, {
      method: 'POST',
    });
    if (!res.ok) {
      throw await parseApiError(res);
    }
    const payload = (await res.json()) as MessageResult;
    this.accessToken = null;
    this.activeProfile = null;
    return payload;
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

  async createProfile(input: CreateProfileInput): Promise<ProfileSummary> {
    const res = await this.authenticatedFetch(`${this.baseUrl}/profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      throw await parseApiError(res);
    }
    return (await res.json()) as ProfileSummary;
  }

  async updateProfile(profileId: string, input: UpdateProfileInput): Promise<ProfileSummary> {
    const res = await this.authenticatedFetch(
      `${this.baseUrl}/profiles/${encodeURIComponent(profileId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      },
    );
    if (!res.ok) {
      throw await parseApiError(res);
    }
    const updated = (await res.json()) as ProfileSummary;
    if (this.activeProfile?.id === updated.id) {
      this.activeProfile = updated;
    }
    return updated;
  }

  async deleteProfile(profileId: string): Promise<MessageResult> {
    const res = await this.authenticatedFetch(
      `${this.baseUrl}/profiles/${encodeURIComponent(profileId)}`,
      { method: 'DELETE' },
    );
    if (!res.ok) {
      throw await parseApiError(res);
    }
    if (this.activeProfile?.id === profileId) {
      this.activeProfile = null;
    }
    return (await res.json()) as MessageResult;
  }

  async selectProfile(
    profileId: string,
    knownProfile?: ProfileSummary,
  ): Promise<ProfileTokenResult & { resolvedProfile: ProfileSummary | null }> {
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

    let resolvedProfile = data.profile ?? knownProfile ?? null;
    if (!resolvedProfile) {
      const profiles = await this.listProfiles().catch(() => []);
      resolvedProfile = profiles.find((p) => p.id === profileId) ?? null;
    }
    if (!resolvedProfile) {
      const claims = decodeJwtClaims(data.accessToken);
      if (claims?.pid === profileId) {
        resolvedProfile = {
          id: profileId,
          userId: claims.sub,
          name: 'Active Profile',
          avatar: null,
          isKids: (claims.age ?? 18) <= 12,
          ageLimit: claims.age ?? 18,
          createdAt: new Date().toISOString(),
        };
      }
    }

    this.activeProfile = resolvedProfile;
    return {
      ...data,
      resolvedProfile,
    };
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
