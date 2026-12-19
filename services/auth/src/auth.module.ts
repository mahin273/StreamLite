import { type DynamicModule, Module } from '@nestjs/common';
import type pg from 'pg';
import { OtelMetricsModule } from '@streamlite/otel';
import { createAuthDatabase, type AuthDatabase, type DatabaseConfig, AUTH_DB } from './store/database.js';
import { AUTH_DATABASE, UserRepository } from './store/user.repository.js';
import { Argon2Hasher } from './security/argon2-hasher.js';
import { TokenKeyManager } from './security/token-key-manager.js';
import { JwtService } from './security/jwt.service.js';
import { RateLimiterService } from './security/rate-limiter.service.js';
import { AuthService } from './domain/auth.service.js';
import { AuthController } from './http/auth.controller.js';
import { ProfilesController } from './http/profiles.controller.js';
import { JwksController } from './http/jwks.controller.js';
import { HealthController } from './http/health.controller.js';
import { JwtAuthGuard } from './security/jwt-auth.guard.js';
import { EmailService } from './email/email.service.js';
import { loadAuthConfig, type AuthConfig, AUTH_CONFIG } from './config.js';

export { AUTH_CONFIG };

export interface AuthModuleOptions extends DatabaseConfig {
  authConfig?: AuthConfig;
}

@Module({
  imports: [OtelMetricsModule.register({ serviceName: 'auth' })],
  controllers: [AuthController, ProfilesController, JwksController, HealthController],
  providers: [
    {
      provide: 'AUTH_CONN',
      useFactory: () => createAuthDatabase(),
    },
    {
      provide: AUTH_DATABASE,
      useFactory: (conn: { db: AuthDatabase }) => conn.db,
      inject: ['AUTH_CONN'],
    },
    {
      provide: AUTH_DB,
      useExisting: AUTH_DATABASE,
    },
    {
      provide: 'AUTH_POOL',
      useFactory: (conn: { pool: pg.Pool }) => conn.pool,
      inject: ['AUTH_CONN'],
    },
    {
      provide: AUTH_CONFIG,
      useFactory: () => loadAuthConfig(),
    },
    UserRepository,
    Argon2Hasher,
    EmailService,
    TokenKeyManager,
    JwtService,
    JwtAuthGuard,
    RateLimiterService,
    AuthService,
  ],
  exports: [
    AUTH_DATABASE,
    AUTH_DB,
    'AUTH_POOL',
    AUTH_CONFIG,
    UserRepository,
    Argon2Hasher,
    EmailService,
    TokenKeyManager,
    JwtService,
    JwtAuthGuard,
    RateLimiterService,
    AuthService,
  ],
})
export class AuthModule {
  static register(options?: AuthModuleOptions): DynamicModule {
    const { db, pool } = createAuthDatabase(options);
    const authConfig = options?.authConfig ?? loadAuthConfig();

    return {
      module: AuthModule,
      controllers: [AuthController, ProfilesController, JwksController, HealthController],
      providers: [
        {
          provide: AUTH_DATABASE,
          useValue: db,
        },
        {
          provide: AUTH_DB,
          useValue: db,
        },
        {
          provide: 'AUTH_POOL',
          useValue: pool,
        },
        {
          provide: AUTH_CONFIG,
          useValue: authConfig,
        },
        UserRepository,
        Argon2Hasher,
        EmailService,
        TokenKeyManager,
        JwtService,
        JwtAuthGuard,
        RateLimiterService,
        AuthService,
      ],
      exports: [
        AUTH_DATABASE,
        AUTH_DB,
        'AUTH_POOL',
        AUTH_CONFIG,
        UserRepository,
        Argon2Hasher,
        EmailService,
        TokenKeyManager,
        JwtService,
        JwtAuthGuard,
        RateLimiterService,
        AuthService,
      ],
    };
  }
}
