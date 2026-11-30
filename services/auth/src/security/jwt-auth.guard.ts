import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { UnauthorizedError } from '@streamlite/http';
import { JwtService, type StreamLiteJwtPayload } from './jwt.service.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: StreamLiteJwtPayload | undefined;
  }
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwtService: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('Authorization header missing or invalid');
    }

    const token = authHeader.substring(7).trim();
    if (!token) {
      throw new UnauthorizedError('Bearer token is empty');
    }

    try {
      const payload = await this.jwtService.verifyToken(token);
      req.user = payload;
      return true;
    } catch {
      throw new UnauthorizedError('Invalid or expired token');
    }
  }
}
