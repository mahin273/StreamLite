import { type DynamicModule, Global, Module } from '@nestjs/common';
import { AUTHN_OPTIONS, type AuthnModuleOptions } from './types.js';
import { TokenVerifierService } from './token-verifier.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';

@Global()
@Module({
  providers: [
    {
      provide: AUTHN_OPTIONS,
      useValue: {},
    },
    TokenVerifierService,
    JwtAuthGuard,
  ],
  exports: [AUTHN_OPTIONS, TokenVerifierService, JwtAuthGuard],
})
export class AuthnModule {
  static register(options: AuthnModuleOptions = {}): DynamicModule {
    return {
      module: AuthnModule,
      global: true,
      providers: [
        {
          provide: AUTHN_OPTIONS,
          useValue: options,
        },
        TokenVerifierService,
        JwtAuthGuard,
      ],
      exports: [AUTHN_OPTIONS, TokenVerifierService, JwtAuthGuard],
    };
  }
}
