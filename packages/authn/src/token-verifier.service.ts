import { Inject, Injectable, Optional } from '@nestjs/common';
import * as jose from 'jose';
import { RoleEnum } from '@streamlite/contracts';
import { AUTHN_OPTIONS, type AuthnModuleOptions, type AuthenticatedUser } from './types.js';

type JwksGetKeyFunction =
  | ReturnType<typeof jose.createRemoteJWKSet>
  | ReturnType<typeof jose.createLocalJWKSet>;

@Injectable()
export class TokenVerifierService {
  private readonly getKey: JwksGetKeyFunction;
  private readonly issuer: string;
  private readonly audience: string;

  constructor(@Optional() @Inject(AUTHN_OPTIONS) options?: AuthnModuleOptions) {
    this.issuer = options?.issuer || process.env['JWT_ISSUER'] || 'streamlite-auth';
    this.audience = options?.audience || process.env['JWT_AUDIENCE'] || 'streamlite-api';

    if (options?.localJwks) {
      this.getKey = jose.createLocalJWKSet(options.localJwks);
    } else {
      const jwksUrl =
        options?.jwksUrl ||
        process.env['AUTH_JWKS_URL'] ||
        'http://localhost:3001/.well-known/jwks.json';
      this.getKey = jose.createRemoteJWKSet(new URL(jwksUrl));
    }
  }

  /**
   * Cryptographically verifies an incoming Ed25519 JWT using cached JWKS public keys.
   */
  public async verifyAccessToken(token: string): Promise<AuthenticatedUser> {
    const { payload } = await jose.jwtVerify(token, this.getKey, {
      issuer: this.issuer,
      audience: this.audience,
      clockTolerance: 15,
    });

    if (typeof payload.sub !== 'string' || !payload.sub) {
      throw new Error('JWT missing required sub claim');
    }

    const parsedRole = RoleEnum.safeParse(payload['role']);
    if (!parsedRole.success) {
      throw new Error('JWT missing or invalid role claim');
    }

    const sid = payload['sid'];
    if (typeof sid !== 'string' || !sid) {
      throw new Error('JWT missing required sid claim');
    }

    const emailVerified = Boolean(payload['email_verified']);
    const pid = typeof payload['pid'] === 'string' ? payload['pid'] : undefined;
    const age = typeof payload['age'] === 'number' ? payload['age'] : undefined;

    return {
      sub: payload.sub,
      role: parsedRole.data,
      email_verified: emailVerified,
      sid,
      ...(pid !== undefined ? { pid } : {}),
      ...(age !== undefined ? { age } : {}),
    };
  }
}
