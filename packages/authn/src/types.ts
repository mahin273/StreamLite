import type { JSONWebKeySet } from 'jose';
import type { Role } from '@streamlite/contracts';

export const AUTHN_OPTIONS = 'STREAMLITE_AUTHN_OPTIONS';

export interface AuthenticatedUser {
  sub: string;
  role: Role;
  email_verified: boolean;
  sid: string;
  pid?: string | undefined;
  age?: number | undefined;
}

export interface AuthnModuleOptions {
  jwksUrl?: string | undefined;
  issuer?: string | undefined;
  audience?: string | undefined;
  localJwks?: JSONWebKeySet | undefined;
}
