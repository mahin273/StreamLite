export type UserRole = 'viewer' | 'creator' | 'admin';

export interface DecodedAccessClaims {
  sub: string;
  role: UserRole;
  emailVerified: boolean;
  sid: string;
  pid?: string | undefined;
  age?: number | undefined;
  iat?: number | undefined;
  exp?: number | undefined;
}

function decodeBase64UrlToUtf8(segment: string): string {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (padded.length % 4)) % 4;
  const base64 = padded + '='.repeat(padLength);

  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }

  return Buffer.from(base64, 'base64').toString('utf8');
}

function isUserRole(val: unknown): val is UserRole {
  return val === 'viewer' || val === 'creator' || val === 'admin';
}

/**
 * Parses non-secret JWT payload claims purely for in-memory UI hydration after page refresh.
 * Never treats client-side claims as authoritative; backend services verify EdDSA signatures via JWKS.
 */
export function decodeJwtClaims(token: string | null): DecodedAccessClaims | null {
  if (!token) {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return null;
  }

  try {
    const json = decodeBase64UrlToUtf8(parts[1]);
    const payload = JSON.parse(json) as Record<string, unknown>;

    if (typeof payload['sub'] !== 'string' || typeof payload['sid'] !== 'string') {
      return null;
    }

    const role: UserRole = isUserRole(payload['role']) ? payload['role'] : 'viewer';
    const emailVerified = Boolean(payload['email_verified']);

    return {
      sub: payload['sub'],
      role,
      emailVerified,
      sid: payload['sid'],
      ...(typeof payload['pid'] === 'string' ? { pid: payload['pid'] } : {}),
      ...(typeof payload['age'] === 'number' ? { age: payload['age'] } : {}),
      ...(typeof payload['iat'] === 'number' ? { iat: payload['iat'] } : {}),
      ...(typeof payload['exp'] === 'number' ? { exp: payload['exp'] } : {}),
    };
  } catch {
    return null;
  }
}
