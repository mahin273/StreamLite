import {
  Injectable,
  Inject,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import type { Role } from '@streamlite/contracts';
import { ForbiddenError, UnauthorizedError } from '@streamlite/http';
import { TokenVerifierService } from './token-verifier.service.js';
import {
  PUBLIC_KEY,
  REQUIRE_EMAIL_VERIFIED_KEY,
  REQUIRE_PROFILE_KEY,
  ROLES_KEY,
} from './decorators.js';
import type { AuthenticatedUser } from './types.js';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    @Inject(TokenVerifierService) private readonly tokenVerifier: TokenVerifierService,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest<FastifyRequest & { user?: AuthenticatedUser }>();
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('Authorization header missing or invalid');
    }

    const token = authHeader.substring(7).trim();
    if (!token) {
      throw new UnauthorizedError('Bearer token is empty');
    }

    let user: AuthenticatedUser;
    try {
      user = await this.tokenVerifier.verifyAccessToken(token);
    } catch {
      throw new UnauthorizedError('Invalid or expired access token');
    }

    req.user = user;

    const requiredRoles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (requiredRoles && requiredRoles.length > 0 && !requiredRoles.includes(user.role)) {
      throw new ForbiddenError('Insufficient permissions for this resource');
    }

    const requireEmailVerified = this.reflector.getAllAndOverride<boolean>(
      REQUIRE_EMAIL_VERIFIED_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (requireEmailVerified && !user.email_verified) {
      throw new ForbiddenError('Verified email address is required for this action');
    }

    const requireProfile = this.reflector.getAllAndOverride<boolean>(REQUIRE_PROFILE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (requireProfile && !user.pid) {
      throw new ForbiddenError('Profile-scoped token is required for this resource');
    }

    return true;
  }
}
