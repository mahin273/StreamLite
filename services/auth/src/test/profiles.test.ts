import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import fastifyCookie from '@fastify/cookie';
import { ProblemDetailsFilter } from '@streamlite/http';
import { createAuthDatabase, type AuthDatabase } from '../store/database.js';
import { AuthModule } from '../auth.module.js';
import { JwtService } from '../security/jwt.service.js';
import { UserRepository } from '../store/user.repository.js';
import { Argon2Hasher } from '../security/argon2-hasher.js';
import { RateLimiterService } from '../security/rate-limiter.service.js';

describe('Profiles & Profile-Scoped Tokens (Integration)', () => {
  let app: NestFastifyApplication;
  let db: AuthDatabase;
  let jwtService: JwtService;
  let userRepo: UserRepository;
  let hasher: Argon2Hasher;
  let rateLimiter: RateLimiterService;

  before(async () => {
    const dbInstance = createAuthDatabase({
      connectionString:
        process.env['AUTH_DB_URL'] || 'postgres://auth:10273@localhost:5438/auth_db',
      maxConnections: 5,
    });
    db = dbInstance.db;

    const adapter = new FastifyAdapter();
    app = await NestFactory.create<NestFastifyApplication>(
      AuthModule.register({
        connectionString:
          process.env['AUTH_DB_URL'] || 'postgres://auth:10273@localhost:5438/auth_db',
        maxConnections: 5,
      }),
      adapter,
      { logger: false },
    );

    await app.register(fastifyCookie as never);
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    jwtService = app.get(JwtService);
    userRepo = app.get(UserRepository);
    hasher = app.get(Argon2Hasher);
    rateLimiter = app.get(RateLimiterService);
  });

  after(async () => {
    await app.close();
    await db.destroy();
  });

  beforeEach(async () => {
    await rateLimiter.resetAll();
    await db.deleteFrom('refresh_tokens').execute();
    await db.deleteFrom('outbox').execute();
    await db.deleteFrom('email_tokens').execute();
    await db.deleteFrom('profiles').execute();
    await db.deleteFrom('users').execute();
  });

  async function createTestUserWithToken(emailPrefix: string, displayName = 'Primary User') {
    const email = `${emailPrefix}.${randomUUID()}@streamlite.dev`;
    const password = 'CorrectHorseBattery123!';
    const passwordHash = await hasher.hash(password);

    const user = await userRepo.createRegisteredUser({
      email,
      passwordHash,
      displayName,
      tokenHash: Buffer.from(randomUUID().replace(/-/g, ''), 'hex'),
      rawToken: 'mock_raw_token',
      tokenExpiresAt: new Date(Date.now() + 86400000),
    });

    const sessionId = randomUUID();
    const { token } = await jwtService.issueAccountToken({
      userId: user.id,
      role: user.role,
      emailVerified: false,
      sessionId,
    });

    return { user, token, password, email };
  }

  describe('Authentication & Tenancy Guarding (JwtAuthGuard)', () => {
    it('should reject unauthenticated requests with 401 Unauthorized', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/profiles',
      });

      assert.strictEqual(res.statusCode, 401);
      const body = res.json();
      assert.strictEqual(body.code, 'UNAUTHORIZED');
    });

    it('should reject requests with invalid or malformed Bearer tokens', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/profiles',
        headers: {
          authorization: 'Bearer definitely.invalid.token',
        },
      });

      assert.strictEqual(res.statusCode, 401);
      const body = res.json();
      assert.strictEqual(body.code, 'UNAUTHORIZED');
    });
  });

  describe('Profile Listing & Creation (GET /profiles & POST /profiles)', () => {
    it('should list the primary profile created during user registration', async () => {
      const { user, token } = await createTestUserWithToken('alice', 'Alice Primary');

      const res = await app.inject({
        method: 'GET',
        url: '/profiles',
        headers: { authorization: `Bearer ${token}` },
      });

      assert.strictEqual(res.statusCode, 200);
      const profiles = res.json();
      assert.strictEqual(profiles.length, 1);
      assert.strictEqual(profiles[0].name, 'Alice Primary');
      assert.strictEqual(profiles[0].userId, user.id);
      assert.strictEqual(profiles[0].isKids, false);
      assert.strictEqual(profiles[0].ageLimit, 18);
    });

    it('should create up to 5 profiles and enforce kids age limit caps', async () => {
      const { token } = await createTestUserWithToken('bob', 'Bob Primary');

      // Profile 2: Standard Adult Profile
      const res2 = await app.inject({
        method: 'POST',
        url: '/profiles',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: 'Bob Work',
          avatar: 'https://streamlite.dev/avatars/work.png',
        },
      });
      assert.strictEqual(res2.statusCode, 201);
      const p2 = res2.json();
      assert.strictEqual(p2.name, 'Bob Work');
      assert.strictEqual(p2.isKids, false);
      assert.strictEqual(p2.ageLimit, 18);

      // Profile 3: Kids Profile (age_limit omitted -> defaults to 12)
      const res3 = await app.inject({
        method: 'POST',
        url: '/profiles',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: 'Bob Kids',
          is_kids: true,
        },
      });
      assert.strictEqual(res3.statusCode, 201);
      const p3 = res3.json();
      assert.strictEqual(p3.name, 'Bob Kids');
      assert.strictEqual(p3.isKids, true);
      assert.strictEqual(p3.ageLimit, 12);

      // Profile 4: Kids Profile with explicit age_limit > 12 -> capped to 12
      const res4 = await app.inject({
        method: 'POST',
        url: '/profiles',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: 'Bob Teen',
          is_kids: true,
          age_limit: 16,
        },
      });
      assert.strictEqual(res4.statusCode, 201);
      const p4 = res4.json();
      assert.strictEqual(p4.ageLimit, 12, 'Kids profile must be capped to age 12');

      // Profile 5: Fifth Profile (reaches max limit)
      const res5 = await app.inject({
        method: 'POST',
        url: '/profiles',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Bob Guest' },
      });
      assert.strictEqual(res5.statusCode, 201);

      // Verify list has 5 profiles
      const listRes = await app.inject({
        method: 'GET',
        url: '/profiles',
        headers: { authorization: `Bearer ${token}` },
      });
      assert.strictEqual(listRes.json().length, 5);

      // Profile 6: Attempting to create 6th profile should be rejected with 400 Bad Request
      const res6 = await app.inject({
        method: 'POST',
        url: '/profiles',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Bob Exceeded' },
      });
      assert.strictEqual(res6.statusCode, 400);
      assert.strictEqual(res6.json().code, 'BAD_REQUEST');
      assert.match(res6.json().detail, /Maximum profile limit reached/);
    });

    it('should reject invalid profile creation payloads with validation errors', async () => {
      const { token } = await createTestUserWithToken('charlie');

      const res = await app.inject({
        method: 'POST',
        url: '/profiles',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: '', // Empty name
          avatar: 'not-a-valid-url',
          age_limit: 25, // Above max 18
        },
      });

      assert.strictEqual(res.statusCode, 400);
      const body = res.json();
      assert.strictEqual(body.code, 'VALIDATION_ERROR');
      assert.ok(Array.isArray(body.errors));
    });
  });

  describe('Profile Modification & Deletion (PATCH /profiles/:id & DELETE /profiles/:id)', () => {
    it('should update profile fields and enforce tenancy isolation (anti-IDOR)', async () => {
      const userA = await createTestUserWithToken('userA');
      const userB = await createTestUserWithToken('userB');

      // Get userA's profile
      const listA = await app.inject({
        method: 'GET',
        url: '/profiles',
        headers: { authorization: `Bearer ${userA.token}` },
      });
      const profileA = listA.json()[0];

      // userA updates their own profile
      const updateRes = await app.inject({
        method: 'PATCH',
        url: `/profiles/${profileA.id}`,
        headers: { authorization: `Bearer ${userA.token}` },
        payload: {
          name: 'User A Renamed',
          avatar: 'https://streamlite.dev/avatars/new.png',
        },
      });
      assert.strictEqual(updateRes.statusCode, 200);
      assert.strictEqual(updateRes.json().name, 'User A Renamed');
      assert.strictEqual(updateRes.json().avatar, 'https://streamlite.dev/avatars/new.png');

      // userB attempts to update userA's profile -> must return 404 Not Found to prevent IDOR leaks
      const idorRes = await app.inject({
        method: 'PATCH',
        url: `/profiles/${profileA.id}`,
        headers: { authorization: `Bearer ${userB.token}` },
        payload: {
          name: 'Malicious Rename',
        },
      });
      assert.strictEqual(idorRes.statusCode, 404);
      assert.strictEqual(idorRes.json().code, 'NOT_FOUND');
    });

    it('should prevent deleting the only profile on an account', async () => {
      const { token } = await createTestUserWithToken('dan');

      const listRes = await app.inject({
        method: 'GET',
        url: '/profiles',
        headers: { authorization: `Bearer ${token}` },
      });
      const onlyProfile = listRes.json()[0];

      const deleteRes = await app.inject({
        method: 'DELETE',
        url: `/profiles/${onlyProfile.id}`,
        headers: { authorization: `Bearer ${token}` },
      });

      assert.strictEqual(deleteRes.statusCode, 400);
      assert.strictEqual(deleteRes.json().code, 'BAD_REQUEST');
      assert.match(deleteRes.json().detail, /Cannot delete the account's only profile/);
    });

    it('should allow deleting secondary profiles while preserving tenancy', async () => {
      const userA = await createTestUserWithToken('eveA');
      const userB = await createTestUserWithToken('eveB');

      // Create a second profile for userA
      const createRes = await app.inject({
        method: 'POST',
        url: '/profiles',
        headers: { authorization: `Bearer ${userA.token}` },
        payload: { name: 'Eve Secondary' },
      });
      const secondaryProfile = createRes.json();

      // userB attempts to delete userA's secondary profile -> 404
      const idorDelete = await app.inject({
        method: 'DELETE',
        url: `/profiles/${secondaryProfile.id}`,
        headers: { authorization: `Bearer ${userB.token}` },
      });
      assert.strictEqual(idorDelete.statusCode, 404);

      // userA successfully deletes their secondary profile
      const deleteRes = await app.inject({
        method: 'DELETE',
        url: `/profiles/${secondaryProfile.id}`,
        headers: { authorization: `Bearer ${userA.token}` },
      });
      assert.strictEqual(deleteRes.statusCode, 200);

      // Verify count is back to 1
      const listRes = await app.inject({
        method: 'GET',
        url: '/profiles',
        headers: { authorization: `Bearer ${userA.token}` },
      });
      assert.strictEqual(listRes.json().length, 1);
    });
  });

  describe('Profile-Scoped Token Exchange (POST /auth/profile-token)', () => {
    it('should issue a profile-scoped JWT containing pid and age claims', async () => {
      const { user, token } = await createTestUserWithToken('frank');

      // Create a kids profile
      const createRes = await app.inject({
        method: 'POST',
        url: '/profiles',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: 'Frankie Kid',
          is_kids: true,
          age_limit: 8,
        },
      });
      const kidsProfile = createRes.json();

      // Request profile token
      const tokenRes = await app.inject({
        method: 'POST',
        url: '/auth/profile-token',
        headers: { authorization: `Bearer ${token}` },
        payload: { profileId: kidsProfile.id },
      });

      assert.strictEqual(tokenRes.statusCode, 200);
      const tokenBody = tokenRes.json();
      assert.ok(typeof tokenBody.accessToken === 'string');
      assert.strictEqual(tokenBody.expiresIn, 600);

      // Cryptographically verify claims inside the profile JWT
      const claims = await jwtService.verifyToken(tokenBody.accessToken);
      assert.strictEqual(claims.sub, user.id);
      assert.strictEqual(claims.pid, kidsProfile.id);
      assert.strictEqual(claims.age, 8);
      assert.strictEqual(claims.role, user.role);
      assert.ok(claims.sid, 'Session ID must be preserved from account token');
    });

    it('should reject profile-token request for a foreign profile with 404 Not Found', async () => {
      const userA = await createTestUserWithToken('graceA');
      const userB = await createTestUserWithToken('graceB');

      const listA = await app.inject({
        method: 'GET',
        url: '/profiles',
        headers: { authorization: `Bearer ${userA.token}` },
      });
      const profileA = listA.json()[0];

      // userB attempts to obtain a profile token for userA's profile
      const res = await app.inject({
        method: 'POST',
        url: '/auth/profile-token',
        headers: { authorization: `Bearer ${userB.token}` },
        payload: { profileId: profileA.id },
      });

      assert.strictEqual(res.statusCode, 404);
      assert.strictEqual(res.json().code, 'NOT_FOUND');
    });

    it('should reject profile-token request with invalid UUID format with 400 Bad Request', async () => {
      const { token } = await createTestUserWithToken('heidi');

      const res = await app.inject({
        method: 'POST',
        url: '/auth/profile-token',
        headers: { authorization: `Bearer ${token}` },
        payload: { profileId: 'not-a-valid-uuid' },
      });

      assert.strictEqual(res.statusCode, 400);
      assert.strictEqual(res.json().code, 'VALIDATION_ERROR');
    });
  });
});
