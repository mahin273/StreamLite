import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Controller, Get, Module, UseGuards } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import * as jose from 'jose';
import { ProblemDetailsFilter } from '@streamlite/http';
import {
  AuthnModule,
  JwtAuthGuard,
  Roles,
  RequireEmailVerified,
  RequireProfile,
  Public,
  CurrentUser,
  type AuthenticatedUser,
} from '../index.js';

@Controller('test-authn')
@UseGuards(JwtAuthGuard)
class TestAuthnController {
  @Public()
  @Get('public')
  publicRoute() {
    return { ok: true };
  }

  @Get('any')
  anyAuthenticated(@CurrentUser() user: AuthenticatedUser) {
    return { sub: user.sub, role: user.role, age: user.age ?? null };
  }

  @Roles('creator', 'admin')
  @RequireEmailVerified()
  @Get('creator-verified')
  creatorVerified(@CurrentUser() user: AuthenticatedUser) {
    return { creatorId: user.sub };
  }

  @RequireProfile()
  @Get('profile-required')
  profileRequired(@CurrentUser() user: AuthenticatedUser) {
    return { pid: user.pid, age: user.age };
  }
}

describe('Shared Authn Package (JWKS + RBAC + Claim Guards)', () => {
  let privateKey: Awaited<ReturnType<typeof jose.generateKeyPair>>['privateKey'];
  let jwks: jose.JSONWebKeySet;
  let jwksServer: http.Server;
  let jwksUrl: string;
  let app: NestFastifyApplication;

  before(async () => {
    const keyPair = await jose.generateKeyPair('EdDSA', { crv: 'Ed25519' });
    privateKey = keyPair.privateKey;
    const publicJwk = await jose.exportJWK(keyPair.publicKey);
    publicJwk.kid = 'test-key-1';
    publicJwk.use = 'sig';
    publicJwk.alg = 'EdDSA';
    jwks = { keys: [publicJwk] };

    jwksServer = http.createServer((req, res) => {
      if (req.url === '/.well-known/jwks.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(jwks));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      jwksServer.listen(0, '127.0.0.1', () => resolve());
    });

    const address = jwksServer.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind ephemeral JWKS server');
    }
    jwksUrl = `http://127.0.0.1:${address.port}/.well-known/jwks.json`;

    @Module({
      imports: [
        AuthnModule.register({
          jwksUrl,
          issuer: 'streamlite-auth',
          audience: 'streamlite-api',
        }),
      ],
      controllers: [TestAuthnController],
    })
    class TestAppModule {}

    app = await NestFactory.create<NestFastifyApplication>(
      TestAppModule,
      new FastifyAdapter(),
      { logger: false },
    );
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  after(async () => {
    await app?.close();
    await new Promise<void>((resolve) => jwksServer.close(() => resolve()));
  });

  async function signJwt(claims: Record<string, unknown>, expiresIn = '10m'): Promise<string> {
    return new jose.SignJWT(claims)
      .setProtectedHeader({ alg: 'EdDSA', kid: 'test-key-1' })
      .setSubject(String(claims['sub'] || 'user-1'))
      .setIssuer('streamlite-auth')
      .setAudience('streamlite-api')
      .setIssuedAt()
      .setExpirationTime(expiresIn)
      .sign(privateKey);
  }

  it('allows @Public() routes without Authorization header', async () => {
    const res = await app.inject({ method: 'GET', url: '/test-authn/public' });
    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.json(), { ok: true });
  });

  it('rejects missing or invalid Bearer tokens with 401', async () => {
    const resMissing = await app.inject({ method: 'GET', url: '/test-authn/any' });
    assert.strictEqual(resMissing.statusCode, 401);

    const resInvalid = await app.inject({
      method: 'GET',
      url: '/test-authn/any',
      headers: { authorization: 'Bearer bad.jwt.token' },
    });
    assert.strictEqual(resInvalid.statusCode, 401);
  });

  it('verifies Ed25519 JWT over remote HTTP JWKS and injects @CurrentUser()', async () => {
    const token = await signJwt({
      sub: 'user-abc',
      role: 'viewer',
      email_verified: true,
      sid: 'sess-1',
      pid: 'prof-1',
      age: 12,
    });

    const res = await app.inject({
      method: 'GET',
      url: '/test-authn/any',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.json(), { sub: 'user-abc', role: 'viewer', age: 12 });
  });

  it('enforces @Roles and @RequireEmailVerified decorators', async () => {
    const viewerToken = await signJwt({
      sub: 'u1',
      role: 'viewer',
      email_verified: true,
      sid: 's1',
    });
    const resViewer = await app.inject({
      method: 'GET',
      url: '/test-authn/creator-verified',
      headers: { authorization: `Bearer ${viewerToken}` },
    });
    assert.strictEqual(resViewer.statusCode, 403);

    const unverifiedCreator = await signJwt({
      sub: 'u2',
      role: 'creator',
      email_verified: false,
      sid: 's2',
    });
    const resUnverified = await app.inject({
      method: 'GET',
      url: '/test-authn/creator-verified',
      headers: { authorization: `Bearer ${unverifiedCreator}` },
    });
    assert.strictEqual(resUnverified.statusCode, 403);

    const verifiedCreator = await signJwt({
      sub: 'u3',
      role: 'creator',
      email_verified: true,
      sid: 's3',
    });
    const resOk = await app.inject({
      method: 'GET',
      url: '/test-authn/creator-verified',
      headers: { authorization: `Bearer ${verifiedCreator}` },
    });
    assert.strictEqual(resOk.statusCode, 200);
    assert.deepStrictEqual(resOk.json(), { creatorId: 'u3' });
  });

  it('enforces @RequireProfile decorator (pid claim)', async () => {
    const accountToken = await signJwt({
      sub: 'u1',
      role: 'viewer',
      email_verified: true,
      sid: 's1',
    });
    const resAccount = await app.inject({
      method: 'GET',
      url: '/test-authn/profile-required',
      headers: { authorization: `Bearer ${accountToken}` },
    });
    assert.strictEqual(resAccount.statusCode, 403);

    const profileToken = await signJwt({
      sub: 'u1',
      role: 'viewer',
      email_verified: true,
      sid: 's1',
      pid: 'prof-99',
      age: 16,
    });
    const resProfile = await app.inject({
      method: 'GET',
      url: '/test-authn/profile-required',
      headers: { authorization: `Bearer ${profileToken}` },
    });
    assert.strictEqual(resProfile.statusCode, 200);
    assert.deepStrictEqual(resProfile.json(), { pid: 'prof-99', age: 16 });
  });
});
