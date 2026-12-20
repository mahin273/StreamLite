#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify as stringifyYaml } from 'yaml';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = resolve(ROOT_DIR, 'docs/openapi');

const COMMON_COMPONENTS = {
  securitySchemes: {
    BearerAuth: {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
      description: 'EdDSA (Ed25519) access JWT verified via JWKS. Playback/library/recs endpoints require pid + age profile claims.',
    },
  },
  schemas: {
    ProblemDetails: {
      type: 'object',
      required: ['status', 'title', 'detail'],
      properties: {
        type: { type: 'string', format: 'uri' },
        title: { type: 'string' },
        status: { type: 'integer' },
        detail: { type: 'string' },
        code: { type: 'string' },
        requestId: { type: 'string' },
      },
    },
    HealthStatus: {
      type: 'object',
      required: ['status'],
      properties: {
        status: { type: 'string', enum: ['ok', 'ready', 'degraded'] },
        checks: { type: 'object', additionalProperties: { type: 'string' } },
      },
    },
    MessageResponse: {
      type: 'object',
      required: ['message'],
      properties: {
        message: { type: 'string' },
      },
    },
  },
};

function jsonBody(schemaRef, required = true) {
  return {
    required,
    content: {
      'application/json': {
        schema: { $ref: schemaRef },
      },
    },
  };
}

function jsonResp(description, schemaOrRef) {
  const schema =
    typeof schemaOrRef === 'string' ? { $ref: schemaOrRef } : schemaOrRef;
  return {
    description,
    content: {
      'application/json': { schema },
    },
  };
}

const errResp = (description) => ({
  description,
  content: {
    'application/problem+json': {
      schema: { $ref: '#/components/schemas/ProblemDetails' },
    },
  },
});

const uuidParam = (name, description) => ({
  name,
  in: 'path',
  required: true,
  description,
  schema: { type: 'string', format: 'uuid' },
});

const healthPaths = {
  '/healthz': {
    get: {
      summary: 'Liveness probe',
      tags: ['Health'],
      responses: { '200': jsonResp('Process is alive', '#/components/schemas/HealthStatus') },
    },
  },
  '/readyz': {
    get: {
      summary: 'Readiness probe',
      tags: ['Health'],
      responses: {
        '200': jsonResp('Dependencies reachable', '#/components/schemas/HealthStatus'),
        '503': errResp('Service dependency unavailable'),
      },
    },
  },
};

