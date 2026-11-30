import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Role } from '@streamlite/contracts';
import type { AuthenticatedUser } from './types.js';

export const ROLES_KEY = 'streamlite:roles';
export const REQUIRE_EMAIL_VERIFIED_KEY = 'streamlite:require_email_verified';
export const REQUIRE_PROFILE_KEY = 'streamlite:require_profile';
export const PUBLIC_KEY = 'streamlite:public';

export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

export const RequireEmailVerified = () => SetMetadata(REQUIRE_EMAIL_VERIFIED_KEY, true);

export const RequireProfile = () => SetMetadata(REQUIRE_PROFILE_KEY, true);

export const Public = () => SetMetadata(PUBLIC_KEY, true);

export const CurrentUser = createParamDecorator(
  (data: keyof AuthenticatedUser | undefined, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest<FastifyRequest & { user?: AuthenticatedUser }>();
    const user = request.user;
    return data && user ? user[data] : user;
  },
);
