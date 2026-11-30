import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { StreamLiteJwtPayload } from './jwt.service.js';

export const CurrentUser = createParamDecorator(
  (data: keyof StreamLiteJwtPayload | undefined, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest<FastifyRequest>();
    const user = request.user;
    return data && user ? user[data] : user;
  },
);