const SPECS = {
  auth: {
    openapi: '3.0.3',
    info: {
      title: 'StreamLite Auth Service API',
      version: '1.0.0',
      description: 'Identity, Argon2id credentials, two-tier Ed25519 JWT issuance, rotating refresh cookies, JWKS, and viewer profiles.',
    },
    servers: [{ url: '/api/v1', description: 'API Gateway prefix' }],
    paths: {
      '/auth/register': {
        post: {
          tags: ['Auth'],
          summary: 'Register account (anti-enumeration 202)',
          requestBody: jsonBody('#/components/schemas/RegisterDto'),
          responses: { '202': jsonResp('Generic accepted response', '#/components/schemas/MessageResponse'), '400': errResp('Validation error') },
        },
      },
      '/auth/verify-email': {
        post: {
          tags: ['Auth'],
          summary: 'Verify email token',
          requestBody: jsonBody('#/components/schemas/TokenDto'),
          responses: { '200': jsonResp('Email verified', '#/components/schemas/MessageResponse'), '400': errResp('Invalid or expired token') },
        },
      },
      '/auth/resend-verification': {
        post: {
          tags: ['Auth'],
          summary: 'Resend email verification message (anti-enumeration 202)',
          requestBody: jsonBody('#/components/schemas/EmailDto'),
          responses: { '202': jsonResp('Generic accepted response', '#/components/schemas/MessageResponse') },
        },
      },
      '/auth/forgot-password': {
        post: {
          tags: ['Auth'],
          summary: 'Request password reset token (anti-enumeration 202)',
          requestBody: jsonBody('#/components/schemas/EmailDto'),
          responses: { '202': jsonResp('Generic accepted response', '#/components/schemas/MessageResponse') },
        },
      },
      '/auth/reset-password': {
        post: {
          tags: ['Auth'],
          summary: 'Reset password using single-use token',
          requestBody: jsonBody('#/components/schemas/ResetPasswordDto'),
          responses: { '200': jsonResp('Password updated', '#/components/schemas/MessageResponse'), '400': errResp('Invalid token or weak password') },
        },
      },
      '/auth/login': {
        post: {
          tags: ['Auth'],
          summary: 'Authenticate and receive account JWT + HttpOnly refresh cookie',
          requestBody: jsonBody('#/components/schemas/LoginDto'),
          responses: {
            '200': jsonResp('Authenticated session', '#/components/schemas/LoginResponse'),
            '401': errResp('Invalid credentials'),
            '429': errResp('Rate limited or locked out'),
          },
        },
      },
      '/auth/refresh': {
        post: {
          tags: ['Auth'],
          summary: 'Rotate refresh cookie and issue new access JWT',
          responses: { '200': jsonResp('Refreshed access JWT', '#/components/schemas/RefreshResponse'), '401': errResp('Missing or reused refresh token') },
        },
      },
      '/auth/logout': {
        post: {
          tags: ['Auth'],
          summary: 'Revoke current refresh token session',
          responses: { '200': jsonResp('Logged out', '#/components/schemas/MessageResponse') },
        },
      },
      '/auth/logout-all': {
        post: {
          tags: ['Auth'],
          summary: 'Revoke all active refresh token families for current account',
          security: [{ BearerAuth: [] }],
          responses: { '200': jsonResp('All sessions revoked', '#/components/schemas/MessageResponse'), '401': errResp('Unauthorized') },
        },
      },
      '/auth/profile-token': {
        post: {
          tags: ['Auth'],
          summary: 'Exchange account JWT for profile-scoped JWT (pid + age claims)',
          security: [{ BearerAuth: [] }],
          requestBody: jsonBody('#/components/schemas/ProfileTokenDto'),
          responses: { '200': jsonResp('Profile-scoped JWT', '#/components/schemas/RefreshResponse'), '404': errResp('Profile not found') },
        },
      },
      '/profiles': {
        get: {
          tags: ['Profiles'],
          summary: 'List profiles on current account',
          security: [{ BearerAuth: [] }],
          responses: { '200': jsonResp('Profile list', { type: 'array', items: { $ref: '#/components/schemas/Profile' } }) },
        },
        post: {
          tags: ['Profiles'],
          summary: 'Create profile (max 5 per user)',
          security: [{ BearerAuth: [] }],
          requestBody: jsonBody('#/components/schemas/CreateProfileDto'),
          responses: { '201': jsonResp('Created profile', '#/components/schemas/Profile'), '409': errResp('Profile limit reached') },
        },
      },
      '/profiles/{id}': {
        patch: {
          tags: ['Profiles'],
          summary: 'Update profile metadata or maturity age limit',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Profile ID')],
          requestBody: jsonBody('#/components/schemas/UpdateProfileDto'),
          responses: { '200': jsonResp('Updated profile', '#/components/schemas/Profile'), '404': errResp('Not found') },
        },
        delete: {
          tags: ['Profiles'],
          summary: 'Delete profile',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Profile ID')],
          responses: { '200': jsonResp('Deleted', '#/components/schemas/MessageResponse'), '404': errResp('Not found') },
        },
      },
      '/.well-known/jwks.json': {
        get: {
          tags: ['JWKS'],
          summary: 'Public Ed25519 JWKS verification keys',
          responses: { '200': jsonResp('JWKS document', { type: 'object', properties: { keys: { type: 'array', items: { type: 'object' } } } }) },
        },
      },
      ...healthPaths,
    },
    components: {
      ...COMMON_COMPONENTS,
      schemas: {
        ...COMMON_COMPONENTS.schemas,
        RegisterDto: {
          type: 'object',
          required: ['email', 'password', 'displayName'],
          properties: {
            email: { type: 'string', format: 'email' },
            password: { type: 'string', minLength: 10, maxLength: 128 },
            displayName: { type: 'string', minLength: 2, maxLength: 50 },
          },
        },
        TokenDto: {
          type: 'object',
          required: ['token'],
          properties: { token: { type: 'string', minLength: 64, maxLength: 64 } },
        },
        EmailDto: {
          type: 'object',
          required: ['email'],
          properties: { email: { type: 'string', format: 'email' } },
        },
        ResetPasswordDto: {
          type: 'object',
          required: ['token', 'newPassword'],
          properties: {
            token: { type: 'string', minLength: 64, maxLength: 64 },
            newPassword: { type: 'string', minLength: 10, maxLength: 128 },
          },
        },
        LoginDto: {
          type: 'object',
          required: ['email', 'password'],
          properties: {
            email: { type: 'string', format: 'email' },
            password: { type: 'string' },
          },
        },
        LoginResponse: {
          type: 'object',
          required: ['accessToken', 'expiresIn', 'user'],
          properties: {
            accessToken: { type: 'string' },
            expiresIn: { type: 'integer' },
            user: {
              type: 'object',
              properties: {
                id: { type: 'string', format: 'uuid' },
                email: { type: 'string' },
                role: { type: 'string', enum: ['viewer', 'creator', 'admin'] },
              },
            },
          },
        },
        RefreshResponse: {
          type: 'object',
          required: ['accessToken', 'expiresIn'],
          properties: {
            accessToken: { type: 'string' },
            expiresIn: { type: 'integer' },
          },
        },
        ProfileTokenDto: {
          type: 'object',
          required: ['profileId'],
          properties: { profileId: { type: 'string', format: 'uuid' } },
        },
        CreateProfileDto: {
          type: 'object',
          required: ['name'],
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 32 },
            avatar: { type: 'string', format: 'uri' },
            is_kids: { type: 'boolean' },
            age_limit: { type: 'integer', minimum: 0, maximum: 18 },
          },
        },
        UpdateProfileDto: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 32 },
            avatar: { type: 'string', nullable: true },
            is_kids: { type: 'boolean' },
            age_limit: { type: 'integer', minimum: 0, maximum: 18 },
          },
        },
        Profile: {
          type: 'object',
          required: ['id', 'userId', 'name', 'isKids', 'ageLimit', 'createdAt'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            userId: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            avatar: { type: 'string', nullable: true },
            isKids: { type: 'boolean' },
            ageLimit: { type: 'integer' },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
  },

  catalog: {
    openapi: '3.0.3',
    info: {
      title: 'StreamLite Catalog Service API',
      version: '1.0.0',
      description: 'Published catalog browsing, FTS + trigram search, seasons/episodes, creator CRUD, presigned image/subtitle uploads, and admin featured flags.',
    },
    servers: [{ url: '/api/v1', description: 'API Gateway prefix' }],
    paths: {
      '/titles': {
        get: {
          tags: ['Catalog'],
          summary: 'List published titles (cursor paginated, maturity filtered, or batch ?ids=)',
          security: [{ BearerAuth: [] }],
          parameters: [
            { name: 'ids', in: 'query', schema: { type: 'string' } },
            { name: 'genre', in: 'query', schema: { type: 'string' } },
            { name: 'year', in: 'query', schema: { type: 'integer' } },
            { name: 'type', in: 'query', schema: { type: 'string', enum: ['movie', 'series'] } },
            { name: 'sort', in: 'query', schema: { type: 'string', enum: ['newest', 'year', 'name'] } },
            { name: 'cursor', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
          ],
          responses: {
            '200': jsonResp('Paginated titles', '#/components/schemas/PaginatedTitles'),
            '304': { description: 'Not Modified (ETag matched)' },
          },
        },
        post: {
          tags: ['Creator'],
          summary: 'Create draft title (creator/admin + verified email)',
          security: [{ BearerAuth: [] }],
          requestBody: jsonBody('#/components/schemas/CreateTitleDto'),
          responses: { '201': jsonResp('Draft title created', '#/components/schemas/Title'), '403': errResp('Forbidden') },
        },
      },
      '/titles/search': {
        get: {
          tags: ['Catalog'],
          summary: 'Search published titles using Postgres FTS + pg_trgm similarity',
          security: [{ BearerAuth: [] }],
          parameters: [
            { name: 'q', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
          ],
          responses: { '200': jsonResp('Matched titles', { type: 'array', items: { $ref: '#/components/schemas/Title' } }) },
        },
      },
      '/titles/by-slug/{slug}': {
        get: {
          tags: ['Catalog'],
          summary: 'Get title details by URL slug',
          security: [{ BearerAuth: [] }],
          parameters: [{ name: 'slug', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': jsonResp('Title detail', '#/components/schemas/Title'), '404': errResp('Not found') },
        },
      },
      '/titles/{id}': {
        get: {
          tags: ['Catalog'],
          summary: 'Get title by UUID (owners/admins can view drafts)',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Title UUID')],
          responses: { '200': jsonResp('Title detail', '#/components/schemas/Title'), '404': errResp('Not found') },
        },
        patch: {
          tags: ['Creator'],
          summary: 'Update title metadata',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Title UUID')],
          requestBody: jsonBody('#/components/schemas/UpdateTitleDto'),
          responses: { '200': jsonResp('Updated title', '#/components/schemas/Title') },
        },
      },
      '/titles/{id}/episodes': {
        get: {
          tags: ['Catalog'],
          summary: 'List seasons and episodes for series title',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Title UUID')],
          responses: { '200': jsonResp('Seasons list', { type: 'array', items: { $ref: '#/components/schemas/SeasonGroup' } }) },
        },
        post: {
          tags: ['Creator'],
          summary: 'Create episode under season',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Title UUID')],
          requestBody: jsonBody('#/components/schemas/CreateEpisodeDto'),
          responses: { '201': jsonResp('Created episode video', '#/components/schemas/Video') },
        },
      },
      '/titles/{id}/seasons': {
        post: {
          tags: ['Creator'],
          summary: 'Create season under series title',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Title UUID')],
          requestBody: jsonBody('#/components/schemas/CreateSeasonDto'),
          responses: { '201': jsonResp('Created season', '#/components/schemas/SeasonGroup') },
        },
      },
      '/titles/{id}/images': {
        post: {
          tags: ['Creator'],
          summary: 'Presign S3 PUT URL for poster or backdrop artwork',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Title UUID')],
          requestBody: jsonBody('#/components/schemas/CreateImageUploadDto'),
          responses: { '200': jsonResp('Presigned PUT URL', '#/components/schemas/PresignedUpload') },
        },
      },
      '/titles/{id}/publish': {
        post: {
          tags: ['Creator'],
          summary: 'Publish draft title (requires >= 1 READY video)',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Title UUID')],
          responses: { '200': jsonResp('Published title', '#/components/schemas/Title'), '409': errResp('No READY video yet') },
        },
      },
      '/titles/{id}/archive': {
        post: {
          tags: ['Creator'],
          summary: 'Archive title (hides from catalog & recommendations)',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Title UUID')],
          responses: { '200': jsonResp('Archived title', '#/components/schemas/Title') },
        },
      },
      '/genres': {
        get: {
          tags: ['Catalog'],
          summary: 'List distinct genres visible to current profile',
          security: [{ BearerAuth: [] }],
          responses: { '200': jsonResp('Genre names', { type: 'object', required: ['genres'], properties: { genres: { type: 'array', items: { type: 'string' } } } }) },
        },
      },
      '/videos/{id}/subtitles': {
        post: {
          tags: ['Creator'],
          summary: 'Presign S3 PUT URL for WebVTT subtitle track',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Video UUID')],
          requestBody: jsonBody('#/components/schemas/CreateSubtitleDto'),
          responses: { '200': jsonResp('Presigned subtitle upload', '#/components/schemas/PresignedUpload') },
        },
      },
      '/admin/titles/{id}/featured': {
        patch: {
          tags: ['Admin'],
          summary: 'Toggle featured hero flag on title',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Title UUID')],
          requestBody: jsonBody('#/components/schemas/SetFeaturedDto'),
          responses: { '200': jsonResp('Updated title', '#/components/schemas/Title') },
        },
      },
      ...healthPaths,
    },
    components: {
      ...COMMON_COMPONENTS,
      schemas: {
        ...COMMON_COMPONENTS.schemas,
        CreateTitleDto: {
          type: 'object',
          required: ['type', 'name', 'year'],
          properties: {
            type: { type: 'string', enum: ['movie', 'series'] },
            name: { type: 'string' },
            synopsis: { type: 'string' },
            year: { type: 'integer' },
            rating: { type: 'integer', minimum: 0, maximum: 18 },
            genres: { type: 'array', items: { type: 'string' } },
            cast: { type: 'array', items: { type: 'string' } },
          },
        },
        UpdateTitleDto: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            synopsis: { type: 'string' },
            year: { type: 'integer' },
            rating: { type: 'integer', minimum: 0, maximum: 18 },
            genres: { type: 'array', items: { type: 'string' } },
            cast: { type: 'array', items: { type: 'string' } },
          },
        },
        CreateSeasonDto: { type: 'object', required: ['number'], properties: { number: { type: 'integer', minimum: 1 } } },
        CreateEpisodeDto: {
          type: 'object',
          required: ['seasonId', 'episodeNumber', 'name'],
          properties: { seasonId: { type: 'string', format: 'uuid' }, episodeNumber: { type: 'integer' }, name: { type: 'string' } },
        },
        CreateImageUploadDto: {
          type: 'object',
          required: ['kind'],
          properties: { kind: { type: 'string', enum: ['poster', 'backdrop'] }, contentType: { type: 'string', enum: ['image/jpeg', 'image/png', 'image/webp'] } },
        },
        CreateSubtitleDto: { type: 'object', required: ['lang', 'label'], properties: { lang: { type: 'string' }, label: { type: 'string' } } },
        SetFeaturedDto: { type: 'object', required: ['featured'], properties: { featured: { type: 'boolean' } } },
        Video: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            titleId: { type: 'string', format: 'uuid' },
            seasonId: { type: 'string', nullable: true },
            episodeNumber: { type: 'integer', nullable: true },
            name: { type: 'string' },
            status: { type: 'string' },
            durationSec: { type: 'integer' },
          },
        },
        Title: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            type: { type: 'string', enum: ['movie', 'series'] },
            name: { type: 'string' },
            slug: { type: 'string' },
            synopsis: { type: 'string' },
            releaseYear: { type: 'integer' },
            ageRating: { type: 'integer' },
            genres: { type: 'array', items: { type: 'string' } },
            posterKey: { type: 'string', nullable: true },
            backdropKey: { type: 'string', nullable: true },
            status: { type: 'string', enum: ['draft', 'published', 'archived'] },
            featured: { type: 'boolean' },
            videos: { type: 'array', items: { $ref: '#/components/schemas/Video' } },
          },
        },
        PaginatedTitles: {
          type: 'object',
          required: ['items', 'nextCursor'],
          properties: { items: { type: 'array', items: { $ref: '#/components/schemas/Title' } }, nextCursor: { type: 'string', nullable: true } },
        },
        SeasonGroup: {
          type: 'object',
          properties: { id: { type: 'string', format: 'uuid' }, titleId: { type: 'string', format: 'uuid' }, number: { type: 'integer' }, episodes: { type: 'array', items: { $ref: '#/components/schemas/Video' } } },
        },
        PresignedUpload: {
          type: 'object',
          required: ['uploadUrl', 'objectKey', 'expiresIn'],
          properties: { uploadUrl: { type: 'string', format: 'uri' }, objectKey: { type: 'string' }, expiresIn: { type: 'integer' } },
        },
      },
    },
  },

  upload: {
    openapi: '3.0.3',
    info: {
      title: 'StreamLite Upload Service API',
      version: '1.0.0',
      description: 'Direct-to-S3 multipart video upload session orchestration and upload.completed outbox events.',
    },
    servers: [{ url: '/api/v1', description: 'API Gateway prefix' }],
    paths: {
      '/uploads': {
        post: {
          tags: ['Uploads'],
          summary: 'Create multipart S3 upload session',
          security: [{ BearerAuth: [] }],
          requestBody: jsonBody('#/components/schemas/CreateUploadDto'),
          responses: { '201': jsonResp('Upload session initialized', '#/components/schemas/CreateUploadResponse'), '403': errResp('Not owner or unverified email') },
        },
      },
      '/uploads/{id}': {
        get: {
          tags: ['Uploads'],
          summary: 'Get resumable upload status and already-uploaded parts',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Upload session UUID')],
          responses: { '200': jsonResp('Upload status', '#/components/schemas/UploadStatusResponse') },
        },
        delete: {
          tags: ['Uploads'],
          summary: 'Abort multipart upload session',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Upload session UUID')],
          responses: { '200': jsonResp('Aborted', { type: 'object', properties: { uploadId: { type: 'string' }, status: { type: 'string' } } }) },
        },
      },
      '/uploads/{id}/parts': {
        post: {
          tags: ['Uploads'],
          summary: 'Presign batch of up to 100 S3 part PUT URLs',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Upload session UUID')],
          requestBody: jsonBody('#/components/schemas/PresignPartsDto'),
          responses: { '200': jsonResp('Presigned part URLs', '#/components/schemas/PresignPartsResponse') },
        },
      },
      '/uploads/{id}/complete': {
        post: {
          tags: ['Uploads'],
          summary: 'Complete S3 multipart upload and emit upload.completed event',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('id', 'Upload session UUID')],
          requestBody: jsonBody('#/components/schemas/CompleteUploadDto'),
          responses: { '200': jsonResp('Upload finalized', '#/components/schemas/CompleteUploadResponse') },
        },
      },
      ...healthPaths,
    },
    components: {
      ...COMMON_COMPONENTS,
      schemas: {
        ...COMMON_COMPONENTS.schemas,
        CreateUploadDto: {
          type: 'object',
          required: ['videoId', 'fileName', 'sizeBytes', 'contentType'],
          properties: {
            videoId: { type: 'string', format: 'uuid' },
            fileName: { type: 'string' },
            sizeBytes: { type: 'integer', minimum: 1 },
            contentType: { type: 'string', enum: ['video/mp4', 'video/quicktime', 'video/x-matroska', 'video/webm'] },
          },
        },
        PresignedPart: { type: 'object', required: ['n', 'url'], properties: { n: { type: 'integer' }, url: { type: 'string', format: 'uri' } } },
        CreateUploadResponse: {
          type: 'object',
          required: ['uploadId', 'videoId', 'objectKey', 'partSize', 'totalParts', 'parts', 'expiresAt'],
          properties: {
            uploadId: { type: 'string', format: 'uuid' },
            videoId: { type: 'string', format: 'uuid' },
            objectKey: { type: 'string' },
            partSize: { type: 'integer' },
            totalParts: { type: 'integer' },
            parts: { type: 'array', items: { $ref: '#/components/schemas/PresignedPart' } },
            expiresAt: { type: 'string', format: 'date-time' },
          },
        },
        UploadStatusResponse: {
          type: 'object',
          properties: {
            uploadId: { type: 'string', format: 'uuid' },
            videoId: { type: 'string', format: 'uuid' },
            status: { type: 'string' },
            partSize: { type: 'integer' },
            sizeBytes: { type: 'integer' },
            expiresAt: { type: 'string', format: 'date-time' },
            uploadedParts: { type: 'array', items: { type: 'object', properties: { partNumber: { type: 'integer' }, etag: { type: 'string' }, sizeBytes: { type: 'integer' } } } },
          },
        },
        PresignPartsDto: { type: 'object', required: ['partNumbers'], properties: { partNumbers: { type: 'array', items: { type: 'integer' } } } },
        PresignPartsResponse: {
          type: 'object',
          properties: { uploadId: { type: 'string', format: 'uuid' }, expiresIn: { type: 'integer' }, parts: { type: 'array', items: { $ref: '#/components/schemas/PresignedPart' } } },
        },
        CompleteUploadDto: {
          type: 'object',
          required: ['parts'],
          properties: { parts: { type: 'array', items: { type: 'object', required: ['n', 'etag'], properties: { n: { type: 'integer' }, etag: { type: 'string' } } } } },
        },
        CompleteUploadResponse: {
          type: 'object',
          properties: { uploadId: { type: 'string', format: 'uuid' }, videoId: { type: 'string', format: 'uuid' }, status: { type: 'string' }, objectKey: { type: 'string' }, completedAt: { type: 'string', format: 'date-time' } },
        },
      },
    },
  },

  streaming: {
    openapi: '3.0.3',
    info: {
      title: 'StreamLite Streaming Authorization API',
      version: '1.0.0',
      description: 'Playback authorization, parental maturity enforcement, Redis concurrent stream slots, and Nginx secure_link URL signing.',
    },
    servers: [{ url: '/api/v1', description: 'API Gateway prefix' }],
    paths: {
      '/playback': {
        post: {
          tags: ['Playback'],
          summary: 'Authorize playback session & sign expiring HLS manifest URL',
          security: [{ BearerAuth: [] }],
          requestBody: jsonBody('#/components/schemas/StartPlaybackDto'),
          responses: {
            '201': jsonResp('Authorized session & signed manifest', '#/components/schemas/StartPlaybackResponse'),
            '403': errResp('Profile age restriction or missing pid'),
            '409': errResp('Video not READY'),
            '429': errResp('STREAM_LIMIT exceeded'),
          },
        },
      },
      '/playback/{sessionId}/heartbeat': {
        put: {
          tags: ['Playback'],
          summary: 'Refresh concurrent stream lock TTL',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('sessionId', 'Playback session UUID')],
          responses: { '200': jsonResp('Renewed session', '#/components/schemas/HeartbeatResponse') },
        },
      },
      '/playback/{sessionId}': {
        delete: {
          tags: ['Playback'],
          summary: 'Release concurrent stream slot on playback end/unload',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('sessionId', 'Playback session UUID')],
          responses: { '204': { description: 'Released' } },
        },
      },
      ...healthPaths,
    },
    components: {
      ...COMMON_COMPONENTS,
      schemas: {
        ...COMMON_COMPONENTS.schemas,
        StartPlaybackDto: { type: 'object', required: ['videoId'], properties: { videoId: { type: 'string', format: 'uuid' } } },
        StartPlaybackResponse: {
          type: 'object',
          required: ['sessionId', 'manifestUrl', 'expiresAt', 'resumePositionSec', 'subtitles'],
          properties: {
            sessionId: { type: 'string', format: 'uuid' },
            manifestUrl: { type: 'string', format: 'uri' },
            expiresAt: { type: 'string', format: 'date-time' },
            resumePositionSec: { type: 'integer' },
            subtitles: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, lang: { type: 'string' }, label: { type: 'string' }, url: { type: 'string' } } } },
            nextEpisode: { type: 'object', properties: { videoId: { type: 'string' }, title: { type: 'string' }, episodeNumber: { type: 'integer' }, seasonNumber: { type: 'integer' } } },
          },
        },
        HeartbeatResponse: { type: 'object', required: ['sessionId', 'expiresAt'], properties: { sessionId: { type: 'string', format: 'uuid' }, expiresAt: { type: 'string', format: 'date-time' } } },
      },
    },
  },

  'watch-history': {
    openapi: '3.0.3',
    info: {
      title: 'StreamLite Watch History & Library API',
      version: '1.0.0',
      description: 'Redis write-behind playback progress, resume offsets, Continue Watching, My List, and ratings.',
    },
    servers: [{ url: '/api/v1', description: 'API Gateway prefix' }],
    paths: {
      '/progress': {
        put: {
          tags: ['Progress'],
          summary: 'Record buffered playback progress heartbeat',
          security: [{ BearerAuth: [] }],
          requestBody: jsonBody('#/components/schemas/PutProgressDto'),
          responses: { '200': jsonResp('Progress buffered', '#/components/schemas/PutProgressResponse') },
        },
      },
      '/progress/{videoId}': {
        get: {
          tags: ['Progress'],
          summary: 'Read latest resume position for active profile + video',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('videoId', 'Video UUID')],
          responses: { '200': jsonResp('Progress snapshot', '#/components/schemas/ProgressResponse') },
        },
      },
      '/me/continue-watching': {
        get: {
          tags: ['Library'],
          summary: 'List Continue Watching items (including next episode when completed)',
          security: [{ BearerAuth: [] }],
          parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } }],
          responses: { '200': jsonResp('Continue watching list', { type: 'array', items: { $ref: '#/components/schemas/ContinueWatchingItem' } }) },
        },
      },
      '/me/history': {
        get: {
          tags: ['Library'],
          summary: 'List paginated watch history',
          security: [{ BearerAuth: [] }],
          parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } }, { name: 'cursor', in: 'query', schema: { type: 'string' } }],
          responses: { '200': jsonResp('Paginated history', { type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/WatchHistoryItem' } }, nextCursor: { type: 'string', nullable: true } } }) },
        },
        delete: {
          tags: ['Library'],
          summary: 'Clear all watch history for active profile',
          security: [{ BearerAuth: [] }],
          responses: { '204': { description: 'Cleared' } },
        },
      },
      '/me/history/{videoId}': {
        delete: {
          tags: ['Library'],
          summary: 'Remove a single video from watch history',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('videoId', 'Video UUID')],
          responses: { '204': { description: 'Deleted' } },
        },
      },
      '/me/list': {
        get: {
          tags: ['Library'],
          summary: 'List saved titles in My List',
          security: [{ BearerAuth: [] }],
          parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } }, { name: 'cursor', in: 'query', schema: { type: 'string' } }],
          responses: { '200': jsonResp('My List items', { type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/MyListItem' } }, nextCursor: { type: 'string', nullable: true } } }) },
        },
      },
      '/me/list/{titleId}': {
        put: {
          tags: ['Library'],
          summary: 'Add title to My List',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('titleId', 'Title UUID')],
          responses: { '200': jsonResp('Saved', '#/components/schemas/MyListItem') },
        },
        delete: {
          tags: ['Library'],
          summary: 'Remove title from My List',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('titleId', 'Title UUID')],
          responses: { '204': { description: 'Removed' } },
        },
      },
      '/me/ratings/{titleId}': {
        put: {
          tags: ['Library'],
          summary: 'Set thumbs up (+1) or thumbs down (-1) rating',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('titleId', 'Title UUID')],
          requestBody: jsonBody('#/components/schemas/PutRatingDto'),
          responses: { '200': jsonResp('Saved rating', '#/components/schemas/RatingResponse') },
        },
        delete: {
          tags: ['Library'],
          summary: 'Clear rating for title',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('titleId', 'Title UUID')],
          responses: { '204': { description: 'Removed' } },
        },
      },
      ...healthPaths,
    },
    components: {
      ...COMMON_COMPONENTS,
      schemas: {
        ...COMMON_COMPONENTS.schemas,
        PutProgressDto: {
          type: 'object',
          required: ['titleId', 'videoId', 'positionSec', 'durationSec', 'state'],
          properties: {
            titleId: { type: 'string', format: 'uuid' },
            videoId: { type: 'string', format: 'uuid' },
            positionSec: { type: 'integer', minimum: 0 },
            durationSec: { type: 'integer', minimum: 0 },
            state: { type: 'string', enum: ['playing', 'paused', 'ended'] },
          },
        },
        PutProgressResponse: {
          type: 'object',
          properties: { videoId: { type: 'string' }, titleId: { type: 'string' }, positionSec: { type: 'integer' }, durationSec: { type: 'integer' }, completed: { type: 'boolean' }, persistedMode: { type: 'string' }, updatedAt: { type: 'string', format: 'date-time' } },
        },
        ProgressResponse: {
          type: 'object',
          properties: { videoId: { type: 'string' }, titleId: { type: 'string', nullable: true }, positionSec: { type: 'integer' }, durationSec: { type: 'integer' }, completed: { type: 'boolean' }, source: { type: 'string' }, lastWatchedAt: { type: 'string', nullable: true } },
        },
        ContinueWatchingItem: {
          type: 'object',
          properties: { titleId: { type: 'string' }, videoId: { type: 'string' }, positionSec: { type: 'integer' }, durationSec: { type: 'integer' }, lastWatchedAt: { type: 'string', format: 'date-time' } },
        },
        WatchHistoryItem: {
          type: 'object',
          properties: { videoId: { type: 'string' }, titleId: { type: 'string' }, positionSec: { type: 'integer' }, durationSec: { type: 'integer' }, completed: { type: 'boolean' }, lastWatchedAt: { type: 'string', format: 'date-time' } },
        },
        MyListItem: { type: 'object', required: ['titleId', 'addedAt'], properties: { titleId: { type: 'string', format: 'uuid' }, addedAt: { type: 'string', format: 'date-time' } } },
        PutRatingDto: { type: 'object', required: ['value'], properties: { value: { type: 'integer', enum: [-1, 1] } } },
        RatingResponse: { type: 'object', required: ['titleId', 'value', 'updatedAt'], properties: { titleId: { type: 'string' }, value: { type: 'integer' }, updatedAt: { type: 'string', format: 'date-time' } } },
      },
    },
  },

  recommendation: {
    openapi: '3.0.3',
    info: {
      title: 'StreamLite Recommendation Service API',
      version: '1.0.0',
      description: 'Time-decayed trending ZSETs, sparse item-item cosine similarity rows, cold-start fallbacks, and ID-only home rails.',
    },
    servers: [{ url: '/api/v1', description: 'API Gateway prefix' }],
    paths: {
      '/recs/home': {
        get: {
          tags: ['Recommendations'],
          summary: 'Get personalized or cold-start ID-only recommendation rows',
          security: [{ BearerAuth: [] }],
          parameters: [{ name: 'genres', in: 'query', schema: { type: 'string' } }, { name: 'limit', in: 'query', schema: { type: 'integer', default: 15 } }],
          responses: { '200': jsonResp('Home recommendation rails', '#/components/schemas/HomeRecsResponse') },
        },
      },
      '/recs/similar/{titleId}': {
        get: {
          tags: ['Recommendations'],
          summary: 'Get item-item similar title IDs',
          security: [{ BearerAuth: [] }],
          parameters: [uuidParam('titleId', 'Title UUID'), { name: 'limit', in: 'query', schema: { type: 'integer', default: 12 } }],
          responses: { '200': jsonResp('Similar title IDs', { type: 'object', properties: { titleId: { type: 'string' }, items: { type: 'array', items: { type: 'string' } } } }) },
        },
      },
      '/recs/trending': {
        get: {
          tags: ['Recommendations'],
          summary: 'Get time-decayed trending title IDs',
          security: [{ BearerAuth: [] }],
          parameters: [{ name: 'genre', in: 'query', schema: { type: 'string' } }, { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } }],
          responses: { '200': jsonResp('Trending title IDs', { type: 'object', properties: { items: { type: 'array', items: { type: 'string' } }, genre: { type: 'string' } } }) },
        },
      },
      ...healthPaths,
    },
    components: {
      ...COMMON_COMPONENTS,
      schemas: {
        ...COMMON_COMPONENTS.schemas,
        HomeRow: {
          type: 'object',
          required: ['key', 'title', 'items'],
          properties: { key: { type: 'string' }, title: { type: 'string' }, reasonTitleId: { type: 'string' }, items: { type: 'array', items: { type: 'string', format: 'uuid' } } },
        },
        HomeRecsResponse: {
          type: 'object',
          required: ['coldStart', 'rows'],
          properties: { coldStart: { type: 'boolean' }, rows: { type: 'array', items: { $ref: '#/components/schemas/HomeRow' } } },
        },
      },
    },
  },

  transcoder: {
    openapi: '3.0.3',
    info: {
      title: 'StreamLite Transcoder Service API',
      version: '1.0.0',
      description: 'Lease-based background FFmpeg HLS worker process probes.',
    },
    servers: [{ url: 'http://localhost:3007', description: 'Internal service probe endpoint' }],
    paths: {
      ...healthPaths,
    },
    components: COMMON_COMPONENTS,
  },
};

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  for (const [service, doc] of Object.entries(SPECS)) {
    const outPath = resolve(OUT_DIR, `${service}.yaml`);
    await writeFile(outPath, stringifyYaml(doc, { lineWidth: 120 }), 'utf8');
    console.log(`[openapi] wrote docs/openapi/${service}.yaml`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
